/**
 * `d3n-swarm auto`, the watcher (docs/specs/2026-12-25-autonomy-full, plan 08: TC-01 to TC-05, TC-07 to TC-15).
 * Every oracle comes from contracts.md, C-11, and design.md, "Plan 3". The exact limits of `nextStep` and `readEvent` are in
 * watch-rules.test.mjs; here is only that the loop uses them.
 *
 * `claude` is a real process, tests/v3/fixtures/fake-claude.mjs. The clock belongs to the test, except in the tests that
 * run the watcher in a process of its own (`drive`).
 *
 * What these tests use beyond the contract:
 * - `run(args, ctx)` of scripts/lib/cmd/auto.mjs with `ctx`: { cwd, env, bundleRoot, io, now, sleep, spawn, finish, settle,
 *   platform }. `platform` replaces `process.platform`.
 * - The start check starts its marked test process through `ctx.spawn`, with SWARM_SESSION_ID in `options.env`.
 * - While a session runs, the watcher looks at the clock through `ctx.sleep` in steps of 30 seconds to one minute.
 */
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn as realSpawn } from "node:child_process";
import crypto from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { setImmediate as nextTurn, setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { ensureBaseline } from "../../scripts/lib/baseline.mjs";
import { withRunLockAsync } from "../../scripts/lib/lock.mjs";
import { resolveRun } from "../../scripts/lib/run.mjs";
import { endSession } from "../../scripts/lib/session.mjs";
import { DEFAULT, EV, cutOff, installFakeClaude, refused } from "./fixtures/fake-claude.mjs";
import { installFakeGh } from "./fixtures/fake-gh.mjs";
import { REPO_ROOT, commitFile, gitRun, listFilesRecursive, makeMockIo, makePlanObject, makeSpecObject, makeTempDir, makeTempRepo, makeTestFirstRepo, runSwarmCli, seedClosable, seedRed } from "./helpers.mjs";

const WINDOWS = process.platform === "win32";
const REAL = { timeout: 60_000, skip: WINDOWS && "auto refuses on Windows, so there is no session to test" };
const SPEC = "2026-12-20-demo";
const SPEC_REL = `docs/specs/${SPEC}`;
const [A, B, C] = ["01-a", "02-b", "03-c"];
const DEMO = "01-demo";
const BRANCH = "feat/test";
const T0 = Date.parse("2026-12-20T12:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const AS = [SPEC_REL, "--as", "claude"];
const planRel = (id) => `${SPEC_REL}/plans/${id}`;
const asText = (o) => `${JSON.stringify(o, null, 2)}\n`;
const out = (event) => ({ out: event });
const sha = (root, rev = "HEAD") => gitRun(root, ["rev-parse", rev]).stdout.trim();
const readText = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");

const STORE = makeTempDir({ after });
fs.writeFileSync(path.join(STORE, "gitconfig"), "");
process.env.GIT_CONFIG_GLOBAL = path.join(STORE, "gitconfig");
process.env.GIT_CONFIG_NOSYSTEM = "1";
for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "SWARM_UNATTENDED", "SWARM_SESSION_ID", "SWARM_ROLE", "SWARM_TASK", "AGENT_SWARM_ALLOW_PUBLISH", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"]) delete process.env[name];

// From here on, PATH holds no other `claude` or `gh` than the fakes. On Windows nothing gets so far that it could start one.
if (!WINDOWS) {
  const tools = path.join(STORE, "tools");
  fs.mkdirSync(tools);
  for (const name of ["git", "ps", "sh"]) {
    const from = process.env.PATH.split(path.delimiter).map((dir) => path.join(dir, name)).find((file) => fs.existsSync(file));
    if (from) fs.symlinkSync(from, path.join(tools, name));
  }
  fs.symlinkSync(process.execPath, path.join(tools, "node"));
  process.env.PATH = tools;
}

/** The test command of the repo: notes its name, leaves a process behind when FINAL_LOG.leave exists, and fails when FINAL_LOG.fail exists. */
const FINAL = `import { spawn } from "node:child_process";
import fs from "node:fs";
const { FINAL_LOG } = process.env;
fs.appendFileSync(FINAL_LOG, (process.argv[2] ?? "config") + "\\n");
if (fs.existsSync(FINAL_LOG + ".leave")) {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { detached: true, stdio: "ignore" });
  child.unref();
  fs.appendFileSync(FINAL_LOG + ".pids", child.pid + "\\n");
}
process.exit(fs.existsSync(FINAL_LOG + ".fail") ? 1 : 0);
`;

const finalTest = (name) => [process.execPath, "final.mjs", name];

const kill = process.kill.bind(process); // one test replaces it
/** False for a zombie, too. */
function isAlive(pid) {
  try {
    kill(pid, 0);
  } catch {
    return false;
  }
  const stat = readText(`/proc/${pid}/stat`);
  return !/^[ZX]/.test(stat.slice(stat.lastIndexOf(")") + 2));
}
/** Ends a process that a test started. Where /proc is there, it must carry the folder of the test, because an id can be used again. */
function killOwn(r, pid) {
  if (!isAlive(pid)) return;
  if (fs.existsSync("/proc/self/environ")) {
    try {
      if (!fs.readFileSync(`/proc/${pid}/environ`, "utf8").includes(`FAKE_MARK=${r.dir}\0`)) return;
    } catch {
      return; // it has just ended
    }
  }
  kill(pid, "SIGKILL");
}
/** Waits in real time, as long as the watcher of `drive` lives. */
async function until(watcher, what, check) {
  for (const end = Date.now() + 20_000; Date.now() < end; await delay(20)) {
    if (check()) return;
    if (watcher.child.exitCode !== null) assert.fail(`the watcher ended before ${what}: ${(await watcher.done).stderr}`);
  }
  assert.fail(`nothing happened for 20 seconds: ${what}`);
}

// --- repos: each kind is made once, when a test first needs it, and every test works on a copy ---

const templates = new Map();
function template(key, make) {
  if (!templates.has(key)) {
    const root = path.join(fs.mkdtempSync(path.join(STORE, "template-")), "repo");
    templates.set(key, { root, ...make(root) });
  }
  return templates.get(key);
}
/** Three plans on the feature branch; 03-c depends on 02-b. `spec` replaces parts of spec.json, `verify` maps a plan to its own test command. */
const threePlans = (spec, verify) =>
  template(JSON.stringify([spec, verify]), (root) => {
    const planOf = (id) => makePlanObject({ ...(verify[id] ? { verify: { test: verify[id] } } : {}), id, title: `Plan ${id}`, tasks: [{ id: "t-1", role: "code-agent", globs: [`src/${id}/**`], weight: "normal", deps: [], acs: ["AC-1"] }] });
    const { repoRoot } = makeTempRepo(null, {
      specId: SPEC,
      planId: A,
      branch: BRANCH,
      plan: planOf(A),
      withSpecJson: makeSpecObject({ id: SPEC, plans: [{ id: A }, { id: B }, { id: C, deps: [B] }], ...spec }),
      contracts: Object.fromEntries([B, C].flatMap((id) => [[`plans/${id}/plan.json`, asText(planOf(id))], [`plans/${id}/plan.md`, `# ${id}\n`]])),
      extraFiles: { "final.mjs": FINAL }
    });
    fs.renameSync(repoRoot, root);
  });
/** One plan, 01-demo, with a test task and a code task. */
const onePlan = () =>
  template("one plan", (root) => {
    fs.renameSync(makeTestFirstRepo(null, { specId: SPEC, planId: DEMO, branch: BRANCH, config: { autonomy: "full" }, withSpecJson: makeSpecObject({ id: SPEC }) }).repoRoot, root);
  });
const startDemo = (root) => ok(runSwarmCli(["start", planRel(DEMO), "--as", "claude", "--json"], { cwd: root })).json.token;
/** The same with a run where only `close` is missing. */
const closable = () =>
  template("closable", (root) => {
    fs.cpSync(onePlan().root, root, { recursive: true });
    const token = startDemo(root);
    seedClosable(root, token);
    return { token };
  });
function ok(res) {
  assert.equal(res.status, 0, res.stdout + res.stderr);
  return res;
}

/** What `finish` answers when it stops at the draft PR. */
const FINISHED = { exitCode: 0, result: { ok: true, level: "draft-pr", wanted: "merge", lowered: ["no-checks"], pr: "https://github.com/example/demo/pull/1", merged: null, released: false, test: { exit: 0, timedOut: false } } };
const RELEASED = { exitCode: 0, result: { ...FINISHED.result, level: "release", wanted: "release", lowered: [], released: true } };
const SETTLED = { exitCode: 0, result: { ok: true, committed: null, planId: null, kind: null, active: null, merging: null } };

/**
 * A copy of a repo with fakes. `plans` maps a plan to "closed" or "parked"; `baseline: false` is a spec that never ran.
 * With `from`, the copy keeps its own config and baseline.
 */
async function setup(t, { from, plans = {}, config = {}, spec = {}, verify = {}, baseline = true } = {}) {
  const dir = makeTempDir(null);
  const root = path.join(dir, "repo");
  const bin = path.join(dir, "bin");
  const claude = installFakeClaude({ bin, dir: path.join(dir, "claude") });
  const cleanup = [];
  t.after(async () => {
    for (const end of cleanup) end(); // the watchers first, or they start another session
    for (const pid of [...claude.pids(), ...r.testChildren()]) killOwn(r, pid);
    await delay(20);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  fs.cpSync((from ?? threePlans(spec, verify)).root, root, { recursive: true });
  for (const [k, v] of [["user.name", "Swarm Test"], ["user.email", "test@example.com"], ["commit.gpgsign", "false"]]) gitRun(root, ["config", k, v]);
  const gh = installFakeGh({ bin, dir: path.join(dir, "gh"), remote: dir });
  const autoFile = (name) => path.join(root, ".swarm/auto", SPEC, name);
  const finalLog = path.join(dir, "final.log");
  const readJson = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null);
  const r = {
    dir, root, bin, gh, claude, autoFile, cleanup,
    env: { ...process.env, ...gh.env, FINAL_LOG: finalLog, FAKE_MARK: dir, NODE_TEST_CONTEXT: undefined },
    at: (rel) => path.join(root, rel),
    file: (name) => path.join(dir, name),
    write(rel, text) {
      fs.mkdirSync(path.dirname(r.at(rel)), { recursive: true });
      fs.writeFileSync(r.at(rel), text);
    },
    config: (value) => r.write(".swarm/config.json", asText({ schema: "d3n-swarm/config@1", autonomy: "full", verify: { test: [process.execPath, "final.mjs"], timeoutSec: 60 }, ...value })),
    baseline(mutate) {
      const value = readJson(autoFile("baseline.json"));
      if (!mutate) return value;
      mutate(value);
      fs.writeFileSync(autoFile("baseline.json"), asText(value));
    },
    stored: () => readJson(autoFile("session.json")),
    report: () => (fs.statSync(autoFile("report.md"), { throwIfNoEntry: false })?.isFile() ? readText(autoFile("report.md")) : ""),
    halt: (reason) => fs.writeFileSync(autoFile("halt.json"), asText({ at: "2026-12-20T11:00:00.000Z", reason })),
    /** The names of the test commands that ran, in order. */
    tests: () => readText(finalLog).split("\n").filter(Boolean),
    /** From now on, each test command leaves a process behind. */
    testsLeave: () => fs.writeFileSync(`${finalLog}.leave`, ""),
    testChildren: () => readText(`${finalLog}.pids`).split("\n").filter(Boolean).map(Number),
    failTests: () => fs.writeFileSync(`${finalLog}.fail`, ""),
    /** Commits a plan as `settle` does, and notes it in the baseline. */
    finishPlan(id, kind = "closed") {
      const commit = commitFile(root, `${planRel(id)}/handover.md`, `Outcome: ${kind}\n\n## Pitfalls & Lessons\n- none\n`, `chore: ${id}`);
      if (!r.baseline()) return;
      r.baseline((b) => {
        b.ledger.push({ commit, kind: "settle", planId: id });
        if (kind === "closed") b.settled.push(id);
        else b.parked[id] = { branch: null, reason: "needs an account" };
      });
    },
    /** A linked worktree with the config of the repo. */
    worktree(name) {
      const tree = path.join(dir, name.replaceAll("/", "_"));
      gitRun(root, ["worktree", "add", "-q", "-b", name, tree]);
      fs.mkdirSync(path.join(tree, ".swarm"));
      fs.copyFileSync(r.at(".swarm/config.json"), path.join(tree, ".swarm/config.json"));
      return tree;
    }
  };
  if (from) return r;
  r.config(config);
  if (baseline) await ensureBaseline({ paths: resolveRun(root), bundleRoot: REPO_ROOT, fs, gitOpts: {}, now: () => new Date(T0) }, r.at(SPEC_REL));
  for (const [id, kind] of Object.entries(plans)) r.finishPlan(id, kind);
  return r;
}

function pausedRun(r) {
  ok(runSwarmCli(["start", planRel(A), "--as", "claude", "--json"], { cwd: r.root }));
  const file = r.at(".swarm/current/run.json");
  fs.writeFileSync(file, asText({ ...JSON.parse(readText(file)), status: "PAUSED" }));
}

const OTHER = "2026-12-20-other";
/** Commits a second spec with the same plans. */
function anotherSpec(r) {
  const dir = r.at(`docs/specs/${OTHER}`);
  fs.cpSync(r.at(SPEC_REL), dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "spec.json"), readText(path.join(dir, "spec.json")).replace(SPEC, OTHER));
  gitRun(r.root, ["add", "docs"]);
  gitRun(r.root, ["commit", "-q", "-m", "another spec"]);
}

/** A process of a session that outlived its watcher, which worked on `spec`. */
async function leftover(r, spec = SPEC, id = crypto.randomUUID()) {
  r.write(`.swarm/auto/${spec}/session.json`, asText({ id, startedAt: new Date(T0).toISOString() }));
  const child = realSpawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { env: { ...r.env, SWARM_SESSION_ID: id }, detached: true, stdio: "ignore" });
  r.cleanup.push(() => killOwn(r, child.pid));
  await once(child, "spawn");
  return child.pid;
}

const UNVERIFIED = `refs/swarm/unverified/${encodeURIComponent(BRANCH)}`;
/** A group merge whose tests never ran, as `verify-merge` leaves it. Returns its commits. */
function unverifiedMerge(r) {
  const before = sha(r.root);
  gitRun(r.root, ["update-ref", UNVERIFIED, "HEAD"]);
  gitRun(r.root, ["checkout", "-q", "-b", "side"]);
  commitFile(r.root, "side.txt", "side\n");
  gitRun(r.root, ["checkout", "-q", BRANCH]);
  gitRun(r.root, ["merge", "-q", "--no-ff", "-m", "merge(swarm): side", "side"]);
  return gitRun(r.root, ["rev-list", `${before}..HEAD`]).stdout.trim().split("\n");
}

// --- the watcher in this process ---

/**
 * Runs `auto` with a clock that moves only when `sleep` is called: 30 seconds and more pass at once, less than that ten
 * times as fast as real time, which gives a stopped process the time to end. While a session runs, long sleeps move the
 * clock only when the fake says so (`quiet`), so that a slow machine changes nothing.
 *
 * `sessions[n]`: `{ act, steps }`; `act` changes the repo when the session begins. `onSleep` is called after each sleep
 * between sessions, `onWork` before each sleep during one; `startClaude` replaces `spawn` for the sessions. Returns the result and `sessions`: `{ at, args, env, cwd, stored }`
 * of each start; `sleeps`: those between sessions; `finishes`, `settles`: the calls.
 */
async function auto(r, { args = AS, sessions = [], io = makeMockIo([SPEC]), onSleep, onWork, startClaude = realSpawn, ...ctx } = {}) {
  const seen = { sessions: [], sleeps: [], finishes: [], settles: [], io };
  const clock = { ms: T0 };
  let running = 0;
  let over = false;
  r.cleanup.push(() => {
    over = true; // after a timeout, nothing may go on
  });
  const alive = () => {
    if (over) throw new Error("the test is over");
  };
  r.claude.script(sessions.map((s) => s.steps ?? DEFAULT));

  const quiet = { file: null, left: 0 };
  /** The ms that must still pass before the session goes on. */
  const quietLeft = async () => {
    const st = fs.statSync(r.claude.quiet, { throwIfNoEntry: false });
    if (!st) return 0;
    if (quiet.file !== `${st.ino} ${st.mtimeMs}`) {
      const [left, written] = readText(r.claude.quiet).split(" ").map(Number);
      const log = r.autoFile(`session-${r.claude.starts().length}.ndjson`);
      for (; !(fs.statSync(log, { throwIfNoEntry: false })?.size >= written); alive()) await delay(5); // until the watcher has read what the session wrote before
      Object.assign(quiet, { file: `${st.ino} ${st.mtimeMs}`, left });
    }
    return quiet.left;
  };
  const sleep = async (ms, _value, { signal } = {}) => {
    alive();
    const short = ms < 30_000;
    if (running > 0) {
      onWork?.({ clock, ms });
      const left = await quietLeft();
      const step = left > 0 ? Math.min(ms, left) : short ? ms : 0;
      await (short ? delay(ms / 10) : left > 0 ? nextTurn() : delay(20));
      clock.ms += step;
      if (left > 0 && (quiet.left -= step) <= 0) fs.rmSync(r.claude.quiet, { force: true });
    } else {
      seen.sleeps.push(ms);
      await (short ? delay(ms / 10) : nextTurn());
      clock.ms += Math.max(0, ms);
      onSleep?.({ clock, count: seen.sleeps.length });
    }
    alive();
    signal?.throwIfAborted();
  };
  const spawn = (program, argv, options = {}) => {
    alive();
    if (path.basename(program) !== "claude" || argv[0] === "--version") return (ctx.spawn ?? realSpawn)(program, argv, options);
    const session = sessions[seen.sessions.length];
    seen.sessions.push({ at: clock.ms, args: argv, env: options.env, cwd: options.cwd, stored: r.stored() });
    session?.act?.();
    fs.rmSync(r.claude.quiet, { force: true }); // of a session that was stopped while it waited
    const child = startClaude(program, argv, options);
    let counted = true;
    running++;
    const gone = () => {
      if (counted) running--;
      counted = false;
    };
    for (const name of ["close", "error"]) child.once(name, gone);
    child.once("exit", () => setTimeout(gone, 300)); // a child of the session can hold its output open
    return child;
  };
  const answer = (list, value) => async (a, c) => {
    list.push({ args: a, ctx: c, stored: r.stored(), after: seen.sessions.length });
    return typeof value === "function" ? value(c, clock) : value;
  };
  const { run } = await import("../../scripts/lib/cmd/auto.mjs");
  const { finish = FINISHED, settle = SETTLED, ...rest } = ctx;
  const res = await run(args, {
    cwd: r.root, env: r.env, bundleRoot: REPO_ROOT, io, now: () => new Date(clock.ms), sleep, ...rest, spawn,
    finish: answer(seen.finishes, finish),
    ...(settle === "real" ? {} : { settle: answer(seen.settles, settle) })
  });
  return { ...seen, ...res, clock, text: JSON.stringify(res.result) };
}
const reasonOf = ({ result }) => result.details?.reason ?? result.reason;
/** The section `Result` of the report, without the word of the reason: a sentence must say it. */
const resultText = (r, reason) => (r.report().split(/^#+ +/m).find((part) => part.startsWith("Result")) ?? assert.fail(`no result: ${r.report()}`)).replaceAll(reason, "");
const nextCommand = (r) => r.report().split(/^#+ +Next command$/m)[1] ?? assert.fail(`no next command: ${r.report()}`);
/** Whole minutes between the starts of the sessions. */
const gaps = ({ sessions }) => sessions.slice(1).map((s, i) => Math.floor((s.at - sessions[i].at) / MIN));

/** Checks an end that is no refusal: the exit code, the number of started sessions, a report, and nothing left. */
function ended(r, res, { exit, sessions, stalled, finishes = 0, reason }) {
  assert.equal(res.exitCode, exit, res.text);
  assert.equal(res.sessions.length, sessions, `the number of started sessions; ${res.text}`);
  if (stalled !== undefined) assert.equal(res.result.stalled, stalled, res.text);
  if (reason) assert.equal(reasonOf(res), reason, res.text);
  assert.equal(res.finishes.length, finishes, "calls of finish");
  assert.notEqual(r.report(), "", "there is a report");
  nothingLeft(r);
}
function nothingLeft(r) {
  assert.deepEqual(r.claude.pids().filter(isAlive), [], "no process of a session is left");
  assert.equal(fs.existsSync(r.autoFile("watch.lock")), false, "the lock is free");
}

// --- AC-1 ---

describe("AC-1: what auto refuses before it starts anything", () => {
  const blocked = (reason) => ["E_UNATTENDED_BLOCKED", reason];
  const NEW = { baseline: false };
  const start = (r, harness = "claude") => ok(runSwarmCli(["start", planRel(A), "--as", harness, "--json"], { cwd: r.root }));
  /** name: [the code and its reason, the options of `setup`, what to change then, the options of `auto`] */
  const rows = {
    "no terminal": [["E_HUMAN_REQUIRED"], {}, null, () => ({ io: makeMockIo([SPEC], { isTTY: false }) })],
    "another text than the name of the spec folder": [["E_HUMAN_REQUIRED"], NEW, null, () => ({ io: makeMockIo([SPEC.slice(0, -1)]) })],
    "autonomy auto": [blocked("not-full"), { ...NEW, config: { autonomy: "auto" } }],
    "a run that is PAUSED": [blocked("run-paused"), {}, pausedRun],
    "a run of another harness": [blocked("foreign-owner"), {}, (r) => start(r, "codex")],
    "a group that a human must merge": [blocked("group-manual"), { ...NEW, spec: { plans: [{ id: A, group: "g" }, { id: B, group: "g" }, { id: C, deps: [B] }], groups: { g: { merge: "manual" } } } }],
    "a new spec and a changed file": [["E_BAD_BASE"], NEW, (r) => r.write("src/app.js", "export const version = 9;\n")],
    "a new spec and tests that fail": [blocked("tests-fail"), NEW, (r) => r.failTests()],
    "a new spec on a group merge that was never verified": [["E_MERGE_UNVERIFIED"], NEW, unverifiedMerge],
    "a protected branch": [["E_BAD_BASE"], NEW, (r) => gitRun(r.root, ["checkout", "-q", "main"])],
    "a branch of publish.protectedBranches": [["E_BAD_BASE"], { ...NEW, config: { publish: { mode: "allow", protectedBranches: [BRANCH] } } }],
    "the default branch of GitHub, which nothing else protects": [["E_BAD_BASE"], NEW, (r) => r.gh.set({ defaultBranch: BRANCH })],
    "a detached HEAD": [["E_BAD_BASE"], NEW, (r) => gitRun(r.root, ["checkout", "-q", "--detach"])],
    "a damaged run.json in this checkout": [["E_STATE_CORRUPT"], {}, (r) => r.write(".swarm/current/run.json", "{")],
    "an invalid spec": [["E_PLAN_INVALID"], NEW, (r) => commitFile(r.root, `${planRel(B)}/plan.json`, "{}\n")],
    "several plans without a spec.json": [["E_PLAN_INVALID"], NEW, (r) => {
      gitRun(r.root, ["rm", "-q", `${SPEC_REL}/spec.json`]);
      gitRun(r.root, ["commit", "-q", "-m", "no spec.json"]);
    }],
    "gh without a login": [blocked("gh-auth"), {}, (r) => r.gh.set({ auth: false })],
    "no gh": [blocked("gh-missing"), {}, (r) => fs.rmSync(path.join(r.bin, "gh"))],
    "no claude": [blocked("claude-missing"), NEW, (r) => fs.rmSync(path.join(r.bin, "claude"))],
    "the spec in a linked worktree": [["E_BAD_BASE"], {}, (r) => r.worktree("feat/linked"), (r) => ({ args: [path.join(r.dir, "feat_linked", SPEC_REL), "--as", "claude"] })],
    "a run of another spec in this checkout": [["E_RUN_EXISTS"], {}, (r) => {
      anotherSpec(r);
      ok(runSwarmCli(["start", `docs/specs/${OTHER}/plans/${A}`, "--as", "claude", "--json"], { cwd: r.root }));
    }],
    "a system where the marked test process cannot be found": [blocked("process-scan"), {}, null, () => ({
      spawn: (program, argv, options) => realSpawn(program, argv, { ...options, env: { ...options?.env, SWARM_SESSION_ID: undefined } })
    })]
  };
  for (const [name, [[code, reason], options, change, how]] of Object.entries(rows)) {
    test(`AC-1 (TC-01): ${name} → ${reason ?? code}`, REAL, async (t) => {
      const r = await setup(t, options);
      change?.(r);
      const state = () => [listFilesRecursive(r.at(".swarm")).map((f) => [f, readText(f)]), sha(r.root)];
      const before = state();
      const res = await auto(r, how?.(r));
      assert.deepEqual([res.result.ok, res.result.code, res.exitCode], [false, code, 2], res.text);
      if (reason) assert.equal(res.result.details.reason, reason, res.text);
      assert.deepEqual([res.sessions.length, res.finishes.length], [0, 0], "nothing was started");
      if (code === "E_HUMAN_REQUIRED" || reason === "claude-missing") assert.deepEqual(state(), before, "nothing changed");
      // The tests of the repo may run after the question, because they take long.
      if (code !== "E_HUMAN_REQUIRED" && reason !== "tests-fail") assert.deepEqual(res.io.prompts, [], "refused before the question");
      assert.equal(fs.existsSync(r.autoFile("baseline.json")), options !== NEW && options.baseline !== false, "a new spec is not approved");
      nothingLeft(r);
    });
  }

  const usage = {
    "--as agy": [SPEC_REL, "--as", "agy"],
    "no --as": [SPEC_REL],
    "no spec folder": ["--as", "claude"],
    ...Object.fromEntries([["--max-hours", ["0", "169", "1.5", "x"]], ["--max-sessions", ["0", "101"]], ["--max-stalled", ["0", "21"]]].flatMap(([flag, values]) => values.map((v) => [`${flag} ${v}`, [...AS, flag, v]])))
  };
  test("AC-1 (TC-01): Windows and wrong usage → exit code 64", async (t) => {
    const r = await setup(t);
    for (const [name, how] of [["Windows", { platform: "win32" }], ...Object.entries(usage).map(([n, args]) => [n, { args }])]) {
      const res = await auto(r, how);
      assert.deepEqual([res.exitCode, res.result.code, res.sessions.length], [64, "E_USAGE", 0], name);
    }
  });
  test("AC-1: the largest limits are allowed", REAL, async (t) => {
    const r = await setup(t);
    const res = await auto(r, { args: [...AS, "--max-hours", "168", "--max-sessions", "100", "--max-stalled", "20"], io: makeMockIo(["no"]) });
    assert.equal(res.result.code, "E_HUMAN_REQUIRED", res.text);
  });
});

describe("AC-1: the start", () => {
  test("AC-1: a new spec → the summary, one run of its tests, a baseline, and then the session", REAL, async (t) => {
    const r = await setup(t, { baseline: false, config: { defaultBranch: "develop", finish: { level: "merge", checks: ["Test"] } } });
    const head = sha(r.root);
    let atStart;
    const act = () => {
      atStart = r.baseline();
    };
    const res = await auto(r, { args: [...AS, "--max-hours", "17", "--max-sessions", "1", "--max-stalled", "6"], sessions: [{ act }] });
    ended(r, res, { exit: 3, sessions: 1 });
    assert.equal(atStart?.startCommit, head, "the baseline was there before the session");
    assert.deepEqual(r.tests(), ["config"]);
    const shown = [...res.io.output, ...res.io.prompts].join("\n");
    for (const part of [/\b17\b/, /\b1\b/, /\b6\b/, /\bmerge\b/, /\bdevelop\b/, /\bauto\b/, /usage|overage/i, new RegExp(SPEC)]) assert.match(shown, part);
    r.gh.calls(); // throws when gh was misused
  });

  /** Starts with these settings and answers "no". Returns what was shown before the question. */
  async function shownBefore(t, config, args = AS) {
    const r = await setup(t, { baseline: false, config });
    const io = makeMockIo();
    let shown = null;
    io.readLine = async () => {
      shown = io.output.join("");
      return "no";
    };
    const res = await auto(r, { args, io });
    assert.deepEqual([res.result.code, res.sessions.length, res.finishes.length, r.tests(), r.baseline()], ["E_HUMAN_REQUIRED", 0, 0, [], null], "nothing has started");
    return shown ?? assert.fail(res.text);
  }
  const RELEASE = { level: "release", checks: ["Test"], release: [["npm", "run", "ship", "--", "--note", "first try"], ["node", "tools/announce.mjs", "--all"]] };

  test("AC-1: what the human confirms: spec, branches, level, every release command, limits, mode, the wait for checks, the open terminal", REAL, async (t) => {
    const shown = await shownBefore(t, { defaultBranch: "develop", publish: { mode: "allow" }, finish: RELEASE }, [...AS, "--max-hours", "17", "--max-sessions", "43", "--max-stalled", "19"]);
    const facts = {
      "the spec folder": new RegExp(SPEC_REL),
      "the work branch": new RegExp(BRANCH),
      "the base branch": /\bdevelop\b/,
      "the level": /level[^\n]*\brelease\b/i,
      "max-hours": /\b17\b[^\d\n]*hour/i,
      "max-sessions": /\b43\b[^\d\n]*session/i,
      "max-stalled": /\b19\b[^\d\n]*progress/i,
      "the permission mode": /permission[^\n]*\bauto\b/i,
      "it waits for green checks on a draft": /wait[^\n]*green[^\n]*draft/i,
      "the terminal stays open": /terminal[^\n]*\bopen\b|\bopen\b[^\n]*terminal/i,
      "every release command in full, in order, with the argument that has a space in quotes": /npm\W+run\W+ship\W+--\W+--note\W+(["'])first try\1[^]*\n[^\n]*node\W+tools\/announce\.mjs\W+--all/
    };
    for (const [name, part] of Object.entries(facts)) assert.match(shown, part, name);
  });
  test("AC-1: before the question, the reason why finish will end lower is named; at level draft-pr no release command is shown", REAL, async (t) => {
    assert.match(await shownBefore(t, { publish: { mode: "pr-only" }, finish: RELEASE }), /publish.?mode/i);
    assert.doesNotMatch(await shownBefore(t, { publish: { mode: "allow" }, finish: { ...RELEASE, level: "draft-pr" } }), /first try|announce/);
  });

  test("AC-1: a variable that makes Claude Code use paid API access → the summary names it, never its value; an empty one is not named", REAL, async (t) => {
    const r = await setup(t);
    const NAMES = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"];
    for (const set of [[NAMES[0]], [NAMES[1]], []]) {
      const env = { ...r.env, ...Object.fromEntries(NAMES.map((name) => [name, set.includes(name) ? "secret-value-1" : ""])) };
      const io = makeMockIo();
      let shown = null;
      io.readLine = async (prompt) => {
        shown = [...io.output, prompt].join("\n");
        return "no";
      };
      const res = await auto(r, { env, io });
      assert.deepEqual(NAMES.filter((name) => shown?.includes(name)), set, shown);
      assert.doesNotMatch(`${shown}${io.output.join("")}${res.text}`, /secret-value/);
    }
  });

  test("AC-1: a new spec, and the config has no test command → that of a closed plan runs, not those of open plans", REAL, async (t) => {
    const r = await setup(t, { baseline: false, config: { verify: undefined }, plans: { [A]: "closed" }, verify: { [A]: finalTest("a"), [B]: [process.execPath, "not-written-yet.mjs"] } });
    ended(r, await auto(r, { args: [...AS, "--max-sessions", "1"] }), { exit: 3, sessions: 1 });
    assert.deepEqual(r.tests(), ["a"]);
  });
  test("AC-1: a new spec, the config has no test command, and no plan is closed → npm test", REAL, async (t) => {
    const r = await setup(t, { baseline: false, config: { verify: undefined }, verify: { [B]: [process.execPath, "not-written-yet.mjs"] } });
    fs.writeFileSync(path.join(r.bin, "npm"), '#!/bin/sh\necho "npm $*" >> "$FINAL_LOG"\n', { mode: 0o755 });
    ended(r, await auto(r, { args: [...AS, "--max-sessions", "1"] }), { exit: 3, sessions: 1 });
    assert.deepEqual(r.tests(), ["npm test"]);

    const failing = await setup(t, { baseline: false, config: { verify: undefined } });
    fs.writeFileSync(path.join(failing.bin, "npm"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const res = await auto(failing);
    assert.deepEqual([res.exitCode, reasonOf(res), res.sessions.length], [2, "tests-fail", 0], res.text);
    assert.match(res.text, /verify\.test/, "it names the setting that is missing");
  });

  test("AC-1: the branch changes while the question is open → exit code 2, and no session on a branch that nobody confirmed", REAL, async (t) => {
    const r = await setup(t);
    const readLine = async () => {
      gitRun(r.root, ["checkout", "-q", "-b", "feat/other"]);
      return SPEC;
    };
    const res = await auto(r, { io: { ...makeMockIo(), readLine } });
    assert.deepEqual([res.exitCode, res.result.ok, res.sessions.length, res.finishes.length], [2, false, 0, 0], res.text);
    nothingLeft(r);
  });
  test("AC-1: the branch changes while the tests of a new spec run → E_BAD_BASE, no session, and no baseline", REAL, async (t) => {
    const SWITCH = 'require("node:child_process").execFileSync("git", ["checkout", "-q", "-b", "feat/other"])';
    const r = await setup(t, { baseline: false, config: { verify: { test: [process.execPath, "-e", SWITCH], timeoutSec: 60 } } });
    const res = await auto(r);
    assert.equal(gitRun(r.root, ["symbolic-ref", "--short", "HEAD"]).stdout.trim(), "feat/other", "the tests ran");
    assert.deepEqual([res.exitCode, res.result.code, res.sessions.length, res.finishes.length], [2, "E_BAD_BASE", 0, 0], res.text);
    assert.equal(r.baseline(), null);
    nothingLeft(r);
  });
  test("AC-1, AC-8: the branch changes during a session → exit code 2, no other session, and no finish when every plan is settled", REAL, async (t) => {
    for (const ids of [[], [A, B, C]]) {
      const r = await setup(t);
      const act = () => {
        ids.forEach((id) => r.finishPlan(id));
        gitRun(r.root, ["checkout", "-q", "-b", "feat/other"]);
      };
      ended(r, await auto(r, { sessions: [{ act }] }), { exit: 2, sessions: 1 });
      assert.match(r.report(), /feat\/other|branch/i);
    }
  });

  test("AC-1 (TC-02): a continued spec with half-written files of an active run, and tests that fail → accepted, the files stay", REAL, async (t) => {
    const r = await setup(t);
    ok(runSwarmCli(["start", planRel(A), "--as", "claude", "--json"], { cwd: r.root }));
    r.write(`src/${A}/half.js`, "export const ha");
    r.failTests();
    const state = () => [r.baseline(), readText(r.at(".swarm/current/run.json")), readText(r.at(`src/${A}/half.js`))];
    const before = state();
    ended(r, await auto(r, { args: [...AS, "--max-sessions", "1"] }), { exit: 3, sessions: 1 });
    assert.deepEqual(state(), before);
  });

  test("AC-1 (TC-11): an old halt and a commit by hand, but no changed plan → the summary shows its reason, and after the confirmation it is gone", REAL, async (t) => {
    const r = await setup(t);
    commitFile(r.root, "notes.txt", "mine\n"); // only a file or outcome of the spec refuses the start
    r.halt("the bank must open an account");
    const res = await auto(r, { args: [...AS, "--max-sessions", "1"] });
    ended(r, res, { exit: 3, sessions: 1 });
    assert.match(res.io.output.join(""), /the bank must open an account/);
    assert.equal(fs.existsSync(r.autoFile("halt.json")), false);
  });
  test("AC-1 (TC-11): an old halt and another text → the halt stays", REAL, async (t) => {
    const r = await setup(t);
    r.halt("the bank must open an account");
    assert.equal((await auto(r, { io: makeMockIo(["yes"]) })).result.code, "E_HUMAN_REQUIRED");
    assert.match(readText(r.autoFile("halt.json")), /the bank/);
  });
  test("AC-1 (TC-11): an old halt of a new spec whose tests fail → the halt stays", REAL, async (t) => {
    const r = await setup(t, { baseline: false });
    fs.mkdirSync(r.autoFile(""), { recursive: true });
    r.halt("the bank must open an account");
    r.failTests();
    const res = await auto(r);
    assert.deepEqual([res.exitCode, reasonOf(res), res.sessions.length], [2, "tests-fail", 0], res.text);
    assert.match(readText(r.autoFile("halt.json")), /the bank/);
  });
  test("AC-1, AC-4: a continued spec with a closed plan that nobody committed → settle commits it at the start, and the work goes on", REAL, async (t) => {
    const from = closable();
    const r = await setup(t, { from });
    const base = sha(r.root);
    ok(runSwarmCli(["close", "--token", from.token, "--json"], { cwd: r.root }));
    ended(r, await auto(r, { settle: "real" }), { exit: 0, sessions: 0, finishes: 1 });
    assert.equal(sha(r.root, "HEAD^"), base);
    assert.equal(gitRun(r.root, ["status", "--porcelain"]).stdout, "");
    assert.deepEqual(r.baseline().ledger, [{ commit: sha(r.root), kind: "settle", planId: DEMO }]);
  });
  test("AC-1 (TC-11): a handover says closed, but settle has no proof for it → E_BASELINE_CHANGED; an old halt stays", REAL, async (t) => {
    for (const halted of [false, true]) {
      const r = await setup(t);
      commitFile(r.root, `${planRel(B)}/handover.md`, "Outcome: closed\n");
      if (halted) r.halt("old");
      const res = await auto(r, { settle: "real" });
      assert.deepEqual([res.exitCode, res.result.code, res.sessions.length, res.finishes.length], [2, "E_BASELINE_CHANGED", 0, 0], res.text);
      assert.deepEqual(r.baseline().settled, []);
      if (halted) assert.match(readText(r.autoFile("halt.json")), /old/, "the halt stays");
      nothingLeft(r);
    }
  });
  for (const halted of [true, false]) {
    test(`AC-1 (TC-11): a changed plan ${halted ? "and an old halt" : "without a halt"} → E_BASELINE_CHANGED, which names spec approve`, REAL, async (t) => {
      const r = await setup(t);
      if (halted) r.halt("old");
      fs.appendFileSync(r.at(`${planRel(B)}/plan.md`), "more\n");
      const res = await auto(r);
      assert.deepEqual([res.exitCode, res.result.code, res.sessions.length], [2, "E_BASELINE_CHANGED", 0], res.text);
      assert.match(res.text, /spec approve/);
      if (halted) assert.match(readText(r.autoFile("halt.json")), /old/, "the halt stays");
    });
  }
});

// --- AC-2 ---

describe("AC-2: the session", () => {
  test("AC-2 (TC-03): the command, the folder, the environment, session.json before the start, and the logs", REAL, async (t) => {
    const r = await setup(t);
    const env = { ...r.env, AGENT_SWARM_ALLOW_PUBLISH: "1", SWARM_ROLE: "code-agent", SWARM_TASK: "t-1", KEPT: "yes" };
    const res = await auto(r, { cwd: r.at("docs"), args: [`specs/${SPEC}`, "--as", "claude", "--max-stalled", "2"], env });
    ended(r, res, { exit: 3, sessions: 2 });
    const starts = r.claude.starts();
    for (const [i, start] of starts.entries()) {
      const { stored } = res.sessions[i];
      assert.deepEqual(start.args.toSpliced(1, 1), ["-p", "--permission-mode", "auto", "--permission-prompts", "none", "--output-format", "stream-json", "--verbose"]);
      const [, spec] = /^\/agent-swarm (.+)$/.exec(start.args[1]) ?? [];
      assert.equal(path.resolve(r.root, spec ?? ""), r.at(SPEC_REL), start.args[1]);
      assert.equal(start.cwd, r.root);
      const names = ["SWARM_UNATTENDED", "CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS", "KEPT", "AGENT_SWARM_ALLOW_PUBLISH", "SWARM_ROLE", "SWARM_TASK"];
      assert.deepEqual(names.map((name) => start.env[name]), ["1", "0", "yes", undefined, undefined, undefined]);
      assert.match(start.env.SWARM_SESSION_ID, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
      assert.equal(stored?.id, start.env.SWARM_SESSION_ID, "session.json is written before the session starts");
      assert.ok(!Number.isNaN(Date.parse(stored.startedAt)));
      if (start.pgid !== null) assert.equal(start.pgid, start.pid, "its own process group");
      assert.equal(readText(r.autoFile(`session-${i + 1}.ndjson`)), DEFAULT.map((s) => `${JSON.stringify(s.out)}\n`).join(""));
      assert.ok(fs.existsSync(r.autoFile(`session-${i + 1}.err`)));
    }
    assert.notEqual(starts[0].env.SWARM_SESSION_ID, starts[1].env.SWARM_SESSION_ID);
  });

  test("AC-2 (TC-03): the first event names the mode default → the session is ended at once, with its child, and auto stops", REAL, async (t) => {
    const r = await setup(t);
    const res = await auto(r, { sessions: [{ steps: [{ leave: r.file("child") }, out(EV.init("default")), { hang: true }] }] });
    ended(r, res, { exit: 2, sessions: 1, reason: "permission-mode" });
    assert.match(resultText(r, "permission-mode"), /permission mode/i);
    assert.deepEqual(r.claude.ended(), []);
  });
  test("AC-2: a session that ends without the event → auto stops", REAL, async (t) => {
    const r = await setup(t);
    ended(r, await auto(r, { sessions: [{ steps: [{ raw: "error: unknown option\n" }, { exit: 1 }] }] }), { exit: 2, sessions: 1, reason: "permission-mode" });
  });
  test("AC-2: a session that ends without the event because of the quota → auto waits and goes on", REAL, async (t) => {
    const r = await setup(t);
    const res = await auto(r, { args: [...AS, "--max-sessions", "1"], sessions: [{ steps: refused(T0 + HOUR).slice(1) }] });
    ended(r, res, { exit: 3, sessions: 2 });
  });
});

// --- AC-3 ---

describe("AC-3: no process outlives its session", () => {
  test("AC-3 (TC-04): children in groups of their own, one that ignores SIGTERM → both are gone before the next session", REAL, async (t) => {
    const r = await setup(t);
    const [polite, stubborn] = [r.file("polite"), r.file("stubborn")];
    let alive = null;
    const act = () => {
      alive = r.claude.pids().filter(isAlive);
    };
    const res = await auto(r, { args: [...AS, "--max-stalled", "2"], sessions: [{ steps: [...DEFAULT, { leave: polite }, { leave: stubborn, stubborn: true }] }, { act }] });
    ended(r, res, { exit: 3, sessions: 2 });
    assert.equal(r.claude.pids().length, 4, "the first session had two children");
    assert.deepEqual(alive, []);
    assert.match(readText(polite), /^\.+terminated$/, "SIGTERM came before SIGKILL");
  });

  test("AC-3: a process that cannot be ended → process-left, and no other session", REAL, async (t) => {
    const r = await setup(t);
    const child = () => r.claude.pids()[1];
    t.mock.method(process, "kill", (pid, signal) => (signal !== 0 && Math.abs(pid) === child() ? true : kill(pid, signal)));
    const res = await auto(r, { sessions: [{ steps: [...DEFAULT, { leave: r.file("child") }] }] });
    assert.ok(isAlive(child()));
    assert.deepEqual([res.exitCode, reasonOf(res), res.sessions.length, res.finishes.length], [2, "process-left", 1, 0], res.text);
    assert.match(r.report(), /process-left/);
  });

  test("AC-3: a hanging session whose environment does not show its id → it is ended all the same, and process-left without another session", REAL, async (t) => {
    const r = await setup(t);
    const startClaude = (program, argv, options) => realSpawn(program, argv, { ...options, env: { ...options.env, SWARM_SESSION_ID: undefined } });
    const res = await auto(r, { startClaude, sessions: [{ steps: [{ stubborn: true }, ...DEFAULT, { quiet: 200 }] }] });
    assert.deepEqual(r.claude.pids().filter(isAlive), [], "the watcher started it, so it can end it");
    assert.deepEqual([res.exitCode, reasonOf(res), res.sessions.length, res.finishes.length], [2, "process-left", 1, 0], res.text);
    assert.match(r.report(), /process-left/);
    assert.equal(fs.existsSync(r.autoFile("watch.lock")), false);
  });

  test("AC-3: SIGINT while a session without a visible id is ended → exit code 130, and the report still warns of what it may have left", REAL, async (t) => {
    const r = await setup(t);
    const startClaude = (program, argv, options) => realSpawn(program, argv, { ...options, env: { ...options.env, SWARM_SESSION_ID: undefined } });
    const others = process.listeners("SIGINT"); // the test runner has one, too
    let sent = false;
    const onWork = ({ clock, ms }) => {
      if (sent || ms >= 30_000 || clock.ms < T0 + HOUR) return; // short sleeps after an hour of silence: the session is being ended
      sent = true;
      for (const listener of process.listeners("SIGINT").filter((l) => !others.includes(l))) listener("SIGINT", 2);
    };
    const res = await auto(r, { startClaude, onWork, sessions: [{ steps: [{ stubborn: true }, ...DEFAULT, { quiet: 200 }] }] });
    assert.equal(sent, true);
    ended(r, res, { exit: 130, sessions: 1 });
    assert.match(r.report(), /process-left|may still run/);
  });

  test("AC-3: a session of an earlier watcher of another spec in this checkout → gone before the question; a damaged session.json is noted and stops nothing", REAL, async (t) => {
    const r = await setup(t);
    const DAMAGED = "2026-12-20-damaged";
    r.write(`.swarm/auto/${DAMAGED}/session.json`, "{");
    const pid = await leftover(r, OTHER);
    const io = makeMockIo();
    io.readLine = async () => {
      assert.equal(isAlive(pid), false, "gone before the question");
      return SPEC;
    };
    ended(r, await auto(r, { io, args: [...AS, "--max-sessions", "1"] }), { exit: 3, sessions: 1 });
    assert.ok(`${io.output.join("")}${r.report()}`.includes(DAMAGED), "the damaged file is named");
  });
  test("AC-3: a session of an earlier watcher → its processes are gone before the question, however this start ends", REAL, async (t) => {
    /** name: [the options of `setup`, what to change then, what the human does at the question, the expected end] */
    const NO = "nobody may be asked";
    const ways = {
      "a wrong text": [{}, null, () => "no", "E_HUMAN_REQUIRED"],
      "Ctrl-C at the question": [{}, null, () => Promise.reject(Object.assign(new Error("Aborted with Ctrl+C"), { name: "AbortError", code: "ABORT_ERR" })), "SIGINT"],
      "a dirty tree": [{ baseline: false }, (r) => r.write("src/app.js", "changed\n"), NO, "E_BAD_BASE"],
      "a run that is PAUSED": [{}, pausedRun, NO, "run-paused"]
    };
    for (const [name, [options, change, answer, expected]] of Object.entries(ways)) {
      const r = await setup(t, options);
      change?.(r);
      const pid = await leftover(r);
      let asked = false;
      const readLine = async () => {
        if (answer === NO) assert.fail(NO);
        assert.equal(isAlive(pid), false, `${name}: gone before the question`);
        asked = true;
        return answer();
      };
      const res = await auto(r, { io: { ...makeMockIo(), readLine } });
      assert.ok([reasonOf(res), res.result.code].includes(expected), `${name}: ${res.text}`);
      assert.equal(asked, answer !== NO, name);
      assert.equal(res.sessions.length, 0, name);
      assert.equal(isAlive(pid), false, name);
      nothingLeft(r);
    }
  });
  test("AC-3: a session of an earlier watcher: without a terminal it is left alone; when it cannot be ended → process-left before the question", REAL, async (t) => {
    const r = await setup(t);
    const pid = await leftover(r);
    const res = await auto(r, { io: makeMockIo([SPEC], { isTTY: false }) });
    assert.deepEqual([res.result.code, isAlive(pid)], ["E_HUMAN_REQUIRED", true], res.text);

    t.mock.method(process, "kill", (target, signal) => (signal !== 0 && Math.abs(target) === pid ? true : kill(target, signal)));
    const next = await auto(r);
    assert.deepEqual([next.exitCode, reasonOf(next), next.sessions.length], [2, "process-left", 0], next.text);
    assert.deepEqual(next.io.prompts, []);
    assert.equal(fs.existsSync(r.autoFile("watch.lock")), false);
  });

  test("AC-3: session.json with an empty id → a process with an empty SWARM_SESSION_ID stays alive", REAL, async (t) => {
    const r = await setup(t);
    const pid = await leftover(r, SPEC, "");
    // Broken code may hit only the process of this test, not others that have an empty id, too.
    t.mock.method(process, "kill", (target, signal) => (signal === 0 || Math.abs(target) === pid ? kill(target, signal) : true));
    await auto(r, { io: makeMockIo(["no"]) });
    assert.equal(isAlive(pid), true);
    await endSession({ sleep: () => delay(20) }, "");
    await delay(100);
    assert.equal(isAlive(pid), true);
  });

  // The tests before the first session; each command has an id of its own or not, but none may leave a process.
  for (const [name, options, ran] of [["the test command", {}, ["config"]], ["each of several test commands", { config: { verify: undefined }, plans: { [A]: "closed", [B]: "closed" }, verify: { [A]: finalTest("a"), [B]: finalTest("b") } }, ["a", "b"]]]) {
    test(`AC-3: ${name} of a new spec passes and leaves a process behind → it is gone before the first session`, REAL, async (t) => {
      const r = await setup(t, { baseline: false, ...options });
      r.testsLeave();
      let alive = null;
      const act = () => {
        alive = r.testChildren().filter(isAlive);
      };
      ended(r, await auto(r, { args: [...AS, "--max-sessions", "1"], sessions: [{ act }] }), { exit: 3, sessions: 1 });
      assert.deepEqual([r.tests(), r.testChildren().length], [ran, ran.length]);
      assert.deepEqual(alive, []);
    });
  }

  test("AC-3, AC-9 (TC-04): kill -9 on the watcher → the next start ends the old session and its child first, and continues", REAL, async (t) => {
    const r = await setup(t);
    const watcher = drive(r, { sessions: [[...DEFAULT, { leave: r.file("child") }, { hang: true }]] });
    await until(watcher, "the session works", () => fs.existsSync(r.file("child")));
    watcher.child.kill("SIGKILL");
    await watcher.done;
    const old = r.claude.pids();
    assert.deepEqual(old.map(isAlive), [true, true], "they outlived the watcher");
    const before = r.baseline();
    let alive = null;
    const act = () => {
      alive = old.filter(isAlive);
    };
    ended(r, await auto(r, { args: [...AS, "--max-stalled", "1"], sessions: [{ act }] }), { exit: 3, sessions: 1 });
    assert.deepEqual(alive, []);
    assert.deepEqual(r.baseline(), before);
  });
});

// --- AC-4 ---

describe("AC-4: the state of the repo counts, not what the session says", () => {
  test('AC-4 (TC-05): exit code 0 and "all done" three times without progress → the end, finish is not called', REAL, async (t) => {
    const r = await setup(t);
    ended(r, await auto(r), { exit: 3, sessions: 3, stalled: 3, reason: "max-stalled" });
    assert.match(resultText(r, "max-stalled"), /\b3\b[^\d\n]*progress/i);
  });

  test("AC-4 (TC-05): killed between close and settle, with a leftover index.lock → the watcher commits the plan itself, then finishes", REAL, async (t) => {
    const from = closable();
    const r = await setup(t, { from });
    const base = sha(r.root);
    const act = () => {
      ok(runSwarmCli(["close", "--token", from.token, "--json"], { cwd: r.root }));
      r.write(".git/index.lock", "");
    };
    const res = await auto(r, { settle: "real", sessions: [{ act, steps: [out(EV.init()), out(EV.tool()), { exit: 1 }] }] });
    ended(r, res, { exit: 0, sessions: 1, finishes: 1 });
    assert.equal(sha(r.root, "HEAD^"), base);
    assert.equal(gitRun(r.root, ["status", "--porcelain"]).stdout, "");
    assert.deepEqual(r.baseline().ledger, [{ commit: sha(r.root), kind: "settle", planId: DEMO }]);
  });

  test("AC-4: settle runs after the session in every checkout of the spec, and its refusal is not the end but in the report", REAL, async (t) => {
    const r = await setup(t);
    const tree = r.worktree(`swarm/${SPEC}/${B}`);
    r.worktree("feat/other"); // it has the files of the spec, but does not belong to it: a human may work there
    const res = await auto(r, {
      args: [...AS, "--max-stalled", "2"],
      settle: { exitCode: 2, result: { ok: false, code: "E_STATE_CORRUPT", message: "run.json is damaged", details: { reason: "damaged" } } }
    });
    ended(r, res, { exit: 3, sessions: 2 });
    for (const n of [1, 2]) {
      const dirs = new Set(res.settles.filter((s) => s.after === n).map((s) => path.resolve(s.ctx.cwd ?? r.root, s.args[0])));
      assert.deepEqual([...dirs].sort(), [r.at(SPEC_REL), path.join(tree, SPEC_REL)].sort(), `after session ${n}`);
    }
    assert.match(r.report(), /E_STATE_CORRUPT|run\.json is damaged/);
  });

  /** Each one returns the repo and an act that is progress. */
  const progress = {
    "a plan was parked": async (t) => {
      const r = await setup(t);
      return [r, () => r.finishPlan(B, "parked")];
    },
    "a task was done in a linked worktree": async (t) => {
      const r = await setup(t, { from: onePlan() });
      const tree = r.worktree("swarm/other");
      const token = startDemo(tree);
      return [r, () => seedRed(tree, token)];
    },
    "a review gave a verdict": async (t) => {
      const r = await setup(t, { from: closable() });
      const file = r.at(".swarm/current/reviews/spec.md");
      const text = fs.readFileSync(file, "utf8");
      fs.rmSync(file);
      return [r, () => fs.writeFileSync(file, text)];
    }
  };
  for (const [name, prepare] of Object.entries(progress)) {
    test(`AC-4, AC-6: ${name} → progress, so the count of stalled sessions begins again`, REAL, async (t) => {
      const [r, act] = await prepare(t);
      const res = await auto(r, { args: [...AS, "--max-stalled", "2"], sessions: [{}, { act }] });
      ended(r, res, { exit: 3, sessions: 4, stalled: 2 });
    });
  }
});

// --- AC-5 and AC-6 ---

describe("AC-5: waiting for the quota", () => {
  test("AC-5, AC-6: the quota ends the work → a wait of one-minute steps until 2 minutes after the reset; the session counts, but not as stalled", REAL, async (t) => {
    const r = await setup(t);
    const res = await auto(r, { args: [...AS, "--max-stalled", "1"], sessions: [{ steps: cutOff(T0 + 2 * HOUR) }] });
    ended(r, res, { exit: 3, sessions: 2, stalled: 1 });
    assert.equal(res.result.sessions, 2);
    assert.deepEqual(gaps(res), [122]);
    assert.ok(res.sleeps.every((ms) => ms <= MIN), "no step is longer than a minute");
  });
  test("AC-5: the quota returns after the deadline → the end at once", REAL, async (t) => {
    const r = await setup(t);
    const res = await auto(r, { args: [...AS, "--max-hours", "2"], sessions: [{ steps: cutOff(T0 + 3 * HOUR) }] });
    ended(r, res, { exit: 3, sessions: 1, reason: "quota-after-deadline" });
    assert.match(resultText(r, "quota-after-deadline"), /quota/i);
    assert.ok(res.clock.ms < T0 + 2 * MIN, "it did not wait");
  });
  test("AC-5, AC-6 (TC-06): refused at once five times without a time → 15, 30, 60, 60, 60 minutes, and none counts as a session", REAL, async (t) => {
    const r = await setup(t);
    const res = await auto(r, { args: [...AS, "--max-sessions", "1"], sessions: Array(5).fill({ steps: refused() }) });
    ended(r, res, { exit: 3, sessions: 6 });
    assert.equal(res.result.sessions, 1);
    assert.deepEqual(gaps(res), [15, 30, 60, 60, 60]);
  });
  test("AC-5: a session works between refusals without a time → the waits begin again: 15, 30, work, 15 minutes", REAL, async (t) => {
    const r = await setup(t);
    const no = { steps: refused() };
    const res = await auto(r, { args: [...AS, "--max-sessions", "2"], sessions: [no, no, {}, no] });
    ended(r, res, { exit: 3, sessions: 5 });
    assert.deepEqual(gaps(res), [15, 30, 0, 15]);
  });
  test("AC-5: the last line of the stream is a refusal without a line end → it counts: a wait until the reset, and no session is counted", REAL, async (t) => {
    const r = await setup(t);
    const steps = [out(EV.init()), { raw: JSON.stringify(EV.limit("rejected", T0 + HOUR)) }, { exit: 1 }];
    const res = await auto(r, { args: [...AS, "--max-sessions", "1"], sessions: [{ steps }] });
    ended(r, res, { exit: 3, sessions: 2 });
    assert.deepEqual([res.result.sessions, gaps(res)], [1, [62]]);
  });
  test("AC-5 (TC-08): the clock jumps by 8 hours during a wait → it goes on at once", REAL, async (t) => {
    const r = await setup(t);
    const onSleep = ({ clock, count }) => {
      if (count === 3) clock.ms += 8 * HOUR;
    };
    const res = await auto(r, { args: [...AS, "--max-stalled", "1"], sessions: [{ steps: cutOff(T0 + 3 * HOUR) }], onSleep });
    ended(r, res, { exit: 3, sessions: 2 });
    assert.ok(res.sessions[1].at < T0 + 8 * HOUR + 5 * MIN);
    assert.ok(res.sleeps.length < 10, `${res.sleeps.length} steps`);
  });
  test("AC-5, AC-9: a halt during a wait → no other session, and the report names its reason and spec approve", REAL, async (t) => {
    const r = await setup(t);
    const onSleep = ({ count }) => {
      if (count === 3) r.halt("a human stopped it");
    };
    const res = await auto(r, { sessions: [{ steps: cutOff(T0 + 3 * HOUR) }], onSleep });
    ended(r, res, { exit: 2, sessions: 1 });
    assert.ok(res.clock.ms < T0 + 10 * MIN, "it did not wait for the reset first");
    assert.match(r.report(), /a human stopped it/);
    assert.match(r.report(), /spec approve/);
  });
});

describe("AC-6: the limits", () => {
  test("AC-6 (TC-07): max-sessions is reached although each session made progress → the end", REAL, async (t) => {
    const r = await setup(t);
    const res = await auto(r, { args: [...AS, "--max-sessions", "2", "--max-stalled", "1"], sessions: [{ act: () => r.finishPlan(A) }, { act: () => r.finishPlan(C) }] });
    ended(r, res, { exit: 3, sessions: 2, stalled: 0, reason: "max-sessions" });
    assert.match(resultText(r, "max-sessions"), /\b2\b[^\d\n]*session/i);
  });
  test("AC-6: max-hours comes while a session still works → the session is stopped", REAL, async (t) => {
    const r = await setup(t);
    const busy = [out(EV.init()), { quiet: 50 }, out(EV.tool()), { quiet: 50 }, out(EV.tool()), { quiet: 50 }, out(EV.result())];
    const res = await auto(r, { args: [...AS, "--max-hours", "2"], sessions: [{ steps: busy }] });
    ended(r, res, { exit: 3, sessions: 1, reason: "max-hours" });
    assert.match(resultText(r, "max-hours"), /\b2\b[^\d\n]*hour/i);
    assert.deepEqual(r.claude.ended(), []);
    assert.equal(Math.floor((res.clock.ms - T0) / MIN), 120);
  });
  test("AC-6 (TC-07): the config changes during a session that settles every plan → config-changed, finish is not called", REAL, async (t) => {
    const r = await setup(t, { plans: { [A]: "closed" } });
    const act = () => {
      r.finishPlan(B, "parked");
      r.config({ finish: { level: "release" } });
    };
    ended(r, await auto(r, { sessions: [{ act }] }), { exit: 2, sessions: 1, reason: "config-changed" });
    assert.match(resultText(r, "config-changed"), /config/i);
  });
});

// --- AC-7 ---

describe("AC-7: when a session is stopped", () => {
  test("AC-7 (TC-09): silence, and it ignores SIGTERM → stopped after 60 minutes, and the next session starts", REAL, async (t) => {
    const r = await setup(t);
    const res = await auto(r, { args: [...AS, "--max-stalled", "2"], sessions: [{ steps: [out(EV.init()), { stubborn: true }, out(EV.tool()), { quiet: 200 }] }] });
    ended(r, res, { exit: 3, sessions: 2, stalled: 2 });
    assert.deepEqual([r.claude.ended(), gaps(res)], [[2], [60]]);
  });
  test("AC-7 (TC-09): 59 minutes of silence, any event, and 59 minutes again → not stopped", REAL, async (t) => {
    const r = await setup(t);
    const steps = [out(EV.init()), { quiet: 59 }, out({ type: "system", subtype: "task_progress" }), { quiet: 59 }, out(EV.result())];
    ended(r, await auto(r, { args: [...AS, "--max-sessions", "1"], sessions: [{ steps }] }), { exit: 3, sessions: 1 });
    assert.deepEqual(r.claude.ended(), [1]);
  });
  test("AC-7 (TC-09): 90 minutes of silence while the session itself waits for a reset after 2 hours → not stopped", REAL, async (t) => {
    const r = await setup(t);
    const steps = [...cutOff(T0 + 2 * HOUR).slice(0, 3), { quiet: 90 }];
    ended(r, await auto(r, { args: [...AS, "--max-sessions", "1"], sessions: [{ steps }] }), { exit: 3, sessions: 1 });
    assert.deepEqual(r.claude.ended(), [1]);
  });
  // Decision 15 of the plan: it hangs after the refusal. The reset is unknown or over by then, so the wait is 15 minutes.
  for (const [name, resetsAt, minutes] of [["60 minutes after a reset at minute 30", T0 + 30 * MIN, 90], ["60 minutes after its last event, because no reset time is known", undefined, 60]]) {
    test(`AC-7: a session that waits for quota and never goes on → stopped ${name}`, REAL, async (t) => {
      const r = await setup(t);
      const steps = [...cutOff(resetsAt).slice(0, 3), { quiet: 200 }];
      const res = await auto(r, { args: [...AS, "--max-stalled", "1"], sessions: [{ steps }] });
      ended(r, res, { exit: 3, sessions: 2, stalled: 1 });
      assert.deepEqual([r.claude.ended(), gaps(res)], [[2], [minutes + 15]]);
    });
  }
  const paid = EV.limit("allowed", T0 + HOUR, true);
  for (const [name, step] of [["", out(paid)], [", and an event that allows more comes with it", { raw: `${JSON.stringify(paid)}\n${JSON.stringify(EV.limit("allowed", T0 + HOUR))}\n` }]]) {
    test(`AC-7 (TC-09): paid usage${name} → stopped at once, then a wait until the reset, and it is not a stalled session`, REAL, async (t) => {
      const r = await setup(t);
      const steps = [out(EV.init()), out(EV.tool()), step, { hang: true }];
      const res = await auto(r, { args: [...AS, "--max-stalled", "1"], sessions: [{ steps }] });
      ended(r, res, { exit: 3, sessions: 2, stalled: 1 });
      assert.deepEqual([r.claude.ended(), gaps(res)], [[2], [62]]);
    });
  }
});

// --- AC-8 ---

describe("AC-8: when and how finish is called", () => {
  test("AC-8 (TC-12): closed, parked and blocked → finish once, as the watcher, although max-sessions is reached", REAL, async (t) => {
    const r = await setup(t, { plans: { [A]: "closed" } }); // 03-c depends on 02-b
    const res = await auto(r, { args: [...AS, "--max-sessions", "1", "--max-hours", "5"], sessions: [{ act: () => r.finishPlan(B, "parked") }] });
    ended(r, res, { exit: 0, sessions: 1, finishes: 1, reason: "finished" });
    assert.equal(res.result.ok, true);
    assert.equal(path.resolve(r.root, res.result.report), r.autoFile("report.md"));
    assert.deepEqual(res.result.finish, FINISHED.result);
    const [{ args, ctx, stored }] = res.finishes;
    assert.equal(path.resolve(ctx.cwd ?? r.root, args[0]), r.at(SPEC_REL));
    assert.deepEqual(args.slice(1), ["--json"]);
    assert.deepEqual([ctx.watcher, ctx.deadline], [true, T0 + 5 * HOUR]);
    assert.equal(ctx.now().getTime(), res.clock.ms, "the clock of the watcher");
    const id = ctx.env.SWARM_SESSION_ID;
    assert.ok(id && id !== res.sessions[0].env.SWARM_SESSION_ID, "an id of its own");
    assert.equal(stored.id, id, "stored first, so that a later start can end the final test");
    assert.match(r.report(), /pull\/1/);
  });
  test("AC-8 (TC-12): every plan is settled at the start → finish without any session", REAL, async (t) => {
    const r = await setup(t, { plans: { [A]: "closed", [B]: "closed", [C]: "closed" } });
    ended(r, await auto(r), { exit: 0, sessions: 0, finishes: 1 });
  });
  test("AC-8 (TC-12): the deadline passes during a release → its end counts", REAL, async (t) => {
    const r = await setup(t, { plans: { [A]: "closed", [B]: "parked" } });
    const finish = async (ctx, clock) => {
      for (let i = 0; i < 90; i++) await ctx.sleep(MIN);
      assert.ok(clock.ms > ctx.deadline);
      return RELEASED;
    };
    const res = await auto(r, { args: [...AS, "--max-hours", "1"], finish });
    ended(r, res, { exit: 0, sessions: 0, finishes: 1 });
    assert.equal(res.result.finish.released, true);
  });
  test("AC-8: finish refuses → exit code 2, and its code is in the result and in the report", REAL, async (t) => {
    const r = await setup(t, { plans: { [A]: "closed", [B]: "parked" } });
    const res = await auto(r, { finish: { exitCode: 73, result: { ok: false, code: "E_LOCK_BUSY", message: "Run lock is busy", details: { pid: 1 } } } });
    ended(r, res, { exit: 2, sessions: 0, finishes: 1 });
    assert.equal(res.result.ok, false);
    assert.match(res.text, /E_LOCK_BUSY/);
    assert.match(r.report(), /E_LOCK_BUSY/);
  });

  test("AC-8 (TC-10): each thing that keeps the spec open, one after the other → another session each time, then finish", REAL, async (t) => {
    const r = await setup(t, { plans: { [A]: "closed", [B]: "closed" }, spec: { plans: [{ id: A }, { id: B }, { id: C, group: "g" }] } });
    const member = r.worktree(`swarm/${SPEC}/${C}`);
    commitFile(member, `${planRel(C)}/handover.md`, "Outcome: closed\n", "close it in its worktree");
    const donor = await setup(t);
    ok(runSwarmCli(["start", planRel(A), "--as", "claude", "--json"], { cwd: donor.root }));
    const run = path.join(member, ".swarm/current");
    // The n-th act ends the n-th blocker and begins the next one.
    const blockers = ["the member of a group is closed, but not merged", "a handover is not committed", "a worktree has a run", "a group merge is not finished", "a worktree is being opened", "a group merge is not verified"];
    const acts = [
      () => r.write(`${planRel(C)}/handover.md`, "Outcome: closed\n"),
      () => {
        fs.cpSync(donor.at(".swarm/current"), run, { recursive: true });
        fs.rmSync(r.at(`${planRel(C)}/handover.md`));
        r.finishPlan(C);
      },
      () => {
        r.baseline((b) => void (b.merging = { group: "g", at: "2026-12-20T12:00:00.000Z" }));
        fs.rmSync(run, { recursive: true });
      },
      () => r.baseline((b) => Object.assign(b, { merging: null, opening: [C] })),
      () => {
        const commits = unverifiedMerge(r);
        r.baseline((b) => {
          b.opening = [];
          b.ledger.push(...commits.map((commit) => ({ commit, kind: "merge", planId: C })));
        });
      },
      () => gitRun(r.root, ["update-ref", "-d", UNVERIFIED])
    ];
    const res = await auto(r, { args: [...AS, "--max-stalled", "20"], sessions: acts.map((act) => ({ act })) });
    assert.equal(res.finishes[0]?.after, acts.length, `finish did not wait for: ${blockers[res.finishes[0]?.after]}; ${res.text}`);
    ended(r, res, { exit: 0, sessions: acts.length, finishes: 1 });
  });
});

// --- AC-9 and AC-10: the watcher in a process of its own, with the real clock ---

/**
 * Runs the watcher as if a human had typed the name. `mode` is what its `finish` does: "final-test" waits for a process that
 * `runArgv` started, as the final test; "release" has begun a release, whose command needs a second and does not carry the id;
 * "noted" only writes it down. `signalIn` is "checks" or the number of a call of `settle`, which is then the real one: the
 * first `git` after the confirmation, or in that call, sends SIGTERM to the watcher (see `signalFromGit`). out.json has `calls`
 * of `settle` and `finish` in order.
 * Writes out.json with the exit code, the result and the memory in bytes at the start and at its peak.
 */
const DRIVER = path.join(STORE, "drive.mjs");
const moduleUrl = (rel) => JSON.stringify(pathToFileURL(path.join(REPO_ROOT, rel)).href);
const HOLD = `const fs = require("node:fs");
const [file, ms] = process.argv.slice(1);
fs.writeFileSync(file + ".pid", String(process.pid));
setTimeout(() => fs.writeFileSync(file, "done"), Number(ms));`;
fs.writeFileSync(
  DRIVER,
  `import fs from "node:fs";
import path from "node:path";
import { run } from ${moduleUrl("scripts/lib/cmd/auto.mjs")};
import { runArgv } from ${moduleUrl("scripts/lib/proc.mjs")};
import { run as realSettle } from ${moduleUrl("scripts/lib/cmd/settle.mjs")};
import { once } from "node:events";
const { args, mode, signalIn, record } = JSON.parse(process.argv[2]);
const dir = process.env.FAKE_MARK;
const child = (name, ms, env) => runArgv([process.execPath, "-e", ${JSON.stringify(HOLD)}, path.join(dir, name), String(ms)], { env });
const calls = [];
const signalNow = () => fs.writeFileSync(path.join(dir, "signal"), "now");
const FINISH = {
  async noted() {
    calls.push("finish");
    return ${JSON.stringify(FINISHED)};
  },
  async "final-test"(args, ctx) {
    const { exit } = await child("final-test", 30000, ctx.env);
    return { exitCode: 2, result: { ok: false, code: "E_UNATTENDED_BLOCKED", message: "failed", details: { reason: "test-failed", exit } } };
  },
  async release(args, ctx) {
    const { SWARM_SESSION_ID, ...env } = ctx.env;
    fs.writeFileSync(record, JSON.stringify({ pushed: null, pr: null, madeReady: false, merged: null, release: { startedAt: "2026-12-20T12:00:00.000Z", done: 0, failed: null } }));
    await child("release", 1000, env);
    return ${JSON.stringify(RELEASED)};
  }
};
// VmHWM begins at 0 in each program, unlike maxRSS on Linux, which holds the one of the parent.
const memory = (name) => {
  const status = fs.existsSync("/proc/self/status") ? fs.readFileSync("/proc/self/status", "utf8") : "";
  return Number(new RegExp(name + ":\\\\s+(\\\\d+)").exec(status)?.[1] ?? process.resourceUsage().maxRSS) * 1024;
};
const before = memory("VmRSS");
// Really read, because then the code goes on in another phase of the event loop than after a promise.
const readLine = async () => {
  const [text] = await once(process.stdin, "data");
  if (signalIn === "checks") signalNow();
  return String(text);
};
const io = { isTTY: true, readLine, write() {} };
const settle = async (...given) => {
  calls.push("settle");
  if (!signalIn) return ${JSON.stringify(SETTLED)};
  if (calls.length === signalIn) signalNow();
  return realSettle(...given);
};
const { exitCode, result } = await run(args, { cwd: process.cwd(), env: process.env, io, settle, ...(mode ? { finish: FINISH[mode] } : {}) });
fs.writeFileSync(path.join(dir, "out.json"), JSON.stringify({ result, calls, before, peak: memory("VmHWM") }));
process.exitCode = exitCode;
`
);
/** A `git` first on PATH that sends SIGTERM to the process that started it, once, when the file `signal` has text. */
function signalFromGit(r) {
  const real = fs.realpathSync(path.join(process.env.PATH, "git")); // PATH is the one folder with the tools
  fs.writeFileSync(path.join(r.bin, "git"), `#!/bin/sh\nif [ -s "$FAKE_MARK/signal" ]; then : > "$FAKE_MARK/signal"; kill -TERM $PPID; fi\nexec '${real}' "$@"\n`, { mode: 0o755 });
}
/** `done` resolves to `{ code, stderr, result, calls, before, peak }`. */
function drive(r, { args = AS, sessions = [], mode, signalIn }) {
  r.claude.script(sessions);
  const child = realSpawn(process.execPath, [DRIVER, JSON.stringify({ args, mode, signalIn, record: r.autoFile("finish.json") })], { cwd: r.root, env: r.env, stdio: ["pipe", "ignore", "pipe"] });
  child.stdin.on("error", () => {}).end(SPEC); // it may end before it asks
  r.cleanup.push(() => child.kill("SIGKILL")); // does nothing when it has ended
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (text) => (stderr += text));
  const done = new Promise((resolve) => child.once("close", (code) => resolve({ code, stderr, ...JSON.parse(readText(r.file("out.json")) || "{}") })));
  return { child, done };
}

describe("AC-9: however auto ends", () => {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    test(`AC-9 (TC-13): ${signal} during a session → exit code 130, a report, nothing left; the next start continues`, REAL, async (t) => {
      const r = await setup(t);
      const before = r.baseline();
      const watcher = drive(r, { sessions: [[...DEFAULT, { leave: r.file("child") }, { hang: true }]] });
      await until(watcher, "the session works", () => fs.existsSync(r.file("child")));
      watcher.child.kill(signal);
      const res = await watcher.done;
      assert.equal(res.code, 130, res.stderr);
      assert.match(r.report(), new RegExp(signal));
      nothingLeft(r);
      assert.deepEqual(r.baseline(), before);
      if (signal !== "SIGINT") return;
      const next = await auto(r, { sessions: [{ act: () => [A, B, C].forEach((id) => r.finishPlan(id)) }] });
      ended(r, next, { exit: 0, sessions: 1, finishes: 1 });
      assert.equal(r.baseline().startCommit, before.startCommit);
    });
  }

  // Node runs a signal handler only between two turns of the event loop, and each call of git blocks it. Only a real signal shows that.
  for (const [name, options, sessions, settles] of [["a new spec → no start test, no baseline", { baseline: false }, 0, 0], ["a continued spec → no settle, no session", {}, 0, 0], ["settle after a session → no other session", {}, 1, 2], ["settle after a session that settled every plan → no finish", {}, 1, 2]]) {
    test(`AC-9 (TC-13): a real SIGTERM while git runs, ${sessions ? "in" : "in the checks after the confirmation of"} ${name}, exit code 130`, REAL, async (t) => {
      const r = await setup(t, options);
      signalFromGit(r);
      const watcher = drive(r, { mode: "noted", signalIn: sessions ? settles : "checks", sessions: [[...DEFAULT, { quiet: 1 }]] });
      if (sessions) {
        await until(watcher, "the session has done its work", () => fs.existsSync(r.claude.quiet));
        if (name.includes("every plan")) for (const id of [A, B, C]) r.finishPlan(id);
        fs.rmSync(r.claude.quiet); // now it ends
      }
      const res = await watcher.done;
      assert.equal(readText(r.file("signal")), "", "the signal was sent");
      assert.ok(fs.existsSync(r.file("signal")), "the signal was asked for");
      assert.deepEqual([res.code, res.result?.reason], [130, "SIGTERM"], res.stderr);
      assert.deepEqual([r.claude.starts().length, res.calls, r.tests()], [sessions, Array(settles).fill("settle"), []]);
      if (options.baseline === false) assert.deepEqual([r.baseline(), r.stored()], [null, null], "nothing was started, or its id would be stored");
      nothingLeft(r);
    });
  }

  /** Sends SIGINT while a child of `finish` runs. Returns what that child has written, "done" at its end. */
  async function interrupted(t, mode) {
    const r = await setup(t, { plans: { [A]: "closed", [B]: "parked" } });
    const watcher = drive(r, { mode });
    const pid = () => Number(readText(r.file(`${mode}.pid`)));
    r.cleanup.push(() => pid() && killOwn(r, pid()));
    await until(watcher, `the child of ${mode}`, pid);
    watcher.child.kill("SIGINT");
    const res = await watcher.done;
    assert.equal(res.code, 130, res.stderr);
    assert.equal(isAlive(pid()), false);
    assert.match(r.report(), /SIGINT/);
    nothingLeft(r);
    return readText(r.file(mode));
  }
  test("AC-9 (TC-13): SIGINT during the final test → it is ended, exit code 130, a report", REAL, async (t) => {
    assert.equal(await interrupted(t, "final-test"), "");
  });
  test("AC-8, AC-9 (TC-13): SIGINT during a release → the release ends first", REAL, async (t) => {
    assert.equal(await interrupted(t, "release"), "done");
  });

  test("AC-9 (TC-13): an exception while a session works → a report, and nothing left", REAL, async (t) => {
    const r = await setup(t);
    let failed = false;
    const onWork = () => {
      if (failed || !fs.existsSync(r.file("child"))) return;
      failed = true;
      throw new Error("boom");
    };
    const steps = [...DEFAULT, { leave: r.file("child") }, { hang: true }];
    // The contract does not say whether it returns or throws then.
    const res = await auto(r, { onWork, sessions: [{ steps }] }).catch((err) => assert.match(err.message, /boom/));
    assert.ok(failed, "the exception came while the session worked");
    assert.notEqual(res?.exitCode, 0);
    assert.match(r.report(), /boom/);
    nothingLeft(r);
  });

  test("AC-9 (TC-13): the report cannot be written → its text is shown instead, and nothing is left", REAL, async (t) => {
    const r = await setup(t);
    fs.mkdirSync(r.autoFile("report.md/x"), { recursive: true });
    const res = await auto(r, { args: [...AS, "--max-stalled", "1"] });
    assert.deepEqual([res.exitCode, res.sessions.length], [3, 1], res.text);
    assert.match(res.io.output.join(""), /Next command[^]*d3n-swarm auto/);
    nothingLeft(r);
  });
  test("AC-9 (TC-13): the disk is full while a session writes its log → a report, and nothing left", { ...REAL, skip: !fs.existsSync("/dev/full") && "needs /dev/full" }, async (t) => {
    const r = await setup(t);
    fs.symlinkSync("/dev/full", r.autoFile("session-1.ndjson"));
    // The contract does not say how it ends then, only that it ends in order.
    await auto(r, { args: [...AS, "--max-stalled", "1"], sessions: [{ steps: [...DEFAULT, { leave: r.file("child") }] }] }).catch((err) => assert.match(String(err.code), /ENOSPC|ELOOP|EEXIST/));
    assert.notEqual(r.report(), "");
    nothingLeft(r);
  });

  test("AC-9 (TC-14): a second watcher → exit code 73, and it leaves the lock and the session of the first alone", REAL, async (t) => {
    const r = await setup(t);
    const id = crypto.randomUUID();
    fs.writeFileSync(r.autoFile("session.json"), asText({ id, startedAt: new Date(T0).toISOString() }));
    const session = realSpawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { env: { ...r.env, SWARM_SESSION_ID: id }, stdio: "ignore" });
    r.cleanup.push(() => session.kill("SIGKILL"));
    await withRunLockAsync({ lockFile: r.autoFile("watch.lock") }, async () => {
      const lock = readText(r.autoFile("watch.lock"));
      const res = await auto(r);
      assert.deepEqual([res.exitCode, res.result.code, res.sessions.length], [73, "E_LOCK_BUSY", 0], res.text);
      assert.equal(readText(r.autoFile("watch.lock")), lock);
      assert.equal(r.stored().id, id);
      assert.ok(isAlive(session.pid));
    });
  });

  test("AC-9: a second watcher for another spec in the same checkout → exit code 73 while the first one runs without a run, and it starts afterwards", REAL, async (t) => {
    const r = await setup(t);
    anotherSpec(r);
    const first = drive(r, { sessions: [[...DEFAULT, { leave: r.file("child") }, { hang: true }]] });
    await until(first, "the session works", () => fs.existsSync(r.file("child")));
    assert.equal(fs.existsSync(r.at(".swarm/current")), false, "there is no run that could refuse the second one");
    const second = () => auto(r, { args: [`docs/specs/${OTHER}`, "--as", "claude", "--max-stalled", "1"], io: makeMockIo([OTHER]) });
    const res = await second();
    assert.deepEqual([res.exitCode, res.result.code, res.sessions.length], [73, "E_LOCK_BUSY", 0], res.text);
    assert.deepEqual(r.claude.pids().map(isAlive), [true, true], "the first session goes on");
    first.child.kill("SIGINT");
    assert.equal((await first.done).code, 130);
    const next = await second();
    assert.deepEqual([next.exitCode, next.sessions.length], [3, 1], next.text);
  });

  test("AC-9: the logs and the report are only for their owner", REAL, async (t) => {
    const r = await setup(t, { baseline: false });
    const umask = process.umask(0);
    try {
      ended(r, await auto(r, { args: [...AS, "--max-sessions", "1"] }), { exit: 3, sessions: 1 });
    } finally {
      process.umask(umask);
    }
    const mode = (name) => (fs.statSync(r.autoFile(name)).mode & 0o777).toString(8);
    const names = ["session-1.ndjson", "session-1.err", "start-test.log", "report.md"];
    assert.deepEqual(names.map((name) => [name, mode(name)]), names.map((name) => [name, "600"]));
  });

  test("AC-8, AC-9: a signal while finish works → finish sees that its time is over, so it does not begin a release", REAL, async (t) => {
    const r = await setup(t, { plans: { [A]: "closed", [B]: "parked" } });
    const others = process.listeners("SIGINT");
    const over = [];
    const finish = (ctx) => {
      over.push(ctx.now().getTime() >= ctx.deadline);
      for (const listener of process.listeners("SIGINT").filter((l) => !others.includes(l))) listener("SIGINT", 2); // only those of the watcher
      over.push(ctx.now().getTime() >= ctx.deadline);
      return { exitCode: 0, result: { ...FINISHED.result, level: "merge", wanted: "release", lowered: ["deadline"] } };
    };
    ended(r, await auto(r, { finish }), { exit: 130, sessions: 0, finishes: 1, reason: "SIGINT" });
    assert.deepEqual(over, [false, true]);
  });

  test("AC-8, AC-9: a signal after finish has released → the report does not ask to run auto again", REAL, async (t) => {
    const r = await setup(t, { plans: { [A]: "closed", [B]: "parked" } });
    const others = process.listeners("SIGINT");
    const finish = () => {
      for (const listener of process.listeners("SIGINT").filter((l) => !others.includes(l))) listener("SIGINT", 2);
      return RELEASED;
    };
    ended(r, await auto(r, { finish }), { exit: 130, sessions: 0, finishes: 1, reason: "SIGINT" });
    assert.doesNotMatch(nextCommand(r), /d3n-swarm auto/);
  });
  test("AC-9: the next command after a halt, a changed config, and a merge without its release", REAL, async (t) => {
    const settled = { plans: { [A]: "closed", [B]: "parked" } };
    const unreleased = { exitCode: 0, result: { ...FINISHED.result, level: "merge", wanted: "release", lowered: ["deadline"], merged: "a".repeat(40) } };
    const approve = [new RegExp(`d3n-swarm spec approve \\S*${SPEC}`)];
    /** name: [the options of `setup`, those of `auto`, what the section contains] */
    const ends = {
      "a halt": [{}, (r) => ({ sessions: [{ act: () => r.halt("the bank") }] }), approve],
      "a changed config": [{}, (r) => ({ sessions: [{ act: () => r.config({ finish: { level: "merge" } }) }] }), approve],
      "a merge without its release": [settled, () => ({ finish: unreleased }), [/not(hing)?\b.*\breleased/i, new RegExp(`d3n-swarm auto \\S*${SPEC}\\S* --as claude`)]]
    };
    for (const [name, [options, how, expected]] of Object.entries(ends)) {
      const r = await setup(t, options);
      await auto(r, how(r));
      for (const part of expected) assert.match(nextCommand(r), part, name);
    }
  });

  test("AC-9: the sections of the report, with the wait, the denied action and the next command", REAL, async (t) => {
    const r = await setup(t, { plans: { [A]: "closed" } });
    const denied = out(EV.result("ok", { permission_denials: [{ tool_name: "Bash", tool_use_id: "t", tool_input: { command: "cat .swarm/current/run.json" } }] }));
    const res = await auto(r, { args: [...AS, "--max-stalled", "1"], sessions: [{ steps: [...cutOff(T0 + HOUR).slice(0, 3), denied] }] });
    ended(r, res, { exit: 3, sessions: 2 });
    const parts = r.report().split(/^#+ +/m).slice(1).map((part) => [part.split("\n", 1)[0].trim(), part.slice(part.indexOf("\n"))]);
    const names = ["Result", "Plans", "Sessions", "Waits", "Denied actions", "Next command"];
    assert.deepEqual(parts.map(([name]) => name).filter((name) => names.includes(name)), names);
    const text = Object.fromEntries(parts);
    for (const id of [A, B, C]) assert.ok(text.Plans.includes(id), text.Plans);
    for (const n of [1, 2]) assert.match(text.Sessions, new RegExp(`\\b${n}\\b.*session-${n}\\.ndjson`), "each session with its log");
    assert.match(text.Waits, /\d/);
    assert.match(text["Denied actions"], /Bash/);
    assert.match(text["Next command"], new RegExp(`d3n-swarm auto \\S*${SPEC}\\S* --as claude`));
  });
});

describe("AC-10: a stream of any length", () => {
  test("AC-10 (TC-15): 200 MB of events, a line of 5 MB, text that is no JSON, half a line at the end → read to the end, all of it in the log, less than 200 MB of memory", REAL, async (t) => {
    const r = await setup(t);
    const late = Math.ceil(Date.now() / 1000) * 1000 + 48 * HOUR; // the real clock, and after the deadline
    const steps = [
      out(EV.init()), { raw: "no JSON\n\n[]\nnull\n" }, { flood: 200 },
      out({ type: "user", message: { role: "user", content: [{ type: "tool_result", content: "y".repeat(5 * 1024 * 1024) }] } }),
      ...cutOff(late).slice(1, 4), { raw: '{"type":"rate_limit_event","rate_li' }
    ];
    const res = await drive(r, { sessions: [steps] }).done;
    // The last events were read: the quota ended the session, so it is not a stalled one.
    assert.deepEqual([res.code, res.result?.sessions, res.result?.stalled], [3, 1, 0], res.stderr);
    assert.ok(fs.statSync(r.autoFile("session-1.ndjson")).size > 205 * 1024 * 1024, "the log holds the whole stream");
    const grown = Math.round((res.peak - res.before) / 1024 / 1024);
    t.diagnostic(`${grown} MB more than at the start`);
    assert.ok(grown < 200, `${grown} MB more than at the start`);
    nothingLeft(r);
  });
});

// --- the command ---

describe("AC-1 (INV-06): the command", () => {
  test("AC-1: without a terminal → E_HUMAN_REQUIRED, or 64 on Windows; --as agy says what is allowed", async (t) => {
    const r = await setup(t);
    const cli = (...args) => runSwarmCli(["auto", ...args, "--json"], { cwd: r.root, env: r.env });
    const res = cli(...AS);
    assert.deepEqual([res.status, res.json?.code], WINDOWS ? [64, "E_USAGE"] : [2, "E_HUMAN_REQUIRED"], res.stdout + res.stderr);
    const agy = cli(SPEC_REL, "--as", "agy");
    assert.deepEqual([agy.status, agy.json?.code], [64, "E_USAGE"]);
    assert.equal("command" in agy.json.details, false, "not because the command is unknown");
    assert.match(JSON.stringify(agy.json), /claude/);
  });
  test("AC-1: a refusal names its reason without --json", REAL, async (t) => {
    const r = await setup(t, { config: { autonomy: "auto" }, baseline: false });
    assert.match(runSwarmCli(["auto", ...AS], { cwd: r.root, env: r.env }).stderr, /^reason: not-full$/m);
  });
  test("AC-1: the help names the command", () => {
    assert.match(runSwarmCli(["--help"], { cwd: REPO_ROOT }).stdout, /^ {2}auto <spec-dir/m);
  });
});
