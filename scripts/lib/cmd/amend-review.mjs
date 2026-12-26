/**
 * `plan amend --propose | --reviewed | --discard`: with `autonomy: "full"`, a spec-reviewer approves changed plan text
 * instead of a human (docs/specs/2026-12-25-autonomy-full/contracts.md, C-06).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { approveTexts, contractUsers, hashText, isFull, isRealName, readBaseline } from "../baseline.mjs";
import { readReviewVerdict } from "../evidence.mjs";
import { relativeTo, resolveRealPath, toPosix } from "../glob.mjs";
import { specDirOf } from "../perm.mjs";
import { resolveRun, writeFileAtomicSync, writeRun } from "../run.mjs";
import { readConfig } from "../schema.mjs";
import {
  STALE_COPY,
  amendedRun,
  assertTasksKept,
  lf,
  mergeTasks,
  planTexts,
  readPlan,
  riskyChanges,
  storedCopy,
  storedFits,
  writeSnapshotAtomic
} from "./amend.mjs";
import { SwarmError, capHint, envelope, exitFor, fail, parseFlags, readRetryCaps } from "./common.mjs";
import { loadActive, snapshotPlan } from "./guards.mjs";
import { MAX_INTERRUPTED, pickReviewer } from "./review.mjs";

const DEFAULT_BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const MODES = { "--propose": propose, "--reviewed": applyReviewed, "--discard": discard };
/** Fits no plan, so a review from before an amendment never counts again, even when a later one brings the old text back. */
const NO_PLAN = `sha256:${"0".repeat(64)}`;

function parseArgs(args) {
  const modes = Object.keys(MODES).filter((m) => args.includes(m));
  if (modes.length !== 1) fail("E_USAGE", { flags: modes }, `Use only one of ${modes.join(", ")}`);
  const [mode] = modes;
  const isProposal = mode === "--propose";
  const { flags } = parseFlags(args, {
    value: ["--token", ...(isProposal ? ["--reason", "--model", "--effort"] : [])],
    bool: ["--json", mode],
    allowEmpty: ["--token"]
  });
  const reason = flags.reason?.trim();
  if (isProposal && !reason) fail("E_USAGE", { missing: "--reason" }, "Missing or empty --reason option");
  if (isProposal && !flags.model) fail("E_USAGE", { flag: "--model" }, "Missing required --model flag");
  return { command: MODES[mode], flags: { ...flags, reason } };
}

export async function run(args = [], ctx = {}) {
  const { cwd = process.cwd(), now = () => new Date(), bundleRoot = DEFAULT_BUNDLE_ROOT, fs: fsOverride, sleep, spawn } = ctx;
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  const gitOpts = spawn ? { spawn } : {};

  try {
    const { command, flags } = parseArgs(args);
    const paths = resolveRun(cwd, gitOpts);
    const { run: current, snapshot } = loadActive(paths, flags.token, { bundleRoot, fs: fsImpl });
    const { config } = readConfig(paths, { bundleRoot, fs: fsImpl });
    if (!isFull(config)) {
      const text = 'plan amend --propose, --reviewed and --discard work only with autonomy "full"';
      fail("E_HUMAN_REQUIRED", { hint: `${text}; use plan amend --reason <text> instead` }, text);
    }
    const c = { paths, bundleRoot, fs: fsImpl, gitOpts, now, sleep, config, specDir: path.join(paths.repoRoot, specDirOf(current)) };
    return { exitCode: 0, result: envelope(await command(c, current, snapshot, flags)) };
  } catch (err) {
    if (err instanceof SwarmError) {
      return { exitCode: exitFor(err.code), result: envelope(err) };
    }
    throw err;
  }
}

function refuseForbidden(run, forbidden, hint) {
  fail("E_AMEND_NEEDS_HUMAN", { planId: run.planId, forbidden, ...(hint ? { hint } : {}) }, "This plan amendment requires human TTY confirmation");
}

function refuseStaleCopy(run, snapshot) {
  const halfApplied = run.proposal && storedFits(snapshot, run.proposal.newFp);
  refuseForbidden(
    run,
    [STALE_COPY],
    halfApplied ? "the approved proposal is half applied: give the plan files the new text of reviews/amend.diff.md, then run d3n-swarm plan amend --reviewed --token <token>" : null
  );
}

const storedTexts = (run, snapshot) => planTexts(run.planId, { ...snapshot, contracts: snapshot.contracts ?? {} }, snapshotPlan(snapshot));

