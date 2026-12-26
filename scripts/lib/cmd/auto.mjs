/**
 * `d3n-swarm auto`, the watcher: with `autonomy: "full"`, starts one session after the other until a spec is done, then
 * `finish` (docs/specs/2026-12-25-autonomy-full/contracts.md, C-11). It reads the state from the repo, never from what a
 * session says. ../session.mjs runs one session, ../watch-rules.mjs decides the next step.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { assertSinglePlan, baselineChanges, contractName, ensureBaseline, isFull, readBaseline, readHalt, specRelOf } from "../baseline.mjs";
import { readReviewVerdict } from "../evidence.mjs";
import { decideLevel, printable } from "../finish-plan.mjs";
import { branch, isClean } from "../git.mjs";
import { blocked, defaultBranchOf, newLog, seeSignals } from "../github.mjs";
import { resolveRealPath } from "../glob.mjs";
import { confirmHuman, createDefaultIo } from "../human.mjs";
import { withRunLockAsync } from "../lock.mjs";
import { specDirOf } from "../perm.mjs";
import { checkPlan, checkSpec, isClosed, loadTestGlobs, parkedOutcome } from "../plancheck.mjs";
import { runArgv } from "../proc.mjs";
import { readRun, resolveRun, runDirOf, writeFileAtomicSync } from "../run.mjs";
import { loadSchemas, readConfig } from "../schema.mjs";
import { canFindProcesses, endSession, isSessionId, runSession } from "../session.mjs";
import { nextStep } from "../watch-rules.mjs";
import { assertMergeVerified, isProtectedBranch, listWorktrees, resolvePrimaryWorktree, worktreeBranchFor } from "../worktree.mjs";
import { SwarmError, envelope, exitFor, fail, formatRefusal, parseFlags, readJsonCapped } from "./common.mjs";
import { readPlans, run as runFinish, testCommands } from "./finish.mjs";
import { run as runSettle } from "./settle.mjs";

const DEFAULT_BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const AFTER_RESET = 2 * MINUTE; // as in watch-rules.mjs
const AFTER_SIGNAL = 3000;
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];
/** flag: [default, largest value] */
const LIMITS = { "--max-hours": [24, 168], "--max-sessions": [10, 100], "--max-stalled": [3, 20] };

export async function run(args = [], ctx = {}) {
  try {
    const c = open(args, ctx);
    c.fs.mkdirSync(c.autoDir, { recursive: true });
    // Two specs in one working tree would mix their files, so there is a lock for the whole checkout, too.
    const checkoutLock = path.join(path.dirname(c.autoDir), "checkout.lock");
    return await withRunLockAsync({ lockFile: path.join(c.autoDir, "watch.lock") }, () => withRunLockAsync({ lockFile: checkoutLock }, () => start(c)));
  } catch (err) {
    if (!(err instanceof SwarmError)) throw err;
    if (err.code === "E_LOCK_BUSY") err.details.hint = `another d3n-swarm process (${err.details.pid ?? "unknown pid"}) works in this checkout, on this spec or on another one: wait until it has ended, or end it with Ctrl-C in its terminal`;
    return { exitCode: exitFor(err.code), result: envelope(err) };
  }
}

// --- the start ---

const usage = (details, text) => fail("E_USAGE", { ...details, hint: text }, text);

