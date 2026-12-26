/**
 * `d3n-swarm settle`: with `autonomy: "full"`, commits a closed or parked plan when the files are provably the reviewed
 * ones (docs/specs/2026-12-25-autonomy-full/contracts.md, C-07). A repeated call finishes what a killed one began.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertNotHalted, baselineChanges, isFull, readBaseline, specRelOf, updateBaseline, writeHalt } from "../baseline.mjs";
import { checkGreen } from "../evidence.mjs";
import { branch, changedPaths, contentFp, git, head, isClean } from "../git.mjs";
import { resolveRealPath } from "../glob.mjs";
import { LESSONS_FILE as LESSONS } from "../group-lessons.mjs";
import { specDirOf } from "../perm.mjs";
import { parkedOutcome } from "../plancheck.mjs";
import { readRun, resolveRun } from "../run.mjs";
import { readConfig } from "../schema.mjs";
import { hadRun, resolvePrimaryWorktree, undoGroupMerge } from "../worktree.mjs";
import { SwarmError, envelope, exitFor, fail, parseFlags, readJsonCapped } from "./common.mjs";
import { assertPlanUnchanged } from "./guards.mjs";

const DEFAULT_BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const GITLINK = "160000";
const MAX_NAMED = 10;
const NOTHING = { committed: null, planId: null, kind: null, active: null, merging: null };

export const named = (list) => list.slice(0, MAX_NAMED).join(", ") + (list.length > MAX_NAMED ? ` and ${list.length - MAX_NAMED} more` : "");

/** Why the unfinished group merge cannot be undone. */
export const foreignText = (baseline, foreign) => `the merge of the group ${baseline.merging.group} was cut off, and files changed that are not from it: ${named(foreign)}`;

export async function run(args = [], ctx = {}) {
  const { cwd = process.cwd(), now = () => new Date(), bundleRoot = DEFAULT_BUNDLE_ROOT, env = process.env, fs: fsOverride, sleep, spawn } = ctx;
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  const gitOpts = spawn ? { spawn } : {};

  try {
    const { flags, positionals } = parseFlags(args, { value: ["--message"], bool: ["--json"], maxPositionals: 1 });
    if (!positionals[0]) fail("E_USAGE", { missing: "specDir" }, "Missing required <specDir> argument");
    if (flags.message !== undefined && !flags.message.trim()) fail("E_USAGE", { flag: "--message" }, "Missing value for --message");
    const specDir = resolveRealPath(path.resolve(cwd, positionals[0]));
    if (!["spec.json", "plans"].some((name) => fsImpl.existsSync(path.join(specDir, name)))) {
      fail("E_USAGE", { specDir: positionals[0] }, `Not a spec folder: ${positionals[0]}`);
    }
    const paths = resolveRun(specDir, gitOpts); // the checkout that holds the spec, not the current folder
    if (!isFull(readConfig(paths, { bundleRoot, fs: fsImpl }).config)) {
      const text = 'settle works only with autonomy "full"';
      fail("E_HUMAN_REQUIRED", { hint: `${text}; stop and tell the user instead` }, text);
    }
    const c = { paths, bundleRoot, env, fs: fsImpl, gitOpts, now, sleep, specDir };
    c.specRel = specRelOf(c, specDir);
    return { exitCode: 0, result: envelope({ ...NOTHING, ...(await settle(c, flags.message)) }) };
  } catch (err) {
    if (err instanceof SwarmError) return { exitCode: exitFor(err.code), result: envelope(err) };
    throw err;
  }
}

