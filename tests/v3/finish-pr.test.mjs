/**
 * `d3n-swarm finish` up to the draft PR (docs/specs/2026-12-25-autonomy-full, plan 07: TC-01 to TC-08, TC-11, TC-19, TC-20).
 * Every oracle comes from contracts.md, C-10. The remote is a bare repository and `gh` is tests/v3/fixtures/fake-gh.mjs.
 *
 * Names that the contract leaves open and that these tests call:
 * - `run(args, ctx)` of scripts/lib/cmd/finish.mjs, as in settle.mjs and park.mjs.
 * - `decideLevel(facts)` of scripts/lib/finish-plan.mjs → `{ level, lowered }`. `facts`:
 *   { wanted, publishMode, allClosed, guardedFiles: path[], unknownCommits: sha[], configChanged, checks: name[],
 *     release: argv[], singlePlan, confirmed }. The first eight come from the config and the repo; `guardedFiles` are the
 *   guarded files that changed; `confirmed` is the typed confirmation or the watcher.
 * - `lowered` holds one entry `guarded-files: <path>` per file and one `unknown-commit: <40 hex>` per commit. Its order is free.
 */
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ensureBaseline, hashText } from "../../scripts/lib/baseline.mjs";
import { decide } from "../../scripts/lib/run-hook.mjs";
import { resolveRun } from "../../scripts/lib/run.mjs";
import { configErrors, loadSchemas } from "../../scripts/lib/schema.mjs";
import { installFakeGh } from "./fixtures/fake-gh.mjs";
import { REPO_ROOT, commitFile, gitRun, makePlanObject, makeSpecObject, makeTempDir, makeTempRepo, runSwarmCli } from "./helpers.mjs";

const SPEC = "2026-12-20-demo";
const SPEC_REL = `docs/specs/${SPEC}`;
const [A, B, C] = ["01-a", "02-b", "03-c"];
const BRANCH = "feat/test";
const TIP = `refs/heads/${BRANCH}`;
const REASON = "needs an account at the bank";
const PARKED_BRANCH = `swarm-parked/${SPEC}/${B}-20261220T120000Z`;
const planRel = (id) => `${SPEC_REL}/plans/${id}`;

const ALL_CLOSED = { [A]: "closed", [B]: "closed", [C]: "closed" };
const ONE_PARKED = { [A]: "closed", [B]: "parked", [C]: "closed" };
/** 03-c depends on 02-b, so it is blocked. */
const BLOCKED = { [A]: "closed", [B]: "parked" };

/** Everything that level merge needs; only a confirmation or the watcher is missing. */
const MERGE = { publish: { mode: "allow" }, finish: { level: "merge", checks: ["Test"] } };

const GREEN = [{ __typename: "CheckRun", name: "Test", status: "COMPLETED", conclusion: "SUCCESS" }];

const asText = (o) => `${JSON.stringify(o, null, 2)}\n`;
const sha = (root, rev = "HEAD") => gitRun(root, ["rev-parse", rev]).stdout.trim();

const STORE = makeTempDir({ after });
const BIN = path.join(STORE, "bin");
// No setting of this machine may reach git, neither here nor in the commands under test.
fs.writeFileSync(path.join(STORE, "gitconfig"), "");
process.env.GIT_CONFIG_GLOBAL = path.join(STORE, "gitconfig");
process.env.GIT_CONFIG_NOSYSTEM = "1";

/** The final test. Writes down what it sees, runs the commands in FINAL_LOG.do, then ends with the code that FINAL_LOG.exit holds for its name, else 0. */
const FINAL = `import { spawnSync } from "node:child_process";
import fs from "node:fs";
const { FINAL_LOG, FINAL_REMOTE, FINAL_LOCK } = process.env;
const name = process.argv[2] ?? "config";
const git = (...args) => spawnSync("git", args, { encoding: "utf8" }).stdout.trim();
fs.appendFileSync(FINAL_LOG, JSON.stringify({
  name,
  head: git("rev-parse", "HEAD"),
  status: git("status", "--porcelain", "-uall"),
  remote: git("--git-dir", FINAL_REMOTE, "for-each-ref", "--format=%(refname) %(objectname)"),
  locked: fs.existsSync(FINAL_LOCK)
}) + "\\n");
if (fs.existsSync(FINAL_LOG + ".do")) for (const [program, ...args] of JSON.parse(fs.readFileSync(FINAL_LOG + ".do", "utf8"))) if (spawnSync(program, args).status !== 0) process.exit(98);
process.exit(fs.existsSync(FINAL_LOG + ".exit") ? JSON.parse(fs.readFileSync(FINAL_LOG + ".exit", "utf8"))[name] ?? 0 : 0);
`;
const finalTest = (name) => [process.execPath, "final.mjs", ...(name ? [name] : [])];

/** Calls the command in a process of its own, with what only a caller in the same process can pass. */
const DRIVER = path.join(STORE, "drive.mjs");
fs.writeFileSync(
  DRIVER,
  `import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { run } from ${JSON.stringify(pathToFileURL(path.join(REPO_ROOT, "scripts/lib/cmd/finish.mjs")).href)};
const { args, watcher, isTTY = false, answers = [], whileAsked = [], afterFetch = null, gitLog = null } = JSON.parse(process.argv[2]);
const start = ([program, ...argv]) => {
  const { status, stderr } = spawnSync(program, argv, { encoding: "utf8" });
  if (status !== 0) throw new Error("the fixture failed: " + stderr);
};
const readLine = async () => {
  whileAsked.forEach(start);
  return answers.shift() ?? "";
};
const io = { isTTY, readLine, write() {} };
const spawn = (program, argv, options) => {
  const res = spawnSync(program, argv, options);
  const network = program === "git" && argv.find((arg) => arg === "fetch" || arg === "push");
  if (network && gitLog) fs.appendFileSync(gitLog, JSON.stringify([network, (options.env ?? process.env).GIT_TERMINAL_PROMPT ?? null]) + "\\n");
  if (network && gitLog) fs.appendFileSync(gitLog + ".ssh", JSON.stringify([network, (options.env ?? process.env).GIT_SSH_COMMAND ?? null, (options.env ?? process.env).GIT_SSH ?? null]) + "\\n");
  if (network === "fetch" && afterFetch) start(afterFetch);
  return res;
};
const sleep = () => { throw new Error("finish waits for checks, so it went above the draft PR"); };
const { exitCode, result } = await run(args, { cwd: process.cwd(), env: process.env, io, now: () => new Date(), sleep, watcher, ...(afterFetch || gitLog ? { spawn } : {}) });
process.stdout.write(JSON.stringify(result));
process.exitCode = exitCode;
`
);

const PACKAGE = { name: "demo", version: "1.0.0", scripts: { test: "node final.mjs npm" } };

const templates = new Map();
/**
 * A folder with `repo`, on the feature branch, and `remote.git`, which has only main. `plans` maps a plan to its outcome;
 * a missing one is open. `verify` maps a plan to the name of its own final test.
 */
function template(plans, verify) {
  const key = JSON.stringify([plans, verify]);
  if (!templates.has(key)) templates.set(key, build(plans, verify));
  return templates.get(key);
}
function build(plans, verify) {
  const dir = fs.mkdtempSync(path.join(STORE, "template-"));
  const planOf = (id) =>
    makePlanObject({ id, title: `Plan ${id}`, tasks: [{ id: "t-1", role: "code-agent", globs: [`src/${id}/**`], weight: "normal", deps: [], acs: ["AC-1"] }], ...(verify[id] ? { verify: { test: finalTest(verify[id]) } } : {}) });
  const files = [B, C].flatMap((id) => [[`plans/${id}/plan.json`, asText(planOf(id))], [`plans/${id}/plan.md`, `# ${id}\n`]]);
  const { repoRoot } = makeTempRepo(null, {
    specId: SPEC,
    planId: A,
    branch: BRANCH,
    plan: planOf(A),
    withSpecJson: makeSpecObject({ id: SPEC, plans: [{ id: A }, { id: B }, { id: C, deps: [B] }] }),
    contracts: Object.fromEntries(files),
    extraFiles: {
      "final.mjs": FINAL,
      "package.json": asText(PACKAGE),
      "pkgs/a/package.json": asText({ name: "a", version: "1.0.0", scripts: { build: "node build.mjs" } }),
      ".github/workflows/ci.yml": "name: CI\non: push\n",
      ".github/actions/setup/action.yml": "name: setup\n",
      "scripts/release/publish.mjs": "// publish\n"
    }
  });
  const root = path.join(dir, "repo");
  fs.renameSync(repoRoot, root);
  const remote = path.join(dir, "remote.git");
  gitRun(root, ["clone", "-q", "--bare", root, remote]);
  gitRun(remote, ["symbolic-ref", "HEAD", "refs/heads/main"]);
  gitRun(remote, ["update-ref", "-d", TIP]);
  gitRun(root, ["remote", "add", "origin", remote]);
  gitRun(root, ["fetch", "-q", "origin"]);
  const start = sha(root);
  const ledger = Object.entries(plans).map(([planId, kind]) => ({ commit: finishPlan(root, planId, kind), kind: "settle", planId }));
  return { dir, start, ledger };
}
/** Commits a plan as `settle` does and returns the commit. */
function finishPlan(root, id, kind) {
  if (kind === "parked") return commitFile(root, `${planRel(id)}/handover.md`, `Outcome: parked\nRun: ${id}-20261220T120000Z\nBranch: ${PARKED_BRANCH}\n\nReason: ${REASON}\n`, `chore: park ${id}`);
  fs.mkdirSync(path.join(root, "src", id), { recursive: true });
  fs.writeFileSync(path.join(root, "src", id, "x.js"), `export const id = "${id}";\n`);
  gitRun(root, ["add", "src"]);
  return commitFile(root, `${planRel(id)}/handover.md`, `Outcome: closed\n\n## Pitfalls & Lessons\n- none\n`, `feat: Plan ${id} (${id})`);
}