/** Reads the arguments and the config. Refuses what needs no look at the repo. */
function open(args, ctx) {
  const { cwd = process.cwd(), env = process.env, now = () => new Date(), sleep = delay, bundleRoot = DEFAULT_BUNDLE_ROOT, spawn, finish = runFinish, settle = runSettle, platform = process.platform } = ctx;
  const fsImpl = ctx.fs ? { ...fs, ...ctx.fs } : fs;
  const { flags, positionals } = parseFlags(args, { value: ["--as", ...Object.keys(LIMITS)], bool: ["--json"], maxPositionals: 1 });
  if (!positionals[0]) usage({ missing: "specDir" }, "auto needs the folder of a spec: d3n-swarm auto <spec-dir> --as claude");
  if (flags.as !== "claude") usage({ flag: "--as", allowed: ["claude"] }, "auto works only with Claude Code: add --as claude (agy keeps .git read-only in its auto mode, so nothing could be committed)");
  const [maxHours, maxSessions, maxStalled] = Object.entries(LIMITS).map(([flag, [byDefault, max]]) => {
    const value = flags[flag.slice(2)] ?? String(byDefault);
    if (!/^[1-9]\d{0,2}$/.test(value) || Number(value) > max) usage({ flag, value }, `${flag} must be a whole number from 1 to ${max}`);
    return Number(value);
  });
  if (platform === "win32") usage({ platform }, "auto does not work on Windows: start it on Linux or macOS, or in WSL");

  const specDir = resolveRealPath(path.resolve(cwd, positionals[0]));
  if (!["spec.json", "plans"].some((name) => fsImpl.existsSync(path.join(specDir, name)))) usage({ specDir: positionals[0] }, `Not a spec folder: ${positionals[0]}`);
  const gitOpts = {};
  const paths = resolveRun(specDir, gitOpts); // the checkout that holds the spec, not the current folder
  const { config } = readConfig(paths, { bundleRoot, fs: fsImpl });
  if (!isFull(config)) blocked("not-full", 'auto works only with "autonomy": "full" in a valid config of the repo: set it, or run the plans yourself');
  // With --json, stdout holds only the JSON.
  const io = ctx.io ?? { ...createDefaultIo(), ...(flags.json ? { write: (text) => process.stderr.write(text) } : {}) };
  // Not `spawn`: github.mjs would use that one for `gh`, and it does not wait.
  const c = { paths, bundleRoot, env, fs: fsImpl, gitOpts, now, sleep, io, spawnSession: spawn, finish, settle, config, specDir, maxHours, limits: { maxSessions, maxStalled }, notes: [] };
  c.specRel = specRelOf(c, specDir);
  const primary = resolvePrimaryWorktree(paths.repoRoot, gitOpts);
  if (resolveRealPath(primary) !== resolveRealPath(paths.repoRoot)) {
    const text = `auto works only in the primary checkout: run it for the spec in ${primary}`;
    fail("E_BAD_BASE", { reason: "linked worktree", hint: text }, text);
  }
  c.autoDir = path.join(paths.swarmDir, "auto", path.basename(specDir));
  const given = Object.keys(LIMITS).flatMap((flag) => (flags[flag.slice(2)] ? [flag, flags[flag.slice(2)]] : []));
  c.again = ["d3n-swarm auto", c.specRel, "--as claude", ...given].join(" ");
  c.approve = `d3n-swarm spec approve ${c.specRel}`;
  return c;
}

/** Everything that a human must know or repair before he leaves. The lock is held. */
async function start(c) {
  const expect = path.basename(c.specDir);
  const refuse = () => fail("E_HUMAN_REQUIRED", { action: "auto" }, `auto requires an interactive TTY and typing "${expect}"`);
  if (c.io.isTTY !== true) refuse();
  if (!(await canFindProcesses({ ...c, spawn: c.spawnSession }))) blocked("process-scan", "auto cannot find its own processes on this system, so it could not end what a session leaves behind: run the plans yourself");
  await endOldSessions(c); // however this start ends: its watcher is dead, and nobody else would end it
  if (!isOnPath(c, "claude")) blocked("claude-missing", "Claude Code (`claude`) is not on PATH: install it and log in, then run the command again");
  const seen = checkRepo(c);
  const onGitHub = defaultBranchOf(c); // refuses when gh is missing or not logged in
  if (seen.branch === onGitHub) refuseBranch(seen.branch);
  c.branch = seen.branch;
  c.io.write(`${summary(c, seen, c.config.defaultBranch ?? onGitHub)}\n`);
  try {
    if (!(await confirmHuman({ expect, io: c.io, prompt: `Type ${expect} to start: ` }))) refuse();
  } catch (err) {
    if (err?.code !== "ABORT_ERR") throw err;
    return { exitCode: 130, result: { ok: false, reason: "SIGINT", sessions: 0, stalled: 0, finish: null, report: null } }; // Ctrl-C at the question
  }
  return watch(c, seen);
}

/** Ends what earlier watchers left behind, for any spec. The lock of the checkout is held, so they are dead. */
async function endOldSessions(c) {
  const root = path.dirname(c.autoDir);
  const left = [];
  for (const name of c.fs.readdirSync(root)) {
    const file = path.join(root, name, "session.json");
    if (!c.fs.existsSync(file)) continue;
    const id = readJsonCapped(c.fs, file)?.id;
    if (!isSessionId(id)) {
      const text = `${file} is damaged, so nobody knows whether a session of an earlier watcher still runs: look for old claude processes`;
      c.notes.push(text);
      say(c, text);
    } else if (!(await endSession(c, id))) left.push(id);
  }
  if (left.length > 0) refuseLeft(left[0]);
}

function isOnPath(c, program) {
  return (c.env.PATH ?? "").split(path.delimiter).some((dir) => {
    const file = path.join(dir, program);
    try {
      c.fs.accessSync(file, fs.constants.X_OK);
      return c.fs.statSync(file).isFile();
    } catch {
      return false;
    }
  });
}

