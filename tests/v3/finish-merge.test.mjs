/**
 * `d3n-swarm finish` above the draft PR: checks, merge and release (docs/specs/2026-12-25-autonomy-full, plan 07: TC-09 to
 * TC-12, TC-15 to TC-19). Oracles: contracts.md, C-10. The remote is a bare repository, `gh` is tests/v3/fixtures/fake-gh.mjs,
 * and nothing waits: `sleep` moves the clock.
 *
 * What these tests rely on beyond the text of C-10:
 * - `run(args, ctx)` of scripts/lib/cmd/finish.mjs; `ctx` also has `cwd`, `env` and `io`, as in settle.mjs. `now()` returns a Date,
 *   `sleep(ms)` a promise, and `spawn` is called like `spawnSync`, for `git` and `gh`.
 * - `release-failed: <n>` counts from 1. After `release-started-before`, "<done> of <all>" stands in the result or in what `io.write` got.
 * - The limit of a release command is a timer of the global `setTimeout`, as `runArgv()` sets it.
 */
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn as spawnChild, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ensureBaseline } from "../../scripts/lib/baseline.mjs";
import { resolveRun } from "../../scripts/lib/run.mjs";
import { installFakeGh } from "./fixtures/fake-gh.mjs";
import { REPO_ROOT, commitFile, gitRun, makePlanObject, makeSpecObject, makeTempDir, makeTempRepo, runSwarmCli } from "./helpers.mjs";

const SPEC = "2026-12-20-demo";
const SPEC_REL = `docs/specs/${SPEC}`;
const PLAN = "01-a";
const BRANCH = "feat/test";
const TIP = `refs/heads/${BRANCH}`;
const MAIN = "refs/heads/main";
const T0 = Date.parse("2026-12-20T12:00:00.000Z");
const MIN = 60_000;
const LIMIT = 30 * MIN;
const HANG = 60_000; // then a command that should have been stopped ends by itself with 0, so that a broken limit fails and does not hang

const STEPS = ["one", "two", "three"];
const step = (name) => [process.execPath, "step.mjs", name];
const MERGE = { level: "merge", checks: ["Test"] };
const RELEASE = { level: "release", checks: ["Test"], release: STEPS.map(step) };

const asText = (o) => `${JSON.stringify(o, null, 2)}\n`;
const sha = (root, rev = "HEAD") => gitRun(root, ["rev-parse", rev]).stdout.trim();
const readJson = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null);

const STORE = makeTempDir({ after });
const BIN = path.join(STORE, "bin");
// No setting of this machine may reach git, neither here nor in the commands under test.
fs.writeFileSync(path.join(STORE, "gitconfig"), "");
process.env.GIT_CONFIG_GLOBAL = path.join(STORE, "gitconfig");
process.env.GIT_CONFIG_NOSYSTEM = "1";
for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "SWARM_UNATTENDED", "SWARM_SESSION_ID"]) delete process.env[name];

/** A release command, also `worktree.bootstrap`. It writes down what it sees, then does what STEP_LOG.do holds for its name. */
const STEP = `import { spawnSync } from "node:child_process";
import fs from "node:fs";
const { STEP_LOG, STEP_RECORD } = process.env;
const name = process.argv[2];
const git = (...args) => spawnSync("git", args, { encoding: "utf8" }).stdout.trim();
const until = (file) => { for (let i = 0; i < ${HANG / 20} && !fs.existsSync(file); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); };
fs.appendFileSync(STEP_LOG, JSON.stringify({
  name, cwd: process.cwd(), head: git("rev-parse", "HEAD"), branch: git("symbolic-ref", "--quiet", "HEAD"),
  session: process.env.SWARM_SESSION_ID ?? null, kept: process.env.D3N_TEST_KEPT ?? null,
  booted: fs.existsSync("booted.txt"), release: JSON.parse(fs.readFileSync(STEP_RECORD, "utf8")).release
}) + "\\n");
if (name === "boot") fs.writeFileSync("booted.txt", "");
const what = fs.existsSync(STEP_LOG + ".do") ? JSON.parse(fs.readFileSync(STEP_LOG + ".do", "utf8"))[name] : undefined;
if (what === "fail") process.exit(3);
if (what === "kill") process.kill(process.ppid, "SIGKILL");
if (what === "wait") until(STEP_LOG + ".go");
if (what === "hang") {
  fs.writeFileSync(STEP_LOG + ".hangs", "");
  setTimeout(() => {}, ${HANG});
}
if (what === "ask") { // like a prompt for a one-time password
  setTimeout(() => process.exit(0), ${HANG});
  process.stdin.on("end", () => process.exit(1)).resume();
}
`;

/** Calls the command as the watcher, in a process of its own that can be killed. */
const DRIVER = path.join(STORE, "drive.mjs");
fs.writeFileSync(
  DRIVER,
  `import { run } from ${JSON.stringify(pathToFileURL(path.join(REPO_ROOT, "scripts/lib/cmd/finish.mjs")).href)};
let clock = Date.now();
const said = [];
const io = { isTTY: false, readLine: async () => { throw new Error("nobody can answer"); }, write: (text) => said.push(text) };
const sleep = async (ms) => { clock += ms; };
const { exitCode, result } = await run([${JSON.stringify(SPEC_REL)}, "--json"], { cwd: process.cwd(), env: process.env, io, sleep, now: () => new Date(clock), watcher: true });
process.stdout.write(JSON.stringify({ result, text: JSON.stringify(result) + said.join("") }));
process.exitCode = exitCode;
`
);

/** The real `d3n-swarm auto` with the real clock, in a process of its own that can get a signal. Every plan is closed, so it calls `finish` at once. */
const WATCHER = path.join(STORE, "watch.mjs");
fs.writeFileSync(
  WATCHER,
  `import { run } from ${JSON.stringify(pathToFileURL(path.join(REPO_ROOT, "scripts/lib/cmd/auto.mjs")).href)};
const io = { isTTY: true, readLine: async () => ${JSON.stringify(SPEC)}, write: () => {} };
const { exitCode, result } = await run([${JSON.stringify(SPEC_REL)}, "--as", "claude", "--json"], { cwd: process.cwd(), env: process.env, io });
process.stdout.write(JSON.stringify({ result, text: JSON.stringify(result) }));
process.exitCode = exitCode;
`
);

let made = null;
/** `repo`, on the feature branch with one closed plan, and `remote.git`, which has only main. */
function template() {
  if (made) return made;
  const dir = path.join(STORE, "template");
  fs.mkdirSync(dir);
  const plan = makePlanObject({ id: PLAN, title: "Plan a", tasks: [{ id: "t-1", role: "code-agent", globs: ["src/**"], weight: "normal", deps: [], acs: ["AC-1"] }] });
  const { repoRoot } = makeTempRepo(null, { specId: SPEC, planId: PLAN, branch: BRANCH, plan, withSpecJson: makeSpecObject({ id: SPEC, plans: [{ id: PLAN }] }), extraFiles: { "step.mjs": STEP } });
  const root = path.join(dir, "repo");
  fs.renameSync(repoRoot, root);
  const remote = path.join(dir, "remote.git");
  gitRun(root, ["clone", "-q", "--bare", root, remote]);
  gitRun(remote, ["symbolic-ref", "HEAD", MAIN]);
  gitRun(remote, ["update-ref", "-d", TIP]);
  gitRun(root, ["remote", "add", "origin", remote]);
  gitRun(root, ["fetch", "-q", "origin"]);
  const start = sha(root);
  commitFile(root, "src/a.js", "export const a = 1;\n", "feat: a");
  const work = sha(root);
  const closed = commitFile(root, `${SPEC_REL}/plans/${PLAN}/handover.md`, "Outcome: closed\n\n## Pitfalls & Lessons\n- none\n", "feat: Plan a (01-a)");
  made = { dir, start, ledger: [work, closed].map((commit) => ({ commit, kind: "settle", planId: PLAN })) };
  return made;
}