/** A copy of a template with a config and an approved baseline. */
function setup(t, { plans = ALL_CLOSED, verify = {}, config = {} } = {}) {
  const from = template(plans, verify);
  const dir = path.join(makeTempDir(t), "x");
  fs.cpSync(from.dir, dir, { recursive: true });
  const root = path.join(dir, "repo");
  const remote = path.join(dir, "remote.git");
  gitRun(root, ["remote", "set-url", "origin", remote]);
  const gh = installFakeGh({ bin: BIN, dir: path.join(dir, "gh"), remote });
  const finalLog = path.join(dir, "final.jsonl");
  const autoFile = (name) => path.join(root, ".swarm/auto", SPEC, name);
  const env = {
    ...gh.env,
    FINAL_LOG: finalLog,
    FINAL_REMOTE: remote,
    FINAL_LOCK: autoFile("finish.lock"),
    GH_CONFIG_DIR: path.join(dir, "gh-config"), // even the real gh would not be logged in
    GH_TOKEN: undefined,
    GITHUB_TOKEN: undefined,
    SWARM_UNATTENDED: undefined,
    SWARM_SESSION_ID: undefined,
    npm_config_update_notifier: "false"
  };
  const readJson = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null);
  const r = {
    dir, root, remote, gh, env, autoFile,
    start: from.start,
    at: (rel) => path.join(root, rel),
    write(rel, text) {
      fs.mkdirSync(path.dirname(r.at(rel)), { recursive: true });
      fs.writeFileSync(r.at(rel), text);
    },
    git: (...args) => gitRun(root, args).stdout,
    config: (value) => r.write(".swarm/config.json", asText({ schema: "d3n-swarm/config@1", autonomy: "full", verify: { test: finalTest(), timeoutSec: 60 }, ...value })),
    baseline(mutate) {
      const value = readJson(autoFile("baseline.json"));
      mutate(value);
      fs.writeFileSync(autoFile("baseline.json"), asText(value));
    },
    /** Commits what `change` does. The ledger gets the commit, unless `known` is false. */
    commit(change, { known = true } = {}) {
      change();
      gitRun(root, ["add", "-A"]);
      gitRun(root, ["commit", "-q", "-m", "side commit"]);
      if (known) r.baseline((b) => b.ledger.push({ commit: sha(root), kind: "settle", planId: A }));
      return sha(root);
    },
    /** Every ref of the remote with its commit. */
    refs: () => Object.fromEntries(gitRun(remote, ["for-each-ref", "--format=%(refname) %(objectname)"]).stdout.split("\n").filter(Boolean).map((l) => l.split(" "))),
    /** What the final tests saw, in order. */
    tests: () => (fs.existsSync(finalLog) ? fs.readFileSync(finalLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []),
    failTest: (codes) => (codes ? fs.writeFileSync(`${finalLog}.exit`, JSON.stringify(codes)) : fs.rmSync(`${finalLog}.exit`)),
    /** Commands that the final test runs. */
    duringTest: (...commands) => fs.writeFileSync(`${finalLog}.do`, JSON.stringify(commands)),
    record: (value) => (value === undefined ? readJson(autoFile("finish.json")) : fs.writeFileSync(autoFile("finish.json"), asText({ pushed: null, pr: null, madeReady: false, merged: null, release: null, ...value }))),
    cli: (args, extra = {}) => runSwarmCli(["finish", ...args], { cwd: root, env: { ...env, ...extra } }),
    finish: (target = SPEC_REL, extra) => r.cli([target, "--json"], extra),
    /** Finishes with a value of `ctx.watcher` or a terminal. */
    drive({ target = SPEC_REL, ...more }) {
      const childEnv = { ...process.env, ...env };
      const res = spawnSync(process.execPath, [DRIVER, JSON.stringify({ args: [target, "--json"], ...more })], { cwd: root, env: childEnv, encoding: "utf8" });
      let json = null;
      try {
        json = JSON.parse(res.stdout);
      } catch {} // the caller shows stderr
      return { ...res, json };
    },
    watched: (target) => r.drive({ target, watcher: true })
  };
  r.config(config);
  ensureBaselineSync(root);
  r.baseline((b) => {
    b.startCommit = from.start;
    b.ledger = structuredClone(from.ledger);
    for (const [id, kind] of Object.entries(plans)) if (kind === "parked") b.parked[id] = { branch: PARKED_BRANCH, reason: REASON };
  });
  return r;
}
/** `ensureBaseline` waits only for a lock, which nobody holds here, so the file is there when it returns. */
function ensureBaselineSync(root) {
  ensureBaseline({ paths: resolveRun(root), bundleRoot: REPO_ROOT, fs, gitOpts: {}, now: () => new Date() }, path.join(root, SPEC_REL));
  assert.ok(fs.existsSync(path.join(root, ".swarm/auto", SPEC, "baseline.json")));
}

const why = (res) => `${res.stdout}${res.stderr}`;
const WRITES = ["pr create", "pr edit", "pr comment", "pr ready", "pr ready --undo", "pr merge", "pr merge --disable-auto"];
const written = (r) => r.gh.calls().map((c) => c.cmd).filter((cmd) => WRITES.includes(cmd));

/**
 * Runs `act` and expects this refusal: nothing is pushed and no PR changes. `silent`: `gh` was not even asked.
 * `moves`: someone changes the checkout during `act`, so only GitHub must stay as it was.
 */
function refused(r, act, code, { reason, silent = false, exit = 2, moves = false } = {}) {
  const state = () => ({ refs: r.refs(), prs: r.gh.state().prs, ...(moves ? {} : { head: sha(r.root), status: r.git("status", "--porcelain", "-uall") }) });
  const before = state();
  const calls = r.gh.calls().length;
  const res = act();
  assert.equal(res.json?.code, code, why(res));
  if (reason) assert.equal(res.json.details.reason, reason, why(res));
  assert.equal(res.status, exit, why(res));
  assert.deepEqual(state(), before, "nothing may be pushed or changed");
  assert.deepEqual(written(r), [], "no PR may be written");
  if (silent) assert.equal(r.gh.calls().length, calls, "gh sees nothing");
  return res.json;
}

/** Finishes in a terminal. `prompts` has the name and GIT_TERMINAL_PROMPT of each git command that uses the network, `ssh` the name, GIT_SSH_COMMAND and GIT_SSH. */
function prompted(r, options) {
  const gitLog = path.join(r.dir, "git.jsonl");
  const res = r.drive({ isTTY: true, gitLog, ...options });
  const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { res, prompts: read(gitLog), ssh: read(`${gitLog}.ssh`) };
}

/** Checks a run that ended with one open draft PR for HEAD, and returns the result and the PR. */
function drafted(r, res, { lowered, before = {} } = {}) {
  assert.equal(res.status, 0, why(res));
  const { json } = res;
  assert.equal(json.ok, true);
  assert.equal(json.level, "draft-pr");
  assert.deepEqual([json.merged, json.released], [null, false]);
  if (lowered) assert.deepEqual([...json.lowered].sort(), [...lowered].sort());
  assert.deepEqual(r.refs(), { "refs/heads/main": r.start, ...before, [TIP]: sha(r.root) }, "only the feature branch changes, and it is at HEAD");
  const open = r.gh.state().prs.filter((p) => p.state === "OPEN");
  assert.equal(open.length, 1, "one open PR");
  const [pr] = open;
  assert.equal(pr.isDraft, true);
  assert.equal(pr.headRefName, BRANCH);
  assert.equal(json.pr, pr.url);
  const last = r.tests().at(-1);
  assert.deepEqual([last?.head, last?.status], [sha(r.root), ""], "the final test ran on the last commit");
  assert.equal(r.git("status", "--porcelain", "-uall"), "", "the tree is clean");
  assert.equal(fs.existsSync(r.autoFile("finish.lock")), false, "the lock is free again");
  assert.equal(r.git("for-each-ref", "refs/swarm-finish"), "", "the ref of the fetched base is gone");
  r.gh.calls(); // throws when gh was misused
  return { json, pr };
}

// --- the fixture itself ---

describe("the fake gh", () => {
  /** `gh` as the command under test starts it: by name, from PATH, without a shell. */
  function fake(t) {
    const r = setup(t);
    gitRun(r.remote, ["fetch", "-q", r.root, `${TIP}:${TIP}`]);
    return { r, gh: (...args) => spawnSync("gh", args, { cwd: r.root, env: { ...process.env, ...r.env }, encoding: "utf8" }) };
  }
  const CREATE = ["pr", "create", "--draft", "--title", "A b", "--body", "text"];
  const VIEW = ["--json", "state,isDraft,headRefOid,mergeCommit,statusCheckRollup"];

  test("a PR from its creation to the merge", (t) => {
    const { r, gh } = fake(t);
    const list = () => JSON.parse(gh("pr", "list", "--head", BRANCH, "--state", "open", "--json", "url,isDraft").stdout);
    assert.deepEqual(list(), []);
    const url = gh(...CREATE).stdout.trim();
    assert.deepEqual(list(), [{ url, isDraft: true }]);
    assert.equal(gh(...CREATE).status, 1, "a second PR for the branch");
    const body = path.join(r.dir, "body.md");
    fs.writeFileSync(body, "new\n");
    assert.equal(gh("pr", "edit", url, "--title", "C", "--body-file", body).status, 0);
    assert.deepEqual([r.gh.state().prs[0].title, r.gh.state().prs[0].body], ["C", "new\n"]);

    const head = sha(r.root);
    const view = () => JSON.parse(gh("pr", "view", url, ...VIEW).stdout);
    const merge = (commit) => gh("pr", "merge", url, "--squash", "--match-head-commit", commit);
    assert.deepEqual(view(), { state: "OPEN", isDraft: true, headRefOid: head, mergeCommit: null, statusCheckRollup: [] });
    assert.equal(merge(head).status, 1, "still a draft");
    assert.equal(gh("pr", "ready", url).status, 0);
    assert.equal(merge(r.start).status, 1, "another commit");
    r.gh.set({ merge: "refused" });
    assert.equal(merge(head).status, 1);
    r.gh.set({ merge: "queued" });
    assert.equal(merge(head).status, 0);
    assert.equal(view().state, "OPEN");
    assert.equal(r.gh.state().prs[0].autoMerge, true);
    assert.equal(gh("pr", "merge", "--disable-auto", url).status, 0);
    assert.equal(r.gh.state().prs[0].autoMerge, false);
    assert.equal(gh("pr", "ready", "--undo", url).status, 0);
    assert.equal(view().isDraft, true);
    gh("pr", "ready", url);
    r.gh.set({ merge: "merged" });
    assert.equal(merge(head).status, 0);
    const { state, mergeCommit } = view();
    assert.equal(state, "MERGED");
    assert.equal(r.refs()["refs/heads/main"], mergeCommit.oid);
    assert.equal(sha(r.remote, `${mergeCommit.oid}^{tree}`), sha(r.root, "HEAD^{tree}"));
    assert.equal(sha(r.remote, `${mergeCommit.oid}^`), r.start);
    assert.equal(gh("pr", "ready", "--undo", url).status, 1);
  });

  test("checks and statuses of a commit", (t) => {
    const { r, gh } = fake(t);
    const head = sha(r.root);
    const api = (what, commit = head) => gh("api", `repos/{owner}/{repo}/commits/${commit}/${what}`);
    assert.deepEqual(JSON.parse(api("status").stdout), { state: "pending", statuses: [], sha: head, total_count: 0 });
    const check = { name: "Test", status: "completed", conclusion: "success" };
    r.gh.set({ commits: { [head]: { check_runs: [check] } } });
    assert.deepEqual(JSON.parse(api("check-runs").stdout), { total_count: 1, check_runs: [check] });
    assert.equal(api("check-runs", "0".repeat(40)).status, 1);
    const branchOf = () => JSON.parse(gh("api", "repos/{owner}/{repo}").stdout).default_branch;
    assert.equal(branchOf(), "main");
    r.gh.set({ defaultBranch: "develop" });
    assert.equal(branchOf(), "develop");
  });

  test("a wrong call ends with 1 and makes calls() throw; so does every form that C-10 forbids", (t) => {
    const { r, gh } = fake(t);
    r.gh.calls();
    const log = path.join(r.dir, "gh/calls.jsonl");
    const url = r.gh.addPr({ headRefName: BRANCH });
    for (const args of [["pr", "checks", url], ["release", "create", "v1"], ["pr", "merge", url, "--squash", "--admin"], ["pr", "merge", url, "--squash", "--auto"], ["pr", "create", "--title", "a", "--body", "b"], ["pr", "view", url, "--json", "mergedd"], ["pr", "list", "--unknown"], ["api", "repos/o/r/pulls"]]) {
      fs.writeFileSync(log, "");
      assert.equal(gh(...args).status, 1, args.join(" "));
      assert.throws(() => r.gh.calls(), /gh was used in a way/, args.join(" "));
    }
  });

  test("not logged in, a failure and invalid JSON", (t) => {
    const { r, gh } = fake(t);
    assert.equal(gh("auth", "status").status, 0);
    r.gh.set({ auth: false });
    assert.deepEqual([gh("auth", "status").status, gh("pr", "list", "--json", "url").status], [1, 4]);
    r.gh.set({ auth: true, fail: { "pr list": "HTTP 502" } });
    assert.deepEqual([gh("pr", "list", "--json", "url").status, gh("pr", "list", "--json", "url").stderr], [1, "HTTP 502\n"]);
    r.gh.set({ fail: {}, answer: { "pr list": "<html>" } });
    assert.deepEqual([gh("pr", "list", "--json", "url").status, gh("pr", "list", "--json", "url").stdout], [0, "<html>\n"]);
  });
});