const refuseBranch = (name) => {
  const text = `HEAD is on the protected branch ${name}: make a branch for this work first (git switch -c <name>)`;
  fail("E_BAD_BASE", { reason: "protected branch", branch: name, hint: text }, text);
};

/** Refuses a repo in which no session could work. Returns `{ branch, baseline, halt, changes }`; `baseline` is null for a new spec. */
function checkRepo(c) {
  const { repoRoot, swarmDir } = c.paths;
  const name = branch(repoRoot, c.gitOpts);
  if (!name) fail("E_BAD_BASE", { reason: "detached HEAD", hint: "HEAD is on no branch: switch to the branch for this work (git switch <name>)" }, "HEAD is detached");
  if (isProtectedBranch(name, c.config)) refuseBranch(name);

  const runs = runsOf(c);
  for (const { tree, run, error } of runs) {
    if (error) throw error;
    if (specDirOf(run) !== c.specRel) {
      const text = `a run of another spec (${run.planDir}) exists in ${tree}; close, park or abort it first`;
      fail("E_RUN_EXISTS", { path: tree, hint: text }, text);
    }
    if (run.status === "PAUSED") blocked("run-paused", `The run of ${run.planId} in ${tree} is paused: run d3n-swarm resume there first`, { path: tree });
    if (run.owner.harness !== "claude") blocked("foreign-owner", `The run of ${run.planId} in ${tree} belongs to ${run.owner.harness}: run d3n-swarm takeover --as claude there first`, { path: tree });
  }

  const baseline = readBaseline(c, c.specDir);
  const halt = readHalt(c, c.specDir);
  const changes = baseline ? baselineChanges(c, baseline) : [];
  // A closed plan that nobody has committed yet: `settle` does that after the confirmation, but not while the spec is halted.
  refuseChanges(c, changes.filter((l) => (halt ? /^(file|outcome) / : /^file /).test(l) && (halt || !openChanges(c, runs).includes(l))));

  checkPlans(c, runs, baseline);
  if (!baseline) {
    if (!isClean(repoRoot, { excludeDirs: [swarmDir], ...c.gitOpts })) {
      fail("E_BAD_BASE", { reason: "dirty working tree", hint: "the working tree has uncommitted changes: commit or remove them first" }, "Working tree has uncommitted changes");
    }
    assertMergeVerified(repoRoot, "HEAD", c.gitOpts);
  }
  return { branch: name, baseline, halt, changes };
}

function refuseChanges(c, changes) {
  if (changes.length === 0) return;
  const text = `the spec differs from what was approved: look at the changes, then restore the files or run ${c.approve}`;
  fail("E_BASELINE_CHANGED", { changes, hint: text }, text);
}

/** The lines of `baselineChanges` for the plan of an active run: the next session restores these files or lets a reviewer decide. */
function openChanges(c, runs) {
  return runs
    .filter((r) => r.tree === c.paths.repoRoot && r.run)
    .flatMap(({ run }) => {
      const contracts = Object.keys(readJsonCapped(c.fs, path.join(c.paths.currentDir, "plan.snapshot.json"))?.contracts ?? {});
      return [`plans/${run.planId}/plan.json`, `plans/${run.planId}/plan.md`, ...contracts.map((name) => contractName(name))].map((f) => `file ${f}`);
    });
}

function checkPlans(c, runs, baseline) {
  const opts = { schemas: loadSchemas(c.bundleRoot), testGlobs: loadTestGlobs(c.paths, { fs: c.fs }), fs: c.fs };
  const hasSpec = c.fs.existsSync(path.join(c.specDir, "spec.json"));
  if (!hasSpec) assertSinglePlan(c, c.specDir);
  const { plans } = readPlans(c, baseline);
  const { errors, plans: checked } = hasSpec
    ? checkSpec(c.specDir, { ...opts, parked: Object.keys(baseline?.parked ?? {}) })
    : { errors: [], plans: plans.filter((p) => p.outcome === "open").map((p) => ({ id: p.id, ...checkPlan(path.join(c.specDir, "plans", p.id), opts) })) };
  const active = runs.map((r) => r.run?.planId); // its files can be half-written
  const all = [...errors, ...checked.filter((p) => !active.includes(p.id)).flatMap((p) => p.errors)];
  if (all.length > 0) fail("E_PLAN_INVALID", { errors: all, hint: `the spec is invalid: repair what d3n-swarm spec check ${c.specRel} shows` }, "The spec is invalid");

  // As verify-merge reads it: one name that fits no plan makes every group manual.
  const groups = readJsonCapped(c.fs, path.join(c.specDir, "spec.json"))?.groups ?? {};
  const unused = Object.keys(groups).some((g) => !plans.some((p) => p.group === g));
  const manual = plans.find((p) => p.outcome === "open" && p.group && (unused || groups[p.group]?.merge === "manual"));
  if (manual) blocked("group-manual", `The group ${manual.group} needs a human to merge it: change "groups" in spec.json, or run that group yourself`, { group: manual.group });
}

