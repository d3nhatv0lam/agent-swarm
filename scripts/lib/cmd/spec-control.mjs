/**
 * `d3n-swarm halt` and `d3n-swarm spec approve`: stop a spec that runs with `autonomy: "full"`, and the way back for a human.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isFull, readApproval, readBaseline, specRelOf, updateBaseline, writeHalt } from "../baseline.mjs";
import { changedPaths, git, head, isClean } from "../git.mjs";
import { relativeTo, resolveRealPath } from "../glob.mjs";
import { confirmHuman, createDefaultIo } from "../human.mjs";
import { parkedOutcome } from "../plancheck.mjs";
import { resolveRun } from "../run.mjs";
import { readConfig } from "../schema.mjs";
import { branchExists, gitOrFail, isPlanParkedOnBranch, listWorktrees, removeWorktree, worktreeBranchFor } from "../worktree.mjs";
import { SwarmError, envelope, exitFor, fail, parseFlags } from "./common.mjs";

const DEFAULT_BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));

/** File names and halt reasons come from agents: no control characters in what a human approves. */
const printable = (text) => String(text).replace(/[\p{Cc}\p{Cf}]+/gu, " ");

/** Parses the arguments, runs `fn` and turns a SwarmError into a result. */
async function command(args, flagSpec, ctx, fn) {
  const { cwd = process.cwd(), now = () => new Date(), sleep, bundleRoot = DEFAULT_BUNDLE_ROOT, fs: fsOverride, spawn } = ctx;
  const gitOpts = spawn ? { spawn } : {};
  try {
    const { flags, positionals } = parseFlags(args, { ...flagSpec, bool: ["--json"], maxPositionals: 1 });
    if (!positionals[0]) fail("E_USAGE", { missing: "specDir" }, "Missing required <specDir> argument");
    const specDir = resolveRealPath(path.resolve(cwd, positionals[0]));
    const baseCtx = { paths: resolveRun(cwd, gitOpts), bundleRoot, fs: fsOverride ? { ...fs, ...fsOverride } : fs, gitOpts, now, sleep };
    return { exitCode: 0, result: envelope(await fn(baseCtx, specDir, flags)) };
  } catch (err) {
    if (err instanceof SwarmError) return { exitCode: exitFor(err.code), result: envelope(err) };
    throw err;
  }
}

/** A plan folder or a typing error would halt or approve nothing. */
function requireSpec(ctx, specDir) {
  const rel = specRelOf(ctx, specDir);
  if (!["spec.json", "plans"].some((name) => ctx.fs.existsSync(path.join(specDir, name)))) {
    fail("E_USAGE", { specDir: rel }, `Not a spec folder: ${rel}`);
  }
  return rel;
}

export function halt(args = [], ctx = {}) {
  return command(args, { value: ["--reason"] }, ctx, async (baseCtx, specDir, flags) => {
    if (!flags.reason?.trim()) fail("E_USAGE", { missing: "--reason" }, "Missing required --reason <text> flag");
    const { config } = readConfig(baseCtx.paths, { bundleRoot: baseCtx.bundleRoot, fs: baseCtx.fs });
    if (!isFull(config)) {
      fail("E_HUMAN_REQUIRED", { hint: 'halt works only with autonomy "full"; stop and tell the user instead' }, 'halt works only with autonomy "full"');
    }
    const rel = requireSpec(baseCtx, specDir);
    const { reason } = await writeHalt(baseCtx, specDir, flags.reason);
    return { specDir: rel, halted: true, reason };
  });
}