/** Returns the fields of the result that are not null. */
async function settle(c, message) {
  const { paths, specDir } = c;
  const { repoRoot } = paths;
  const active = activeRun(c);
  if (active) return { active };

  const baseline = readBaseline(c, specDir);
  const own = branch(repoRoot, c.gitOpts);
  if (baseline?.opening.some((id) => own?.startsWith("swarm/") && own.endsWith(`/${id}`) && !hadRun(repoRoot, id, c.fs))) return {}; // half made

  if (c.env.SWARM_UNATTENDED === "1") {
    // The watcher has ended every older process, so nobody holds the lock any more.
    const lock = gitOut(c, ["rev-parse", "--git-path", "index.lock"]).trim();
    c.fs.rmSync(path.resolve(repoRoot, lock), { force: true });
  }
  if (baseline?.merging && resolveRealPath(resolvePrimaryWorktree(repoRoot, c.gitOpts)) === resolveRealPath(repoRoot)) {
    // Files of an unfinished group merge have no proof; `verify-merge` does the rest.
    assertNotHalted(c, specDir);
    const foreign = undoGroupMerge(c, baseline);
    if (foreign.length > 0) await halt(c, foreignText(baseline, foreign));
    return { merging: baseline.merging.group };
  }
  if (isClean(repoRoot, { excludeDirs: [paths.swarmDir], ...c.gitOpts })) return baseline ? repairLedger(c, baseline) : {};

  assertNotHalted(c, specDir);
  if (!baseline) await halt(c, "there is no baseline, so nobody approved this spec");
  return commitPlan(c, baseline, message);
}

function activeRun(c) {
  try {
    return readRun(c.paths, { bundleRoot: c.bundleRoot }).run.runId;
  } catch (err) {
    if (err?.code === "E_NO_RUN") return null;
    throw err;
  }
}

function gitOut(c, args, opts) {
  const res = git(c.paths.repoRoot, args, { ...c.gitOpts, ...opts });
  if (res.error || res.status !== 0) {
    throw new Error(`git ${args[0]} failed: ${String(res.error?.message || res.stderr || res.stdout || `exit code ${res.status}`).trim().slice(-2000)}`);
  }
  return String(res.stdout);
}

async function halt(c, reason) {
  const stored = await writeHalt(c, c.specDir, `settle: ${reason}`);
  fail("E_SPEC_HALTED", stored, `settle stopped: ${reason}`);
}

/** The archived runs of this spec that closed or parked a plan and started from the commit `base`. */
function archivedRuns(c, base) {
  const { archiveDir } = c.paths;
  const list = (dir) => {
    try {
      return c.fs.readdirSync(dir).map((name) => path.join(dir, name));
    } catch {
      return []; // missing, or not a folder
    }
  };
  return list(archiveDir)
    .flatMap(list)
    .map((dir) => ({ ...readJsonCapped(c.fs, path.join(dir, "run.json")), dir }))
    .filter((r) => r.base === base && ["closed", "parked"].includes(r.outcome) && specDirOf(r) === c.specRel && r.planDir === planRel(c, r.planId));
}

const inSwarm = (c, rel) => rel.startsWith(`${path.basename(c.paths.swarmDir)}/`);
const planRel = (c, planId) => `${c.specRel}/plans/${planId}`;
const handoverRel = (c, planId) => `${planRel(c, planId)}/handover.md`;

function linesOf(c, file) {
  try {
    return c.fs.lstatSync(file).isFile() ? c.fs.readFileSync(file, "utf8").split(/\r?\n/) : [];
  } catch (err) {
    if (err?.code === "ENOENT") return [];
    throw err;
  }
}

/** Whether `file` begins as the handover that `close` writes for this run. */
function isFinal(c, run, file) {
  const lines = linesOf(c, file);
  return ["Outcome: closed", `Run: ${run.runId}`, `Base: ${run.base}`, ""].every((line, i) => lines[i] === line);
}

/** The temporary handovers of `close` in the folder of this plan, the newest first. */
function drafts(c, run) {
  const dir = path.join(c.paths.repoRoot, run.planDir);
  return c.fs
    .readdirSync(dir)
    .filter((name) => name.startsWith(".handover.md.tmp-"))
    .map((name) => path.join(dir, name))
    .sort((a, b) => c.fs.lstatSync(b).mtimeMs - c.fs.lstatSync(a).mtimeMs);
}