function summary(c, { branch: name, baseline, halt, changes }, base) {
  const { level = "draft-pr", checks = [], release = [] } = c.config.finish ?? {};
  const facts = { wanted: level, publishMode: c.config.publish?.mode, allClosed: true, guardedFiles: [], unknownCommits: changes.filter((l) => l.startsWith("commit ")).map((l) => l.slice(7)), configChanged: changes.includes("config"), checks, release, singlePlan: false, confirmed: true };
  const { lowered } = decideLevel(facts);
  const { maxSessions, maxStalled } = c.limits;
  const paid = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"].filter((key) => c.env[key]);
  return [
    "",
    `Spec:             ${c.specRel}`,
    `Branch:           ${printable(name)}`,
    `Base branch:      ${printable(base)}${level === "draft-pr" ? " (for the draft PR)" : ": finish may merge into it"}`,
    `finish level:     ${level}`,
    ...(level === "release" ? release.map((argv, i) => `Release command:  ${i + 1}. ${printable(JSON.stringify(argv))}`) : []),
    `Limits:           ${c.maxHours} hours, ${maxSessions} sessions, ${maxStalled} sessions in a row without progress`,
    "Permission mode:  auto (Claude Code decides alone what it may run; nobody is asked)",
    "",
    ...(halt ? [`This spec was halted at ${halt.at ?? "an unknown time"}: ${printable(halt.reason)}`, "Starting it removes the halt.", ""] : []),
    ...(lowered.length > 0 ? [`As things are now, finish ends lower than its level: ${lowered.map(printable).join(", ")}`] : []),
    ...(level === "draft-pr" ? [] : ["finish waits for green checks on a draft PR. A workflow that skips drafts never gets green. This wait can take more than an hour and counts toward the limit."]),
    ...(paid.length > 0 ? [`${paid.join(" and ")} is set, so the sessions may be billed to that key, and auto cannot see that. Unset it if you want to use your subscription.`] : []),
    "Turn off paid extra usage in your Claude account: auto notices it only after it has begun, and then stops the session.",
    "Leave this terminal open (best inside tmux) and the computer awake: closing the terminal ends the work. Ctrl-C ends it too, and the same command continues it.",
    "Do not commit or edit files in this repo until it has ended.",
    `${baseline ? "Watch" : "After you confirm, the tests of the repo run once; watch"} this terminal until the first session starts, because a problem at the start ends the work.`,
    ""
  ].join("\n");
}

// --- the state of the repo ---

/** Every run in a checkout of this repo that is of this spec or cannot be read, and any run in this checkout: `{ tree, run }` or `{ tree, error }`. */
function runsOf(c) {
  return treesOf(c).flatMap(({ path: tree }) => {
    if (!c.fs.existsSync(runDirOf(tree))) return [];
    try {
      const { run } = readRun(resolveRun(tree, c.gitOpts), { bundleRoot: c.bundleRoot });
      return tree === c.paths.repoRoot || specDirOf(run) === c.specRel ? [{ tree, run }] : [];
    } catch (err) {
      if (!(err instanceof SwarmError)) throw err;
      return err.code === "E_NO_RUN" ? [] : [{ tree, error: err }]; // it has just ended
    }
  });
}

/** The checkouts whose folder exists, this one first. */
function treesOf(c) {
  const [, ...linked] = listWorktrees(c.paths.repoRoot, c.gitOpts);
  return [{ path: c.paths.repoRoot, branch: null }, ...linked.filter((w) => c.fs.existsSync(w.path))];
}

/** Whether nothing is left for a session, so that `finish` can work. */
function allSettled(c) {
  const baseline = readBaseline(c, c.specDir);
  if (!baseline || baseline.merging || baseline.opening.length > 0) return false;
  if (readPlans(c, baseline).plans.some((p) => p.outcome === "open") || runsOf(c).length > 0) return false;
  if (!isClean(c.paths.repoRoot, { excludeDirs: [c.paths.swarmDir], ...c.gitOpts })) return false; // a handover may not be committed
  try {
    assertMergeVerified(c.paths.repoRoot, "HEAD", c.gitOpts);
    return true;
  } catch (err) {
    if (err?.code === "E_MERGE_UNVERIFIED") return false;
    throw err;
  }
}

const haltText = (c) => {
  const halt = readHalt(c, c.specDir);
  return halt && (halt.reason || "no reason was given");
};
const configChanged = (c) => !isDeepStrictEqual(readConfig(c.paths, { bundleRoot: c.bundleRoot, fs: c.fs }).config, c.config);