/** A copy of the template with this `finish` config, an approved baseline, and commands that act through `r`. */
function setup(t, finish = MERGE, config = {}) {
  const from = template();
  const dir = path.join(makeTempDir(t), "x");
  fs.cpSync(from.dir, dir, { recursive: true });
  const root = path.join(dir, "repo");
  const remote = path.join(dir, "remote.git");
  gitRun(root, ["remote", "set-url", "origin", remote]);
  const gh = installFakeGh({ bin: BIN, dir: path.join(dir, "gh"), remote });
  const auto = (name) => path.join(root, ".swarm/auto", SPEC, name);
  const log = path.join(dir, "steps.jsonl");
  const tmp = path.join(dir, "tmp"); // what a killed finish leaves there goes away with the folder
  fs.mkdirSync(tmp);
  const env = { ...process.env, ...gh.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp, GH_CONFIG_DIR: path.join(dir, "gh-config"), STEP_LOG: log, STEP_RECORD: auto("finish.json") };
  fs.mkdirSync(path.join(root, ".swarm"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".swarm/config.json"),
    asText({ schema: "d3n-swarm/config@1", autonomy: "full", defaultBranch: "main", verify: { test: [process.execPath, "-e", "0"], timeoutSec: 60 }, publish: { mode: "allow" }, finish, ...config })
  );
  ensureBaseline({ paths: resolveRun(root), bundleRoot: REPO_ROOT, fs, gitOpts: {}, now: () => new Date() }, path.join(root, SPEC_REL));
  const editBaseline = (change) => {
    const value = readJson(auto("baseline.json"));
    change(value);
    fs.writeFileSync(auto("baseline.json"), asText(value));
  };
  editBaseline((b) => Object.assign(b, { startCommit: from.start, ledger: structuredClone(from.ledger) }));

  const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  const openPr = (patch) => gh.set({ prs: gh.state().prs.map((p) => (p.state === "OPEN" ? { ...p, ...patch } : p)) });
  const r = {
    dir, root, remote, gh, env, auto, log,
    start: from.start,
    git: (...args) => gitRun(root, args).stdout,
    /** A commit of a plan that was settled after the first call. */
    commit(rel, text) {
      const commit = commitFile(root, rel, text);
      editBaseline((b) => b.ledger.push({ commit, kind: "settle", planId: PLAN }));
      return commit;
    },
    refs: () => Object.fromEntries(gitRun(remote, ["for-each-ref", "--format=%(refname) %(objectname)"]).stdout.split("\n").filter(Boolean).map((l) => l.split(" "))),
    /** Someone else pushes a file to a branch of the remote. */
    foreign(branch, rel) {
      const other = path.join(dir, `clone-${rel}`);
      gitRun(dir, ["clone", "-q", "--branch", branch, remote, other]);
      const commit = commitFile(other, rel, "from someone else\n");
      gitRun(other, ["push", "-q", "origin", `HEAD:refs/heads/${branch}`]);
      return commit;
    },
    record: (value) => (value === undefined ? readJson(auto("finish.json")) : fs.writeFileSync(auto("finish.json"), asText({ pushed: null, pr: null, madeReady: false, merged: null, release: null, ...value }))),
    openPr,
    /** The checks of HEAD, as GitHub shows them for the last PR and for the commit. */
    checks(...entries) {
      gh.set({ prs: gh.state().prs.map((p, i, all) => (i === all.length - 1 ? { ...p, statusCheckRollup: entries } : p)) });
      r.commitChecks(sha(root), {
        check_runs: entries.filter((e) => e.name).map((e) => ({ name: e.name, status: e.status.toLowerCase(), conclusion: e.conclusion.toLowerCase() || null })),
        statuses: entries.filter((e) => e.context).map((e) => ({ context: e.context, state: e.state.toLowerCase() }))
      });
    },
    commitChecks: (commit, value) => gh.set({ commits: { ...gh.state().commits, [commit]: value } }),
    /** What each release command does: fail, kill (the process that started it), wait, hang, ask. */
    steps: (value) => fs.writeFileSync(`${log}.do`, JSON.stringify(value)),
    /** The commands that ran, in order, with what they saw. */
    ran: () => lines(log),
    names: () => lines(log).map((s) => s.name),
    calls: (cmd) => gh.calls().filter((c) => c.cmd === cmd),
    checkout: () => ({ head: sha(root), branch: gitRun(root, ["symbolic-ref", "HEAD"]).stdout, heads: gitRun(root, ["for-each-ref", "refs/heads"]).stdout, status: gitRun(root, ["status", "--porcelain", "-uall"]).stdout }),
    worktrees: () => gitRun(root, ["worktree", "list", "--porcelain"]).stdout.split("\n").filter((l) => l.startsWith("worktree ")).length,
    child() {
      const res = spawnSync(process.execPath, [DRIVER], { cwd: root, env, encoding: "utf8" });
      return outcome(res.status, res.stdout, res.stderr);
    },
    /** As `child`, but it goes on beside the test, and its stdin stays open. */
    background() {
      const child = spawnChild(process.execPath, [DRIVER], { cwd: root, env });
      const out = { stdout: "", stderr: "" };
      for (const name of ["stdout", "stderr"]) child[name].setEncoding("utf8").on("data", (d) => (out[name] += d));
      return new Promise((resolve) => child.on("close", (code) => resolve(outcome(code, out.stdout, out.stderr))));
    }
  };
  return r;
}
function outcome(exitCode, stdout, stderr) {
  let res = {};
  try {
    res = JSON.parse(stdout);
  } catch {} // killed, or a stack trace: `text` shows it
  return { exitCode, json: res.result ?? null, text: res.text ?? `${stdout}${stderr}` };
}

const check = (name, conclusion = "SUCCESS", status = "COMPLETED") => ({ __typename: "CheckRun", name, status, conclusion });
const pending = (name) => check(name, "", "IN_PROGRESS");
const context = (name, state) => ({ __typename: "StatusContext", context: name, state });
const GREEN = [check("Test")];

/** An open draft whose checks are there as soon as finish asks. It has the tip of the branch, unless `pr` says otherwise. */
function withPr(r, statusCheckRollup = GREEN, pr = {}) {
  r.gh.addPr({ headRefName: BRANCH, title: "wip", statusCheckRollup, ...pr });
  if (!pr.headRefOid) r.checks(...statusCheckRollup);
  return r;
}

/**
 * Calls the command in this process. `events` are `[minute, change]`: a sleep takes the clock to the next one, so an hour takes
 * a few calls of gh. `changed(program, args, res)` sees each program that ran and may return another result.
 */
async function finish(r, { watcher = true, events = [], changed, deadline, now, answers, target = SPEC_REL } = {}) {
  const { run } = await import("../../scripts/lib/cmd/finish.mjs");
  let clock = T0;
  const left = [...events];
  const sleeps = [];
  const asked = [];
  const said = [];
  const io = {
    isTTY: answers !== undefined,
    readLine: async (prompt) => {
      asked.push({ text: `${said.join("")}${prompt}`, refs: r.refs() });
      return answers?.shift() ?? assert.fail("nobody is there to answer");
    },
    write: (text) => said.push(text)
  };
  const ctx = {
    cwd: r.root, env: r.env, io, watcher, deadline,
    now: now ?? (() => new Date(clock)),
    async sleep(ms) {
      sleeps.push({ ms, gh: r.gh.calls().length, draft: r.gh.state().prs.at(-1)?.isDraft });
      assert.ok(sleeps.length < 200, "it waits for ever");
      clock = Math.max(clock + ms, left.length > 0 ? T0 + left[0][0] * MIN : 0);
      while (left.length > 0 && clock >= T0 + left[0][0] * MIN) left.shift()[1]?.();
    },
    ...(changed && {
      spawn(program, args, opts) {
        const res = spawnSync(program, args, opts);
        return changed(path.basename(String(program)).replace(/\.exe$/i, ""), args, res) ?? res;
      }
    })
  };
  const before = { ...process.env };
  Object.assign(process.env, r.env); // for a program that starts with the environment of this process
  try {
    const { exitCode, result } = await run([target, "--json"], ctx);
    return { exitCode, json: result, text: JSON.stringify(result) + said.join(""), said: said.join(""), sleeps, asked, minutes: (clock - T0) / MIN, tick: clock };
  } finally {
    for (const name of Object.keys(process.env)) if (!Object.hasOwn(before, name)) delete process.env[name];
    Object.assign(process.env, before);
  }
}
/** `changed` that does `act` after each successful `gh <cmd>`. */
const afterGh = (cmd, act) => (program, args, res) => (program === "gh" && args.join(" ").startsWith(cmd) && !args.includes("--disable-auto") && !args.includes("--undo") && res.status === 0 ? act(res) : undefined);

/** One PR, merged as the pushed commit, and the result says so. */
function merged(r, res, { level = "merge", lowered = [], pushed = sha(r.root), start = r.start, base = "main" } = {}) {
  assert.equal(res.exitCode, 0, res.text);
  const { prs } = r.gh.state();
  const pr = prs.at(-1);
  assert.equal(pr.state, "MERGED", res.text);
  assert.equal(pr.headRefOid, pushed);
  assert.deepEqual([res.json.ok, res.json.level, res.json.pr, res.json.merged, res.json.released], [true, level, pr.url, pr.mergeCommit.oid, level === "release"], res.text);
  assert.deepEqual(res.json.lowered, lowered);
  assert.equal(r.refs()[`refs/heads/${base}`], pr.mergeCommit.oid);
  assert.equal(gitRun(r.remote, ["rev-list", "--first-parent", "--count", `${start}..${base}`]).stdout.trim(), "1", "one merge");
  const { pushed: recorded, pr: url, merged: commit } = r.record();
  assert.deepEqual([recorded, url, commit], [pushed, pr.url, pr.mergeCommit.oid], "finish.json");
  return pr;
}

/** The one PR is open and a draft, main did not move, no release command ran, and the result names the reasons. */
function drafted(r, res, lowered, { main = r.start } = {}) {
  assert.equal(res.exitCode, 0, res.text);
  assert.deepEqual([res.json.ok, res.json.level, res.json.merged, res.json.released], [true, "draft-pr", null, false], res.text);
  if (lowered) assert.deepEqual(res.json.lowered, lowered);
  const { prs } = r.gh.state();
  assert.deepEqual(prs.map((p) => [p.state, p.isDraft, p.autoMerge]), [["OPEN", true, false]]);
  assert.equal(res.json.pr, prs[0].url);
  assert.equal(r.refs()[MAIN], main, "main did not move");
  assert.deepEqual(r.names(), [], "no release command");
  assert.equal(r.record().merged, null);
  assert.equal(r.record().release, null);
  return prs[0];
}