/** What `--retry` works on. Refuses a plan that is not parked. */
function parkedPlan(ctx, specDir, planId) {
  let entry;
  try {
    const { parked = {}, merging } = readBaseline(ctx, specDir) ?? {};
    if (merging) {
      const text = `The merge of the group "${merging.group}" is not finished; first run d3n-swarm spec worktree verify-merge ${specRelOf(ctx, specDir)} --group ${merging.group} --apply`;
      fail("E_BAD_BASE", { hint: `${text} (after spec approve without --retry, if the spec is halted)` }, text);
    }
    if (Object.hasOwn(parked, planId)) entry = parked[planId];
  } catch (err) {
    if (err?.code !== "E_STATE_CORRUPT") throw err; // the approval makes a new baseline
  }
  if (!entry && (!/^[a-z0-9][a-z0-9.-]*$/.test(planId) || !parkedOutcome(specDir, planId, ctx.fs))) {
    fail("E_USAGE", { planId }, `Plan "${planId}" is not parked`);
  }
  if (ctx.fs.existsSync(ctx.paths.currentDir)) {
    fail("E_RUN_EXISTS", { hint: "--retry makes a commit, which would break the run in this checkout: close, park or abort it first" }, "A run exists in this checkout");
  }
  return entry?.branch ?? null;
}

/**
 * With "full", the branch and worktree that `spec worktree open` made for this member of a group: `{ branch, tip, dir }`,
 * null when there are none. Refuses, and names what is there, when they hold more than the parked handover (C-08).
 */
function memberWorktree(ctx, specDir, planId) {
  const { repoRoot } = ctx.paths;
  if (!isFull(readConfig(ctx.paths, { bundleRoot: ctx.bundleRoot, fs: ctx.fs }).config)) return null;
  let spec;
  try {
    spec = JSON.parse(ctx.fs.readFileSync(path.join(specDir, "spec.json"), "utf8"));
  } catch {
    return null; // no spec.json, so no groups; readApproval refuses an invalid one
  }
  const branch = worktreeBranchFor(spec?.id, planId);
  if (!Array.isArray(spec?.plans) || spec.plans.find((p) => p?.id === planId)?.group === undefined || !branchExists(repoRoot, branch, ctx.gitOpts)) return null;

  const refuse = (what, code = "E_BAD_BASE") => {
    const text = `Plan "${planId}" cannot be retried, because more than its parked handover would be lost: ${what}. Save or remove that first`;
    fail(code, { planId, branch, hint: text }, text);
  };
  const [primary, ...linked] = listWorktrees(repoRoot, ctx.gitOpts);
  if (relativeTo(resolveRealPath(repoRoot), resolveRealPath(primary.path)) !== "") {
    const text = `Retry a member of a group in the primary checkout: ${primary.path}`;
    fail("E_USAGE", { hint: text }, text);
  }
  const dir = linked.find((w) => w.branch === branch)?.path ?? null;
  if (dir && ctx.fs.existsSync(dir)) {
    const { currentDir, swarmDir } = resolveRun(dir, ctx.gitOpts);
    if (ctx.fs.existsSync(currentDir)) refuse(`a run in ${dir}`, "E_RUN_EXISTS");
    if (!isClean(dir, { excludeDirs: [swarmDir], ...ctx.gitOpts })) {
      refuse(`changed files in ${dir}: ${changedPaths(dir, "HEAD", ctx.gitOpts).filter((p) => !p.startsWith(`${path.basename(swarmDir)}/`)).join(", ") || "staged ones"}`);
    }
  }

  const ref = `refs/heads/${branch}`;
  const lines = (args) => gitOrFail(repoRoot, args, ctx.gitOpts).split(/[\n\0]/).filter(Boolean);
  const commits = lines(["rev-list", ref, "--not", "HEAD"]);
  if (commits.length > 1) refuse(`${commits.length} commits on ${branch}: ${commits.map((c) => c.slice(0, 12)).join(", ")}`);
  if (commits.length === 1) {
    const handover = `${specRelOf(ctx, specDir)}/plans/${planId}/handover.md`;
    const others = lines(["diff-tree", "--no-commit-id", "--name-only", "--no-renames", "-r", "-z", commits[0]]).filter((p) => p !== handover);
    if (others.length > 0) refuse(`the commit ${commits[0].slice(0, 12)} on ${branch} changes ${others.join(", ")}`);
    if (!isPlanParkedOnBranch(repoRoot, branch, handover, ctx.gitOpts)) refuse(`the commit ${commits[0].slice(0, 12)} on ${branch} is not the one with the parked handover`);
  }
  return { branch, tip: lines(["rev-parse", "--verify", ref])[0], dir };
}