/** What counts as progress when a session adds to it: plans closed or parked, tasks done, and verdicts, in every checkout. */
function progressOf(c) {
  const { plans } = readPlans(c, readBaseline(c, c.specDir));
  const settled = treesOf(c).flatMap(({ path: tree }) => {
    const dir = path.join(tree, c.specRel);
    return plans.filter(({ id }) => isClosed(dir, id, c.fs) || parkedOutcome(dir, id, c.fs)).map(({ id }) => `plan ${id}`);
  });
  const inRuns = runsOf(c).flatMap(({ tree, run }) => {
    if (!run) return [];
    const done = run.tasks.map((t) => `task ${run.runId} ${t.id} ${t.history.filter((h) => h.event === "done").length}`).filter((l) => !l.endsWith(" 0"));
    const verdicts = Object.entries(run.reviews ?? {}).map(([kind, { startedAt }]) => [kind, startedAt, readReviewVerdict(c.fs, runDirOf(tree), kind)?.verdict]);
    return [...done, ...verdicts.filter(([, , verdict]) => verdict).map((v) => `review ${run.runId} ${v.join(" ")}`)];
  });
  return new Set([...settled, ...plans.filter((p) => p.outcome === "parked").map((p) => `plan ${p.id}`), ...inRuns]);
}

// --- the loop ---

/** A human who closes the terminal must not stop the end of the work. */
const say = (c, text) => {
  try {
    c.io.write(`${text}\n`);
  } catch {}
};
const time = (at) => `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`;
const ms = (c) => c.now().getTime();

/** Every end of the work goes through here: it ends what still runs, writes the report and gives the signals back. */
async function watch(c, seen) {
  const stop = new AbortController();
  Object.assign(c, { signal: stop.signal, deadline: ms(c) + c.maxHours * HOUR, startedAt: ms(c), counts: { sessions: 0, stalled: 0, quotaRetries: 0 }, rows: [], waits: [], denied: new Set() });
  let caught = null;
  const onSignal = (name) => {
    if (caught) return;
    caught = name;
    say(c, `${name}: ending what runs. A release that has begun is finished first.`);
    stop.abort();
  };
  for (const name of SIGNALS) process.on(name, onSignal);
  try {
    let end;
    try {
      await prepare(c, seen);
      end = await loop(c);
    } catch (error) {
      end = error instanceof SwarmError ? { exit: exitFor(error.code), reason: error.details.reason ?? error.code, refusal: error } : { exit: 1, reason: "error", error };
    }
    await seeSignals();
    if (caught && end.refusal?.details.reason === "process-left") c.notes.push(`process-left: ${end.refusal.message}`);
    if (caught && end.error && end.error.name !== "AbortError") c.notes.push(whyEnded(c, end));
    if (caught) end = { exit: 130, reason: caught };
    try {
      if (c.id && !(await endSession(c, c.id))) c.notes.push(leftText(c.id));
    } catch (err) {
      c.notes.push(`Nobody knows whether a process is left: ${err.message}`);
    }
    return conclude(c, end);
  } finally {
    for (const name of SIGNALS) process.off(name, onSignal);
  }
}

const leftText = (id) => `a process with SWARM_SESSION_ID=${id} could not be ended: find it (Linux: grep -l ${id} /proc/[0-9]*/environ; macOS: ps axeww), end it by hand, then start again`;
const refuseLeft = (id) => blocked("process-left", leftText(id));

/** After the confirmation and before the first session. */
async function prepare(c, seen) {
  const { baseline } = checkRepo(c); // the question may have been open for long
  assertBranch(c);
  const removeHalt = () => {
    // Another halt than the one in the summary was not seen, so it stays.
    if (seen.halt && isDeepStrictEqual(readHalt(c, c.specDir), seen.halt)) c.fs.rmSync(path.join(c.autoDir, "halt.json"), { recursive: true, force: true });
  };
  if (!baseline) {
    await testOnce(c);
    await stopIfAsked(c);
    assertBranch(c); // the tests can take long
    await ensureBaseline(c, c.specDir);
    removeHalt(); // not before: a refused start must not lose its reason
    return;
  }
  // An earlier session may have died between `close` and its commit.
  await stopIfAsked(c);
  removeHalt();
  await settleAll(c, "at the start");
  if (!readHalt(c, c.specDir)) refuseChanges(c, baselineChanges(c, readBaseline(c, c.specDir)).filter((l) => l.startsWith("outcome ")));
}

/** Call it before each new piece of work. */
async function stopIfAsked(c) {
  await seeSignals();
  c.signal.throwIfAborted();
}

const branchNow = (c) => branch(c.paths.repoRoot, c.gitOpts);