// --- AC-1 ---

describe("AC-1: the config", () => {
  const errorsOf = (finish) => configErrors({ schema: "d3n-swarm/config@1", finish }, loadSchemas());

  test("AC-1 (TC-01): every key with each valid value, alone and together", () => {
    const valid = [
      {},
      ...["draft-pr", "merge", "release"].map((level) => ({ level })),
      ...["squash", "merge", "rebase"].map((mergeMethod) => ({ mergeMethod })),
      { checks: [] },
      { checks: ["Test (ubuntu-latest 1/1, Node 22)", "Lint"] },
      { release: [] },
      { release: [["npm", "run", "release"], ["node", "x.mjs"]] },
      { guardedFiles: [] },
      { guardedFiles: ["scripts/release/**"] },
      { level: "release", mergeMethod: "rebase", checks: ["Test"], release: [["npm", "run", "release"]], guardedFiles: ["scripts/release/**"] }
    ];
    for (const finish of valid) assert.deepEqual(errorsOf(finish), [], JSON.stringify(finish));
  });

  test("AC-1 (TC-01): a wrong type, a wrong value and an unknown key are errors of that key", () => {
    const invalid = {
      level: ["publish", "auto", true, null],
      mergeMethod: ["fast-forward", 1],
      checks: ["Test", [1], { Test: true }],
      release: [["npm run x"], "npm run x", [["npm", 1]], [[]], ["npm", "run", "x"]],
      guardedFiles: ["scripts/**", [1]],
      autoMerge: [true] // unknown
    };
    for (const [key, values] of Object.entries(invalid)) {
      for (const value of values) {
        const errors = errorsOf({ [key]: value });
        assert.ok(errors.length > 0 && errors.every((e) => e.path.startsWith(`$.finish.${key}`)), `${key} ${JSON.stringify(value)}: ${JSON.stringify(errors)}`);
      }
    }
    for (const finish of ["release", [], null, true]) assert.deepEqual(errorsOf(finish).map((e) => e.path), ["$.finish"], JSON.stringify(finish));
  });

  test("AC-1: the question for a config edit names the change and explains finish; an invalid one is denied", (t) => {
    const r = setup(t);
    const file = r.at(".swarm/config.json");
    const ask = (finish) => {
      const content = asText({ ...JSON.parse(fs.readFileSync(file, "utf8")), finish });
      return decide("claude", JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s", permission_mode: "default", cwd: r.root, tool_name: "Write", tool_input: { file_path: file, content } }), { env: { CLAUDE_PROJECT_DIR: r.root }, bundleRoot: REPO_ROOT });
    };
    const { verdict, reason } = ask({ level: "release" });
    assert.equal(verdict, "ask", reason);
    // The explanation is in brackets after the change, as for every other key.
    const [, explained] = /finish[^[\]]*"release"[^[\]]*\[([^\]]+)\]/.exec(reason) ?? [];
    assert.match(explained ?? "", /merge/i, reason);
    assert.match(explained ?? "", /release/i, reason);
    assert.equal(ask({ release: ["npm run x"] }).verdict, "deny");
  });
});

// --- AC-2 ---

describe("AC-2: what finish refuses before it asks gh or pushes", () => {
  const silent = true;

  /** The `.swarm/current` of a real run of 02-b. */
  function runOf(t) {
    const other = setup(t, { plans: { [A]: "closed" } });
    const res = runSwarmCli(["start", planRel(B), "--as", "claude", "--json"], { cwd: other.root });
    assert.equal(res.status, 0, why(res));
    return other.at(".swarm/current");
  }

  test("AC-2 (TC-02): a run in this checkout", (t) => {
    const r = setup(t);
    fs.cpSync(runOf(t), r.at(".swarm/current"), { recursive: true });
    refused(r, r.finish, "E_RUN_EXISTS", { silent });
  });

  test("AC-2 (TC-02): a run of the spec in a linked worktree", (t) => {
    const r = setup(t);
    const linked = path.join(r.dir, "linked");
    r.git("worktree", "add", "-q", "-b", `swarm/${SPEC}/${B}`, linked);
    fs.cpSync(runOf(t), path.join(linked, ".swarm/current"), { recursive: true });
    refused(r, r.finish, "E_RUN_EXISTS", { silent });
  });

  test("AC-2: a damaged run does not count as no run", (t) => {
    const r = setup(t);
    r.write(".swarm/current/run.json", "{");
    const res = r.finish();
    assert.ok(["E_RUN_EXISTS", "E_STATE_CORRUPT"].includes(res.json?.code), why(res));
    refused(r, r.finish, res.json.code, { silent });
  });

  test("AC-2 (TC-02): open plans, each by name, without the parked and the blocked one", (t) => {
    const some = setup(t, { plans: { [A]: "closed" } });
    assert.deepEqual([...refused(some, some.finish, "E_TASKS_OPEN", { silent }).details.open].sort(), [B, C]);

    const blocked = setup(t, { plans: { [B]: "parked" } });
    assert.deepEqual(refused(blocked, blocked.finish, "E_TASKS_OPEN", { silent }).details.open, [A]);
  });

  const dirty = {
    "a changed file": (r) => r.write("src/app.js", "changed\n"),
    "a new file": (r) => r.write("src/new.js", "new\n"),
    "a deleted file": (r) => fs.rmSync(r.at("src/app.js")),
    "a staged file whose working copy is as before": (r) => {
      const text = fs.readFileSync(r.at("src/app.js"), "utf8");
      r.write("src/app.js", "staged\n");
      r.git("add", "src/app.js");
      r.write("src/app.js", text);
    }
  };
  for (const [name, change] of Object.entries(dirty)) {
    test(`AC-2 (TC-02): a tree with ${name}`, (t) => {
      const r = setup(t);
      change(r);
      refused(r, r.finish, "E_BAD_BASE", { silent });
    });
  }

  test("AC-2 (TC-02): a detached HEAD", (t) => {
    const r = setup(t);
    r.git("checkout", "-q", "--detach");
    refused(r, r.finish, "E_BAD_BASE", { silent });
  });

  const branches = { main: {}, master: {}, trunk: { defaultBranch: "trunk" }, "release/1.0": { publish: { mode: "allow", protectedBranches: ["release/*"] } } };
  for (const [name, config] of Object.entries(branches)) {
    test(`AC-2 (TC-02): HEAD on the protected branch ${name}`, (t) => {
      const r = setup(t, { config });
      r.git("checkout", "-q", "-B", name);
      refused(r, r.finish, "E_BAD_BASE", { silent });
      refused(r, r.watched, "E_BAD_BASE", { silent });
    });
  }

  test("AC-2: HEAD on the default branch of GitHub, which the config does not name", (t) => {
    const r = setup(t, { config: MERGE });
    gitRun(r.remote, ["branch", "develop", "main"]);
    r.gh.set({ defaultBranch: "develop" });
    r.git("checkout", "-q", "-B", "develop");
    refused(r, r.finish, "E_BAD_BASE"); // only gh knows this one
    refused(r, r.watched, "E_BAD_BASE");
    r.config({}); // level draft-pr
    r.config({}); // level draft-pr
    refused(r, r.finish, "E_BAD_BASE");
  });

  for (const level of ["merge", "draft-pr"]) {
    test(`AC-2: HEAD on the default branch of GitHub, and the config names another one, at level ${level}`, (t) => {
      const r = setup(t, { config: { ...MERGE, finish: { ...MERGE.finish, level }, defaultBranch: "develop" } });
      for (const name of ["develop", "trunk"]) gitRun(r.remote, ["branch", name, "main"]);
      r.gh.set({ defaultBranch: "trunk" });
      r.git("checkout", "-q", "-B", "trunk");
      refused(r, r.finish, "E_BAD_BASE");
      refused(r, r.watched, "E_BAD_BASE");
    });
  }

  test("AC-2 (TC-02): a group merge that was never verified", (t) => {
    const r = setup(t);
    const before = sha(r.root);
    r.git("checkout", "-q", "-b", "side");
    r.commit(() => r.write("src/side.js", "side\n"));
    r.git("checkout", "-q", BRANCH);
    r.git("merge", "-q", "--no-ff", "-m", `merge(swarm): ${B}`, "side");
    r.baseline((b) => b.ledger.push({ commit: sha(r.root), kind: "merge", planId: B }));
    r.git("update-ref", `refs/swarm/unverified/${encodeURIComponent(BRANCH)}`, before);
    refused(r, r.finish, "E_MERGE_UNVERIFIED", { silent });
    r.git("update-ref", "-d", `refs/swarm/unverified/${encodeURIComponent(BRANCH)}`);
    drafted(r, r.finish());
  });

  test("AC-2: a group merge that is not finished → E_MERGE_UNVERIFIED", (t) => {
    const r = setup(t);
    r.baseline((b) => (b.merging = { group: "g", at: "2026-12-20T12:00:00.000Z" }));
    refused(r, r.finish, "E_MERGE_UNVERIFIED", { silent });
  });

  test("AC-2: no baseline → E_BASELINE_CHANGED, and the hint names spec approve", (t) => {
    const r = setup(t);
    fs.rmSync(r.autoFile("baseline.json"));
    assert.match(refused(r, r.finish, "E_BASELINE_CHANGED", { silent }).details.hint, new RegExp(`spec approve ${SPEC_REL}`));
  });

  test("AC-2: a plan folder that spec.json does not name → E_USAGE", (t) => {
    const r = setup(t);
    r.commit(() => fs.cpSync(r.at(planRel(A)), r.at(planRel("09-x")), { recursive: true }));
    refused(r, () => r.finish(planRel("09-x")), "E_USAGE", { exit: 64, silent });
  });

  test("AC-2: a halted spec, with its reason", (t) => {
    const r = setup(t);
    fs.writeFileSync(r.autoFile("halt.json"), asText({ at: "2026-12-20T12:00:00.000Z", reason: "ask about the price" }));
    refused(r, r.finish, "E_SPEC_HALTED", { reason: "ask about the price", silent });
  });

  const changes = {
    "a changed plan": [ALL_CLOSED, (r) => r.write(`${planRel(B)}/plan.md`, "# Less\n"), `file plans/${B}/plan.md`],
    "a changed spec.json": [ALL_CLOSED, (r) => r.write(`${SPEC_REL}/spec.json`, fs.readFileSync(r.at(`${SPEC_REL}/spec.json`), "utf8").replace("Demo spec", "Other")), "file spec.json"],
    "a plan that nobody settled": [{ [A]: "closed", [C]: "closed" }, (r) => r.write(`${planRel(B)}/handover.md`, "Outcome: closed\n"), `outcome ${B}`]
  };
  for (const [name, [plans, change, line]] of Object.entries(changes)) {
    test(`AC-2: ${name}, although it is committed`, (t) => {
      const r = setup(t, { plans });
      r.commit(() => change(r));
      assert.deepEqual(refused(r, r.finish, "E_BASELINE_CHANGED", { silent }).details.changes, [line]);
    });
  }

  test("AC-2: another finish holds the lock → exit code 73, and its lock stays", (t) => {
    const r = setup(t);
    const lock = JSON.stringify({ pid: process.pid, host: os.hostname(), token: "x", at: new Date().toISOString() });
    fs.writeFileSync(r.autoFile("finish.lock"), lock);
    refused(r, r.finish, "E_LOCK_BUSY", { exit: 73, silent });
    assert.equal(fs.readFileSync(r.autoFile("finish.lock"), "utf8"), lock);
  });

  for (const [file, text] of [["finish.json", "{"], ["finish.json", '{ "pushed": 1 }'], ["finish.json", ""], ["baseline.json", "{"]]) {
    test(`AC-2: a ${file} that holds ${JSON.stringify(text)} never counts as missing`, (t) => {
      const r = setup(t);
      fs.writeFileSync(r.autoFile(file), text);
      refused(r, r.finish, "E_STATE_CORRUPT");
      assert.equal(fs.readFileSync(r.autoFile(file), "utf8"), text);
    });
  }

  const configs = { '"auto"': { autonomy: "auto" }, '"manual"': { autonomy: "manual" }, "no autonomy": { autonomy: undefined }, 'an invalid config with "full"': { unknown: 1 } };
  for (const [name, config] of Object.entries(configs)) {
    test(`AC-2 (C-02): ${name} → E_HUMAN_REQUIRED`, (t) => {
      const r = setup(t);
      r.config({ ...MERGE, ...config });
      refused(r, r.finish, "E_HUMAN_REQUIRED", { silent });
      refused(r, r.watched, "E_HUMAN_REQUIRED", { silent });
    });
  }

  test("AC-2: no folder, or a folder that is no spec or plan → E_USAGE", (t) => {
    const r = setup(t);
    for (const args of [[], ["docs/specs/no-such-spec"], ["src"], [SPEC_REL, "extra"]]) {
      const { details } = refused(r, () => r.cli([...args, "--json"]), "E_USAGE", { exit: 64, silent });
      assert.equal("command" in details, false, "not because the command is unknown");
    }
  });
});