/**
 * Removes the parked handover and takes the plan out of `parked`. Text that HEAD lacks is committed first. Each commit
 * holds only the handover, whatever else is staged.
 */
async function retryPlan(ctx, specDir, planId, member) {
  const { repoRoot } = ctx.paths;
  // First, because the plan can be retried again only while the baseline has it as parked.
  if (member?.dir) removeWorktree(repoRoot, member.dir, { gitOpts: ctx.gitOpts, fsImpl: ctx.fs });
  if (member) gitOrFail(repoRoot, ["update-ref", "-d", `refs/heads/${member.branch}`, member.tip], ctx.gitOpts); // not when it has moved
  const handover = `${specRelOf(ctx, specDir)}/plans/${planId}/handover.md`;
  const file = path.join(repoRoot, handover);
  const run = (args, okStatus = [0]) => {
    const res = git(repoRoot, ["--literal-pathspecs", ...args, "--", handover], ctx.gitOpts);
    if (res.error || !okStatus.includes(res.status)) {
      const text = `git ${args[0]} failed: ${String(res.stderr || res.error?.message || "").trim()}`;
      fail("E_INTERNAL", { hint: `${text}; repair it and run the same command again` }, text);
    }
    return res;
  };
  const commits = [];
  const commit = (message) => {
    run(["commit", "-q", "-m", message]);
    commits.push(head(repoRoot, ctx.gitOpts));
  };

  let text = null;
  if (parkedOutcome(specDir, planId, ctx.fs)) {
    run(["add", "-f"]); // -f: an ignored handover must not be lost either
    if (run(["diff", "--cached", "--quiet", "HEAD"], [0, 1]).status === 1) commit(`chore: handover of the parked plan ${planId}`);
    text = ctx.fs.readFileSync(file);
    ctx.fs.rmSync(file);
  }
  try {
    if (!ctx.fs.existsSync(file) && run(["ls-tree", "--name-only", "HEAD"]).stdout) commit(`chore: retry ${planId}`);
  } catch (err) {
    if (text !== null) ctx.fs.writeFileSync(file, text);
    throw err;
  }
  await updateBaseline(ctx, specDir, (baseline) => {
    delete baseline.parked[planId];
    for (const sha of commits) baseline.ledger.push({ commit: sha, kind: "approve", planId });
  });
}

export function approve(args = [], ctx = {}) {
  const { io = createDefaultIo() } = ctx;
  return command(args, { value: ["--retry"] }, ctx, async (baseCtx, specDir, { retry = null }) => {
    const rel = requireSpec(baseCtx, specDir);
    const expect = path.basename(specDir);
    const refuse = () => fail("E_HUMAN_REQUIRED", { action: "spec approve" }, `spec approve requires an interactive TTY and typing "${expect}"`);
    if (io.isTTY !== true) refuse();
    const branch = retry === null ? null : parkedPlan(baseCtx, specDir, retry);
    const member = retry === null ? null : memberWorktree(baseCtx, specDir, retry);

    const { problem, startCommit, halt: stored, changes, accept } = readApproval(baseCtx, specDir);
    const lines = [
      ...(problem ? [`The baseline is ${problem}. A new one will start at commit ${startCommit}.`] : []),
      ...(stored ? [`Halted since ${stored.at ?? "an unknown time"}: ${stored.reason}`] : []),
      `Differences: ${changes.length}`,
      ...changes.map((c) => `  ${c}`),
      ...(retry === null ? [] : [`The parked plan ${retry} can start again; its handover is removed${member ? `, with the branch ${member.branch} and its worktree` : ", but its text stays in git"}${branch ? `; its earlier work stays in ${branch}` : ""}.`])
    ];
    io.write(`${lines.map(printable).join("\n")}\n`);
    if (!(await confirmHuman({ expect, io, prompt: `Type ${expect} to approve this: ` }))) refuse();
    const current = member && memberWorktree(baseCtx, specDir, retry); // the question may have been open for long
    await accept();
    if (retry !== null) await retryPlan(baseCtx, specDir, retry, current);
    return { specDir: rel, accepted: changes, retried: retry };
  });
}