/** Why the changed files `changed` are not the ones of this run; null when they are. */
function problemOf(c, baseline, run, changed) {
  const { paths, specDir } = c;
  const { planId } = run;
  const handover = handoverRel(c, planId);
  // Only a plan that was parked without a run has no runId, and so no branch to compare.
  const here = branch(paths.repoRoot, c.gitOpts);
  if (run.runId && here !== run.branch) return `the run of ${planId} worked on the branch ${run.branch}, but HEAD is ${here ? `on ${here}` : "detached"}`;
  if (run.outcome === "parked") {
    if (!Object.hasOwn(baseline.parked, planId)) return `${planId} is not parked in the baseline`;
    const mine = parkedOutcome(specDir, planId, c.fs) && (!run.runId || linesOf(c, path.join(paths.repoRoot, handover)).includes(`Run: ${run.runId}`));
    if (!mine || !changed.includes(handover)) return `the handover of the parked plan ${planId} is missing or not new`;
    const others = changed.filter((p) => p !== handover && p !== LESSONS);
    return others.length > 0 ? `files changed after ${planId} was parked: ${named(others)}` : null;
  }

  try {
    assertPlanUnchanged(paths, run, readJsonCapped(c.fs, path.join(run.dir, "plan.snapshot.json")), { fs: c.fs });
  } catch (err) {
    if (!(err instanceof SwarmError)) throw err;
    return `the plan ${planId} or one of its contracts changed after it was closed`;
  }
  const fp = contentFp(paths.repoRoot, { excludeDirs: [paths.swarmDir, c.specRel, LESSONS], ...c.gitOpts, fs: c.fs });
  if (checkGreen(run, fp)) return `the files are not the ones that were reviewed for ${planId}; changed since ${run.base.slice(0, 12)}: ${named(changed)}`;
  if (![path.join(paths.repoRoot, handover), ...drafts(c, run)].some((file) => isFinal(c, run, file))) return `the handover of the closed plan ${planId} is missing`;
  return null;
}

/** Changed files of the spec folder that no plan fingerprint covers: approved texts, and handovers of other plans. */
function specChanges(c, baseline, run, changed) {
  const differs = new Set(baselineChanges(c, baseline));
  return changed
    .filter((p) => p.startsWith(`${c.specRel}/`) && p !== handoverRel(c, run.planId))
    .map((p) => `file ${p.slice(c.specRel.length + 1)}`)
    .filter((line) => differs.has(line) || /^file plans\/[^/]+\/handover\.md$/.test(line));
}

/** The changes of a raw git diff with -z: a map from path to the two modes. */
function rawDiff(c, args) {
  const parts = gitOut(c, [...args, "-z", "--no-renames"]).split("\0");
  const changed = new Map();
  for (let i = 0; i + 1 < parts.length; i += 2) changed.set(parts[i + 1], [parts[i].slice(1, 7), parts[i].slice(8, 14)]);
  return changed;
}

/** The content fingerprint leaves out nested repositories and submodules. */
const gitlinksIn = (diff) => [...diff].filter(([, modes]) => modes.includes(GITLINK)).map(([p]) => p);

const record = (c, run, commit) =>
  updateBaseline(c, c.specDir, (baseline) => {
    if (!baseline.ledger.some((e) => e.commit === commit)) baseline.ledger.push({ commit, kind: "settle", planId: run.planId });
    if (run.outcome === "closed" && !baseline.settled.includes(run.planId)) baseline.settled.push(run.planId);
  });