// --- AC-6 ---

describe("AC-6: only green checks of the pushed commit merge the PR", () => {
  test("AC-6 (TC-09): the check passed → exact result, record, method and commit", async (t) => {
    const r = withPr(setup(t));
    const res = await finish(r);
    const pr = merged(r, res);
    assert.deepEqual(res.json, { ok: true, level: "merge", wanted: "merge", lowered: [], pr: pr.url, merged: pr.mergeCommit.oid, released: false, test: { exit: 0, timedOut: false } });
    assert.equal(r.record().release, null);
    const [{ flags, args }, ...more] = r.calls("pr merge");
    assert.deepEqual([flags["--match-head-commit"], flags["--squash"], more.length], [sha(r.root), true, 0], args.join(" "));
    assert.deepEqual(gitRun(r.remote, ["rev-list", "--parents", "-1", "main"]).stdout.trim().split(" ").length, 2, "squash: one parent");
  });

  test("AC-6: level merge, although release commands are configured → merged, and none of them runs", async (t) => {
    const r = withPr(setup(t, { ...RELEASE, level: "merge" }));
    const res = await finish(r);
    merged(r, res);
    assert.deepEqual([r.names(), r.record().release], [[], null]);
    assert.doesNotMatch(res.said, /release/i, "nobody asked for a release, so none is missing");
  });

  for (const mergeMethod of ["squash", "merge", "rebase"]) {
    test(`AC-6: mergeMethod ${mergeMethod}`, async (t) => {
      const r = withPr(setup(t, { ...MERGE, mergeMethod }));
      merged(r, await finish(r));
      const methods = ["--squash", "--merge", "--rebase"].filter((m) => r.calls("pr merge")[0].flags[m]);
      assert.deepEqual(methods, [`--${mergeMethod}`]);
    });
  }

  const TWO = { ...RELEASE, checks: ["Test", "Lint"] };
  const red = {
    "one fails": [[check("Test", "FAILURE")], "checks-failed: Test"],
    "one is skipped": [[check("Test", "SKIPPED")], "checks-failed: Test"],
    "one is neutral": [[check("Test", "NEUTRAL")], "checks-failed: Test"],
    "one was cancelled": [[check("Test", "CANCELLED")], "checks-failed: Test"],
    "one name twice, with pass and fail": [[check("Test"), check("Test", "FAILURE")], "checks-failed: Test"],
    "one name twice, with fail and pass": [[check("Test", "FAILURE"), check("Test")], "checks-failed: Test"],
    "one name twice, as a check that passed and a status that failed": [[check("Test"), context("Test", "FAILURE")], "checks-failed: Test"],
    "a status is an error": [[context("Test", "ERROR")], "checks-failed: Test"],
    "the second of two fails": [[check("Test"), check("Lint", "FAILURE")], "checks-failed: Lint", TWO]
  };
  for (const [name, [rollup, word, config = RELEASE]] of Object.entries(red)) {
    test(`AC-6 (TC-09): ${name} → a draft with ${word}`, async (t) => {
      const r = withPr(setup(t, config), rollup);
      drafted(r, await finish(r), [word]);
      assert.deepEqual([r.calls("pr ready").length, r.calls("pr merge").length], [0, 0]);
    });
  }

  const never = {
    "it never appears": [[], "Test"],
    "it is still running": [[pending("Test")], "Test"],
    "it is still pending as a status": [[context("Test", "PENDING")], "Test"],
    "one of two never appears": [[check("Test")], "Lint", TWO],
    "one name twice, and one of them is still running": [[check("Test"), pending("Test")], "Test"],
    "only names that look like it are there": [[check("test"), check("Test 2"), check("Test (ubuntu)"), check(" Test")], "Test"]
  };
  for (const [name, [rollup, missing, config = RELEASE]] of Object.entries(never)) {
    test(`AC-6 (TC-09): ${name} → after 60 minutes a draft with checks-timeout`, async (t) => {
      const r = withPr(setup(t, config), rollup);
      const res = await finish(r, { events: [[59.5]] });
      drafted(r, res, [`checks-timeout: ${missing}`]);
      assert.ok(res.minutes >= 60 && res.minutes <= 61.5, `${res.minutes} minutes`);
      assert.equal(r.calls("pr merge").length, 0);
    });
  }

  test("AC-6 (TC-09): green at 59 minutes merges, green at 61 does not", async (t) => {
    const early = withPr(setup(t), [pending("Test")]);
    merged(early, await finish(early, { events: [[30], [58.5], [59, () => early.checks(...GREEN)]] }));
    const late = withPr(setup(t, RELEASE), [pending("Test")]);
    drafted(late, await finish(late, { events: [[30], [59.5], [60], [60.5], [61, () => late.checks(...GREEN)]] }), ["checks-timeout: Test"]);
  });

  test("AC-6 (TC-09): an empty list first and all passes later → merged; it asks every 30 seconds, and the PR stays a draft until then", async (t) => {
    const r = setup(t); // no PR yet, so finish makes it
    let asks = 0;
    const res = await finish(r, { events: [[2, () => r.checks(...GREEN)]].flatMap(([at, act]) => [0.5, 1, 1.5].map((m) => [m, () => asks++]).concat([[at, act]])) });
    merged(r, res);
    assert.equal(asks, 3);
    assert.deepEqual(res.sleeps.map((s) => s.ms), [30_000, 30_000, 30_000, 30_000]);
    assert.ok(res.sleeps.every((s) => s.draft === true), "still a draft while it waits");
    for (const [i, s] of res.sleeps.entries()) if (i > 0) assert.ok(s.gh - res.sleeps[i - 1].gh <= 1, "at most one call of gh every 30 seconds");
  });

  test("AC-6 (TC-09): another check that is not listed is red or runs → merged", async (t) => {
    const r = withPr(setup(t), [check("Nightly", "FAILURE"), check("Test"), pending("Slow"), context("ext/deploy", "FAILURE")]);
    merged(r, await finish(r));
  });

  test("AC-6: a check and a status that both passed → merged", async (t) => {
    const r = withPr(setup(t, { ...MERGE, checks: ["Test", "ext/ci"] }), [check("Test"), context("ext/ci", "SUCCESS")]);
    merged(r, await finish(r));
  });

  test("AC-6 (TC-09): a pass for an older commit does not count, as long as GitHub shows that commit", async (t) => {
    const stale = withPr(setup(t, RELEASE), GREEN, { headRefOid: template().start });
    drafted(stale, await finish(stale, { events: [[59.5]] }), ["checks-timeout: Test"]);

    const later = withPr(setup(t, RELEASE), GREEN, { headRefOid: template().start });
    drafted(later, await finish(later, { events: [[1, () => later.openPr({ headRefOid: null, statusCheckRollup: [check("Test", "FAILURE")] })]] }), ["checks-failed: Test"]);
  });

  test("AC-6 (TC-09): someone pushes to the branch while it waits → the green checks of that commit merge nothing", async (t) => {
    const r = withPr(setup(t, RELEASE), [pending("Test")]);
    const mine = sha(r.root);
    let theirs;
    const res = await finish(r, { events: [[1, () => { theirs = r.foreign(BRANCH, "theirs.txt"); r.checks(...GREEN); }], [59.5]] });
    drafted(r, res);
    assert.ok(res.json.lowered.length > 0);
    assert.deepEqual([res.json.lowered, res.minutes], [["merge-failed"], 1], "at once, not after 60 minutes");
    assert.equal(r.record().pushed, mine);
    assert.equal(r.refs()[TIP], theirs, "their commit is still there");
  });

  test("AC-6: a human closes the PR while it waits → merge-failed at once, not merged", async (t) => {
    const r = withPr(setup(t, RELEASE), [pending("Test")]);
    const res = await finish(r, { events: [[1, () => r.openPr({ state: "CLOSED" })], [59.5]] });
    assert.deepEqual([res.exitCode, res.json.level, res.json.merged, res.json.lowered, res.minutes], [0, "draft-pr", null, ["merge-failed"], 1], res.text);
    assert.deepEqual([r.gh.state().prs[0].state, r.refs()[MAIN], r.calls("pr merge").length, r.names()], ["CLOSED", r.start, 0, []]);
  });
});