/** The human confirmed the work for one branch only. */
function assertBranch(c) {
  const now = branchNow(c);
  if (now === c.branch) return;
  const text = `HEAD is ${now ? `on the branch ${now}` : "on no branch"}, but the work was confirmed for ${c.branch}: run git switch ${c.branch}, or start auto again and confirm the present branch`;
  fail("E_BAD_BASE", { reason: "branch changed", expected: c.branch, actual: now, hint: text }, text);
}

/** Runs `fn` with an environment by which its processes can be found and ended. A signal ends them. */
async function withMarker(c, fn) {
  await stopIfAsked(c);
  const id = newId(c);
  let ending;
  const onStop = () => {
    ending = endSession(c, id).catch(() => false); // `watch` tries it again
  };
  c.signal.addEventListener("abort", onStop);
  try {
    return await fn({ ...c.env, SWARM_SESSION_ID: id });
  } finally {
    c.signal.removeEventListener("abort", onStop);
    await ending;
  }
}

/** Stored before anything runs with it, so that a later start can end what is left. */
function newId(c) {
  c.id = crypto.randomUUID();
  writeFileAtomicSync(path.join(c.autoDir, "session.json"), `${JSON.stringify({ id: c.id, startedAt: c.now().toISOString() }, null, 2)}\n`);
  return c.id;
}

/** The tests must pass before the work begins, or no plan could ever be closed. */
async function testOnce(c) {
  const { commands, timeoutSec, timeoutMs } = testCommands(c, readPlans(c, null).plans);
  const logFile = path.join(c.autoDir, "start-test.log");
  newLog(c, logFile);
  const setting = c.config.verify?.test ? "" : ". The config names no test command: set verify.test there if this is the wrong one";
  for (const [i, argv] of commands.entries()) {
    say(c, `Running the tests once: ${printable(JSON.stringify(argv))}`);
    const { exit, timedOut } = await withMarker(c, (env) => runArgv(argv, { cwd: c.paths.repoRoot, env, timeoutMs, logFile, append: i > 0 }));
    await stopIfAsked(c);
    if (exit !== 0) blocked("tests-fail", `The tests ${JSON.stringify(argv)} ${timedOut ? `ran longer than ${timeoutSec} seconds` : `failed with exit code ${exit}`} before any work began: repair them first; their output is in ${logFile}${setting}`, { command: argv, exit, timedOut, log: logFile });
    if (!(await endSession(c, c.id))) refuseLeft(c.id); // the next id replaces this one
  }
}

/** Commits a closed or parked plan that a session left behind. A refusal is no end: the next session can repair it. */
async function settleAll(c, when) {
  const specId = readJsonCapped(c.fs, path.join(c.specDir, "spec.json"))?.id;
  const members = readPlans(c, null).plans.map((p) => worktreeBranchFor(specId, p.id));
  // Only checkouts that belong to this spec: files that a human changes in another one would halt it.
  for (const { path: tree, branch: name } of treesOf(c)) {
    const dir = path.join(tree, c.specRel);
    if (tree !== c.paths.repoRoot && !(members.includes(name) && c.fs.existsSync(dir))) continue;
    let problem = null;
    try {
      const { result } = await c.settle([dir, "--json"], { cwd: tree, env: { ...c.env, SWARM_UNATTENDED: "1" }, bundleRoot: c.bundleRoot, now: c.now, sleep: c.sleep });
      if (!result.ok) problem = `${result.code}: ${result.message}`;
    } catch (err) {
      problem = err.message;
    }
    if (problem) c.notes.push(`settle ${when} in ${tree}: ${problem}`);
  }
}

async function loop(c) {
  let session = null;
  for (;;) {
    await stopIfAsked(c);
    const repo = { halted: haltText(c), configChanged: configChanged(c), allSettled: allSettled(c) };
    const step = nextStep({ now: ms(c), deadline: c.deadline, limits: c.limits, counts: c.counts, session, repo });
    if (step.do === "end") return step;
    assertBranch(c);
    if (step.do === "finish") return callFinish(c);
    if (step.do === "wait") {
      await waitForQuota(c, step.until, session.quota?.resetsAt ?? null);
      session = null; // the same refusal must not count twice
    } else session = await oneSession(c);
  }
}

async function waitForQuota(c, until, resetsAt) {
  const known = resetsAt !== null && resetsAt + AFTER_RESET === until;
  const row = { from: ms(c), until, why: known ? "the quota is used up and returns then" : "the quota is used up, and nobody said until when" };
  c.waits.push(row);
  say(c, `Waiting until ${time(until)}: ${row.why}.`);
  try {
    // By the clock, so that a computer that slept goes on at once.
    for (let left; (left = Math.min(until, c.deadline) - ms(c)) > 0 && !haltText(c) && !configChanged(c); ) {
      await c.sleep(Math.min(MINUTE, left), undefined, { signal: c.signal });
    }
  } finally {
    row.to = ms(c);
  }
  c.counts.quotaRetries = known ? 0 : c.counts.quotaRetries + 1;
}