describe("AC-2: gh cannot be asked", () => {
  /** A PATH with git but without gh. */
  function pathWithoutGh(r) {
    const has = (dir, name) => fs.existsSync(path.join(dir, process.platform === "win32" ? `${name}.exe` : name));
    const dirs = process.env.PATH.split(path.delimiter).filter(Boolean);
    const kept = dirs.filter((d) => !has(d, "gh"));
    if (!kept.some((d) => has(d, "git"))) {
      const dir = path.join(r.dir, "tools");
      fs.mkdirSync(dir);
      fs.symlinkSync(path.join(dirs.find((d) => has(d, "git")), "git"), path.join(dir, "git")); // POSIX: both are in one folder
      kept.unshift(dir);
    }
    return kept.join(path.delimiter);
  }

  test("AC-2 (TC-20): gh is missing → gh-missing", (t) => {
    const r = setup(t);
    const PATH = pathWithoutGh(r);
    assert.equal(spawnSync("gh", ["--version"], { env: { ...process.env, PATH } }).error?.code, "ENOENT", "the fixture hides gh");
    assert.equal(spawnSync("git", ["--version"], { env: { ...process.env, PATH } }).status, 0);
    refused(r, () => r.finish(SPEC_REL, { PATH }), "E_UNATTENDED_BLOCKED", { reason: "gh-missing" });
  });

  const rows = {
    "is not logged in": [{ auth: false }, "gh-auth"],
    "answers with an error": [{ fail: { "pr list": "HTTP 502: Bad Gateway" } }, "gh-failed"],
    "answers with text that is not JSON": [{ answer: { "pr list": "<html>busy</html>" } }, "gh-failed"],
    "answers with nothing": [{ answer: { "pr list": "" } }, "gh-failed"],
    "answers with JSON that is not a list": [{ answer: { "pr list": '{"message":"busy"}' } }, "gh-failed"],
    "fails to name the default branch": [{ fail: { "api repo": "gh: Not Found (HTTP 404)" } }, "gh-failed"],
    "has an old login when it is asked for the default branch": [{ fail: { "api repo": "gh: Bad credentials (HTTP 401)" } }, "gh-auth"],
    "names the default branch in text that is not JSON": [{ answer: { "api repo": "<html>main</html>" } }, "gh-failed"],
    "leaves out the default branch": [{ answer: { "api repo": '{"name":"demo"}' } }, "gh-failed"],
    "gives an empty default branch": [{ answer: { "api repo": '{"default_branch":""}' } }, "gh-failed"]
  };
  for (const [name, [state, reason]] of Object.entries(rows)) {
    test(`AC-2 (TC-20): gh ${name} → ${reason}, which is not the same as "no PR"`, (t) => {
      const r = setup(t);
      r.gh.set(state);
      refused(r, r.finish, "E_UNATTENDED_BLOCKED", { reason });
    });
  }
  for (const [error, reason] of [["Not Found (HTTP 404)", "gh-failed"], ["Bad credentials (HTTP 401)", "gh-auth"]]) {
    test(`AC-2 (TC-20): the config names a default branch, and gh cannot name the one of GitHub → ${reason}`, (t) => {
      const r = setup(t, { config: { defaultBranch: "main" } });
      r.gh.set({ fail: { "api repo": `gh: ${error}` } });
      refused(r, r.finish, "E_UNATTENDED_BLOCKED", { reason });
    });
  }
});

// --- AC-3 ---

describe("AC-3: the draft PR", () => {
  test("AC-3 (TC-03): every plan is closed → the exact result, the record, one draft PR and the upstream", (t) => {
    const r = setup(t, { config: { ...MERGE, finish: { checks: ["Test"] } } }); // level is draft-pr by default
    const { json, pr } = drafted(r, r.watched());
    assert.deepEqual(json, { ok: true, level: "draft-pr", wanted: "draft-pr", lowered: [], pr: pr.url, merged: null, released: false, test: { exit: 0, timedOut: false } });
    assert.deepEqual(r.record(), { pushed: sha(r.root), pr: pr.url, madeReady: false, merged: null, release: null });
    assert.match(pr.title, /\S/);
    assert.doesNotMatch(pr.title, /incomplete/i);
    for (const id of [A, B, C]) assert.ok(pr.body.includes(id), pr.body);
    assert.equal(pr.baseRefName, "main", "the default of GitHub");
    assert.equal(r.gh.calls().filter((c) => c.cmd === "api repo").length, 1, "GitHub is asked once for its default branch");
    assert.equal(r.git("rev-parse", "--abbrev-ref", "@{upstream}").trim(), `origin/${BRANCH}`);
  });

  test("AC-3: the final test runs once, before the push, while the lock is held", (t) => {
    const r = setup(t);
    drafted(r, r.finish());
    assert.deepEqual(r.tests(), [{ name: "config", head: sha(r.root), status: "", remote: `refs/heads/main ${r.start}`, locked: true }]);
  });

  test("AC-3: defaultBranch of the config is the base of the PR", (t) => {
    const r = setup(t, { config: { defaultBranch: "trunk" } });
    gitRun(r.remote, ["branch", "trunk", "main"]);
    assert.equal(drafted(r, r.finish(), { before: { "refs/heads/trunk": r.start } }).pr.baseRefName, "trunk");
    assert.equal(r.gh.calls().filter((c) => c.cmd === "api repo").length, 1, "GitHub is asked once, because its default branch is protected too");
  });

  test("AC-3 (TC-03): closed, parked and blocked → [incomplete], the reason and the local branch", (t) => {
    const r = setup(t, { plans: BLOCKED });
    r.git("branch", PARKED_BRANCH);
    const { pr } = drafted(r, r.finish()); // which also checks that the parked branch was not pushed
    assert.ok(pr.title.startsWith("[incomplete]"), pr.title);
    for (const text of [A, B, C, REASON, PARKED_BRANCH]) assert.ok(pr.body.includes(text), `${text} is not in:\n${pr.body}`);
  });

  test("AC-3 (TC-03): after a retry of the parked plan the same PR has another title and body", (t) => {
    const r = setup(t, { plans: ONE_PARKED });
    const first = drafted(r, r.finish()).pr;
    assert.ok(first.title.startsWith("[incomplete]"), first.title);
    assert.ok(first.body.includes(REASON), first.body);

    const commit = finishPlan(r.root, B, "closed");
    r.baseline((b) => {
      b.parked = {};
      b.settled.push(B);
      b.ledger.push({ commit, kind: "settle", planId: B });
    });
    const { pr } = drafted(r, r.finish());
    assert.equal(pr.url, first.url);
    assert.doesNotMatch(pr.title, /incomplete/i);
    assert.match(pr.title, /\S/);
    assert.ok(!pr.body.includes(REASON), pr.body);
    assert.equal(r.gh.state().prs.length, 1);
    assert.equal(r.record().pushed, sha(r.root));
  });

  test("AC-3 (TC-03): a draft that is already there gets the title and body of now", (t) => {
    const r = setup(t, { plans: ONE_PARKED });
    gitRun(r.remote, ["update-ref", TIP, r.start]);
    const url = r.gh.addPr({ headRefName: BRANCH, title: "wip", body: "nothing yet" });
    const { pr } = drafted(r, r.finish());
    assert.equal(pr.url, url);
    assert.equal(r.gh.state().prs.length, 1);
    assert.ok(pr.title.startsWith("[incomplete]"), pr.title);
    assert.ok(pr.body.includes(REASON), pr.body);
  });

  test("AC-3: a second call without new work keeps the one PR and tests again", (t) => {
    const r = setup(t);
    const { url } = drafted(r, r.finish()).pr;
    assert.equal(drafted(r, r.finish()).pr.url, url);
    assert.equal(r.gh.state().prs.length, 1);
    assert.equal(r.tests().length, 2);
  });

  test("AC-3: an amendment that a reviewer approved is named with its reason", (t) => {
    const r = setup(t);
    r.baseline((b) => b.amendments.push({ planId: B, newFp: `sha256:${"a".repeat(64)}`, reason: "the scope lacked one folder" }));
    const { pr } = drafted(r, r.finish());
    assert.ok(pr.body.includes("the scope lacked one folder"), pr.body);
  });

  test("AC-3: a login in a URL that an agent wrote is not in the title or body, wherever the text is cut", (t) => {
    const r = setup(t, { plans: ONE_PARKED });
    const urls = (n) => `see https://someone:S3CRET${n}@example.com/${n}.git and https://S3CRET${n}@example.org/${n}`;
    // The second text of each pair ends within the login when it is cut to 200 (title) or 300 characters.
    const long = (n, pad) => `${"x".repeat(pad)} https://someone:${`S3CRET${n}`.repeat(12)}@example.com/`;
    const files = { "spec.json": urls(1), [`plans/${A}/plan.json`]: urls(2), [`plans/${C}/plan.json`]: long(3, 270) };
    const edited = Object.entries(files).map(([name, title]) => [name, asText({ ...JSON.parse(fs.readFileSync(r.at(`${SPEC_REL}/${name}`), "utf8")), title })]);
    r.commit(() => edited.forEach(([name, text]) => r.write(`${SPEC_REL}/${name}`, text)));
    r.baseline((b) => {
      for (const [name, text] of edited) b.files[name] = hashText(text);
      b.parked[B].reason = urls(4);
      b.amendments.push({ planId: C, newFp: `sha256:${"a".repeat(64)}`, reason: urls(5) }, { planId: C, newFp: `sha256:${"a".repeat(64)}`, reason: long(6, 270) });
    });
    const { pr } = drafted(r, r.finish());
    assert.doesNotMatch(`${pr.title}\n${pr.body}`, /S3CRET|someone/);
    assert.ok(pr.title.includes("example.com/1.git"), `the rest of the text stays: ${pr.title}`);
    for (const n of [2, 4, 5]) assert.ok(pr.body.includes(`example.com/${n}.git`), `the rest of the text stays: ${pr.body}`);

    const text = asText({ ...JSON.parse(edited[0][1]), title: long(7, 170) });
    r.commit(() => r.write(`${SPEC_REL}/spec.json`, text));
    r.baseline((b) => (b.files["spec.json"] = hashText(text)));
    assert.doesNotMatch(drafted(r, r.finish()).pr.title, /S3CRET|someone/);
  });

  const settings = {
    "push.default=upstream with origin/main as upstream": [["config", "push.default", "upstream"], ["branch", "-q", "--set-upstream-to=origin/main"]],
    "remote.origin.push to main": [["config", "remote.origin.push", "HEAD:refs/heads/main"]],
    "remote.origin.push with force for every branch": [["branch", "other"], ["config", "remote.origin.push", "+refs/heads/*:refs/heads/*"]],
    // git then also sends the annotated tags of the pushed commits, and a tag can start a release
    "push.followTags": [["config", "push.followTags", "true"], ["tag", "-a", "v9.9.9", "-m", "v9.9.9"]]
  };
  for (const [name, commands] of Object.entries(settings)) {
    test(`AC-3 (TC-04): ${name} → only the feature branch changes`, (t) => {
      const r = setup(t);
      for (const args of commands) r.git(...args);
      drafted(r, r.finish());
    });
  }

  const fails = {
    "a final test that fails": (r) => r.failTest({ config: 1 }),
    "a final test that does not exist": (r) => r.config({ verify: { test: ["no-such-program-d3n"] } }),
    "a final test that runs too long": (r) => r.config({ verify: { test: [process.execPath, "-e", "setTimeout(() => {}, 60000)"], timeoutSec: 1 } })
  };
  for (const [name, prepare] of Object.entries(fails)) {
    test(`AC-3 (TC-06): ${name} → test-failed, nothing pushed, no PR`, (t) => {
      const r = setup(t);
      prepare(r);
      refused(r, r.finish, "E_UNATTENDED_BLOCKED", { reason: "test-failed" });
      assert.equal(r.record()?.pushed ?? null, null);
    });
  }

  test("AC-3 (TC-06): after the test is repaired the next call makes the PR", (t) => {
    const r = setup(t);
    r.failTest({ config: 3 });
    refused(r, r.finish, "E_UNATTENDED_BLOCKED", { reason: "test-failed" });
    r.failTest(null);
    drafted(r, r.finish());
  });

  test("AC-3 (TC-06): the remote branch has another commit → no force, push-rejected, no PR", (t) => {
    const r = setup(t);
    r.git("checkout", "-q", "-b", "other", "main");
    const foreign = commitFile(r.root, "foreign.txt", "from someone else\n");
    gitRun(r.remote, ["fetch", "-q", r.root, `refs/heads/other:${TIP}`]);
    r.git("checkout", "-q", BRANCH);
    refused(r, r.finish, "E_UNATTENDED_BLOCKED", { reason: "push-rejected" });
    assert.equal(r.refs()[TIP], foreign);
  });

  test("AC-3 (TC-06): the pre-push hook of the repo runs, and its failure is push-rejected", (t) => {
    const r = setup(t);
    const hook = r.at(".git/hooks/pre-push");
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.writeFileSync(hook, "#!/bin/sh\necho not today >&2\nexit 1\n", { mode: 0o755 });
    refused(r, r.finish, "E_UNATTENDED_BLOCKED", { reason: "push-rejected" });
  });

  const verify = { [A]: "a", [B]: "a", [C]: "c" };
  test("AC-3: without verify.test in the config, each different test of the closed plans runs once", (t) => {
    const r = setup(t, { verify, config: { verify: undefined } });
    drafted(r, r.finish());
    assert.deepEqual(r.tests().map((x) => x.name).sort(), ["a", "c"]);
  });

  test("AC-3: a failure of any of them pushes nothing", (t) => {
    for (const name of ["a", "c"]) {
      const r = setup(t, { verify, config: { verify: undefined } });
      r.failTest({ [name]: 1 });
      refused(r, r.finish, "E_UNATTENDED_BLOCKED", { reason: "test-failed" });
    }
  });

  test("AC-3: the test of a parked plan does not run", (t) => {
    const r = setup(t, { plans: ONE_PARKED, verify: { [A]: "a", [B]: "b", [C]: "a" }, config: { verify: undefined } });
    drafted(r, r.finish());
    assert.deepEqual(r.tests().map((x) => x.name), ["a"]);
  });

  test("AC-3: verify.test of the config wins over those of the plans", (t) => {
    const r = setup(t, { verify });
    drafted(r, r.finish());
    assert.deepEqual(r.tests().map((x) => x.name), ["config"]);
  });

  test("AC-3: without any verify.test, npm test is the final test", (t) => {
    const r = setup(t, { config: { verify: undefined } });
    r.failTest({ npm: 1 });
    refused(r, r.finish, "E_UNATTENDED_BLOCKED", { reason: "test-failed" });
    r.failTest(null);
    drafted(r, r.finish());
    assert.deepEqual(r.tests().map((x) => x.name), ["npm", "npm"]);
  });
});