describe("AC-6, AC-8: GitHub cannot be asked while finish waits for the checks", () => {
  const noLogin = (r) => ({ events: [[1, () => r.gh.set({ auth: false })]] });
  function noGh() {
    let gone = false;
    return {
      events: [[1, () => (gone = true)]],
      changed: (program) => (gone && program === "gh" ? { status: null, signal: null, stdout: "", stderr: "", error: Object.assign(new Error("spawnSync gh ENOENT"), { code: "ENOENT" }) } : undefined)
    };
  }
  // gh errors that go away by themselves: finish asks again until the time is up.
  const broken = (r) => ({ events: [[1, () => r.gh.set({ fail: { "pr view": "HTTP 502: Bad Gateway" } })], [30, () => r.gh.set({ fail: { "pr view": "HTTP 503: No server is available" } })], [59.5]] });
  const waits = {
    "before the merge": async (t) => withPr(setup(t, RELEASE), [pending("Test")]),
    "after a human merged the PR": async (t) => (await mergedByHand(t, { checks: [pending("Test")] })).r
  };
  function ended(r, res) {
    if (r.gh.state().prs[0].state === "OPEN") drafted(r, res, ["checks-timeout: Test"]);
    else merged(r, res, { lowered: ["checks-timeout: Test"] });
    assert.deepEqual(r.names(), []);
    assert.equal(r.record().release, null);
  }

  for (const [when, make] of Object.entries(waits)) {
    for (const [name, how, text] of [["the login is gone", noLogin, /gh auth login|not logged in/i], ["gh is gone", noGh, /\bgh\b[^\n]*\b(PATH|missing|install)/i]]) {
      test(`AC-6, AC-8: ${name}, ${when} → the wait ends at once, and the human hears why`, async (t) => {
        const r = await make(t);
        const res = await finish(r, how(r));
        ended(r, res);
        assert.ok(res.minutes >= 1 && res.minutes <= 1.5, `${res.minutes} minutes`);
        assert.match(res.said, text);
      });
    }

    test(`AC-6, AC-8: another error of gh, ${when} → it asks again for 60 minutes, then the human hears the last error`, async (t) => {
      const r = await make(t);
      const res = await finish(r, broken(r));
      ended(r, res);
      assert.ok(res.minutes >= 60 && res.minutes <= 61.5, `${res.minutes} minutes`);
      assert.match(res.said, /HTTP 503: No server is available/);
    });
  }

  test("AC-6: another error that goes away → merged, as if nothing was", async (t) => {
    const r = withPr(setup(t), [pending("Test")]);
    const res = await finish(r, { events: [[1, () => r.gh.set({ fail: { "pr view": "HTTP 502: Bad Gateway" } })], [6, () => { r.gh.set({ fail: {} }); r.checks(...GREEN); }]] });
    merged(r, res);
  });

  test("AC-6: the login is gone right after ready → no merge and no wait; with a login the next call goes on", async (t) => {
    const r = withPr(setup(t));
    const res = await finish(r, { changed: afterGh("pr ready", () => void r.gh.set({ auth: false })) });
    assert.deepEqual([res.json.level, res.json.merged, res.json.lowered, res.minutes], ["draft-pr", null, ["checks-timeout: Test"], 0], res.text);
    assert.match(res.said, /gh auth login|not logged in/i);
    r.gh.set({ auth: true });
    merged(r, await finish(r));
  });
});

test("AC-6: a human pushes another commit and merges it while finish waits → no release, and the sentence does not contradict itself", async (t) => {
  const r = withPr(setup(t, RELEASE), [pending("Test")]);
  const res = await finish(r, { events: [[1, () => { r.foreign(BRANCH, "theirs.txt"); mergeByHand(r); }], [59.5]] });
  assert.equal(res.exitCode, 0, res.text);
  assert.equal(r.gh.state().prs[0].state, "MERGED", "the fixture merged it");
  assert.equal(res.json.released, false);
  assert.deepEqual(r.names(), []);
  assert.ok(!res.said.includes(`${res.json.pr} was not merged`), `it was, with another commit: ${res.said}`);
});

describe("AC-6: a PR that finish made ready in an earlier call", () => {
  test("AC-6: it holds HEAD → it goes on to the merge", async (t) => {
    const r = setup(t);
    gitRun(r.remote, ["fetch", "-q", r.root, `${TIP}:${TIP}`]);
    withPr(r, GREEN, { isDraft: false });
    r.record({ pushed: sha(r.root), pr: r.gh.state().prs[0].url, madeReady: true });
    merged(r, await finish(r));
    assert.equal(r.gh.state().prs.length, 1);
  });

  for (const watcher of [true, false]) {
    test(`AC-6, AC-10: there is a newer commit, ${watcher ? "watcher" : "agent"} → a draft again before the push`, async (t) => {
      const r = setup(t, RELEASE);
      gitRun(r.remote, ["fetch", "-q", r.root, `${TIP}:${TIP}`]);
      withPr(r, [pending("Test")], { isDraft: false });
      r.record({ pushed: sha(r.root), pr: r.gh.state().prs[0].url, madeReady: true });
      r.commit("src/a.js", "export const a = 2;\n");
      const hook = path.join(r.root, ".git/hooks/pre-push");
      fs.mkdirSync(path.dirname(hook), { recursive: true });
      fs.writeFileSync(hook, '#!/bin/sh\ncp "$FAKE_GH/state.json" "$FAKE_GH/at-push.json"\n', { mode: 0o755 });
      drafted(r, await finish(r, { watcher, events: [[59.5]] }), [watcher ? "checks-timeout: Test" : "no-confirmation"]);
      assert.equal(r.refs()[TIP], sha(r.root), "the newer commit is pushed");
      assert.equal(readJson(path.join(r.dir, "gh/at-push.json")).prs[0].isDraft, true, "a draft at the time of the push");
    });
  }
});

// --- AC-7 ---

describe("AC-7: GitHub does not report the PR as merged", () => {
  test("AC-7 (TC-10): the merge is refused → a draft with merge-failed, no release", async (t) => {
    const r = withPr(setup(t, RELEASE));
    r.gh.set({ merge: "refused" });
    drafted(r, await finish(r), ["merge-failed"]);
    assert.ok(r.calls("pr ready --undo").length >= 1);
  });

  test("AC-7: gh pr ready fails → a draft with merge-failed, and no merge is tried", async (t) => {
    const r = withPr(setup(t, RELEASE));
    r.gh.set({ fail: { "pr ready": "HTTP 502: Bad Gateway" } });
    drafted(r, await finish(r), ["merge-failed"]);
    assert.equal(r.calls("pr merge").length, 0);
  });

  test("AC-7 (TC-10): exit code 0, but the PR stays open → auto-merge off, a draft, merge-queued, no release", async (t) => {
    const r = withPr(setup(t, RELEASE));
    r.gh.set({ merge: "queued" });
    drafted(r, await finish(r), ["merge-queued"]);
    const order = r.gh.calls().map((c) => c.cmd).filter((c) => /^pr (merge|ready)/.test(c));
    assert.deepEqual(order, ["pr ready", "pr merge", "pr merge --disable-auto", "pr ready --undo"]);
  });

  test("AC-7 (TC-10): gh refuses to switch off an auto-merge that is not there → still a draft", async (t) => {
    for (const [merge, word] of [["queued", "merge-queued"], ["refused", "merge-failed"]]) {
      const r = withPr(setup(t, RELEASE));
      // The fake then keeps its flag, which stands for "nothing was queued" here.
      r.gh.set({ merge, fail: { "pr merge --disable-auto": "GraphQL: Can't disable auto-merge for this pull request (disablePullRequestAutoMerge)" } });
      const res = await finish(r, { changed: afterGh("pr merge", () => void r.openPr({ autoMerge: false })) });
      drafted(r, res, [word]);
    }
  });

  test("AC-7: after that, a human who makes the PR ready keeps it", async (t) => {
    const r = withPr(setup(t, RELEASE));
    r.gh.set({ merge: "refused" });
    drafted(r, await finish(r), ["merge-failed"]);
    r.openPr({ isDraft: false });
    r.gh.set({ merge: "merged" });
    r.commit("src/a.js", "export const a = 2;\n");
    const before = r.refs();
    const res = await finish(r);
    assert.deepEqual([res.exitCode, res.json.code, res.json.details?.reason], [2, "E_UNATTENDED_BLOCKED", "pr-ready"], res.text);
    assert.deepEqual(r.refs(), before);
    assert.equal(r.gh.state().prs[0].isDraft, false);
  });

  test("AC-7: gh reports an error, but GitHub reports the PR as merged → merged, once", async (t) => {
    const r = withPr(setup(t, MERGE));
    merged(r, await finish(r, { changed: afterGh("pr merge", (res) => ({ ...res, status: 1, stderr: "HTTP 502: Bad Gateway" })) }));
    assert.equal(r.calls("pr merge").length, 1);
  });

  /** From the merge command on, nobody can read the state of the PR. */
  const blind = (r, fail = {}) => ({ events: [[59.5]], changed: afterGh("pr merge", () => void r.gh.set({ fail: { "pr view": "HTTP 502: Bad Gateway", ...fail } })) });
  const UNDONE = ["pr ready", "pr merge", "pr merge --disable-auto", "pr ready --undo"];
  const changes = (r) => r.gh.calls().map((c) => c.cmd).filter((c) => /^pr (merge|ready)/.test(c));

  test("AC-7: gh cannot say whether it is merged, and it is still open → auto-merge off, a draft, merge-failed, no release", async (t) => {
    const r = withPr(setup(t, RELEASE));
    r.gh.set({ merge: "queued" });
    const res = await finish(r, blind(r));
    assert.deepEqual(changes(r), UNDONE);
    const { url } = drafted(r, res, ["merge-failed"]);
    assert.equal(r.record().madeReady, false);
    assert.ok(res.said.includes(url), `the human is told: ${res.said}`);
  });

  test("AC-7, AC-8: gh cannot say whether it is merged, and it is → both ways back are refused, no release now, and one release later", async (t) => {
    const r = withPr(setup(t, RELEASE));
    const res = await finish(r, blind(r, { "pr merge --disable-auto": "GraphQL: Pull request is already merged (disablePullRequestAutoMerge)" }));
    assert.deepEqual(changes(r), UNDONE);
    const [pr] = r.gh.state().prs;
    assert.deepEqual([pr.state, pr.isDraft], ["MERGED", false], "the fake refuses ready --undo for a merged PR, as gh does");
    assert.deepEqual([res.exitCode, res.json.lowered, res.json.released], [0, ["merge-failed"], false], res.text);
    assert.deepEqual(r.names(), []);
    assert.equal(r.record().release, null);
    assert.ok(res.said.includes(pr.url), `the human is told: ${res.said}`);
    r.gh.set({ fail: {} });
    merged(r, await finish(r), { level: "release" });
    assert.deepEqual(r.names(), STEPS);
    assert.equal(r.calls("pr merge").length, 1);
  });
});

