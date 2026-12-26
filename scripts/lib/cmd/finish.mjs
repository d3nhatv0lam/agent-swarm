/**
 * `d3n-swarm finish`: with `autonomy: "full"`, the end of a spec: final test, push and draft PR
 * (docs/specs/2026-12-25-autonomy-full/contracts.md, C-10). The merge and the release are in ../finish-merge.mjs.
 */
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { assertBaseline, assertNotHalted, baselineChanges, isFull, readBaseline, specRelOf } from "../baseline.mjs";
import { decideLevel, prText, questionText } from "../finish-plan.mjs";
import { branch, git, head, isClean } from "../git.mjs";
import { backToDraft, blocked, createDraftPr, defaultBranchOf, editPr, gitEnv, listOpenPrs, newLog, outputOf, say, viewPr } from "../github.mjs";
import { matchesAny, resolveRealPath } from "../glob.mjs";
import { confirmHuman, createDefaultIo } from "../human.mjs";
import { withRunLockAsync } from "../lock.mjs";
import { specDirOf } from "../perm.mjs";
import { blockedByParked, isClosed, parkedOutcome } from "../plancheck.mjs";
import { runArgv } from "../proc.mjs";
import { readRun, resolveRun, runDirOf, writeFileAtomicSync } from "../run.mjs";
import { loadSchemas, readConfig, validate } from "../schema.mjs";
import { assertMergeVerified, gitOrFail, isProtectedBranch, listWorktrees, resolvePrimaryWorktree } from "../worktree.mjs";
import { SwarmError, envelope, exitFor, fail, parseFlags, readJsonCapped } from "./common.mjs";

const DEFAULT_BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const GUARDED = [".github/workflows/**", ".github/actions/**"];

const COMMIT = { type: ["string", "null"], pattern: "^[0-9a-f]{40}$" };
const record = (properties) => ({ type: "object", additionalProperties: false, required: Object.keys(properties), properties });
const RECORD_SCHEMA = record({
  pushed: COMMIT,
  pr: { type: ["string", "null"], pattern: "^https?://[^\\s]+$" },
  madeReady: { type: "boolean" },
  merged: COMMIT,
  release: { anyOf: [{ type: "null" }, record({ startedAt: { type: "string" }, done: { type: "integer", minimum: 0 }, failed: { type: ["string", "null"] } })] }
});
const NO_PR = { pushed: null, pr: null, madeReady: false, merged: null };

export async function run(args = [], ctx = {}) {
  const { cwd = process.cwd(), env = process.env, now = () => new Date(), sleep = delay, bundleRoot = DEFAULT_BUNDLE_ROOT, fs: fsOverride, spawn, watcher, deadline } = ctx;
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  const gitOpts = spawn ? { spawn } : {};

  try {
    const { flags, positionals } = parseFlags(args, { bool: ["--json"], maxPositionals: 1 });
    // With --json, stdout holds only the JSON.
    const io = ctx.io ?? { ...createDefaultIo(), ...(flags.json ? { write: (text) => process.stderr.write(text) } : {}) };
    const { specDir, planId } = targetOf(fsImpl, cwd, positionals[0]);
    const paths = resolveRun(specDir, gitOpts); // the checkout that holds the spec, not the current folder
    const { config } = readConfig(paths, { bundleRoot, fs: fsImpl });
    if (!isFull(config)) {
      const text = 'finish works only with autonomy "full"';
      fail("E_HUMAN_REQUIRED", { hint: `${text}; stop and tell the user instead` }, text);
    }
    const autoDir = path.join(resolvePrimaryWorktree(paths.repoRoot, gitOpts), ".swarm", "auto", path.basename(specDir));
    const c = { paths, bundleRoot, env, fs: fsImpl, gitOpts, spawn, now, sleep, io, watcher: watcher === true, deadline, config, specDir, autoDir };
    c.specRel = specRelOf(c, specDir);
    assertNotHalted(c, specDir);
    if (!readBaseline(c, specDir)) {
      const text = `there is no baseline, so nobody approved this spec; a human must run d3n-swarm spec approve ${c.specRel} from an interactive TTY`;
      fail("E_BASELINE_CHANGED", { changes: [], hint: `stop: ${text}` }, text);
    }
    const lockFile = path.join(autoDir, "finish.lock");
    return { exitCode: 0, result: envelope(await withRunLockAsync({ lockFile }, () => finish(c, planId))) };
  } catch (err) {
    if (err instanceof SwarmError) return { exitCode: exitFor(err.code), result: envelope(err) };
    throw err;
  }
}