/** A clean tree: adds the entry of a commit whose `settle` was killed before it wrote the ledger. */
async function repairLedger(c, baseline) {
  const [commit, parent, ...more] = gitOut(c, ["rev-list", "--parents", "-n", "1", "HEAD"]).trim().split(" ");
  if (!parent || more.length > 0 || baseline.ledger.some((e) => e.commit === commit)) return {};
  const runs = archivedRuns(c, parent);
  if (runs.length === 0) return {};
  const diff = rawDiff(c, ["diff-tree", "-r", parent, commit]);
  const changed = [...diff.keys()];
  // `settle` never commits these, so the commit is not its own.
  if (gitlinksIn(diff).length > 0 || changed.some((p) => inSwarm(c, p))) return {};
  const run = runs.find((r) => problemOf(c, baseline, r, changed) === null && specChanges(c, baseline, r, changed).length === 0);
  if (!run) return {};
  await record(c, run, commit);
  return { planId: run.planId, kind: run.outcome };
}

async function commitPlan(c, baseline, message) {
  const { repoRoot } = c.paths;
  const base = head(repoRoot, c.gitOpts);
  const changed = changedPaths(repoRoot, base, c.gitOpts).filter((p) => !inSwarm(c, p));
  const runs = [
    ...archivedRuns(c, base),
    // Parked without a run, so there is no archive.
    ...Object.keys(baseline.parked)
      .filter((id) => baseline.parked[id].branch === null && changed.includes(handoverRel(c, id)))
      .map((planId) => ({ planId, outcome: "parked" }))
  ];
  const problems = runs.map((r) => problemOf(c, baseline, r, changed));
  const run = runs[problems.indexOf(null)];
  if (!run) await halt(c, problems.join("; ") || `no closed or parked run of this spec started from HEAD ${base.slice(0, 12)}, but files changed: ${named(changed)}`);
  await requireApprovedSpec(c, baseline, run, changed);

  if (run.outcome === "closed") finishHandover(c, run);
  try {
    gitOut(c, ["add", "-A"]);
    gitOut(c, ["reset", "-q", base, "--", path.basename(c.paths.swarmDir)]); // git add refuses to exclude an ignored folder
    // Again, now for exactly what will be committed: a file may have changed before it was staged.
    const staged = rawDiff(c, ["diff-index", "--cached", base]);
    const links = gitlinksIn(staged);
    if (links.length > 0) throw new Error(`no proof covers a nested git repository or submodule: ${named(links)}`);
    const problem = problemOf(c, baseline, run, [...staged.keys()]);
    if (problem) throw new Error(problem);
    await requireApprovedSpec(c, baseline, run, [...staged.keys()]);
    gitOut(c, ["commit", "-q", "-m", message ?? defaultMessage(c, run)], { hooks: true });
  } catch (err) {
    if (err instanceof SwarmError) throw err;
    await halt(c, `${run.planId} was not committed: ${err.message}`);
  }
  const commit = head(repoRoot, c.gitOpts);
  await record(c, run, commit);
  return { committed: commit, planId: run.planId, kind: run.outcome };
}

async function requireApprovedSpec(c, baseline, run, changed) {
  const changes = specChanges(c, baseline, run, changed);
  if (changes.length === 0) return;
  const text = `The spec differs from its baseline: ${changes.join(", ")}`;
  await writeHalt(c, c.specDir, text);
  fail("E_BASELINE_CHANGED", { changes }, text);
}

/** Does the last rename of a `close` that was killed, and removes the temporary files of earlier tries. */
function finishHandover(c, run) {
  const file = path.join(c.paths.repoRoot, handoverRel(c, run.planId));
  let left = drafts(c, run);
  if (!isFinal(c, run, file)) {
    const newest = left.find((draft) => isFinal(c, run, draft)); // problemOf saw it
    c.fs.renameSync(newest, file);
    left = left.filter((draft) => draft !== newest);
  }
  for (const draft of left) c.fs.rmSync(draft);
}

function defaultMessage(c, { planId, outcome }) {
  if (outcome === "parked") return `chore: park ${planId}`;
  const { title } = readJsonCapped(c.fs, path.join(c.specDir, "plans", planId, "plan.json"));
  return `feat: ${title.replace(/\s+/g, " ").trim()} (${planId})`;
}