describe("AC-2, AC-3: something changes while finish works", () => {
  const COMMIT = ["git", "-c", "user.name=Swarm Test", "-c", "user.email=test@example.com", "commit", "-q", "--allow-empty", "-m", "nobody tested this"];
  const SWITCH = ["git", "checkout", "-q", "-b", "elsewhere"]; // at the same commit
  const writeFile = (file, text) => [process.execPath, "-e", "require('fs').writeFileSync(process.argv[1], process.argv[2])", file, text];

  for (const [name, command] of Object.entries({ "makes a commit": COMMIT, "switches to another branch": SWITCH })) {
    test(`AC-2, AC-3: the final test ${name} → E_BAD_BASE, nothing pushed, no PR`, (t) => {
      const r = setup(t);
      const before = r.git("log", "-1", "--format=%H %D");
      r.duringTest(command);
      refused(r, r.finish, "E_BAD_BASE", { moves: true });
      assert.notEqual(r.git("log", "-1", "--format=%H %D"), before, "the final test did it");
      assert.equal(r.tests().length, 1);
    });
  }

  test("AC-2, AC-3: a halt that comes during the final test → E_SPEC_HALTED, nothing pushed, no PR", (t) => {
    const r = setup(t);
    r.duringTest(writeFile(r.autoFile("halt.json"), asText({ at: "2026-12-20T12:00:00.000Z", reason: "stop, the price is wrong" })));
    refused(r, r.finish, "E_SPEC_HALTED", { reason: "stop, the price is wrong" });
    assert.equal(r.tests().length, 1);
  });

  test("AC-4: a human makes the draft ready, or closes the PR, during the final test → pr-ready or pr-closed, nothing pushed", (t) => {
    for (const [patch, reason] of [[{ isDraft: false }, "pr-ready"], [{ state: "CLOSED" }, "pr-closed"]]) {
      const r = setup(t);
      const { pr } = drafted(r, r.finish());
      r.commit(() => r.write("src/app.js", "// newer\n"));
      const [refs, writes] = [r.refs(), written(r)];
      const { prs } = r.gh.state();
      const changed = [{ ...prs[0], ...patch }];
      r.duringTest(writeFile(path.join(r.dir, "gh/state.json"), JSON.stringify({ ...r.gh.state(), prs: changed })));
      const res = r.finish();
      assert.deepEqual([res.status, res.json?.code, res.json?.details?.reason], [2, "E_UNATTENDED_BLOCKED", reason], why(res));
      assert.deepEqual([r.refs(), written(r), r.gh.state().prs], [refs, writes, changed], `${reason}: ${pr.url} is as the human left it`);
      assert.equal(r.tests().length, 2);
    }
  });

  const edits = { "a commit": () => COMMIT, "another branch": () => SWITCH, "a changed file": (r) => writeFile(r.at("src/app.js"), "changed\n"), "a new file": (r) => writeFile(r.at("src/new.js"), "new\n") };
  for (const [name, command] of Object.entries(edits)) {
    for (const [said, answer] of [["yes", SPEC], ["no", "no"]]) {
      test(`AC-2, AC-10: ${name} while the question is open, and the answer is ${said} → E_BAD_BASE, before the final test`, (t) => {
        const r = setup(t, { config: MERGE });
        refused(r, () => r.drive({ isTTY: true, answers: [answer], whileAsked: [command(r)] }), "E_BAD_BASE", { moves: true });
        assert.deepEqual(r.tests(), [], "the human was asked about something else, so nothing goes on");
      });
    }
  }
});

describe("AC-3: finish is cut off, or gh fails after the push", () => {
  for (const when of ["killBefore", "killAfter"]) {
    test(`AC-3 (TC-11): finish is killed right ${when === "killBefore" ? "before" : "after"} the PR is made → the next call ends with one PR`, (t) => {
      const r = setup(t);
      r.gh.set({ [when]: "pr create" });
      const res = r.finish();
      assert.equal(r.gh.state().killed, 1, `not stopped: ${why(res)}`);
      assert.notEqual(res.status, 0);
      assert.equal(r.refs()[TIP], sha(r.root), "the push came first");
      assert.equal(r.gh.state().prs.length, when === "killAfter" ? 1 : 0);
      assert.equal(r.record()?.pr ?? null, null, "the PR is not recorded");

      const { pr } = drafted(r, r.finish());
      assert.equal(r.gh.state().prs.length, 1, "one PR");
      assert.equal(r.record().pr, pr.url);
    });
  }

  test("AC-3: gh fails to make the PR → an error, and the next call makes it", (t) => {
    const r = setup(t);
    r.gh.set({ fail: { "pr create": "HTTP 502: Bad Gateway" } });
    const res = r.finish();
    assert.equal(res.json?.code, "E_UNATTENDED_BLOCKED", why(res));
    assert.equal(res.json.details.reason, "gh-failed");
    assert.equal(res.status, 2);
    r.gh.set({ fail: {} });
    drafted(r, r.finish());
  });
});

// --- AC-4 ---