/** Runs one session, commits what it left behind, and counts it. Returns its state. */
async function oneSession(c) {
  const { counts } = c;
  const before = progressOf(c);
  const used = c.fs.readdirSync(c.autoDir).map((name) => Number(/^session-(\d+)\.(ndjson|err)$/.exec(name)?.[1] ?? 0));
  const n = Math.max(0, ...used) + 1;
  const logFile = path.join(c.autoDir, `session-${n}.ndjson`);
  await stopIfAsked(c);
  const id = newId(c);
  const row = { n, from: ms(c), text: "cut off" };
  c.rows.push(row);
  say(c, `${time(row.from)}: session ${n} starts. Its log: ${logFile}`);
  let state;
  try {
    state = await runSession({ ...c, cwd: c.paths.repoRoot, spawn: c.spawnSession }, { id, specDir: c.specRel, logFile });
  } finally {
    row.to = ms(c);
  }
  for (const text of state.denied) c.denied.add(printable(text));
  if (!(await endSession(c, id))) refuseLeft(id);
  await stopIfAsked(c);

  // On another branch no proof of `settle` fits, and it would halt the spec; `loop` ends the work then.
  if (branchNow(c) === c.branch) await settleAll(c, `after session ${n}`);
  const progress = [...progressOf(c)].some((item) => !before.has(item));
  const quota = state.quota !== null || state.overage;
  const refused = quota && !state.worked;
  if (!refused) counts.sessions++;
  if (progress) counts.stalled = 0;
  else if (!quota) counts.stalled++;
  if (state.worked) counts.quotaRetries = 0;
  row.text = [refused ? "refused before any work, not counted" : progress ? "progress" : "no progress", state.overage ? "stopped because paid usage began" : quota && !refused && "ended by the quota"].filter(Boolean).join(", ");
  say(c, `${time(row.to)}: session ${n} has ended: ${row.text}.`);
  return state;
}

async function callFinish(c) {
  say(c, `${time(ms(c))}: every plan is settled. finish runs the final test and brings the work to GitHub.`);
  let shift = null;
  // After a signal, `finish` sees its deadline and stops waiting. So it turns its PR back into a draft itself.
  const now = () => {
    const at = c.now();
    if (!c.signal.aborted) return at;
    shift ??= Math.max(0, c.deadline - at.getTime());
    return new Date(at.getTime() + shift);
  };
  const sleep = async (wait) => {
    if (c.signal.aborted) return c.sleep(Math.min(wait, AFTER_SIGNAL)); // GitHub needs a moment to show a merge
    try {
      await c.sleep(wait, undefined, { signal: c.signal });
    } catch (err) {
      if (!c.signal.aborted) throw err;
    }
  };
  // Always waits for its end: a release that has begun must not be cut off, and its commands do not carry the id.
  const { result } = await withMarker(c, (env) => c.finish([c.specDir, "--json"], { cwd: c.paths.repoRoot, env, io: c.io, now, sleep, bundleRoot: c.bundleRoot, watcher: true, deadline: c.deadline }));
  c.finished = result;
  if (result.ok) return { exit: 0, reason: "finished" };
  return { exit: 2, reason: result.details?.reason ?? result.code, refusal: new SwarmError(result.code, result.details, result.message) };
}

// --- the end ---

/** Shows and writes the report, and returns the result. An unexpected error is thrown again after that. */
function conclude(c, end) {
  const file = path.join(c.autoDir, "report.md");
  const text = reportText(c, end);
  let report = file;
  say(c, `\n${text}`);
  const umask = process.umask(0o077); // commands and paths in it are only for the owner
  try {
    writeFileAtomicSync(file, text);
    say(c, `This report is in ${file}`);
  } catch (err) {
    report = null;
    say(c, `The report above could not be written to ${file}: ${err.message}`);
  } finally {
    process.umask(umask);
  }
  if (end.error) throw end.error;
  const { sessions, stalled } = c.counts;
  const result = { reason: end.reason, sessions, stalled, finish: c.finished ?? null, report };
  if (end.exit === 0) return { exitCode: 0, result: envelope(result) };
  const refusal = end.refusal ?? refusalOf(c, end);
  return { exitCode: end.exit, result: { ...(refusal ? envelope(refusal) : { ok: false }), ...result } };
}