function targetOf(fsImpl, cwd, arg) {
  if (!arg) fail("E_USAGE", { missing: "specDir" }, "Missing required <specDir|planDir> argument");
  const dir = resolveRealPath(path.resolve(cwd, arg));
  const has = (name) => fsImpl.existsSync(path.join(dir, name));
  if (has("spec.json") || has("plans")) return { specDir: dir, planId: null };
  if (has("plan.json") && path.basename(path.dirname(dir)) === "plans") return { specDir: path.resolve(dir, "../.."), planId: path.basename(dir) };
  return fail("E_USAGE", { specDir: arg }, `Not a spec or plan folder: ${arg}`);
}

async function finish(c, planId) {
  const { config, specDir } = c;
  assertNoRun(c);
  const at = { branch: branch(c.paths.repoRoot, c.gitOpts), commit: head(c.paths.repoRoot, c.gitOpts) };
  if (!at.branch) fail("E_BAD_BASE", { reason: "detached HEAD" }, "HEAD is detached");
  const refuseBranch = () => fail("E_BAD_BASE", { reason: "protected branch", branch: at.branch }, `HEAD is on the protected branch ${at.branch}`);
  if (isProtectedBranch(at.branch, config)) refuseBranch();
  assertClean(c);
  const baseline = readBaseline(c, specDir);
  if (baseline.merging) fail("E_MERGE_UNVERIFIED", { group: baseline.merging.group }, `The merge of the group ${baseline.merging.group} is not finished`);
  assertMergeVerified(c.paths.repoRoot, "HEAD", c.gitOpts);
  await assertBaseline(c, baseline);

  const { title, plans } = readPlans(c, baseline);
  assertDone(plans, planId);

  openRecord(c);
  const onGitHub = defaultBranchOf(c);
  if (at.branch === onGitHub) refuseBranch();
  const defaultBranch = config.defaultBranch ?? onGitHub;
  let pr = findPr(c, at);
  const base = pr?.base ?? defaultBranch;

  const { level: wanted = "draft-pr", mergeMethod = "squash", checks = [], release = [] } = config.finish ?? {};
  const prStart = wanted === "draft-pr" ? null : startOfPr(c, at, base, pr?.merged);
  const starts = [baseline.startCommit, prStart].filter(Boolean);
  const changes = baselineChanges(c, baseline);
  const found = {
    guardedFiles: [...new Set(starts.flatMap((start) => guardedChanges(c, start)))],
    unknownCommits: changes.filter((l) => l.startsWith("commit ")).map((l) => l.slice("commit ".length)),
    configChanged: changes.includes("config")
  };
  const facts = { wanted, publishMode: config.publish?.mode, allClosed: plans.every((p) => p.outcome === "closed"), ...found, fastForwarded: prStart === at.commit, checks, release, singlePlan: planId !== null };
  if (facts.fastForwarded && (!pr?.merged || (wanted === "release" && !c.record.release))) {
    say(c, `${base} on GitHub already holds ${at.commit}, because someone moved it there by hand, so git cannot tell which guarded files this work changed. finish neither merges nor releases it, also not when it runs again: look at the changes${wanted === "release" ? ", then release by hand" : ""}.`);
  }
  // A yes counts for one base. The one of the watcher is the default branch.
  let decision = decideLevel({ ...facts, confirmed: c.watcher ? base === defaultBranch : c.io.isTTY === true });
  // After a merge, only a release that never began still needs a yes.
  const needsYes = pr?.merged ? decision.level === "release" && !c.record.release : decision.level !== "draft-pr";
  if (needsYes && !c.watcher) {
    const expect = path.basename(specDir);
    c.io.write(`${questionText({ ...decision, ...at, base, url: pr?.url, merged: pr?.merged, mergeMethod, checks, release })}\n`);
    if (!(await confirmHuman({ expect, io: c.io, prompt: `Type ${expect} to allow this: ` }))) decision = decideLevel({ ...facts, confirmed: false });
    assertUnmoved(c, at); // the question may have been open for long
    assertClean(c);
  }

  // A pushed commit has passed its final test.
  const test = pr?.merged && c.record.pushed === at.commit ? { exit: 0, timedOut: false } : await finalTest(c, plans);
  assertUnmoved(c, at);
  assertNotHalted(c, specDir);
  if (!pr?.merged) pr = findPr(c, at); // a human may have changed it during the test
  if ((pr?.base ?? defaultBranch) !== base) decision = decideLevel({ ...facts, confirmed: false });
  if (!pr?.merged) {
    // A PR that an earlier call made ready may stay so only for the same commit, and only when this call may merge it.
    if (pr && !pr.isDraft && (decision.level === "draft-pr" || pr.commit !== at.commit)) backToDraft(c, pr.url);
    if (c.record.madeReady && pr.commit !== at.commit) blocked("gh-failed", `${pr.url} is still ready for review, so the newer commit ${at.commit} was not pushed; run the command again`);
    pr = pushDraft(c, at, pr, defaultBranch, prText({ title, plans, amendments: baseline.amendments, ...found, commit: at.commit }));
  }

  const result = { level: "draft-pr", wanted, lowered: decision.lowered, pr: pr.url, merged: null, released: false, test };
  if (decision.level === "draft-pr" && !pr.merged) return result;
  /*
   * mergeAndRelease(c, state) -> { level, lowered, merged, released }, which replace those of `result`. The lock is held.
   * c: { paths, bundleRoot, env, fs, gitOpts, spawn, now(): Date, sleep(ms), deadline?: ms, specDir, autoDir, config, and
   *      record: the present finish.json, save(patch): checks it and writes it atomically }; github.mjs takes `c` as it is.
   * state:
   *   wanted    the level in the config
   *   level     how far it may go now. "draft-pr" only comes together with `merged`: then it may only report
   *   lowered   the reasons so far; to be returned with those of the merge and the release, but as [] when `wanted` was reached
   *   branch, commit   what was tested and, unless `merged`, pushed
   *   url, base        the PR and the branch it goes into
   *   merged    the merge commit when a human or an earlier call has merged it, else null. It is in finish.json already
   *   mergeMethod, checks, release   of the config, with their defaults
   */
  const { mergeAndRelease } = await import("../finish-merge.mjs");
  return { ...result, ...(await mergeAndRelease(c, { wanted, ...decision, ...at, url: pr.url, base: pr.base, merged: pr.merged ?? null, mergeMethod, checks, release })) };
}