describe("AC-4: when there must be no push", () => {
  /** An open PR for an older state of the branch, ready for review. */
  function ready(t, record) {
    const r = setup(t);
    gitRun(r.remote, ["update-ref", TIP, r.start]);
    const url = r.gh.addPr({ headRefName: BRANCH, isDraft: false, title: "mine", body: "please review" });
    if (record) r.record({ pushed: r.start, pr: url, ...record });
    return { r, url };
  }

  test("AC-4 (TC-07): a PR that a human made ready → pr-ready", (t) => {
    const { r } = ready(t);
    refused(r, r.finish, "E_UNATTENDED_BLOCKED", { reason: "pr-ready" });
    refused(r, r.watched, "E_UNATTENDED_BLOCKED", { reason: "pr-ready" });
  });

  test("AC-4 (TC-07): a PR that finish opened as a draft and a human made ready → pr-ready", (t) => {
    const { r } = ready(t, { madeReady: false });
    refused(r, r.finish, "E_UNATTENDED_BLOCKED", { reason: "pr-ready" });
  });

  test("AC-4 (TC-07): a PR that finish itself made ready → it goes on", (t) => {
    const { r, url } = ready(t, { madeReady: true });
    const res = r.finish();
    assert.equal(res.status, 0, why(res));
    assert.deepEqual([res.json.level, res.json.pr], ["draft-pr", url]);
    assert.deepEqual(r.refs(), { "refs/heads/main": r.start, [TIP]: sha(r.root) });
    const { prs } = r.gh.state();
    assert.equal(prs.length, 1);
    for (const id of [A, B, C]) assert.ok(prs[0].body.includes(id), prs[0].body);
  });

  test("AC-4: finish had made the PR ready, a human made it a draft, and later ready again → pr-ready", (t) => {
    const { r } = ready(t, { madeReady: true });
    const isDraft = (value) => r.gh.set({ prs: [{ ...r.gh.state().prs[0], isDraft: value }] });
    isDraft(true);
    r.failTest({ config: 1 });
    refused(r, r.finish, "E_UNATTENDED_BLOCKED", { reason: "test-failed" }); // this call has seen the draft
    isDraft(false);
    refused(r, r.finish, "E_UNATTENDED_BLOCKED", { reason: "pr-ready" });
  });

  test("AC-4: HEAD is newer than the PR that finish made ready, and the way back to a draft fails → gh-failed, nothing pushed", (t) => {
    const { r } = ready(t, { madeReady: true });
    r.gh.set({ fail: { "pr ready --undo": "HTTP 502: Bad Gateway" } });
    const refs = r.refs();
    const res = r.finish();
    assert.deepEqual([res.status, res.json?.code, res.json?.details?.reason], [2, "E_UNATTENDED_BLOCKED", "gh-failed"], why(res));
    assert.deepEqual([r.refs(), r.record().pushed, r.record().madeReady], [refs, r.start, true]);
    assert.deepEqual(written(r), ["pr merge --disable-auto", "pr ready --undo"]);
  });

  /** The PR is ready at HEAD, because an earlier call was killed before the merge, or could not undo it. */
  function leftReady(t, options) {
    const r = setup(t, options);
    gitRun(r.remote, ["fetch", "-q", r.root, `${TIP}:${TIP}`]);
    const url = r.gh.addPr({ headRefName: BRANCH, isDraft: false, autoMerge: true, statusCheckRollup: GREEN });
    r.record({ pushed: sha(r.root), pr: url, madeReady: true });
    return { r, url };
  }
  const UNDO = ["pr merge --disable-auto", "pr ready --undo"];
  const undone = (r) => written(r).filter((cmd) => UNDO.includes(cmd));
  const lowering = {
    "an agent calls, level merge": [{ config: MERGE }, (r) => r.finish(), ["no-confirmation"]],
    "an agent calls, level draft-pr": [{}, (r) => r.finish(), []],
    "the watcher calls, but publish.mode does not allow it": [{ config: { finish: MERGE.finish } }, (r) => r.watched(), ["publish-mode"]]
  };
  for (const [name, [options, act, lowered]] of Object.entries(lowering)) {
    test(`AC-4, AC-5: finish left the PR ready, and now ${name} → it is a draft again`, (t) => {
      const { r } = leftReady(t, options);
      const { pr } = drafted(r, act(r), { lowered });
      assert.equal(pr.autoMerge, false);
      assert.deepEqual(undone(r), UNDO);
      assert.equal(r.record().madeReady, false);
    });
  }

  test("AC-4, AC-5: a --disable-auto that fails does not stop the way back to a draft", (t) => {
    const { r } = leftReady(t, { config: MERGE });
    r.gh.set({ fail: { "pr merge --disable-auto": "GraphQL: Can't disable auto-merge for this pull request" } });
    drafted(r, r.finish(), { lowered: ["no-confirmation"] });
    assert.deepEqual(undone(r), UNDO);
    assert.equal(r.record().madeReady, false);
  });

  test("AC-4, AC-5: the PR cannot be made a draft → the human is told, and the next call tries again", (t) => {
    const { r } = leftReady(t, { config: MERGE });
    r.gh.set({ fail: { "pr ready --undo": "HTTP 502: Bad Gateway" } });
    const res = r.cli([SPEC_REL]);
    assert.deepEqual(undone(r), UNDO, why(res));
    assert.equal(r.record().madeReady, true, "otherwise the next call takes it for the work of a human");
    assert.ok(why(res).split("\n").some((l) => !/^\w+: /.test(l) && /draft/i.test(l)), `no sentence for the human in:\n${why(res)}`);
    r.gh.set({ fail: {} });
    drafted(r, r.finish());
    assert.equal(r.record().madeReady, false);
  });

  test("AC-4: a call that may merge keeps the PR ready and goes on", (t) => {
    const { r } = leftReady(t, { config: MERGE });
    const res = r.watched();
    assert.equal(res.status, 0, why(res));
    assert.deepEqual([res.json.level, res.json.lowered], ["merge", []]);
    assert.deepEqual(undone(r), []);
  });

  const none = { "every plan is parked": { [A]: "parked", [B]: "parked", [C]: "parked" }, "one plan is parked and the others wait for it": { [A]: "parked", [B]: "parked" } };
  for (const [name, plans] of Object.entries(none)) {
    test(`AC-4 (TC-07): ${name} → nothing-closed`, (t) => {
      const r = setup(t, { plans });
      refused(r, r.finish, "E_UNATTENDED_BLOCKED", { reason: "nothing-closed" });
      refused(r, r.watched, "E_UNATTENDED_BLOCKED", { reason: "nothing-closed" });
    });
  }
});

// --- AC-5 ---