// --- interrupted between two steps ---

describe("AC-6 (TC-11): finish is killed around ready and merge", () => {
  for (const cmd of ["pr ready", "pr merge"]) {
    for (const when of ["killBefore", "killAfter"]) {
      test(`AC-6 (TC-11): ${when} ${cmd} → the next call ends with one PR, one merge and one release`, (t) => {
        const r = withPr(setup(t, RELEASE));
        r.gh.set({ [when]: cmd });
        const res = r.child();
        assert.equal(r.gh.state().killed, 1, `not stopped: ${res.text}`);
        assert.equal(res.json, null);
        assert.deepEqual(r.names(), []);
        merged(r, r.child(), { level: "release" });
        assert.equal(r.gh.state().prs.length, 1, "one PR");
        assert.deepEqual(r.names(), STEPS);
      });
    }
  }
});

// --- a human was faster ---

/** The PR exists, its commit has these checks, and a human merges it on GitHub, which deletes the branch there. */
async function mergedByHand(t, { config = RELEASE, checks = GREEN, base } = {}) {
  const r = setup(t, config);
  drafted(r, await finish(r, { watcher: false }), ["no-confirmation"]);
  r.checks(...checks);
  if (base) r.foreign("main", base);
  return { r, oid: mergeByHand(r) };
}
function mergeByHand(r) {
  const gh = (...args) => assert.equal(spawnSync("gh", args, { cwd: r.root, env: r.env }).status, 0, args.join(" "));
  const { url } = r.gh.state().prs[0];
  gh("pr", "ready", url);
  gh("pr", "merge", url, "--squash");
  gitRun(r.remote, ["update-ref", "-d", TIP]);
  return r.gh.state().prs[0].mergeCommit.oid;
}

describe("AC-8 (TC-12): a human merged or closed the PR", () => {
  test("AC-8 (TC-12): merged → the release of that merge commit, without a push, a PR or a merge", async (t) => {
    const { r, oid } = await mergedByHand(t);
    merged(r, await finish(r), { level: "release" });
    assert.deepEqual(r.ran().map((s) => [s.name, s.head]), STEPS.map((name) => [name, oid]));
    assert.equal(r.gh.state().prs.length, 1);
    assert.equal(TIP in r.refs(), false, "the branch that GitHub deleted stays deleted");
  });

  test("AC-10 (TC-12): merged, and an agent calls → no release", async (t) => {
    const { r } = await mergedByHand(t);
    const res = await finish(r, { watcher: false });
    assert.deepEqual(r.names(), [], res.text);
    assert.equal(r.record().release, null);
    assert.equal(r.gh.state().prs.length, 1);
  });

  test("AC-4 (TC-12): closed → pr-closed, nothing pushed, no new PR", async (t) => {
    const r = setup(t, RELEASE);
    drafted(r, await finish(r, { watcher: false }), ["no-confirmation"]);
    r.openPr({ state: "CLOSED" });
    r.commit("src/a.js", "export const a = 2;\n");
    const before = r.refs();
    for (const watcher of [true, false]) {
      const res = await finish(r, { watcher });
      assert.deepEqual([res.exitCode, res.json.code, res.json.details?.reason], [2, "E_UNATTENDED_BLOCKED", "pr-closed"], res.text);
    }
    assert.deepEqual(r.refs(), before);
    assert.deepEqual(r.gh.state().prs.map((p) => p.state), ["CLOSED"]);
  });

  test("AC-8 (TC-12): merged, then newer commits → a new PR; only its own merge is released", async (t) => {
    const { r, oid } = await mergedByHand(t);
    r.commit("src/b.js", "export const b = 2;\n");
    const res = await finish(r, { events: [[1, () => r.checks(...GREEN)]] });
    const { mergeCommit } = merged(r, res, { level: "release", start: oid });
    assert.equal(r.gh.state().prs.length, 2);
    assert.notEqual(mergeCommit.oid, oid);
    assert.deepEqual(r.ran().map((s) => [s.name, s.head]), STEPS.map((name) => [name, mergeCommit.oid]));
  });
});

// --- AC-8 ---

describe("AC-8: the release", () => {
  /** The temporary worktree is gone, and the checkout of the user is as before. */
  function tidy(r, before) {
    assert.deepEqual(r.checkout(), before, "the checkout of the user");
    assert.equal(r.worktrees(), 1);
    for (const { cwd } of r.ran()) assert.equal(fs.existsSync(cwd), false, `${cwd} is left`);
  }

  test("AC-8 (TC-16): the merged tree is the tested one → each command once, in order, at the merge commit, in a worktree outside the repo", async (t) => {
    const r = withPr(setup(t, RELEASE, { worktree: { bootstrap: step("boot") } }));
    const before = r.checkout();
    const res = await finish(r);
    const pr = merged(r, res, { level: "release" });
    assert.deepEqual(res.json, { ok: true, level: "release", wanted: "release", lowered: [], pr: pr.url, merged: pr.mergeCommit.oid, released: true, test: { exit: 0, timedOut: false } });

    const [boot, ...steps] = r.ran();
    assert.deepEqual([boot.name, ...steps.map((s) => s.name)], ["boot", ...STEPS]);
    assert.equal(boot.cwd, steps[0].cwd, "bootstrap ran in the same worktree");
    const real = fs.realpathSync.native(r.root);
    for (const s of steps) {
      assert.deepEqual([s.head, s.branch, s.booted], [pr.mergeCommit.oid, "", true], s.name);
      assert.ok(path.relative(real, s.cwd).startsWith("..") || path.isAbsolute(path.relative(real, s.cwd)), `${s.cwd} is in the repo`);
    }
    // The record is there before the first command and grows with each one that ended.
    assert.deepEqual(steps.map((s) => [s.release?.done, s.release?.failed]), [[0, null], [1, null], [2, null]]);
    const { startedAt, ...rest } = r.record().release;
    assert.deepEqual(rest, { done: 3, failed: null });
    assert.ok(Date.parse(startedAt) >= T0, startedAt);
    tidy(r, before);
  });

  test("AC-8 (TC-17): the second of three commands fails → the third does not start, and nothing runs again", async (t) => {
    const r = withPr(setup(t, RELEASE));
    const before = r.checkout();
    r.steps({ two: "fail" });
    merged(r, await finish(r), { lowered: ["release-failed: 2"] });
    assert.deepEqual(r.names(), ["one", "two"]);
    const { done, failed } = r.record().release;
    assert.equal(done, 1);
    assert.match(failed, /\S/);
    tidy(r, before);
    r.steps({});
    const again = await finish(r);
    assert.deepEqual(r.names(), ["one", "two"], again.text);
    assert.deepEqual([again.json.released, again.json.lowered], [false, ["release-started-before"]]);
    assert.match(again.text, /\b1 of 3\b/);
  });

  test("AC-8 (TC-17): a command that does not exist counts as failed", async (t) => {
    const r = withPr(setup(t, { ...RELEASE, release: [["no-such-program-d3n"], step("two")] }));
    const before = r.checkout();
    merged(r, await finish(r), { lowered: ["release-failed: 1"] });
    assert.deepEqual(r.names(), []);
    tidy(r, before);
  });

  test("AC-8 (TC-17): a command that runs too long is stopped after 30 minutes and counts as failed", async (t) => {
    const r = withPr(setup(t, RELEASE));
    const before = r.checkout();
    r.steps({ two: "hang" });
    // A timer of 30 minutes fires as soon as the command hangs; every other timer stays as it is.
    const real = globalThis.setTimeout;
    let limits = 0;
    t.after(() => (globalThis.setTimeout = real));
    globalThis.setTimeout = (fn, ms, ...args) => {
      if (ms !== LIMIT) return real(fn, ms, ...args);
      limits++;
      const timer = setInterval(() => {
        if (!fs.existsSync(`${r.log}.hangs`)) return;
        clearInterval(timer);
        fn(...args);
      }, 20);
      return timer;
    };
    const res = await finish(r);
    globalThis.setTimeout = real;
    merged(r, res, { lowered: ["release-failed: 2"] });
    assert.equal(limits, 2, "each command has its own limit of 30 minutes");
    assert.deepEqual(r.names(), ["one", "two"]);
    assert.equal(r.record().release.done, 1);
    tidy(r, before);
  });

  test("AC-8 (TC-17): a command that waits for input gets none, although the stdin of finish is open", async (t) => {
    const r = withPr(setup(t, RELEASE));
    r.steps({ one: "ask" });
    merged(r, await r.background(), { lowered: ["release-failed: 1"] });
    assert.deepEqual(r.names(), ["one"]);
  });

  /** The release ended before its first command, so it was not started, and the next call makes it, once. */
  async function releasedLater(r, res, before, ran) {
    merged(r, res, { lowered: ["release-failed: 0"] });
    assert.deepEqual(r.names(), ran);
    assert.equal(r.record().release, null, "no release record");
    tidy(r, before);
    r.steps({});
    merged(r, await finish(r), { level: "release" });
    assert.deepEqual(r.names(), [...ran, "boot", ...STEPS]);
    assert.equal(r.calls("pr merge").length, 1);
    tidy(r, before);
  }

  test("AC-8, AC-9: worktree.bootstrap fails → release-failed: 0, no record, no worktree; the next call releases once", async (t) => {
    const r = withPr(setup(t, RELEASE, { worktree: { bootstrap: step("boot") } }));
    const before = r.checkout();
    r.steps({ boot: "fail" });
    await releasedLater(r, await finish(r), before, ["boot"]);
  });

  test("AC-8, AC-9: the merge commit cannot be fetched → release-failed: 0, no record; the next call releases once", async (t) => {
    const r = withPr(setup(t, RELEASE, { worktree: { bootstrap: step("boot") } }));
    const before = r.checkout();
    let refused = 0;
    const res = await finish(r, {
      changed(program, args, res) {
        if (program !== "git" || !args.includes("fetch") || !args.some((a) => a.includes(r.gh.state().prs[0].mergeCommit?.oid ?? "no merge"))) return undefined;
        refused++;
        return { ...res, status: 128, stdout: "", stderr: "fatal: unable to access the remote" };
      }
    });
    assert.ok(refused > 0, "the fixture refused the fetch");
    await releasedLater(r, res, before, []);
  });

  test("AC-8: level release without commands → merged, with no-release-commands", async (t) => {
    const r = withPr(setup(t, { level: "release", checks: ["Test"] }));
    merged(r, await finish(r), { lowered: ["no-release-commands"] });
    assert.equal(r.record().release, null);
  });
});