/** Refuses while a plan is open, or when none is closed. With `planId`, only that plan counts. */
function assertDone(plans, planId) {
  const counted = planId ? plans.filter((p) => p.id === planId) : plans;
  if (counted.length === 0) fail("E_USAGE", { planId }, `spec.json has no plan "${planId}"`);
  const open = counted.filter((p) => p.outcome === "open").map((p) => p.id);
  if (open.length > 0) {
    const text = `these plans are neither closed nor parked: ${open.join(", ")}`;
    fail("E_TASKS_OPEN", { open, hint: `${text}; close or park them first` }, text);
  }
  if (!counted.some((p) => p.outcome === "closed")) blocked("nothing-closed", "No plan is closed, so there is nothing for a PR");
}

/** Any run in this checkout, and a run of this spec, or one that cannot be read, in every other one. */
function assertNoRun(c) {
  const refuse = (where) => {
    const text = `a run exists in ${where}; close, park or abort it first`;
    fail("E_RUN_EXISTS", { path: where, hint: text }, text);
  };
  if (c.fs.existsSync(c.paths.currentDir)) refuse(c.paths.repoRoot);
  for (const { path: tree } of listWorktrees(c.paths.repoRoot, c.gitOpts)) {
    if (!c.fs.existsSync(runDirOf(tree))) continue;
    if (specDirOf(readRun(resolveRun(tree, c.gitOpts), { bundleRoot: c.bundleRoot }).run) === c.specRel) refuse(tree);
  }
}

function assertClean(c) {
  if (!isClean(c.paths.repoRoot, { excludeDirs: [c.paths.swarmDir], ...c.gitOpts })) fail("E_BAD_BASE", { reason: "dirty working tree" }, "Working tree has uncommitted changes");
}

function assertUnmoved(c, at) {
  const now = head(c.paths.repoRoot, c.gitOpts);
  if (now === at.commit && branch(c.paths.repoRoot, c.gitOpts) === at.branch) return;
  const text = `HEAD moved from ${at.commit} on ${at.branch} to ${now} while finish worked, so nothing was pushed; check that commit, then run the command again`;
  fail("E_BAD_BASE", { reason: "HEAD moved", hint: text }, text);
}