describe("AC-5: what keeps finish at the draft PR, although the watcher calls it", () => {
  const edit = (r, rel, change) => r.write(rel, asText(change(JSON.parse(fs.readFileSync(r.at(rel), "utf8")))));

  const rows = {
    "publish.mode is missing": [{ config: { finish: MERGE.finish } }, () => ["publish-mode"]],
    "publish.mode is pr-only": [{ config: { ...MERGE, publish: { mode: "pr-only" } } }, () => ["publish-mode"]],
    "a plan is parked": [{ plans: ONE_PARKED, config: MERGE }, () => ["not-all-closed"]],
    "checks is missing": [{ config: { ...MERGE, finish: { level: "merge" } } }, () => ["no-checks"]],
    "checks is empty": [{ config: { ...MERGE, finish: { level: "merge", checks: [] } } }, () => ["no-checks"]],
    "the config changed": [{ config: MERGE }, (r) => (r.config({ ...MERGE, uiGlobs: ["ui/**"] }), ["config-changed"])],
    "commits are missing in the ledger": [
      { config: MERGE },
      (r) => [1, 2].map((n) => `unknown-commit: ${r.commit(() => r.write("src/app.js", `// by hand ${n}\n`), { known: false })}`)
    ],
    "a release command starts git": [{ config: { ...MERGE, finish: { ...MERGE.finish, level: "release", release: [["npm", "run", "x"], ["git", "tag", "v1"]] } } }, () => ["release-git"]]
  };
  for (const [name, [options, prepare]] of Object.entries(rows)) {
    test(`AC-5 (TC-08): ${name}`, (t) => {
      const r = setup(t, options);
      const lowered = prepare(r);
      const { json, pr } = drafted(r, r.watched(), { lowered });
      assert.equal(json.wanted, options.config.finish.level);
      for (const text of lowered.filter((l) => l.startsWith("unknown-commit: "))) assert.ok(pr.body.includes(text.slice(16, 23)), `the PR says so: ${pr.body}`);
    });
  }

  const guarded = {
    "workflows, actions, package.json scripts and guardedFiles": [
      (r) => {
        r.write(".github/workflows/ci.yml", "name: other\n");
        r.write(".github/workflows/deep/new.yml", "name: new\n");
        fs.rmSync(r.at(".github/actions/setup/action.yml"));
        edit(r, "package.json", (p) => ({ ...p, scripts: { test: "true" } }));
        edit(r, "pkgs/a/package.json", (p) => ({ ...p, scripts: { ...p.scripts, postinstall: "node x.mjs" } }));
        r.write("pkgs/new/package.json", asText({ name: "new", scripts: { release: "node x.mjs" } }));
        r.write("scripts/release/hướng dẫn.txt", "text\n");
        r.write("scripts/other.mjs", "// not guarded\n");
        r.write(".github/ISSUE_TEMPLATE.md", "not guarded\n");
      },
      [".github/workflows/ci.yml", ".github/workflows/deep/new.yml", ".github/actions/setup/action.yml", "package.json", "pkgs/a/package.json", "pkgs/new/package.json", "scripts/release/hướng dẫn.txt"]
    ],
    "a workflow and a release script that moved to another folder": [
      (r) => {
        fs.mkdirSync(r.at("old"));
        fs.renameSync(r.at(".github/workflows/ci.yml"), r.at("old/ci.yml"));
        fs.renameSync(r.at("scripts/release/publish.mjs"), r.at("old/publish.mjs"));
      },
      [".github/workflows/ci.yml", "scripts/release/publish.mjs"]
    ],
    "scripts that are gone from a package.json": [(r) => edit(r, "pkgs/a/package.json", ({ scripts, ...p }) => p), ["pkgs/a/package.json"]]
  };
  for (const [name, [change, files]] of Object.entries(guarded)) {
    test(`AC-5 (TC-08): guarded files changed since the start: ${name}`, (t) => {
      const r = setup(t, { config: { ...MERGE, finish: { ...MERGE.finish, guardedFiles: ["scripts/release/**"] } } });
      r.commit(() => change(r));
      r.commit(() => r.write("src/app.js", "// a later commit\n")); // it is not only the last commit that counts
      const { pr } = drafted(r, r.watched(), { lowered: files.map((f) => `guarded-files: ${f}`) });
      for (const f of files) assert.ok(pr.body.includes(f), `the PR names ${f}: ${pr.body}`);
    });
  }

  test("AC-5 (TC-08): in a package.json, only the scripts count, and the order of their keys does not", (t) => {
    // publish.mode keeps this below merge, so that the list alone shows the decision.
    const r = setup(t, { config: { finish: MERGE.finish } });
    r.commit(() => {
      edit(r, "package.json", (p) => ({ ...p, version: "2.0.0", dependencies: { x: "1" } }));
      edit(r, "pkgs/a/package.json", ({ scripts, ...p }) => ({ scripts, ...p, version: "2.0.0" }));
    });
    drafted(r, r.watched(), { lowered: ["publish-mode"] });
  });

  describe("AC-5: guarded files that the PR brings from before the start of this spec", () => {
    const CI = ".github/workflows/ci.yml";
    const withGuard = (extra = {}) => ({ config: { ...MERGE, finish: { ...MERGE.finish, guardedFiles: ["scripts/release/**"] }, ...extra } });
    /** An earlier spec did `change` on this branch; this one starts after it. */
    function earlier(r, change) {
      r.commit(change);
      r.baseline((b) => Object.assign(b, { startCommit: sha(r.root), ledger: [] }));
      r.commit(() => r.write("src/app.js", "// this spec\n"));
    }
    const lists = (...files) => files.map((f) => `guarded-files: ${f}`);

    test("AC-5: each kind counts, once, and the PR names it", (t) => {
      const r = setup(t, withGuard());
      earlier(r, () => {
        r.write(CI, "name: other\n");
        r.write("scripts/release/publish.mjs", "// other\n");
        edit(r, "pkgs/a/package.json", (p) => ({ ...p, scripts: { build: "true" } }));
        edit(r, "package.json", (p) => ({ ...p, version: "2.0.0" })); // no change of its scripts
      });
      r.commit(() => r.write(CI, "name: once more\n")); // now also since the start
      const { pr } = drafted(r, r.watched(), { lowered: lists(CI, "scripts/release/publish.mjs", "pkgs/a/package.json") });
      assert.ok(pr.body.includes("pkgs/a/package.json"), pr.body);
    });

    test("AC-5: the base branch cannot be fetched → gh-failed, nothing pushed", (t) => {
      const r = setup(t, withGuard());
      gitRun(r.remote, ["update-ref", "-d", "refs/heads/main"]);
      refused(r, r.watched, "E_UNATTENDED_BLOCKED", { reason: "gh-failed" });
      assert.equal(r.git("for-each-ref", "refs/swarm-finish"), "");
      assert.deepEqual(r.tests(), [], "it is known before the final test");
    });

    test("AC-5: a change since the start still counts when the PR brings none in the end", (t) => {
      const r = setup(t, withGuard());
      const original = fs.readFileSync(r.at(CI), "utf8");
      earlier(r, () => r.write(CI, "name: other\n"));
      r.commit(() => r.write(CI, original));
      drafted(r, r.watched(), { lowered: lists(CI) });
    });

    test("AC-5: what the base branch itself brought does not count, although the local copy of it is old", (t) => {
      const r = setup(t, withGuard());
      r.git("checkout", "-q", "-b", "upstream", "main");
      const main = commitFile(r.root, CI, "name: from main\n");
      gitRun(r.remote, ["fetch", "-q", r.root, "refs/heads/upstream:refs/heads/main"]);
      r.git("checkout", "-q", BRANCH);
      r.git("merge", "-q", "--no-ff", "-m", "merge main", "upstream");
      r.git("branch", "-q", "-D", "upstream");
      assert.equal(sha(r.root, "origin/main"), r.start, "the local copy is old");
      earlier(r, () => r.write("scripts/release/publish.mjs", "// other\n"));
      drafted(r, r.watched(), { lowered: lists("scripts/release/publish.mjs"), before: { "refs/heads/main": main } });
    });

    test("AC-5: a change that only the base branch has does not count", (t) => {
      const r = setup(t, withGuard());
      r.git("checkout", "-q", "-b", "upstream", "main");
      const main = commitFile(r.root, CI, "name: from main\n");
      gitRun(r.remote, ["fetch", "-q", r.root, "refs/heads/upstream:refs/heads/main"]);
      r.git("checkout", "-q", BRANCH);
      earlier(r, () => r.write("scripts/release/publish.mjs", "// other\n"));
      drafted(r, r.watched(), { lowered: lists("scripts/release/publish.mjs"), before: { "refs/heads/main": main } });
    });

    test("AC-5: a local copy of the base that already has the change hides nothing", (t) => {
      const r = setup(t, withGuard());
      earlier(r, () => r.write(CI, "name: other\n"));
      for (const ref of ["refs/remotes/origin/main", "refs/heads/main"]) r.git("update-ref", ref, "HEAD");
      drafted(r, r.watched(), { lowered: lists(CI) });
    });

    test("AC-5: another fetch between the fetch of the base and the comparison hides nothing", (t) => {
      const r = setup(t, withGuard());
      earlier(r, () => r.write(CI, "name: other\n"));
      gitRun(r.remote, ["fetch", "-q", r.root, `${TIP}:refs/heads/someone`]);
      const res = r.drive({ watcher: true, afterFetch: ["git", "fetch", "-q", "origin", "refs/heads/someone"] }); // it writes FETCH_HEAD
      drafted(r, res, { lowered: lists(CI), before: { "refs/heads/someone": sha(r.root) } });
      assert.ok(fs.readFileSync(r.at(".git/FETCH_HEAD"), "utf8").includes("someone"), "the other fetch ran");
    });

    test("AC-5: the base is the one of the config, not always main", (t) => {
      const r = setup(t, withGuard({ defaultBranch: "trunk" }));
      gitRun(r.remote, ["branch", "trunk", "main"]);
      earlier(r, () => r.write(CI, "name: other\n"));
      const main = sha(r.root);
      gitRun(r.remote, ["fetch", "-q", r.root, `${TIP}:refs/heads/main`]);
      drafted(r, r.watched(), { lowered: lists(CI), before: { "refs/heads/trunk": r.start, "refs/heads/main": main } });
    });
  });

  describe("AC-5: a human merged the PR, and the watcher calls for the release", () => {
    /** The release command leaves a file behind. */
    const RELEASE = { ...MERGE, finish: { ...MERGE.finish, level: "release", release: [[process.execPath, "-e", "require('fs').writeFileSync(process.env.FINAL_LOG + '.released', '')"]] } };
    const released = (r) => fs.existsSync(path.join(r.dir, "final.jsonl.released"));
    /** The PR of HEAD is merged as `oid`, which is on main of the remote. */
    function mergedAs(r, oid) {
      gitRun(r.remote, ["fetch", "-q", r.root, "+refs/heads/merged:refs/heads/main"]);
      const url = r.gh.addPr({ headRefName: BRANCH, state: "MERGED", isDraft: false, headRefOid: sha(r.root), mergeCommit: { oid }, statusCheckRollup: GREEN });
      r.record({ pushed: sha(r.root), pr: url });
    }

    test("AC-5: main was fast-forwarded to the branch, which brought a guarded file from an earlier spec → no release", (t) => {
      const r = setup(t, { config: RELEASE });
      r.commit(() => r.write(".github/workflows/ci.yml", "name: other\n"));
      r.baseline((b) => Object.assign(b, { startCommit: sha(r.root), ledger: [] }));
      r.commit(() => r.write("src/app.js", "// this spec\n"));
      r.git("branch", "merged");
      mergedAs(r, sha(r.root));
      const res = r.watched();
      assert.equal(released(r), false, `it was released: ${why(res)}`);
      assert.equal(r.record().release, null);
      assert.equal(res.status, 0, why(res));
      assert.equal(res.json.released, false);
      assert.ok(res.json.lowered.includes("fast-forwarded"), `the reason is named: ${res.json.lowered}`);
      assert.ok(!res.json.lowered.some((l) => l.startsWith("release-failed")), `it was not tried either: ${res.json.lowered}`);
    });

    test("AC-8: GitHub says merged, but names no merge commit → gh-failed, no release", (t) => {
      const r = setup(t, { config: RELEASE });
      const url = r.gh.addPr({ headRefName: BRANCH, state: "MERGED", isDraft: false, headRefOid: sha(r.root), statusCheckRollup: GREEN });
      r.record({ pushed: sha(r.root), pr: url });
      refused(r, r.watched, "E_UNATTENDED_BLOCKED", { reason: "gh-failed" });
      assert.deepEqual([released(r), r.record().release, r.record().merged], [false, null, null]);
    });

    for (const level of ["merge", "release"]) {
      test(`AC-5: main was fast-forwarded to the branch, and GitHub still says that the PR is open, at level ${level} → fast-forwarded`, (t) => {
        const r = setup(t, { config: { ...RELEASE, finish: { ...RELEASE.finish, level } } });
        const head = sha(r.root);
        for (const ref of ["refs/heads/main", TIP]) gitRun(r.remote, ["fetch", "-q", r.root, `+${head}:${ref}`]);
        r.record({ pushed: head, pr: r.gh.addPr({ headRefName: BRANCH, headRefOid: head, statusCheckRollup: GREEN }) });
        drafted(r, r.watched(), { lowered: ["fast-forwarded"], before: { "refs/heads/main": head } });
        assert.equal(r.gh.calls().some((c) => c.cmd === "pr merge" || c.cmd === "pr ready"), false);
        assert.equal(released(r), false);
        assert.equal(r.record().release, null);
      });
    }

    test("AC-10: the watcher runs in a terminal: no fetch for the release may ask for a password", (t) => {
      const r = setup(t, { config: RELEASE });
      r.git("checkout", "-q", "-b", "merged", "main");
      r.git("merge", "-q", "--no-ff", "-m", "merge the PR", BRANCH);
      const oid = sha(r.root);
      r.git("checkout", "-q", BRANCH);
      mergedAs(r, oid);
      const { res, prompts } = prompted(r, { watcher: true });
      assert.equal(res.json?.released, true, why(res));
      assert.ok(prompts.length > 0, "it fetched");
      for (const prompt of prompts) assert.deepEqual(prompt, ["fetch", "0"]);
    });

    for (const [conclusion, lowered] of [["failure", ["checks-failed: Test"]], ["success", []]]) {
      test(`AC-5, AC-10: the merged files are not the tested ones, and the check run 101 of the merge commit says ${conclusion}`, (t) => {
        const r = setup(t, { config: RELEASE });
        r.git("checkout", "-q", "-b", "merged", "main");
        commitFile(r.root, "other.txt", "main moved\n");
        r.git("merge", "-q", "--no-ff", "-m", "merge the PR", BRANCH);
        const oid = sha(r.root);
        r.git("checkout", "-q", BRANCH);
        mergedAs(r, oid);
        const run = (name, result) => ({ name, status: "completed", conclusion: result });
        const first = [run("Test", "success"), ...Array.from({ length: 99 }, (_, i) => run(`Other ${i}`, "success"))];
        r.gh.set({ commits: { [oid]: { check_runs: [...first, run("Test", conclusion)] } } });
        const res = r.watched();
        assert.equal(res.status, 0, why(res));
        assert.deepEqual([res.json.lowered, res.json.released, released(r)], [lowered, conclusion === "success", conclusion === "success"]);
      });
    }
  });

  test("AC-5 (TC-08): everything at once → every reason", (t) => {
    const r = setup(t, { plans: BLOCKED, config: { finish: { level: "merge" } } });
    const commit = r.commit(() => r.write(".github/workflows/ci.yml", "name: other\n"), { known: false });
    r.config({ finish: { level: "merge" }, uiGlobs: ["ui/**"] });
    const { json } = drafted(r, r.watched(), { lowered: ["publish-mode", "not-all-closed", "guarded-files: .github/workflows/ci.yml", `unknown-commit: ${commit}`, "config-changed", "no-checks"] });
    assert.equal(json.wanted, "merge");
  });

  test("AC-2, AC-5 (TC-05): one plan of a spec with open plans → draft PR with single-plan", (t) => {
    const r = setup(t, { plans: { [A]: "closed" }, config: MERGE });
    const { json } = drafted(r, r.watched(planRel(A)));
    assert.equal(json.wanted, "merge");
    assert.ok(json.lowered.includes("single-plan"), JSON.stringify(json.lowered));
  });

  test("AC-2, AC-4 (TC-05): one plan that is open, or parked", (t) => {
    const r = setup(t, { plans: { [B]: "parked" }, config: MERGE });
    assert.deepEqual(refused(r, () => r.finish(planRel(A)), "E_TASKS_OPEN", { silent: true }).details.open, [A]);
    refused(r, () => r.finish(planRel(B)), "E_UNATTENDED_BLOCKED", { reason: "nothing-closed" });
  });
});

describe("AC-5: the decision alone", () => {
  /** Facts that allow every level. */
  const GOOD = { wanted: "release", publishMode: "allow", allClosed: true, guardedFiles: [], unknownCommits: [], configChanged: false, checks: ["Test"], release: [["npm", "run", "release"]], singlePlan: false, confirmed: true };
  const SHA = "1".repeat(40);
  const LOW = {
    "publish-mode": { publishMode: undefined },
    "not-all-closed": { allClosed: false },
    "guarded-files: a.yml": { guardedFiles: ["a.yml"] },
    [`unknown-commit: ${SHA}`]: { unknownCommits: [SHA] },
    "config-changed": { configChanged: true },
    "no-checks": { checks: [] },
    "release-git": { release: [["npm", "run", "x"], ["git", "tag", "v1"]] },
    "single-plan": { singlePlan: true },
    "no-confirmation": { confirmed: false }
  };
  const decided = async (facts) => {
    const { decideLevel } = await import("../../scripts/lib/finish-plan.mjs");
    const { level, lowered } = decideLevel({ ...GOOD, ...facts });
    return { level, lowered: [...lowered].sort() };
  };

  test("AC-5: when nothing is missing, the level is the wanted one", async () => {
    for (const wanted of ["draft-pr", "merge", "release"]) assert.deepEqual(await decided({ wanted }), { level: wanted, lowered: [] });
    assert.deepEqual(await decided({ wanted: "merge", release: [] }), { level: "merge", lowered: [] });
  });

  test("AC-5 (TC-08): each condition alone lowers a release to draft-pr; only no-release-commands lowers it to merge", async () => {
    for (const [word, facts] of Object.entries(LOW)) assert.deepEqual(await decided(facts), { level: "draft-pr", lowered: [word] }, word);
    assert.deepEqual(await decided({ release: [] }), { level: "merge", lowered: ["no-release-commands"] });
  });

  test("AC-5 (TC-08): all conditions at once give every word", async () => {
    assert.deepEqual(await decided(Object.assign({}, ...Object.values(LOW))), { level: "draft-pr", lowered: Object.keys(LOW).sort() });
  });

  test("AC-5: git by its path or as git.exe is git; a program that only begins like it is not", async () => {
    for (const program of ["/usr/bin/git", "git.exe", "GIT"]) assert.deepEqual(await decided({ release: [[program, "push"]] }), { level: "draft-pr", lowered: ["release-git"] }, program);
    assert.deepEqual(await decided({ release: [["git-cliff"], ["npm", "run", "git"]] }), { level: "release", lowered: [] });
  });
});

// --- AC-10 ---

describe("AC-10: above the draft PR a human or the watcher must be there", () => {
  const RELEASE = { ...MERGE, finish: { ...MERGE.finish, level: "release", release: [["npm", "run", "release"]] } };
  const rows = {
    "no terminal, level merge": [MERGE, (r) => r.finish()],
    "no terminal, level release": [RELEASE, (r) => r.finish()],
    "SWARM_UNATTENDED=1": [MERGE, (r) => r.finish(SPEC_REL, { SWARM_UNATTENDED: "1", SWARM_SESSION_ID: "x" })],
    "a wrong answer in a terminal": [MERGE, (r) => r.drive({ isTTY: true, answers: ["no"] })],
    "an empty answer in a terminal": [MERGE, (r) => r.drive({ isTTY: true, answers: [""] })],
    "a watcher that is not exactly true": [MERGE, (r) => r.drive({ watcher: "true" })]
  };
  for (const [name, [config, act]] of Object.entries(rows)) {
    test(`AC-10 (TC-19): ${name} → draft PR with no-confirmation`, (t) => {
      const r = setup(t, { config });
      const { json } = drafted(r, act(r), { lowered: ["no-confirmation"] });
      assert.equal(json.wanted, config.finish.level);
      assert.equal(r.record().madeReady, false);
    });
  }

  test("AC-10: the watcher runs in a terminal: neither the fetch nor the push may ask for a password", (t) => {
    const r = setup(t, { config: { ...MERGE, finish: { level: "merge" } } }); // no-checks: it stops at the draft PR
    const { res, prompts } = prompted(r, { watcher: true });
    drafted(r, res, { lowered: ["no-checks"] });
    assert.deepEqual([...new Set(prompts.map(String))].sort(), ["fetch,0", "push,0"]);
  });
  test("AC-10: a human in a terminal may be asked for a password", (t) => {
    const r = setup(t);
    const { res, prompts } = prompted(r, {});
    drafted(r, res, { lowered: [] });
    assert.deepEqual(prompts, [["push", process.env.GIT_TERMINAL_PROMPT ?? null]], "git decides as usual");
  });

  // Plan 08, C-11: GIT_TERMINAL_PROMPT does not keep ssh from asking for a passphrase or a host key.
  const OWN = "ssh -i /keys/mine";
  /** name: [who calls, GIT_SSH_COMMAND, GIT_SSH and core.sshCommand of the user, the GIT_SSH_COMMAND that each git command that uses the network gets] */
  const callers = {
    "the watcher → ssh may not ask": [{ watcher: true }, {}, /^ssh .*-o ?BatchMode=yes/],
    "the watcher, and the user has a GIT_SSH_COMMAND → it stays": [{ watcher: true }, { env: OWN }, OWN],
    "the watcher, and the user has a GIT_SSH → it stays, and nothing replaces it": [{ watcher: true }, { ssh: "/keys/ssh" }, null],
    "the watcher, and the user has a core.sshCommand → nothing replaces it": [{ watcher: true }, { config: OWN }, null],
    "a human in a terminal → ssh may ask": [{ answers: [SPEC] }, {}, null]
  };
  for (const [name, [caller, own, expected]] of Object.entries(callers)) {
    test(`Plan 08, AC-8 (TC-16): ${name}`, (t) => {
      const r = setup(t, { config: { ...MERGE, finish: { level: "merge" } } }); // no-checks: it stops at the draft PR, after a fetch and a push
      Object.assign(r.env, { GIT_SSH_COMMAND: own.env, GIT_SSH: own.ssh }); // undefined: not that of this machine
      if (own.config) r.git("config", "core.sshCommand", own.config);
      const { res, ssh } = prompted(r, caller);
      drafted(r, res, { lowered: ["no-checks"] });
      assert.deepEqual([...new Set(ssh.map(([command]) => command))].sort(), ["fetch", "push"]);
      for (const [command, value, program] of ssh) {
        assert.equal(program, own.ssh ?? null, command);
        if (expected instanceof RegExp) assert.match(String(value), expected, command);
        else assert.equal(value, expected, command);
      }
    });
  }

  /** The watcher finds a draft PR into `base`; `config` may name a default branch. */
  function intoBase(t, base, defaultBranch, config = {}) {
    const r = setup(t, { config: { ...MERGE, ...config } });
    for (const name of ["next", "develop"]) gitRun(r.remote, ["branch", name, "main"]);
    gitRun(r.remote, ["update-ref", TIP, r.start]);
    r.gh.set({ defaultBranch });
    r.gh.addPr({ headRefName: BRANCH, baseRefName: base, statusCheckRollup: GREEN });
    return r;
  }
  for (const [base, defaultBranch] of [["next", "main"], ["main", "develop"]]) {
    test(`AC-10: the watcher, a PR into ${base}, and ${defaultBranch} as the default branch of GitHub → no-confirmation`, (t) => {
      const r = intoBase(t, base, defaultBranch);
      const before = { "refs/heads/next": r.start, "refs/heads/develop": r.start };
      assert.equal(drafted(r, r.watched(), { lowered: ["no-confirmation"], before }).pr.baseRefName, base);
    });
  }
  test("AC-10: the watcher, a PR into the default branch of GitHub, and the config names another one → no-confirmation", (t) => {
    const r = intoBase(t, "main", "main", { defaultBranch: "develop" });
    const before = { "refs/heads/next": r.start, "refs/heads/develop": r.start };
    assert.equal(drafted(r, r.watched(), { lowered: ["no-confirmation"], before }).pr.baseRefName, "main");
  });
  for (const [name, github, config] of [["default branch of GitHub", "develop", {}], ["defaultBranch of the config, which GitHub does not use", "main", { defaultBranch: "develop" }]]) {
    test(`AC-10: the watcher and a PR into the ${name} → it may go on`, (t) => {
      const r = intoBase(t, "develop", github, config);
      const res = r.watched();
      assert.equal(res.status, 0, why(res));
      assert.deepEqual([res.json.level, res.json.lowered], ["merge", []]);
      assert.equal(r.refs()["refs/heads/develop"], res.json.merged);
      assert.equal(r.refs()["refs/heads/main"], r.start);
    });
  }

  test("AC-10 (TC-19): no flag stands for the confirmation", (t) => {
    const r = setup(t, { config: MERGE });
    for (const flag of ["--yes", "--watcher", "--confirm", "--force", "--level=merge"]) {
      const { details } = refused(r, () => r.cli([SPEC_REL, flag, "--json"]), "E_USAGE", { exit: 64, silent: true });
      assert.equal("command" in details, false, "not because the command is unknown");
    }
  });
});

// --- output ---

describe("AC-3, AC-4 (INV-06): the plain output", () => {
  test("AC-3, AC-5: every field of the result, and every reason", (t) => {
    const r = setup(t, { config: { ...MERGE, finish: { level: "merge" } } });
    const { pr } = drafted(r, r.finish());
    const res = r.cli([SPEC_REL]);
    assert.equal(res.status, 0, why(res));
    const lines = res.stdout.split("\n");
    for (const line of ["level: draft-pr", "wanted: merge", `pr: ${pr.url}`, "merged: none", "released: false"]) assert.ok(lines.includes(line), `${line} is not in:\n${res.stdout}`);
    for (const word of ["no-checks", "no-confirmation"]) assert.match(res.stdout, new RegExp(`^lowered: .*${word}`, "m"));
    assert.match(res.stdout, /^test: .*\b0\b/m);
  });

  test("AC-2, AC-4: a refusal names its reason, and the open plans", (t) => {
    const parked = setup(t, { plans: { [A]: "parked", [B]: "parked" } });
    const res = parked.cli([SPEC_REL]);
    assert.equal(res.status, 2);
    assert.match(res.stderr, /^E_UNATTENDED_BLOCKED \(R-046\): /);
    assert.match(res.stderr, /^reason: nothing-closed$/m);
    assert.equal(res.stderr.match(/^reason: /gm).length, 1, res.stderr); // AC-7: no second reason line

    const open = setup(t, { plans: { [A]: "closed" } }).cli([SPEC_REL]);
    assert.match(open.stderr, /^E_TASKS_OPEN /);
    for (const id of [B, C]) assert.ok(open.stderr.includes(id), open.stderr);
  });

  /** A human merged the PR of this very commit. No terminal, so nothing may be released, and finish says so in a sentence. */
  const merged = {
    "it may not release": [["npm", "run", "release"]],
    "a release was started before": [["npm", "run", "release"], { startedAt: "2026-12-20T12:00:00.000Z", done: 0, failed: null }],
    "there is no release command": []
  };
  for (const [name, [command, release = null]] of Object.entries(merged)) {
    test(`AC-10 (INV-06): the PR was merged by hand and ${name}: the sentence for the human is shown, and never on stdout with --json`, (t) => {
      const r = setup(t, { config: { ...MERGE, finish: { ...MERGE.finish, level: "release", release: command ? [command] : [] } } });
      const oid = sha(r.root);
      const url = r.gh.addPr({ headRefName: BRANCH, state: "MERGED", isDraft: false, headRefOid: oid, mergeCommit: { oid } });
      r.record({ pushed: oid, pr: url, release });

      const plain = r.cli([SPEC_REL]); // the real CLI, with its own io
      assert.equal(plain.status, 0, why(plain));
      // Not one of the `key: value` lines of the result.
      const sentence = why(plain).split("\n").find((l) => l && !/^\w+: /.test(l));
      assert.match(sentence ?? "", /release/i, `no sentence for the human in:\n${why(plain)}`);

      const res = r.finish();
      assert.equal(res.status, 0, why(res));
      assert.doesNotThrow(() => JSON.parse(res.stdout), `stdout is not one JSON document:\n${res.stdout}`);
      assert.deepEqual([JSON.parse(res.stdout).merged, JSON.parse(res.stdout).released], [oid, false]);
      assert.ok(res.stderr.split("\n").includes(sentence), `the sentence is not on stderr:\n${res.stderr}`);
    });
  }

  test("AC-3: the help names the command", () => {
    assert.match(runSwarmCli(["--help"], { cwd: REPO_ROOT }).stdout, /^ {2}finish <spec-dir/m);
  });
});