describe("AC-8 (TC-16): the base moved, so the merged tree is not the tested one", () => {
  /** Merges after someone pushed to main. `commit` is what GitHub knows about the merge commit. */
  async function moved(t, commit, checks = ["Test"]) {
    const r = withPr(setup(t, { ...RELEASE, checks }), checks.map((name) => check(name)));
    const main = r.foreign("main", "theirs.txt");
    const res = await finish(r, {
      events: [[59.5]],
      changed: afterGh("pr merge", () => void r.commitChecks(r.gh.state().prs[0].mergeCommit.oid, commit))
    });
    return { r, res, main };
  }
  const run = (name, conclusion = "success", status = "completed") => ({ name, status, conclusion });

  test("AC-8 (TC-16): no checks on the merge commit → tree-changed, no release; when they are green later, the next call releases", async (t) => {
    const { r, res, main } = await moved(t, {});
    const pr = merged(r, res, { lowered: ["tree-changed"], start: main });
    assert.deepEqual(r.names(), []);
    assert.equal(r.record().release, null, "nothing was started");
    r.commitChecks(pr.mergeCommit.oid, { check_runs: [run("Test")] });
    merged(r, await finish(r), { level: "release", start: main });
    assert.deepEqual(r.ran().map((s) => [s.name, s.head]), STEPS.map((name) => [name, pr.mergeCommit.oid]));
  });

  test("AC-8 (TC-16): the checks and the status are green on the merge commit → release", async (t) => {
    const { r, res, main } = await moved(t, { check_runs: [run("Other", "failure"), run("Test")], statuses: [{ context: "ext/ci", state: "success" }] }, ["Test", "ext/ci"]);
    merged(r, res, { level: "release", start: main });
    assert.deepEqual(r.names(), STEPS);
  });

  const notGreen = {
    "a check failed": { check_runs: [run("Test", "failure")] },
    "a check was skipped": { check_runs: [run("Test", "skipped")] },
    "a check still runs": { check_runs: [run("Test", null, "in_progress")] },
    "one name twice, with pass and fail": { check_runs: [run("Test"), run("Test", "failure")] },
    "a status of that name failed": { statuses: [{ context: "Test", state: "failure" }] },
    "only another check passed": { check_runs: [run("Test 2")] }
  };
  for (const [name, commit] of Object.entries(notGreen)) {
    test(`AC-8 (TC-16): ${name} on the merge commit → merged, no release`, async (t) => {
      const { r, res } = await moved(t, commit);
      assert.deepEqual([res.exitCode, res.json.level, res.json.released], [0, "merge", false], res.text);
      assert.equal(res.json.merged, r.gh.state().prs[0].mergeCommit.oid);
      assert.ok(res.json.lowered.length > 0, "it says why");
      assert.deepEqual(r.names(), []);
      assert.equal(r.record().release, null);
    });
  }
});

describe("AC-8: a PR that a human merged is released only when its checks are green", () => {
  const HUMAN = () => ({ watcher: false, answers: [SPEC] });
  /** Merged, nothing started, and the result names the reasons. */
  function held(r, res, lowered) {
    merged(r, res, { lowered });
    assert.deepEqual(r.names(), []);
    assert.equal(r.record().release, null, "no release record");
  }

  for (const [who, how] of Object.entries({ "the watcher": () => ({}), "a human who types the word": HUMAN })) {
    test(`AC-8: finish found a red check, and a human merged the PR → ${who} releases nothing until the check is green`, async (t) => {
      const r = withPr(setup(t, RELEASE), [check("Test", "FAILURE")]);
      drafted(r, await finish(r), ["checks-failed: Test"]);
      const oid = mergeByHand(r);
      held(r, await finish(r, how()), ["checks-failed: Test"]);
      r.checks(...GREEN);
      merged(r, await finish(r, how()), { level: "release" });
      assert.deepEqual(r.ran().map((x) => [x.name, x.head]), STEPS.map((name) => [name, oid]));
    });
  }

  test("AC-8: a skipped check, or one name with pass and fail → checks-failed, no release", async (t) => {
    for (const checks of [[check("Test", "SKIPPED")], [check("Test"), check("Test", "FAILURE")], [context("Test", "FAILURE")]]) {
      const { r } = await mergedByHand(t, { checks });
      held(r, await finish(r), ["checks-failed: Test"]);
    }
  });

  test("AC-8: none of the named checks is there → checks-timeout after 5 minutes, no release", async (t) => {
    const { r } = await mergedByHand(t, { checks: [check("Other")] });
    const res = await finish(r, { events: [[4.5]] });
    held(r, res, ["checks-timeout: Test"]);
    assert.ok(res.minutes >= 5 && res.minutes <= 6, `${res.minutes} minutes`);
  });

  const TWO = { ...RELEASE, checks: ["Test", "Lint"] };
  for (const [name, checks, config, word] of [["it still runs", [pending("Test")], RELEASE, "Test"], ["one of two is not there", GREEN, TWO, "Lint"]]) {
    test(`AC-8: ${name} → checks-timeout after 60 minutes, no release`, async (t) => {
      const { r } = await mergedByHand(t, { checks, config });
      const res = await finish(r, { events: [[30], [59.5]] });
      held(r, res, [`checks-timeout: ${word}`]);
      assert.ok(res.minutes >= 60 && res.minutes <= 61.5, `${res.minutes} minutes`);
    });
  }

  test("AC-8: it turns green while finish waits, asking every 30 seconds → released", async (t) => {
    const { r } = await mergedByHand(t, { checks: [pending("Test")] });
    const res = await finish(r, { events: [[0.5], [1, () => r.checks(...GREEN)]] });
    merged(r, res, { level: "release" });
    assert.deepEqual(res.sleeps.map((x) => x.ms), [30_000, 30_000]);
    assert.deepEqual(r.names(), STEPS);
  });

  test("AC-8: the base moved → the checks of the merge commit count, not those of the tested commit", async (t) => {
    const { r, oid } = await mergedByHand(t, { base: "theirs.txt" });
    r.commitChecks(oid, { check_runs: [{ name: "Test", status: "completed", conclusion: "failure" }] });
    const res = await finish(r);
    assert.deepEqual([res.exitCode, res.json.level, res.json.released, res.json.lowered], [0, "merge", false, ["checks-failed: Test"]], res.text);
    assert.deepEqual(r.names(), []);
    assert.equal(r.record().release, null);
  });

  test("AC-8: finish merged it itself after green checks → it releases without a second wait", async (t) => {
    const r = withPr(setup(t, RELEASE));
    const res = await finish(r, { changed: afterGh("pr merge", () => void r.checks()) });
    merged(r, res, { level: "release" });
    assert.deepEqual(res.sleeps, []);
    assert.deepEqual(r.names(), STEPS);
  });

  test("AC-10: the question before such a release names the checks that must be green", async (t) => {
    const names = ["Test (ubuntu, 1/2)", "ext/ci"];
    const { r } = await mergedByHand(t, { config: { ...RELEASE, checks: names }, checks: [check(names[0]), context(names[1], "SUCCESS")] });
    const res = await finish(r, HUMAN());
    merged(r, res, { level: "release" });
    assert.equal(res.asked.length, 1);
    for (const name of names) assert.ok(res.asked[0].text.includes(name), res.asked[0].text);
  });
});