/** Title and plans of the spec with the outcome of each plan. `baseline` is null for a spec that nobody has approved yet. */
export function readPlans(c, baseline) {
  const { specDir } = c;
  const spec = readJsonCapped(c.fs, path.join(specDir, "spec.json"));
  const known = baseline?.parked ?? {};
  const folders = () => (baseline ? Object.keys(baseline.files).flatMap((f) => /^plans\/([^/]+)\/plan\.json$/.exec(f)?.[1] ?? []) : c.fs.readdirSync(path.join(specDir, "plans"), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name));
  const entries = Array.isArray(spec?.plans) ? spec.plans : folders().map((id) => ({ id }));
  const closed = entries.map((p) => p.id).filter((id) => isClosed(specDir, id, c.fs));
  const parked = entries.map((p) => p.id).filter((id) => !closed.includes(id) && (Object.hasOwn(known, id) || parkedOutcome(specDir, id, c.fs)));
  const blockedIds = blockedByParked(entries, parked);
  const plans = entries.map(({ id, group }) => {
    const plan = readJsonCapped(c.fs, path.join(specDir, "plans", id, "plan.json"));
    const row = { id, group, title: plan?.title ?? id, verify: plan?.verify?.test };
    if (closed.includes(id)) return { ...row, outcome: "closed" };
    if (!parked.includes(id)) return { ...row, outcome: blockedIds.includes(id) ? "blocked" : "open" };
    const { reason = "see its handover", branch: work = null } = Object.hasOwn(known, id) ? known[id] : {};
    const handover = parkedOutcome(specDir, id, c.fs) ? c.fs.readFileSync(path.join(specDir, "plans", id, "handover.md"), "utf8") : "";
    return { ...row, outcome: "parked", reason, branch: work, escalated: /^Escalated: (.+)$/m.exec(handover)?.[1] };
  });
  return { title: spec?.title ?? plans[0]?.title, plans };
}

/**
 * The commit where the PR begins: the merge base of HEAD and its base branch on GitHub, or, when it is `merged`, of what
 * was there before. HEAD itself when the base was moved to it by hand, because then git no longer knows.
 */
function startOfPr(c, { commit }, base, merged) {
  if (merged === commit) return commit;
  const { repoRoot } = c.paths;
  const ref = `refs/swarm-finish/${process.pid}`; // any other fetch replaces FETCH_HEAD
  try {
    const res = git(repoRoot, ["fetch", "--no-tags", "--no-recurse-submodules", "origin", `+${merged ?? `refs/heads/${base}`}:${ref}`], { ...c.gitOpts, env: gitEnv(c) });
    if (res.error || res.status !== 0) blocked("gh-failed", `The base branch ${base} could not be fetched, so nobody knows what the PR would merge: ${outputOf(res)}`);
    return gitOrFail(repoRoot, ["merge-base", commit, merged ? `${ref}^1` : ref], c.gitOpts).trim();
  } finally {
    git(repoRoot, ["update-ref", "-d", ref], c.gitOpts);
  }
}

/** Files changed since `start` that decide what "green" and "release" mean. */
function guardedChanges(c, start) {
  const read = (args, okStatus) => gitOrFail(c.paths.repoRoot, args, c.gitOpts, okStatus);
  /** Text that is not valid JSON is returned as it is, so that any change of it counts. */
  const scriptsAt = (rev, file) => {
    const text = read(["show", `${rev}:${file}`], [0, 128]); // 128: not in that commit
    try {
      return JSON.stringify(Object.entries(JSON.parse(text || "{}").scripts ?? {}).sort());
    } catch {
      return text;
    }
  };
  const globs = [...GUARDED, ...(c.config.finish?.guardedFiles ?? [])];
  return read(["diff-tree", "-r", "--name-only", "--no-renames", "-z", start, "HEAD"])
    .split("\0")
    .filter((f) => f && (matchesAny(f, globs) || (path.posix.basename(f) === "package.json" && scriptsAt(start, f) !== scriptsAt("HEAD", f))));
}

/** Adds `record`, the content of finish.json, and `save(patch)` to `c`. */
function openRecord(c) {
  const file = path.join(c.autoDir, "finish.json");
  const check = (value) => validate(RECORD_SCHEMA, value).errors.map((e) => `${e.path}: ${e.message}`).join("; ");
  c.record = { ...NO_PR, release: null };
  if (c.fs.lstatSync(file, { throwIfNoEntry: false })) {
    c.record = readJsonCapped(c.fs, file);
    const problem = check(c.record);
    if (problem) {
      const text = `${file} is damaged (${problem}), so nobody knows what was merged or released`;
      fail("E_STATE_CORRUPT", { reason: problem, hint: `stop: ${text}; a human must check that on GitHub and at the place of the release, and then delete the file` }, text);
    }
  }
  c.save = (patch) => {
    const next = { ...c.record, ...patch };
    const problem = check(next);
    if (problem) throw new Error(`Refusing to write an invalid finish.json: ${problem}`);
    writeFileAtomicSync(file, `${JSON.stringify(next, null, 2)}\n`);
    c.record = next;
  };
}