/** An end that needs a human has a code like every refusal. A limit or a signal has none. */
function refusalOf(c, { exit, reason }) {
  if (exit !== 2) return null;
  const hint = `${whyEnded(c, { reason })} ${nextFor(c, { reason }).join(" ")}`;
  if (reason === "halted") return new SwarmError("E_SPEC_HALTED", { ...readHalt(c, c.specDir), hint }, hint);
  return new SwarmError("E_UNATTENDED_BLOCKED", { reason, hint }, hint);
}

function whyEnded(c, { reason, refusal, error }) {
  if (error) return `An unexpected error: ${printable(error.message)}`;
  if (refusal) return printable(`${refusal.code}: ${refusal.message}`);
  if (SIGNALS.includes(reason)) return `It was stopped by ${reason}.`;
  const { maxSessions, maxStalled } = c.limits;
  return {
    finished: "finish has run.",
    halted: `The spec waits for a human: ${printable(haltText(c) ?? "")}`,
    "config-changed": "The config of the swarm changed while it worked, so nothing was pushed.",
    "permission-mode": "The session did not get the permission mode auto, so it could do nothing alone.",
    "max-hours": `The limit of ${c.maxHours} hours is reached.`,
    "max-sessions": `The limit of ${maxSessions} sessions is reached.`,
    "max-stalled": `${maxStalled} sessions in a row made no progress.`,
    "quota-after-deadline": "The quota is used up and returns only after the time limit."
  }[reason];
}

/** What the human does now, one line each. */
function nextFor(c, { reason, refusal }) {
  const again = `Then run: ${c.again}`;
  // After a signal, only `deadline` means that something is left that another call would do.
  if (reason === "finished" || (c.finished?.ok && !c.finished.lowered.includes("deadline"))) {
    const { pr, released, merged, wanted, lowered } = c.finished;
    if (merged && wanted === "release" && lowered.includes("deadline")) return [`The PR is merged, but nothing is released yet. To release it, run: ${c.again}`];
    return released ? [`Nothing is left to do. The PR: gh pr view ${pr}`] : [`${merged ? "Look at the merged PR" : "Review the PR, then merge it yourself"}: gh pr view ${pr}`];
  }
  if (reason === "halted" || ["E_SPEC_HALTED", "E_BASELINE_CHANGED"].includes(refusal?.code)) return [`Look at the reason and repair it. To accept the state of the repo, run: ${c.approve}`, again];
  if (refusal) return [`What to do: ${printable(formatRefusal(refusal))}`, again];
  if (reason === "config-changed") return [`Check the change of the config. To accept it, run: ${c.approve}`, again];
  if (reason === "permission-mode") return ["Start claude --permission-mode auto once by hand: it says why this account or model cannot use that mode.", again];
  if (reason === "max-stalled") return [`Read the last log in ${c.autoDir} to see where it is stuck.`, again];
  return [`To go on from here, run: ${c.again}`];
}

function reportText(c, end) {
  const list = (items) => (items.length > 0 ? items.map((item) => `- ${item}`) : ["- none"]);
  let plans;
  try {
    plans = readPlans(c, readBaseline(c, c.specDir)).plans.map((p) => `${p.id}: ${p.outcome}${p.outcome === "parked" && p.reason ? ` (${printable(p.reason)})` : ""}`);
  } catch (err) {
    plans = [`they cannot be read: ${printable(err.message)}`];
  }
  const { finished } = c;
  const outcome = finished?.ok
    ? [`finish reached ${finished.level}, wanted: ${finished.wanted}`, `PR: ${finished.pr ?? "none"}`, ...(finished.lowered.length > 0 ? [`Why not more: ${finished.lowered.map(printable).join(", ")}`] : [])]
    : finished
      ? [`finish refused: ${printable(`${finished.code}: ${finished.message}`)}`]
      : [];
  return [
    `# d3n-swarm auto: ${c.specRel}`,
    "",
    "## Result",
    ...list([`${whyEnded(c, end)} (${end.reason})`, `From ${time(c.startedAt)} to ${time(ms(c))}`, ...outcome, ...c.notes.map(printable)]),
    "",
    "## Plans",
    ...list(plans),
    "",
    "## Sessions",
    `Counted: ${c.counts.sessions}, the last ${c.counts.stalled} without progress`,
    ...list(c.rows.map((r) => `session ${r.n}: ${time(r.from)} to ${time(r.to ?? ms(c))}, ${r.text}, log: session-${r.n}.ndjson`)),
    "",
    "## Waits",
    ...list(c.waits.map((w) => `${time(w.from)} to ${time(w.to ?? ms(c))}: ${w.why}`)),
    "",
    "## Denied actions",
    ...list([...c.denied]),
    "",
    "## Next command",
    ...nextFor(c, end),
    ""
  ].join("\n");
}