test("AC-8 (C-11): the release and its bootstrap do not get SWARM_SESSION_ID, the final test does, and the rest stays", async (t) => {
  const FINAL = `const { STEP_LOG, SWARM_SESSION_ID, D3N_TEST_KEPT } = process.env; fs.writeFileSync(STEP_LOG + ".final", JSON.stringify([SWARM_SESSION_ID, D3N_TEST_KEPT]))`;
  const r = withPr(setup(t, RELEASE, { worktree: { bootstrap: step("boot") }, verify: { test: [process.execPath, "-e", FINAL], timeoutSec: 60 } }));
  Object.assign(r.env, { SWARM_SESSION_ID: "session-1", D3N_TEST_KEPT: "yes" });
  merged(r, await finish(r), { level: "release" });
  assert.deepEqual(readJson(`${r.log}.final`), ["session-1", "yes"]);
  assert.deepEqual(r.ran().map((x) => [x.name, x.session, x.kept]), ["boot", ...STEPS].map((name) => [name, null, "yes"]));
});

test("AC-8: only the owner may read the logs of finish", { skip: process.platform === "win32" && "Windows has no file modes" }, async (t) => {
  const r = withPr(setup(t, RELEASE, { worktree: { bootstrap: step("boot") } }));
  const umask = process.umask(0);
  t.after(() => process.umask(umask));
  const pr = merged(r, await finish(r), { level: "release" });
  const names = ["finish-test.log", "finish-bootstrap.log", `finish-release-${pr.mergeCommit.oid}.log`];
  assert.deepEqual(names.map((name) => [name, (fs.statSync(r.auto(name)).mode & 0o777).toString(8)]), names.map((name) => [name, "600"]));
});

// --- AC-9 ---