/** Compares the plan files with the approved copy: `{ changes, before, after }`. Refuses what only a human may change. */
function compare(c, run, snapshot, plan) {
  if (!storedFits(snapshot, run.planFp)) refuseStaleCopy(run, snapshot);
  const { changes, forbidden } = riskyChanges(run, snapshot, plan.planObj, plan.contracts, { fits: true });
  const contracts = new Set([...(snapshotPlan(snapshot).contracts ?? []), ...(plan.planObj.contracts ?? [])]);
  for (const name of contracts) {
    if (!isRealName(c.specDir, name)) forbidden.push(`contract ${JSON.stringify(name)}: not the real path of its file in the spec folder`);
  }
  const before = storedTexts(run, snapshot);
  const after = planTexts(run.planId, plan, plan.planObj);
  const baseline = readBaseline(c, c.specDir);
  for (const [name, text] of Object.entries(after).slice(2)) { // the first two are plan.json and plan.md
    // A contract that this plan names for the first time may be approved text of another plan.
    const approved = Object.hasOwn(before, name) ? hashText(before[name]) : baseline?.files[name];
    if (approved === hashText(text)) continue;
    const users = contractUsers(c, c.specDir, run, name, baseline);
    if (users.length > 0) forbidden.push(`contract ${JSON.stringify(name)}: content changed, but it is also used by ${users.join(", ")}`);
  }
  if (forbidden.length > 0) refuseForbidden(run, forbidden);
  return { changes, before, after };
}