/**
 * The PR of this branch: null, `{ url, base, isDraft, commit }`, or `{ url, base, merged }` when this very commit is
 * merged. Refuses a PR that a human closed or made ready.
 */
function findPr(c, at) {
  const url = c.record.pr;
  const own = url ? viewPr(c, url) : null;
  if (own?.state === "MERGED" && own.headRefOid === at.commit) {
    if (!own.mergeCommit) blocked("gh-failed", `GitHub says that ${url} is merged, but names no merge commit`);
    c.save({ merged: own.mergeCommit });
    return { url, base: own.baseRefName, merged: own.mergeCommit };
  }
  const ready = (which) => blocked("pr-ready", `${which} is ready for review, and finish did not do that: turn it back into a draft (gh pr ready --undo), then run the command again`, { pr: which });
  if (own && own.state !== "MERGED" && own.headRefName === at.branch) {
    if (own.state === "CLOSED") blocked("pr-closed", `${url} was closed without a merge; open it again if the work should go on`, { pr: url });
    if (!own.isDraft && !c.record.madeReady) ready(url);
    if (own.isDraft && c.record.madeReady) c.save({ madeReady: false });
    return { url, base: own.baseRefName, isDraft: own.isDraft, commit: own.headRefOid };
  }
  if (own) c.save(NO_PR); // newer work, or another branch: it needs a PR of its own
  const open = listOpenPrs(c, at.branch);
  for (const other of open) if (!other.isDraft) ready(other.url);
  return open.length > 0 ? { url: open[0].url, base: open[0].baseRefName, isDraft: true } : null;
}

/** The test commands of the config, else each different one of the closed plans, else `npm test`. */
export function testCommands(c, plans) {
  const own = plans.filter((p) => p.outcome === "closed" && p.verify).map((p) => JSON.stringify(p.verify));
  const { test, timeoutSec = loadSchemas(c.bundleRoot)["config.schema.json"].properties.verify.properties.timeoutSec.default } = c.config.verify ?? {};
  const commands = test ? [test] : own.length > 0 ? [...new Set(own)].map((text) => JSON.parse(text)) : [["npm", "test"]];
  return { commands, timeoutSec, timeoutMs: Math.min(timeoutSec * 1000, 2 ** 31 - 1) };
}

async function finalTest(c, plans) {
  const { commands, timeoutSec, timeoutMs } = testCommands(c, plans);
  const logFile = path.join(c.autoDir, "finish-test.log");
  newLog(c, logFile);
  for (const [i, argv] of commands.entries()) {
    const { exit, timedOut } = await runArgv(argv, { cwd: c.paths.repoRoot, env: c.env, timeoutMs, logFile, append: i > 0 });
    if (exit !== 0 || timedOut) {
      blocked("test-failed", `The final test ${JSON.stringify(argv)} ${timedOut ? `ran longer than ${timeoutSec} seconds` : `failed with exit code ${exit}`}, so nothing was pushed; its output is in ${logFile}`, { command: argv, exit, timedOut, log: logFile });
    }
  }
  return { exit: 0, timedOut: false };
}

/** Pushes the branch and makes or updates its draft PR. A call after a kill does the same again. */
function pushDraft(c, at, pr, defaultBranch, text) {
  const ref = `refs/heads/${at.branch}`;
  // Tags and submodules stay here, whatever the git config says: a tag can start a release.
  const res = git(c.paths.repoRoot, ["push", "--no-follow-tags", "--recurse-submodules=no", "-u", "origin", `${ref}:${ref}`], {
    ...c.gitOpts,
    hooks: true,
    env: gitEnv(c)
  });
  if (res.error || res.status !== 0) blocked("push-rejected", `git push failed: ${outputOf(res)}`);
  c.save({ pushed: at.commit });

  const url = pr?.url ?? createDraftPr(c, { branch: at.branch, base: defaultBranch, ...text });
  c.save({ pr: url });
  if (pr) editPr(c, url, text);
  return { url, base: pr?.base ?? defaultBranch };
}