describe("AC-9: a release that was started never runs again", () => {
  test("AC-9 (TC-18): killed during the first command → 0 of 3, no command runs", (t) => {
    const r = withPr(setup(t, RELEASE));
    r.steps({ one: "kill" });
    assert.equal(r.child().json, null, "killed");
    assert.deepEqual(r.names(), ["one"]);
    assert.deepEqual([r.record().release.done, r.record().release.failed], [0, null]);
    r.steps({});
    const res = r.child();
    assert.deepEqual(r.names(), ["one"], res.text);
    merged(r, res, { lowered: ["release-started-before"] });
    assert.match(res.text, /\b0 of 3\b/);
  });

  test("AC-9 (TC-18): killed after the first command → 1 of 3, no command runs, however often it is called", async (t) => {
    const r = withPr(setup(t, RELEASE));
    r.steps({ two: "kill" });
    assert.equal(r.child().json, null, "killed");
    assert.deepEqual(r.names(), ["one", "two"]);
    r.steps({});
    for (const again of [() => finish(r), () => finish(r, { watcher: false }), () => finish(r, { watcher: false, answers: [SPEC] }), () => finish(r)]) {
      const res = await again();
      assert.deepEqual(r.names(), ["one", "two"], res.text);
      assert.notEqual(res.json.released, true);
      assert.equal(r.record().release.done, 1, "the record stays");
    }
    const res = await finish(r);
    merged(r, res, { lowered: ["release-started-before"] });
    assert.match(res.text, /\b1 of 3\b/);
  });

  test("AC-9: a record with done 0, for example when finish died before its first command → no command runs", async (t) => {
    const { r } = await mergedByHand(t);
    const release = { startedAt: "2026-12-20T11:00:00.000Z", done: 0, failed: null };
    r.record({ ...r.record(), release });
    const res = await finish(r);
    assert.deepEqual(r.names(), []);
    merged(r, res, { lowered: ["release-started-before"] });
    assert.match(res.text, /\b0 of 3\b/);
    assert.deepEqual(r.record().release, release);
  });

  test("AC-9: after a complete release, the next call runs nothing", async (t) => {
    const r = withPr(setup(t, RELEASE));
    merged(r, await finish(r), { level: "release" });
    const { release } = r.record();
    const res = await finish(r);
    assert.equal(res.exitCode, 0, res.text);
    assert.deepEqual(r.names(), STEPS);
    assert.deepEqual(r.record().release, release);
    assert.equal(r.gh.state().prs.length, 1);
  });

  test("AC-9 (TC-18): two calls at once, the first is in its first command → the second ends with 73, and each command runs once", async (t) => {
    const r = withPr(setup(t, RELEASE));
    r.steps({ one: "wait" });
    const first = r.background();
    for (let i = 0; i < HANG / 20 && r.names().length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(r.names(), ["one"]);
    const second = r.child();
    fs.writeFileSync(`${r.log}.go`, "");
    assert.deepEqual([second.exitCode, second.json?.code], [73, "E_LOCK_BUSY"], second.text);
    merged(r, await first, { level: "release" });
    assert.deepEqual(r.names(), STEPS);
  });

  test("AC-9 (TC-18): three calls that start together → each command runs once", async (t) => {
    const { r } = await mergedByHand(t);
    r.steps({ one: "wait" }); // the winner stays in its first command until the others ended, or came as far
    let ended = 0;
    const calls = [1, 2, 3].map(() => r.background().finally(() => ended++));
    for (let i = 0; i < HANG / 20 && ended < 2 && r.names().length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    fs.writeFileSync(`${r.log}.go`, "");
    const all = await Promise.all(calls);
    const said = all.map((x) => x.text).join("\n");
    assert.deepEqual(r.names(), STEPS, said);
    assert.equal(all.filter((x) => x.json?.released === true && x.json.lowered.length === 0).length, 1, said);
    assert.deepEqual(all.map((x) => x.exitCode).sort((a, b) => a - b), [0, 73, 73], said);
  });

  test("AC-9 (TC-18): a damaged finish.json after the merge → E_STATE_CORRUPT, no command, and the file stays", async (t) => {
    const { r } = await mergedByHand(t);
    const good = { ...r.record(), release: { startedAt: "2026-12-20T11:00:00.000Z", done: 1, failed: null } };
    const { release, ...without } = good;
    const damaged = [
      "", " \n", "{", asText(good).slice(0, -20), "null", "[]", "1", '"x"', "{}",
      ...[without, { ...good, release: false }, { ...good, release: true }, { ...good, release: {} }, { ...good, release: "" }, { ...good, release: [] }].map(asText),
      ...[{ done: "1" }, { done: -1 }, { done: null }, { done: 0.5 }, { startedAt: null }, { failed: 1 }].map((x) => asText({ ...good, release: { ...release, ...x } })),
      asText({ ...good, release: { startedAt: release.startedAt, failed: null } }),
      asText({ ...good, merged: 1 })
    ];
    const file = r.auto("finish.json");
    for (const text of damaged) {
      fs.writeFileSync(file, text);
      const res = await finish(r);
      assert.deepEqual(r.names(), [], text);
      assert.deepEqual([res.exitCode, res.json.code], [2, "E_STATE_CORRUPT"], `${text}: ${res.text}`);
      assert.equal(fs.readFileSync(file, "utf8"), text);
    }
    fs.rmSync(file);
    fs.mkdirSync(file);
    assert.equal((await finish(r)).json.code, "E_STATE_CORRUPT", "a folder");
    assert.deepEqual(r.names(), []);
    assert.equal(r.gh.state().prs.length, 1);
  });

  test("AC-9: newer commits after a release → a new PR is merged, but nothing is released, also with an agent in between", async (t) => {
    const r = withPr(setup(t, RELEASE));
    const { mergeCommit } = merged(r, await finish(r), { level: "release" });
    const { release } = r.record();
    r.commit("src/b.js", "export const b = 2;\n");
    const agent = await finish(r, { watcher: false });
    assert.equal(agent.json.level, "draft-pr", agent.text);
    assert.deepEqual([r.gh.state().prs.length, r.record().merged, r.record().release], [2, null, release]);
    const res = await finish(r, { events: [[1, () => r.checks(...GREEN)]] });
    merged(r, res, { lowered: ["release-started-before"], start: mergeCommit.oid });
    assert.deepEqual(r.names(), STEPS, "once in all");
    assert.deepEqual(r.record().release, release);
    assert.match(res.text, /\b3 of 3\b/);
  });
});

// --- the deadline of the watcher ---

describe("AC-6, AC-8 (TC-15): ctx.deadline", () => {
  test("AC-6 (TC-15): it is over before ready → a draft with deadline, never made ready", async (t) => {
    const r = withPr(setup(t, RELEASE));
    drafted(r, await finish(r, { deadline: T0 - 1 }), ["deadline"]);
    assert.equal(r.calls("pr ready").length, 0);
  });

  test("AC-6 (TC-15): it ends while finish waits → a draft with deadline, long before the 60 minutes", async (t) => {
    const r = withPr(setup(t, RELEASE), [pending("Test")]);
    const res = await finish(r, { deadline: T0 + 5 * MIN, events: [[4.5]] });
    drafted(r, res, ["deadline"]);
    assert.ok(res.minutes >= 4.5 && res.minutes <= 6, `${res.minutes} minutes`);
    assert.equal(r.calls("pr ready").length, 0);
  });

  test("AC-6 (TC-15): it ends between ready and the merge → a draft again with deadline, no merge", async (t) => {
    const r = withPr(setup(t, RELEASE));
    let clock = T0;
    const res = await finish(r, { deadline: T0 + MIN, now: () => new Date(clock), changed: afterGh("pr ready", () => void (clock = T0 + 2 * MIN)) });
    drafted(r, res, ["deadline"]);
    assert.deepEqual([r.calls("pr ready").length, r.calls("pr merge").length], [1, 0]);
  });

  test("AC-8 (TC-15): it ends during the first release command → the others still run", async (t) => {
    const r = withPr(setup(t, RELEASE));
    const res = await finish(r, { deadline: T0 + MIN, now: () => new Date(r.names().length === 0 ? T0 : T0 + 2 * MIN) });
    merged(r, res, { level: "release" });
    assert.deepEqual(r.names(), STEPS);
  });

  /** Merged, but nothing of the release has begun; the next call, with more time, releases once. */
  async function mergedOnly(r, res, ran) {
    merged(r, res, { lowered: ["deadline"] });
    assert.deepEqual([r.names(), r.record().release, r.worktrees()], [ran, null, 1], "no release command, no record, no worktree");
    const next = await finish(r);
    merged(r, next, { level: "release" });
    assert.deepEqual(r.names(), [...ran, ...ran, ...STEPS]);
    assert.equal(r.calls("pr merge").length, 1);
  }
  test("Plan 08, AC-8 (TC-15): it ends right after the merge → no release command, deadline; the next call releases once", async (t) => {
    const r = withPr(setup(t, RELEASE));
    let clock = T0;
    const late = () => void (clock = T0 + 2 * MIN);
    await mergedOnly(r, await finish(r, { deadline: T0 + MIN, now: () => new Date(clock), changed: afterGh("pr merge", late) }), []);
  });
  test("Plan 08, AC-8 (TC-15): it ends during worktree.bootstrap → no release command, deadline; the next call releases once", async (t) => {
    const r = withPr(setup(t, RELEASE, { worktree: { bootstrap: step("boot") } }));
    await mergedOnly(r, await finish(r, { deadline: T0 + MIN, now: () => new Date(r.names().length === 0 ? T0 : T0 + 2 * MIN) }), ["boot"]);
  });

  // Node runs a signal handler only between two turns of the event loop, and `gh` and `git` block it. Only a real signal shows that.
  const POSIX = { timeout: 60_000, skip: process.platform === "win32" && "auto refuses on Windows, and Windows has no SIGTERM" };
  /** The watcher gets SIGTERM while it waits for `gh <gh>` or, once the PR is merged, for `git <git>`. Returns what its `finish` answered. */
  function signalled(r, { gh = null, git = null }) {
    const tools = path.join(r.dir, "tools"); // first on PATH, so the real `claude` is never found
    fs.mkdirSync(tools);
    fs.writeFileSync(path.join(tools, "claude"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    if (git) {
      const real = process.env.PATH.split(path.delimiter).map((dir) => path.join(dir, "git")).find((file) => fs.existsSync(file));
      fs.writeFileSync(path.join(tools, "git"), `#!/bin/sh\ncase " $* " in *" ${git} "*) grep -q MERGED "$FAKE_GH/state.json" && kill -TERM $PPID ;; esac\nexec '${real}' "$@"\n`, { mode: 0o755 });
    }
    r.gh.set({ signalAfter: gh });
    const { status, stdout, stderr } = spawnSync(process.execPath, [WATCHER], { cwd: r.root, env: { ...r.env, PATH: `${tools}${path.delimiter}${r.env.PATH}` }, encoding: "utf8", timeout: 50_000 });
    const res = outcome(status, stdout, stderr);
    assert.deepEqual([res.exitCode, res.json?.reason, res.json?.sessions], [130, "SIGTERM", 0], res.text);
    return { exitCode: 0, json: res.json.finish, text: res.text };
  }
  for (const [name, when] of [["gh pr merge", { gh: "pr merge" }], ["git fetch after the merge", { git: "fetch" }], ["git worktree add", { git: "worktree add" }]]) {
    test(`Plan 08, AC-8 (TC-15): a real SIGTERM during ${name} → merged, no release command, deadline; the next call releases once`, POSIX, async (t) => {
      const r = withPr(setup(t, RELEASE));
      await mergedOnly(r, signalled(r, when), []);
    });
  }
  test("Plan 08, AC-8 (TC-15): a real SIGTERM during gh pr ready → no merge, and the PR is a draft again", POSIX, async (t) => {
    const r = withPr(setup(t, RELEASE));
    drafted(r, signalled(r, { gh: "pr ready" }), ["deadline"]);
    assert.deepEqual([r.calls("pr ready").length, r.calls("pr merge").length], [1, 0]);
  });
});

// --- AC-10 ---

describe("AC-10 (TC-19): who may go above the draft PR", () => {
  test("AC-10 (TC-19): the typed name of the spec folder in a terminal → merged; it was asked once, before the push", async (t) => {
    const r = withPr(setup(t));
    const res = await finish(r, { watcher: false, answers: [SPEC] });
    merged(r, res);
    assert.equal(res.asked.length, 1);
    assert.equal(TIP in res.asked[0].refs, false, "nothing was pushed yet");
  });

  test("AC-10 (TC-19): the same for a release", async (t) => {
    const r = withPr(setup(t, RELEASE));
    merged(r, await finish(r, { watcher: false, answers: [SPEC] }), { level: "release" });
    assert.deepEqual(r.names(), STEPS);
  });

  test("AC-10 (TC-19): anything else → a draft with no-confirmation, and nothing was made ready", async (t) => {
    for (const answer of ["", "yes", SPEC_REL, PLAN]) {
      const r = withPr(setup(t, RELEASE));
      drafted(r, await finish(r, { watcher: false, answers: [answer] }), ["no-confirmation"]);
      assert.equal(r.calls("pr ready").length, 0, answer);
    }
  });

  test("AC-10 (TC-19): without a terminal, an environment variable does not replace the watcher", (t) => {
    const r = withPr(setup(t, RELEASE));
    const res = runSwarmCli(["finish", SPEC_REL, "--json"], { cwd: r.root, env: { ...r.env, SWARM_UNATTENDED: "1", SWARM_WATCHER: "1", SWARM_SESSION_ID: "x" }, input: `${SPEC}\n` });
    drafted(r, { exitCode: res.status, json: res.json, text: `${res.stdout}${res.stderr}` }, ["no-confirmation"]);
  });

  test("AC-10: level draft-pr asks nobody", async (t) => {
    const r = withPr(setup(t, { checks: ["Test"] }));
    drafted(r, await finish(r, { watcher: false, answers: [] }), []);
  });
});

describe("AC-10: a yes covers one base branch", () => {
  /** A final test that passes, and during which someone gives the PR another base. */
  const REBASE = `const f = process.env.FAKE_GH + "/state.json"; const s = JSON.parse(fs.readFileSync(f, "utf8")); s.prs[0].baseRefName = "next"; fs.writeFileSync(f, JSON.stringify(s));`;
  const DURING = { verify: { test: [process.execPath, "-e", REBASE], timeoutSec: 60 } };

  function withBase(t, baseRefName, config, rollup) {
    const r = setup(t, RELEASE, config);
    gitRun(r.remote, ["branch", "next", "main"]);
    return withPr(r, rollup, { baseRefName });
  }
  /** Neither branch moved, and the PR is a draft. */
  function untouched(r, res, lowered) {
    assert.equal(drafted(r, res, lowered).baseRefName, "next");
    assert.equal(r.refs()["refs/heads/next"], r.start);
    assert.equal(r.calls("pr merge").length, 0);
  }

  test("AC-10: the watcher merges into defaultBranch only", async (t) => {
    const other = withBase(t, "next");
    untouched(other, await finish(other), ["no-confirmation"]);
    const same = withBase(t, "main");
    merged(same, await finish(same), { level: "release" });
    assert.equal(same.refs()["refs/heads/next"], same.start);
  });

  for (const [who, how] of Object.entries({ "the watcher": () => ({}), "a human who typed the word": () => ({ watcher: false, answers: [SPEC] }) })) {
    test(`AC-10: the base changes during the final test, for ${who} → a draft with no-confirmation`, async (t) => {
      const r = withBase(t, "main", DURING);
      untouched(r, await finish(r, how()), ["no-confirmation"]);
    });

    test(`AC-10: the base changes while finish waits for the checks, for ${who} → a draft that says why`, async (t) => {
      const r = withBase(t, "main", {}, [pending("Test")]);
      const res = await finish(r, { ...how(), events: [[1, () => r.openPr({ baseRefName: "next", statusCheckRollup: GREEN })], [59.5]] });
      untouched(r, res);
      assert.ok(res.json.lowered.length > 0);
    });
  }

  test("AC-10: the question names the base, and a human who types the word merges into it", async (t) => {
    const main = withBase(t, "main");
    const res = await finish(main, { watcher: false, answers: [SPEC] });
    merged(main, res, { level: "release" });
    assert.match(res.asked[0].text, /\bmain\b/);
    assert.doesNotMatch(res.asked[0].text, /\bnext\b/);

    const next = withBase(t, "next");
    const other = await finish(next, { watcher: false, answers: [SPEC] });
    const { mergeCommit } = merged(next, other, { level: "release", base: "next" });
    assert.match(other.asked[0].text, /\bnext\b/);
    assert.equal(next.refs()[MAIN], next.start, "main did not move");
    assert.deepEqual(next.ran().map((x) => x.head), STEPS.map(() => mergeCommit.oid));
  });
});