/** Text in a fence that is longer than any in it. */
function fenced(text) {
  if (text === undefined) return "(the approved plan does not name this file)\n";
  if (text === null) return "(no such file)\n";
  const fence = "`".repeat(Math.max(3, ...(text.match(/`+/g) ?? []).map((f) => f.length + 1)));
  return `${fence}\n${text}${text.endsWith("\n") ? "" : "\n"}${fence}\n`;
}

function propose(c, run, snapshot, { reason, model, effort }) {
  const { paths, bundleRoot, fs: fsImpl } = c;
  const plan = readPlan(paths, run, c);
  if (plan.fp === run.planFp) {
    const text = "nothing to propose: the plan files and contracts are as approved";
    fail("E_USAGE", { hint: text }, text);
  }
  const { changes, before, after } = compare(c, run, snapshot, plan);

  const { proposal, proposals = 0, proposalInterrupts = 0 } = run;
  // A resume after the proposal, and no verdict: the session died during the review.
  const wasInterrupted =
    proposal?.newFp === plan.fp &&
    proposalInterrupts < MAX_INTERRUPTED &&
    Date.parse(run.owner.since) > Date.parse(proposal.at) &&
    readReviewVerdict(fsImpl, paths.currentDir, "amend") === null;
  const { maxReviewStarts } = readRetryCaps(paths, { bundleRoot, fs: fsImpl, run });
  if (!wasInterrupted && proposals >= maxReviewStarts) {
    fail("E_ATTEMPTS_EXHAUSTED", { proposals, maxReviewStarts, ...capHint(paths, run, { bundleRoot, fs: fsImpl }) }, `This run reached the limit of proposals (${maxReviewStarts})`);
  }
  const reviewer = pickReviewer({ paths, run, snapshot, model, effort, bundleRoot, fs: fsImpl });
  storedCopy(plan); // refuses a plan that is too large to store, before a reviewer reads it

  const changed = Object.keys(after).filter((name) => !Object.hasOwn(before, name) || lf(before[name]) !== lf(after[name]));
  const reviewsDir = path.join(paths.currentDir, "reviews");
  fsImpl.mkdirSync(reviewsDir, { recursive: true });
  // Before run.json, so a kill never binds an old PASS to the new text.
  writeFileAtomicSync(path.join(reviewsDir, "amend.md"), "");
  writeFileAtomicSync(
    path.join(reviewsDir, "amend.diff.md"),
    [
      `# Proposed amendment of ${run.planId}\n\nReason: ${reason}\n`,
      ...changed.map((name) => `## ${name}\n\n### Old text\n\n${fenced(before[name])}\n### New text\n\n${fenced(after[name])}`)
    ].join("\n")
  );
  writeRun(
    paths,
    {
      ...run,
      proposal: { at: c.now().toISOString(), oldFp: run.planFp, newFp: plan.fp, reason, model, effort: reviewer.effort },
      proposals: wasInterrupted ? proposals : proposals + 1,
      ...(wasInterrupted ? { proposalInterrupts: proposalInterrupts + 1 } : {})
    },
    run.rev,
    { bundleRoot }
  );
  return {
    proposal: true,
    newFp: plan.fp,
    changes: [...changes, ...changed.map((name) => `file ${name}`)],
    dispatch: reviewer.dispatch,
    ...(reviewer.warnings.length > 0 ? { warnings: reviewer.warnings } : {})
  };
}

const REVIEW_HINTS = {
  MISSING: "there is no open proposal with a verdict: run d3n-swarm plan amend --propose, and let the spec-reviewer write reviews/amend.md",
  NOT_PASS: "the reviewer did not approve the proposal: change the plan files and run plan amend --propose again, or run plan amend --discard",
  MISSING_EVIDENCE: "the PASS in reviews/amend.md has no Evidence: bullet; ask the spec-reviewer for it",
  STALE: "the plan files differ from what the reviewer read; restore that text (reviews/amend.diff.md), or run plan amend --propose again"
};

function refuseReview(reason) {
  fail("E_REVIEW_INVALID", { reason, hint: `${reason}: ${REVIEW_HINTS[reason]}` }, `The amendment has no valid review (${reason})`);
}

/** The plan that the reviewer read. */
function readProposedPlan(c, run) {
  let plan = null;
  try {
    plan = readPlan(c.paths, run, { ...c, checkTasks: false });
  } catch (err) {
    if (err?.code !== "E_PLAN_INVALID") throw err;
  }
  if (plan?.fp !== run.proposal.newFp || run.planFp !== run.proposal.oldFp) refuseReview("STALE");
  return plan;
}

/** Writes the baseline, plan.snapshot.json and then run.json; the proposal stays until the last write, so a repeat finishes. */
async function applyReviewed(c, run, snapshot) {
  const { paths, bundleRoot, fs: fsImpl } = c;
  const { proposal, ...rest } = run;
  const review = proposal ? readReviewVerdict(fsImpl, paths.currentDir, "amend") : null;
  if (!review) refuseReview("MISSING");
  if (review.verdict !== "PASS") refuseReview("NOT_PASS");
  if (!review.hasEvidence) refuseReview("MISSING_EVIDENCE");
  const plan = readProposedPlan(c, run);
  // After a kill the stored copy may already be the new one; it was compared before it was written.
  if (!storedFits(snapshot, proposal.newFp)) compare(c, run, snapshot, plan);
  assertTasksKept(run, plan.planObj);

  const nextSnapshot = storedCopy(plan);
  const amended = amendedRun(rest, plan, mergeTasks(run, plan.planObj), c.config, {
    at: c.now().toISOString(),
    reason: proposal.reason,
    human: false,
    reviewed: true
  });
  const nextRun = {
    ...amended,
    verify: null,
    reviews: Object.fromEntries(Object.entries(run.reviews).map(([kind, r]) => [kind, { ...r, planFp: NO_PLAN }])) // the counts stay
  };

  await approveTexts(c, c.specDir, {
    planId: run.planId,
    planFp: run.planFp,
    texts: planTexts(run.planId, plan, plan.planObj),
    entry: { newFp: plan.fp, reason: proposal.reason }
  });
  writeSnapshotAtomic(fsImpl, path.join(paths.currentDir, "plan.snapshot.json"), nextSnapshot);
  writeRun(paths, nextRun, run.rev, { bundleRoot });
  return { planFp: plan.fp, human: false, reviewed: true };
}

/** Writes to `amend.dropped-<n>.md` with the first free `n`; an existing file is never overwritten. */
function saveDropped(c, text) {
  const reviewsDir = path.join(c.paths.currentDir, "reviews");
  c.fs.mkdirSync(reviewsDir, { recursive: true });
  for (let n = 1; ; n++) {
    const file = path.join(reviewsDir, `amend.dropped-${n}.md`);
    try {
      c.fs.writeFileSync(file, text, { flag: "wx", flush: true });
      return toPosix(path.relative(c.paths.repoRoot, file));
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
    }
  }
}

async function discard(c, run, snapshot) {
  const { paths, bundleRoot, fs: fsImpl, specDir } = c;
  if (!storedFits(snapshot, run.planFp)) refuseStaleCopy(run, snapshot);
  const texts = storedTexts(run, snapshot);
  const read = (name) => {
    try {
      return fsImpl.readFileSync(path.join(specDir, name), "utf8");
    } catch (err) {
      if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return null;
      throw err;
    }
  };
  const present = Object.fromEntries(Object.keys(texts).map((name) => [name, read(name)]));
  const discarded = Object.keys(texts).filter((name) => present[name] !== texts[name]);
  // The file itself is replaced, also when it is a link; a linked folder could lead out of the spec.
  const outside = discarded.filter((name) => relativeTo(resolveRealPath(path.dirname(path.join(specDir, name))), resolveRealPath(specDir)) === null);
  if (outside.length > 0) refuseForbidden(run, outside.map((name) => `${name} is outside the spec folder`));

  const saved =
    discarded.length > 0 ? saveDropped(c, `# Dropped text of ${run.planId}\n\n${discarded.map((name) => `## ${name}\n\n${fenced(present[name])}`).join("\n")}`) : null;
  for (const name of discarded) {
    const file = path.join(specDir, name);
    fsImpl.mkdirSync(path.dirname(file), { recursive: true });
    writeFileAtomicSync(file, texts[name]);
  }
  // A kill inside --reviewed may have left the dropped text in the baseline.
  await approveTexts(c, specDir, { planId: run.planId, planFp: run.planFp, texts, entry: null });
  if (run.proposal) {
    const { proposal: _dropped, ...rest } = run;
    writeRun(paths, rest, run.rev, { bundleRoot });
  }
  return { discarded, saved };
}
