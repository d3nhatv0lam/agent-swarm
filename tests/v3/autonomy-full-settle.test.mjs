/**
 * `d3n-swarm settle`: commits a closed or parked plan with proof (docs/specs/2026-12-25-autonomy-full, plan 04).
 * Every oracle comes from contracts.md, C-02, C-03 and C-07. The runs are closed, parked and cut off by the real CLI.
 */
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { updateBaseline } from "../../scripts/lib/baseline.mjs";
import { abort } from "../../scripts/lib/cmd/abort.mjs";
import { run as settleCommand } from "../../scripts/lib/cmd/settle.mjs";
import { approve } from "../../scripts/lib/cmd/spec-control.mjs";
import { resolveRun } from "../../scripts/lib/run.mjs";
import {
  REPO_ROOT, gitRun, listFilesRecursive, makeCmdCtx, makeMockIo, makePlanObject, makeSpecObject, makeTempDir, makeTestFirstRepo, runSwarmCli, seedClosable, seedRed, toPosix
} from "./helpers.mjs";

const SPEC = "2026-12-20-demo";
const SPEC_REL = `docs/specs/${SPEC}`;
const PLAN = "01-demo";
const NEXT = "02-next";
const PLAN_REL = `${SPEC_REL}/plans/${PLAN}`;
const HANDOVER = `${PLAN_REL}/handover.md`;
const LESSONS = "docs/LESSONS.md";
const NOTHING = { committed: null, kind: null, active: null, merging: null };
/** What the closed run of the templates changed: edited, deleted and new files, the lessons and the handover. */
const WORK = [LESSONS, HANDOVER, "src/app.js", "src/lines.js", "src/old.js", "tests/seed.test.mjs"];
const LINES = Array.from({ length: 20 }, (_, i) => `// line ${i + 1}\n`).join("");

const entry = (model, effort) => ({ model, effort });
const MODELS = {
  light: [entry("claude:light-a", "low")],
  normal: [entry("claude:normal-a", "medium")],
  heavy: [entry("claude:heavy-a", "high")],
  reviewer: [entry("claude:rev-a", "high")]
};
const asText = (o) => `${JSON.stringify(o, null, 2)}\n`;
const git = (root, ...args) => gitRun(root, args).stdout;
const sha = (root, rev = "HEAD") => git(root, "rev-parse", rev).trim();

function ok(res) {
  assert.equal(res.status, 0, res.stdout || res.stderr);
  if (res.json) assert.equal(res.json.ok, true);
  return res.json;
}

// --- repos: each kind is made once, when a test first needs it, and every test works on a copy ---

const STORE = makeTempDir({ after });

/** A committed spec with 01-demo and 02-next, which depends on it. */
function makeIdle(extraFiles = {}) {
  const { repoRoot } = makeTestFirstRepo(null, {
    specId: SPEC,
    planId: PLAN,
    plan: makePlanObject({
      id: PLAN,
      contracts: ["shared.md"],
      reviews: ["spec"],
      models: MODELS,
      tasks: [
        { id: "t-test", role: "test-agent", globs: ["tests/**"], weight: "normal", deps: [], acs: ["AC-1"] },
        { id: "t-1", role: "code-agent", globs: ["src/**", "package.json", "package-lock.json"], weight: "normal", deps: ["t-test"], acs: ["AC-1"], packages: ["left-pad"] }
      ]
    }),
    config: { autonomy: "full" },
    withSpecJson: makeSpecObject({ id: SPEC, plans: [{ id: PLAN }, { id: NEXT, deps: [PLAN] }] }),
    contracts: {
      "shared.md": "# Shared\n\nlimit 10\n",
      [`plans/${NEXT}/plan.json`]: asText(makePlanObject({ id: NEXT, contracts: ["shared.md"], tasks: [{ id: "t-1", role: "code-agent", globs: ["next/**"], weight: "normal", deps: [], acs: ["AC-1"] }] })),
      [`plans/${NEXT}/plan.md`]: "# Next\n"
    },
    extraFiles: { "src/old.js": "export const old = true;\n", "src/lines.js": LINES, [LESSONS]: "# Lessons\n", ...extraFiles }
  });
  // `settle` commits with the identity of the repo, which a CI machine does not have.
  for (const [k, v] of [["user.name", "Swarm Test"], ["user.email", "test@example.com"], ["commit.gpgsign", "false"]]) git(repoRoot, "config", k, v);
  return repoRoot;
}

const startPlan = (root, planId) => ok(runSwarmCli(["start", `${SPEC_REL}/plans/${planId}`, "--as", "claude", "--json"], { cwd: root })).token;

/** Brings a started run of 01-demo to the point where only `close` is missing. */
function work(root, token) {
  const file = (rel) => path.join(root, rel);
  seedRed(root, token);
  ok(runSwarmCli(["task", "start", "t-1", "--model", MODELS.normal[0].model, "--token", token, "--json"], { cwd: root }));
  fs.rmSync(file("src/old.js"));
  fs.writeFileSync(file("src/lines.js"), fs.readFileSync(file("src/lines.js"), "utf8").replace("line 7", "line seven"));
  seedClosable(root, token);
  fs.appendFileSync(file(LESSONS), "- A lesson.\n");
}
const close = (root, token) => ok(runSwarmCli(["close", "--token", token, "--json"], { cwd: root }));
const park = (root, token, ...flags) => runSwarmCli(["park", "--reason", "needs an account", "--needs-human", "--token", token, ...flags], { cwd: root });

const templates = new Map();
/** A template is `{ root, token }` and lies in STORE, which goes away with the test file. */
function template(kind) {
  if (!templates.has(kind)) {
    const made = MAKE[kind]();
    const root = path.join(STORE, kind);
    if (made.root !== root) fs.renameSync(made.root, root);
    templates.set(kind, { ...made, root });
  }
  return templates.get(kind);
}
function copyOf(kind, to = path.join(fs.mkdtempSync(path.join(STORE, "build-")), "repo")) {
  const from = template(kind);
  fs.cpSync(from.root, to, { recursive: true });
  return { ...from, root: to };
}
const MAKE = {
  idle: () => ({ root: makeIdle() }),
  /** A run of 01-demo has started and nothing is done yet. */
  started() {
    const { root } = copyOf("idle");
    return { root, token: startPlan(root, PLAN) };
  },
  /** Everything is done and reviewed; only `close` is missing. */
  ready() {
    const r = copyOf("started");
    work(r.root, r.token);
    return r;
  },
  closed() {
    const r = copyOf("ready");
    close(r.root, r.token);
    return r;
  },
  /** `close` was killed right after it moved the run to the archive. */
  cut() {
    const r = copyOf("ready");
    const runId = JSON.parse(fs.readFileSync(path.join(r.root, ".swarm/current/run.json"), "utf8")).runId;
    killed(r.root, ["close", "--token", r.token], { file: runId, moment: "after" });
    return r;
  },
  /** The run left a changed, a new and a deleted file, and was parked. */
  parked() {
    const r = copyOf("started");
    fs.writeFileSync(path.join(r.root, "src/app.js"), "half\n");
    fs.writeFileSync(path.join(r.root, "src/new.js"), "half\n");
    fs.rmSync(path.join(r.root, "src/old.js"));
    ok(park(r.root, r.token, "--json"));
    return r;
  }
};

function setup(t, kind) {
  const { root, token } = copyOf(kind, path.join(makeTempDir(t), "repo"));
  return { ...handle({ root }), token };
}

/** `auto` is the checkout with the baseline, when `root` is a linked worktree. */
function handle({ root, auto = root }) {
  const at = (rel) => path.join(root, rel);
  const autoFile = (name) => path.join(auto, ".swarm/auto", SPEC, name);
  const r = {
    root,
    base: sha(root), // HEAD before the test changes anything
    at,
    read: (rel) => fs.readFileSync(at(rel), "utf8"),
    write(rel, text) {
      fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
      fs.writeFileSync(at(rel), text);
    },
    settle: (...args) => r.settleWith({}, ...args),
    settleWith: (env, ...args) => runSwarmCli(["settle", SPEC_REL, ...args, "--json"], { cwd: root, env: { SWARM_UNATTENDED: undefined, ...env } }),
    plain: (...args) => runSwarmCli(["settle", SPEC_REL, ...args], { cwd: root, env: { SWARM_UNATTENDED: undefined } }),
    baselineText: () => fs.readFileSync(autoFile("baseline.json"), "utf8"),
    baseline: () => JSON.parse(r.baselineText()),
    halt: () => (fs.existsSync(autoFile("halt.json")) ? JSON.parse(fs.readFileSync(autoFile("halt.json"), "utf8")) : null),
    archives: () => fs.readdirSync(at(`.swarm/archive/${SPEC}`)).sort(),
    archived: () => at(`.swarm/archive/${SPEC}/${r.archives().at(-1)}`),
    archivedRun: () => JSON.parse(fs.readFileSync(path.join(r.archived(), "run.json"), "utf8")),
    drafts: () => fs.readdirSync(at(PLAN_REL)).filter((f) => f.startsWith(".handover.md.tmp-")),
    status: () => git(root, "status", "--porcelain", "-uall"),
    /** Name and bytes of every file outside .git, without the halt that a refusal may write. */
    files: () => Object.fromEntries(listFilesRecursive(root).map((f) => [toPosix(path.relative(root, f)), f]).filter(([rel]) => !rel.startsWith(".git/") && !rel.endsWith("/halt.json")).sort().map(([rel, f]) => [rel, fs.readFileSync(f, "utf8")]))
  };
  return r;
}

const changedIn = (root, rev = "HEAD") => git(root, "diff-tree", "-r", "--no-commit-id", "--name-only", "--no-renames", rev).split("\n").filter(Boolean).sort();

/** Checks the one new commit of a plan, its entry in the ledger and the result. */
function committed(r, res, { kind = "closed", files = WORK, message = "feat: Demo plan (01-demo)" } = {}) {
  const json = ok(res);
  const commit = sha(r.root);
  assert.deepEqual(json, { ok: true, committed: commit, planId: PLAN, kind, active: null, merging: null });
  assert.equal(git(r.root, "rev-list", `${r.base}..HEAD`).trim(), commit, "exactly one commit");
  assert.equal(git(r.root, "log", "-1", "--format=%P").trim(), r.base);
  assert.equal(git(r.root, "log", "-1", "--format=%B").trim(), message);
  assert.deepEqual(changedIn(r.root), [...files].sort());
  assert.equal(r.status(), "", "the tree is clean");
  assert.deepEqual(r.baseline().ledger, [{ commit, kind: "settle", planId: PLAN }]);
  assert.deepEqual(r.baseline().settled, kind === "closed" ? [PLAN] : []);
  assert.equal(r.halt(), null);
  return commit;
}

/** Runs `act`, expects a refusal with a stored halt, and checks that no commit was made and no file changed. */
function halted(r, act = r.settle, codes = ["E_SPEC_HALTED"]) {
  const before = { head: sha(r.root), files: r.files() };
  const res = act();
  assert.ok(codes.includes(res.json?.code), res.stdout || res.stderr);
  assert.equal(res.status, 2);
  assert.deepEqual({ head: sha(r.root), files: r.files() }, before, "nothing may be committed or changed");
  const halt = r.halt();
  assert.ok(halt, "a halt is stored");
  assert.ok(halt.reason.trim().length > 0);
  if (res.json.code === "E_SPEC_HALTED") assert.deepEqual([res.json.details.reason, res.json.details.at], [halt.reason, halt.at]);
  return res;
}

/** Runs `act`, which must succeed, commit nothing and change no file. */
function untouched(r, act = r.settle) {
  const before = { head: sha(r.root), status: r.status(), files: r.files() };
  const json = ok(act());
  assert.deepEqual({ head: sha(r.root), status: r.status(), files: r.files() }, before, "nothing may change");
  assert.equal(r.halt(), null);
  return json;
}
const has = (json, want) => assert.deepEqual(Object.fromEntries(Object.keys(want).map((k) => [k, json[k]])), want);

/**
 * Runs the CLI and ends the process, without any cleanup, right before or after the file or folder `file` gets its name.
 * The fs functions are wrapped before the CLI loads.
 */
function killed(root, args, { file, moment }) {
  const preload = path.join(STORE, `kill-${moment}-${file}.mjs`);
  fs.writeFileSync(
    preload,
    `import fs from "node:fs";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";
for (const fn of ["renameSync", "copyFileSync", "linkSync", "writeFileSync"]) {
  const real = fs[fn];
  fs[fn] = (...a) => {
    const target = fn === "writeFileSync" ? a[0] : a[1];
    const hit = typeof target === "string" && path.basename(target) === ${JSON.stringify(file)};
    if (hit && ${moment === "before"}) process.reallyExit(99);
    const res = real(...a);
    if (hit) process.reallyExit(99);
    return res;
  };
}
syncBuiltinESMExports();
`
  );
  const res = runSwarmCli([...args, "--json"], { cwd: root, env: { NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` } });
  assert.equal(res.status, 99, `not stopped at ${file}: ${res.stdout || res.stderr}`);
}

function addHook(root, name, script, dir = path.join(root, ".git/hooks")) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
}

/** Makes a git repository with one commit in `dir`, or adds a commit to the one that is there. */
function nestedRepo(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
    git(dir, "init", "-q");
  }
  fs.appendFileSync(path.join(dir, "a.txt"), "a\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "nested");
}

// --- tests ---

describe("AC-7: settle commits a closed plan", () => {
  test("AC-7, AC-9 (TC-11): one commit with every file of the plan and a ledger entry; a second call does nothing; the next plan starts", (t) => {
    const r = setup(t, "closed");
    const reviewed = r.files();
    committed(r, r.settle());
    for (const rel of WORK.filter((f) => f !== "src/old.js")) assert.equal(git(r.root, "show", `HEAD:${rel}`), reviewed[rel], rel);

    const baseline = r.baselineText();
    has(untouched(r), { ...NOTHING, planId: null });
    assert.equal(r.baselineText(), baseline);

    startPlan(r.root, NEXT);
    assert.equal(r.halt(), null);
  });

  test("AC-7: an entry that was staged earlier does not replace the reviewed file", (t) => {
    const r = setup(t, "closed");
    const reviewed = r.read("src/app.js");
    r.write("src/app.js", "export const version = 'draft';\n");
    git(r.root, "add", "src/app.js");
    r.write("src/app.js", reviewed);
    committed(r, r.settle());
    assert.equal(git(r.root, "show", "HEAD:src/app.js"), reviewed);
  });

  test("AC-7: --message replaces the default message", (t) => {
    const r = setup(t, "closed");
    const message = "fix(app): version 2\n\nCloses #12";
    committed(r, r.settle("--message", message), { message });
  });

  test("AC-7: a tracked .swarm/config.json with a change is not in the commit, because no proof covers it", (t) => {
    const root = makeIdle({ ".gitignore": ".swarm/*\n!.swarm/config.json\n", ".swarm/config.json": "{}\n" });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const token = startPlan(root, PLAN);
    work(root, token);
    close(root, token);
    const r = handle({ root });
    const config = r.read(".swarm/config.json");
    ok(r.settle());
    assert.equal(sha(root, "HEAD^"), r.base);
    assert.deepEqual(changedIn(root), [...WORK].sort());
    assert.equal(r.read(".swarm/config.json"), config);
    has(untouched(r), NOTHING); // this change alone does not count as work
  });

  test("AC-7 (TC-05): with core.autocrlf only in the system config, one changed line is committed as one changed line", (t) => {
    const env = { GIT_CONFIG_SYSTEM: path.join(makeTempDir(t), "system.cfg"), GIT_CONFIG_NOSYSTEM: undefined };
    fs.writeFileSync(env.GIT_CONFIG_SYSTEM, "[core]\n\tautocrlf = true\n");
    const r = setup(t, "idle");
    fs.rmSync(r.at("src/lines.js"));
    const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
    const setEnv = (values) => Object.entries(values).forEach(([k, v]) => (v === undefined ? delete process.env[k] : (process.env[k] = v)));
    setEnv(env); // the helpers that close the run take no environment
    try {
      git(r.root, "checkout", "-q", "--", "src/lines.js"); // as in a fresh clone on Windows
      const token = startPlan(r.root, PLAN);
      work(r.root, token);
      close(r.root, token);
      assert.match(r.read("src/lines.js"), /line seven\r\n/, "the working file has the line endings of Windows");
      committed(r, r.settle());
    } finally {
      setEnv(saved);
    }
    assert.match(git(r.root, "show", "--numstat", "--format=", "HEAD", "--", "src/lines.js"), /^1\t1\t/);
    assert.equal(git(r.root, "show", "HEAD:src/lines.js"), LINES.replace("line 7", "line seven"));
  });

  test("AC-7: in a linked worktree it commits there, writes the ledger of the primary checkout, and finds the index lock", (t) => {
    const primary = setup(t, "idle");
    const root = path.join(makeTempDir(t), "linked");
    git(primary.root, "worktree", "add", "-q", "-b", `swarm/${SPEC}/${PLAN}`, root);
    const token = startPlan(root, PLAN);
    work(root, token);
    close(root, token);
    const r = handle({ root, auto: primary.root });
    const lock = path.resolve(root, git(root, "rev-parse", "--git-path", "index.lock").trim());
    fs.writeFileSync(lock, "");
    primary.write("src/app.js", "someone works here\n");
    const others = primary.status();

    // Called from the primary checkout: <specDir> says which checkout is meant, not the current folder.
    const res = runSwarmCli(["settle", path.join(root, SPEC_REL), "--json"], { cwd: primary.root, env: { SWARM_UNATTENDED: "1" } });
    committed(r, res);
    assert.equal(fs.existsSync(lock), false);
    assert.equal(sha(primary.root), primary.base);
    assert.equal(primary.status(), others);
    assert.equal(fs.existsSync(path.join(root, ".swarm/auto")), false);
  });
});

describe("AC-7: the git hooks of the repo", () => {
  const LOG = 'echo "$(basename "$0")" >> "$(git rev-parse --git-dir)/ran.log"';
  for (const [where, prepare] of Object.entries({
    ".git/hooks": (r) => path.join(r.root, ".git/hooks"),
    "core.hooksPath": (r) => (git(r.root, "config", "core.hooksPath", ".git/own-hooks"), path.join(r.root, ".git/own-hooks"))
  })) {
    test(`AC-7 (TC-13): pre-commit and commit-msg in ${where} run once`, (t) => {
      const r = setup(t, "closed");
      const dir = prepare(r);
      for (const name of ["pre-commit", "commit-msg"]) addHook(r.root, name, LOG, dir);
      committed(r, r.settle());
      assert.equal(r.read(".git/ran.log"), "pre-commit\ncommit-msg\n");
    });
  }

  test("AC-7 (TC-13): what a pre-commit hook rewrites and stages belongs to the commit, without a halt", (t) => {
    const r = setup(t, "closed");
    const formatted = `${r.read("src/app.js")}// formatted\n`;
    addHook(r.root, "pre-commit", 'echo "// formatted" >> src/app.js\ngit add src/app.js');
    committed(r, r.settle());
    assert.equal(git(r.root, "show", "HEAD:src/app.js"), formatted);
    has(untouched(r), { ...NOTHING, planId: null });
  });

  test("AC-7, AC-9 (TC-13): a hook that fails means no commit and a halt; after the repair and spec approve, settle commits", async (t) => {
    const r = setup(t, "closed");
    addHook(r.root, "pre-commit", "echo lint failed >&2\nexit 1");
    const baseline = r.baselineText();
    halted(r);
    assert.equal(r.baselineText(), baseline, "no ledger entry");

    fs.rmSync(r.at(".git/hooks/pre-commit"));
    const { exitCode, result } = await approve([SPEC_REL], makeCmdCtx(r.root, { io: makeMockIo([SPEC]) }));
    assert.equal(exitCode, 0, JSON.stringify(result));
    committed(r, r.settle());
  });
});

describe("AC-7: a call that died between the commit and the ledger", () => {
  /** An older try of the same plan on the same commit, which a human aborted. */
  function addAborted(r) {
    const older = r.at(`.swarm/archive/${SPEC}/${PLAN}-20200101T000000Z`);
    fs.cpSync(r.archived(), older, { recursive: true });
    fs.writeFileSync(path.join(older, "run.json"), asText({ ...r.archivedRun(), runId: path.basename(older), outcome: "aborted", planFp: `sha256:${"0".repeat(64)}` }));
  }

  for (const kind of ["closed", "parked"]) {
    test(`AC-7 (TC-11): the next call adds the entry of a ${kind} plan and makes no second commit`, (t) => {
      const r = setup(t, kind);
      addAborted(r);
      const baseline = r.baselineText();
      killed(r.root, ["settle", SPEC_REL], { file: "baseline.json", moment: "before" });
      const commit = sha(r.root);
      assert.equal(sha(r.root, "HEAD^"), r.base, "the commit was made");
      assert.equal(r.baselineText(), baseline, "the ledger was not written");

      const json = ok(r.settle());
      has(json, { committed: null, active: null, merging: null });
      assert.equal(sha(r.root), commit);
      assert.deepEqual(r.baseline().ledger, [{ commit, kind: "settle", planId: PLAN }]);
      assert.deepEqual(r.baseline().settled, kind === "closed" ? [PLAN] : []);
      assert.equal(r.halt(), null);

      ok(r.settle());
      assert.equal(r.baseline().ledger.length, 1, "the entry is added once");
    });
  }

  const commitAll = (r) => {
    git(r.root, "add", "-A");
    git(r.root, "commit", "-q", "-m", "feat: Demo plan (01-demo)");
  };
  // Only one part of the proof fails in each row.
  const foreign = {
    "a commit whose files are not the reviewed ones": ["closed", (r) => (r.write("src/app.js", "export const version = 3;\n"), commitAll(r))],
    "a commit whose plan is not the reviewed one": ["closed", (r) => (r.write(`${PLAN_REL}/plan.md`, "# Other plan\n"), commitAll(r))],
    "a commit after the one of settle, with the same files": ["closed", (r) => (ok(r.settle()), git(r.root, "commit", "-q", "--allow-empty", "-m", "side commit"))],
    "a commit with a parked handover and another file": ["parked", (r) => (r.write("src/app.js", "export const version = 3;\n"), commitAll(r))],
    "a commit with a nested repository": ["closed", (r) => (nestedRepo(r.at("vendor/lib")), commitAll(r))],
    "a commit with a .swarm path": ["closed", (r) => (git(r.root, "add", "-f", ".swarm/config.json"), commitAll(r))],
    "a commit with a changed text of another plan": ["closed", (r) => (r.write(`${SPEC_REL}/plans/${NEXT}/plan.md`, "# Less\n"), commitAll(r))]
  };
  for (const [name, [kind, commit]] of Object.entries(foreign)) {
    test(`AC-7, AC-9: ${name} is not added to the ledger`, (t) => {
      const r = setup(t, kind);
      commit(r);
      const baseline = r.baselineText();
      const head = sha(r.root);
      const res = r.settle();
      if (res.json?.code !== "E_BASELINE_CHANGED") has(ok(res), NOTHING); // a changed plan is a changed baseline, too
      assert.equal(r.baselineText(), baseline);
      assert.equal(sha(r.root), head);
    });
  }
});

describe("AC-8: a close that was cut off after the archive", () => {
  const statusOf = (r, id) => ok(runSwarmCli(["spec", "status", SPEC_REL, "--json"], { cwd: r.root })).plans.find((p) => p.id === id).status;
  /** The first lines of a handover that `close` wrote, as in every closed plan. */
  const header = (runId, base) => `Outcome: closed\nRun: ${runId}\nBase: ${base}\n\n`;

  test("AC-8 (TC-15): settle finishes the handover, commits it, and the plan is CLOSED", (t) => {
    const r = setup(t, "cut");
    const { runId } = r.archivedRun();
    const draft = r.read(HANDOVER);
    assert.equal(r.drafts().length, 1, "close left its temporary file");
    assert.notEqual(statusOf(r, PLAN), "CLOSED");

    committed(r, r.settle());
    assert.equal(git(r.root, "show", `HEAD:${HANDOVER}`), header(runId, r.base) + draft);
    assert.equal(r.drafts().length, 0);
    assert.equal(statusOf(r, PLAN), "CLOSED");
    assert.equal(statusOf(r, NEXT), "READY");
  });

  test("AC-8 (TC-15): among several temporary files the newest one of the archived run wins, and the others are gone", (t) => {
    const r = setup(t, "cut");
    const { runId } = r.archivedRun();
    const [right] = r.drafts();
    const text = r.read(`${PLAN_REL}/${right}`);
    // By name, the wrong ones come first and last; by time, the one of another run is the newest.
    const put = (name, body, minutes) => {
      r.write(`${PLAN_REL}/${name}`, body);
      const at = new Date(Date.now() + minutes * 60_000);
      fs.utimesSync(r.at(`${PLAN_REL}/${name}`), at, at);
    };
    put(right, text, 0);
    put(".handover.md.tmp-1-00000000", `${header(runId, r.base)}earlier try\n`, -10);
    put(".handover.md.tmp-99999999-ffffffff", `${header(runId, r.base)}earliest try\n`, -20);
    put(".handover.md.tmp-2-11111111", `${header("01-demo-20200101T000000Z", r.base)}another run\n`, 10);
    put(".handover.md.tmp-3-22222222", "Outcome: clo", 5);

    committed(r, r.settle());
    assert.equal(r.read(HANDOVER), text);
    assert.deepEqual(r.drafts(), []);
  });

  test("AC-8: a temporary file of an earlier try does not replace the handover of a close that finished", (t) => {
    const r = setup(t, "closed");
    const { runId } = r.archivedRun();
    const final = r.read(HANDOVER);
    r.write(`${PLAN_REL}/.handover.md.tmp-1-00000000`, `${header(runId, r.base)}earlier try\n`);
    committed(r, r.settle());
    assert.equal(r.read(HANDOVER), final);
    assert.deepEqual(r.drafts(), []);
  });

  test("AC-8: settle killed right after it finished the handover, the next call commits", (t) => {
    const r = setup(t, "cut");
    killed(r.root, ["settle", SPEC_REL], { file: "handover.md", moment: "after" });
    assert.equal(sha(r.root), r.base, "the handover comes before the commit");
    committed(r, r.settle());
  });

  test("AC-8, AC-9: a file changed after the cut is still a halt", (t) => {
    const r = setup(t, "cut");
    r.write("src/app.js", "export const version = 3;\n");
    const res = r.settle();
    assert.equal(res.json?.code, "E_SPEC_HALTED", res.stdout || res.stderr);
    assert.ok(r.halt());
    assert.equal(sha(r.root), r.base);
    assert.equal(r.read("src/app.js"), "export const version = 3;\n");
  });
});

describe("AC-9: without proof there is no commit but a halt", () => {
  const rows = {
    "a file changed after close": (r) => r.write("src/app.js", "export const version = 3;\n"),
    "a new file after close": (r) => r.write("src/stray.js", "stray\n"),
    "a reviewed file deleted after close": (r) => fs.rmSync(r.at("tests/seed.test.mjs")),
    "HEAD moved after close, with the same files": (r) => git(r.root, "commit", "-q", "--allow-empty", "-m", "side commit")
  };
  for (const [name, change] of Object.entries(rows)) {
    test(`AC-9 (TC-14): ${name}`, (t) => {
      const r = setup(t, "closed");
      change(r);
      halted(r);
    });
  }

  test("AC-9 (TC-14): no archived run", (t) => {
    const r = setup(t, "closed");
    fs.rmSync(r.at(".swarm/archive"), { recursive: true });
    halted(r, r.settle, ["E_SPEC_HALTED", "E_BASELINE_CHANGED"]); // for the baseline, an unproven closed plan is a changed outcome
  });

  // The content fingerprint leaves the spec folder out. The baseline knows these files too, so either check may refuse.
  const texts = { "the plan": `${PLAN_REL}/plan.md`, "a contract of the plan": `${SPEC_REL}/shared.md`, "another plan": `${SPEC_REL}/plans/${NEXT}/plan.md`, "spec.json": `${SPEC_REL}/spec.json` };
  for (const [name, rel] of Object.entries(texts)) {
    test(`AC-9 (TC-14): ${name} changed after close`, (t) => {
      const r = setup(t, "closed");
      r.write(rel, `${r.read(rel)}\n`);
      halted(r, r.settle, ["E_SPEC_HALTED", "E_BASELINE_CHANGED"]);
    });
  }

  test("AC-9: beside the closed plan, a handover that calls another plan closed without a run", (t) => {
    const r = setup(t, "closed");
    const rel = `plans/${NEXT}/handover.md`;
    r.write(`${SPEC_REL}/${rel}`, "Outcome: closed\n\n# Handover\n");
    halted(r, r.settle, ["E_SPEC_HALTED", "E_BASELINE_CHANGED"]);
    assert.ok(r.halt().reason.includes(rel), r.halt().reason);
  });

  // The content fingerprint does not see either of them.
  test("AC-9: a new nested repository is a halt that names it", (t) => {
    const r = setup(t, "closed");
    nestedRepo(r.at("vendor/lib"));
    halted(r);
    assert.ok(r.halt().reason.includes("vendor/lib"), r.halt().reason);
  });

  test("AC-9: a submodule that points to another commit is a halt that names it", (t) => {
    const r = setup(t, "idle");
    nestedRepo(r.at("vendor/lib"));
    git(r.root, "add", "vendor/lib");
    git(r.root, "commit", "-q", "-m", "add the submodule");
    const token = startPlan(r.root, PLAN);
    work(r.root, token);
    close(r.root, token);
    nestedRepo(r.at("vendor/lib"));
    halted(r);
    assert.ok(r.halt().reason.includes("vendor/lib"), r.halt().reason);
  });

  const late = { "a reviewed file": ["src/app.js", "E_SPEC_HALTED"], "a text of another plan": [`${SPEC_REL}/plans/${NEXT}/plan.md`, "E_BASELINE_CHANGED"] };
  for (const [name, [rel, code]] of Object.entries(late)) {
    test(`AC-9: ${name} that changes between the proof and the commit`, async (t) => {
      const r = setup(t, "closed");
      const baseline = r.baselineText();
      let edits = 0;
      const spawn = (cmd, args, opts) => {
        if (args.includes("add") && edits++ === 0) r.write(rel, "changed late\n");
        return spawnSync(cmd, args, opts);
      };
      const { exitCode, result } = await settleCommand([SPEC_REL], { ...makeCmdCtx(r.root), spawn });
      assert.equal(edits, 1, "the edit came right before git add");
      assert.deepEqual([exitCode, result.code], [2, code], JSON.stringify(result));
      assert.ok(r.halt());
      assert.equal(sha(r.root), r.base);
      assert.equal(r.read(rel), "changed late\n");
      assert.equal(r.baselineText(), baseline);
    });
  }

  test("AC-9: a run that was aborted instead of closed is not committed, although its files were reviewed", async (t) => {
    const r = setup(t, "ready");
    const { exitCode, result } = await abort([], makeCmdCtx(r.root, { io: makeMockIo([PLAN]) }));
    assert.equal(exitCode, 0, JSON.stringify(result));
    halted(r);
  });

  // Both keep the commit and the files, so only the branch of the archived run tells the difference.
  const moves = { "another branch": ["main"], "a detached HEAD": ["--detach"] };
  for (const kind of ["closed", "parked"]) {
    for (const [name, args] of Object.entries(moves)) {
      test(`AC-9: a ${kind} run and ${name} at the same commit`, (t) => {
        const r = setup(t, kind);
        const { branch } = r.archivedRun();
        assert.equal(branch, "feat/test");
        git(r.root, "checkout", "-q", ...args);
        const refs = git(r.root, "for-each-ref");
        halted(r);
        assert.ok(r.halt().reason.includes(branch), r.halt().reason);
        assert.equal(git(r.root, "for-each-ref"), refs, "no branch moved");
      });
    }
  }

  test("AC-9: while a halt is stored, settle commits nothing and the first reason stays", (t) => {
    const r = setup(t, "closed");
    ok(runSwarmCli(["halt", SPEC_REL, "--reason", "ask about the price", "--json"], { cwd: r.root }));
    halted(r);
    assert.equal(r.halt().reason, "ask about the price");
  });
});

describe("AC-9: the index lock of a process that was killed", () => {
  for (const value of [undefined, "0"]) {
    test(`AC-9: SWARM_UNATTENDED=${value}: the lock stays and the failed commit is a halt`, (t) => {
      const r = setup(t, "closed");
      r.write(".git/index.lock", "");
      halted(r, () => r.settleWith({ SWARM_UNATTENDED: value }));
      assert.equal(fs.existsSync(r.at(".git/index.lock")), true);
    });
  }

  test("AC-7, AC-9: SWARM_UNATTENDED=1 removes the lock and commits", (t) => {
    const r = setup(t, "closed");
    r.write(".git/index.lock", "");
    committed(r, r.settleWith({ SWARM_UNATTENDED: "1" }));
  });
});

describe("AC-9: nothing to do", () => {
  test("AC-9 (TC-12): an active run with half-written files is left alone", (t) => {
    const r = setup(t, "started");
    r.write("src/app.js", "export const ver");
    r.write("src/new.js", "");
    const { runId } = JSON.parse(r.read(".swarm/current/run.json"));
    has(untouched(r), { ...NOTHING, active: runId });
  });

  test("AC-9: a damaged run.json does not count as no run", (t) => {
    const r = setup(t, "closed");
    r.write(".swarm/current/run.json", "{");
    assert.equal(r.settle().json?.code, "E_STATE_CORRUPT");
    assert.equal(sha(r.root), r.base);
  });

  test("AC-9: a clean tree without any run", (t) => {
    const r = setup(t, "idle");
    has(untouched(r), { ...NOTHING, planId: null });
  });

  test("AC-9: a worktree in `opening` is left alone, and only while it is there", async (t) => {
    const r = setup(t, "closed");
    ok(r.settle());
    const root = path.join(makeTempDir(t), "linked");
    git(r.root, "worktree", "add", "-q", "-b", `swarm/${SPEC}/${NEXT}`, root);
    fs.writeFileSync(path.join(root, "half.txt"), "half");
    const opening = (ids) => updateBaseline({ paths: resolveRun(r.root), bundleRoot: REPO_ROOT, fs, gitOpts: {}, now: () => new Date() }, path.join(r.root, SPEC_REL), (b) => void (b.opening = ids));
    const linked = handle({ root, auto: r.root });
    await opening([NEXT]);
    has(untouched(linked), NOTHING);
    await opening([]);
    halted(linked);
  });
});

describe("AC-9: settle after park", () => {
  test("AC-9 (TC-16): one commit with the handover only", (t) => {
    const r = setup(t, "parked");
    const { parked } = r.baseline();
    assert.deepEqual(Object.keys(parked), [PLAN]);
    committed(r, r.settle(), { kind: "parked", files: [HANDOVER], message: "chore: park 01-demo" });
    assert.match(git(r.root, "show", `HEAD:${HANDOVER}`), /^Outcome: parked\n/);
    assert.deepEqual(r.baseline().parked, parked);
    has(untouched(r), { ...NOTHING, planId: null });
  });

  test("AC-9 (TC-16): a lesson goes into the same commit", (t) => {
    const r = setup(t, "parked");
    fs.appendFileSync(r.at(LESSONS), "- A lesson.\n");
    committed(r, r.settle(), { kind: "parked", files: [HANDOVER, LESSONS], message: "chore: park 01-demo" });
  });

  const others = {
    "a changed file": (r) => r.write("src/app.js", "export const version = 3;\n"),
    "a new file": (r) => r.write("src/stray.js", "stray\n"),
    "a deleted file": (r) => fs.rmSync(r.at("src/lines.js")),
    "a new file next to the handover": (r) => r.write(`${PLAN_REL}/notes.md`, "notes\n")
  };
  for (const [name, change] of Object.entries(others)) {
    test(`AC-9 (TC-16): ${name} besides the handover is a halt`, (t) => {
      const r = setup(t, "parked");
      change(r);
      halted(r);
    });
  }

  test("AC-9: a plan that was parked without a run, so without an archive", (t) => {
    const r = setup(t, "idle");
    startPlan(r.root, PLAN); // makes the baseline
    fs.rmSync(r.at(".swarm/current"), { recursive: true });
    ok(runSwarmCli(["park", PLAN_REL, "--reason", "not possible", "--json"], { cwd: r.root }));
    committed(r, r.settle(), { kind: "parked", files: [HANDOVER], message: "chore: park 01-demo" });
  });
});

describe("AC-9: who may use settle, and on what", () => {
  const configs = { '"auto"': { autonomy: "auto" }, '"manual"': { autonomy: "manual" }, "no autonomy": {}, 'an invalid config with "full"': { autonomy: "full", unknown: 1 } };
  for (const [name, { autonomy, ...more }] of Object.entries(configs)) {
    test(`AC-9: ${name} → E_HUMAN_REQUIRED, nothing changes`, (t) => {
      const r = setup(t, "closed");
      const { autonomy: _full, ...config } = JSON.parse(r.read(".swarm/config.json"));
      r.write(".swarm/config.json", asText({ ...config, ...(autonomy ? { autonomy } : {}), ...more }));
      const before = { head: sha(r.root), status: r.status(), files: r.files() };
      const res = r.settle();
      assert.equal(res.json?.code, "E_HUMAN_REQUIRED", res.stdout || res.stderr);
      assert.equal(res.status, 2);
      assert.deepEqual({ head: sha(r.root), status: r.status(), files: r.files() }, before);
      assert.equal(r.halt(), null);
    });
  }

  test("AC-9: no folder, or a folder that is not a spec → E_USAGE, no halt", (t) => {
    const r = setup(t, "closed");
    for (const args of [[], [PLAN_REL], ["docs/specs/no-such-spec"], [SPEC_REL, "extra"]]) {
      const res = runSwarmCli(["settle", ...args, "--json"], { cwd: r.root });
      assert.equal(res.json?.code, "E_USAGE", `${args}: ${res.stdout || res.stderr}`);
      assert.equal("command" in res.json.details, false, "not because the command is unknown");
    }
    assert.equal(sha(r.root), r.base);
    assert.deepEqual(fs.readdirSync(r.at(".swarm/auto")), [SPEC]);
    assert.equal(r.halt(), null);
  });
});

describe("AC-7, AC-9 (INV-06): the plain output", () => {
  const linesOf = (res) => (ok(res), res.stdout.trimEnd().split("\n"));

  test("AC-7, AC-9: settle prints every field", (t) => {
    const r = setup(t, "closed");
    const first = linesOf(r.plain());
    assert.deepEqual(first, [`committed: ${sha(r.root)}`, `planId: ${PLAN}`, "kind: closed", "active: none", "merging: none"]);
    assert.deepEqual(linesOf(r.plain()), ["committed: none", "planId: none", "kind: none", "active: none", "merging: none"]);
  });

  test("AC-9: settle prints the active run", (t) => {
    const r = setup(t, "started");
    const { runId } = JSON.parse(r.read(".swarm/current/run.json"));
    assert.ok(linesOf(r.plain()).includes(`active: ${runId}`));
  });

  test("AC-9: a halt prints the code and the reason", (t) => {
    const r = setup(t, "closed");
    r.write("src/app.js", "export const version = 3;\n");
    const res = r.plain();
    assert.equal(res.status, 2);
    assert.match(res.stderr, /^E_SPEC_HALTED \(R-044\): /);
    assert.ok(res.stderr.split("\n").includes(`reason: ${r.halt().reason}`), res.stderr);
  });

  test("AC-9: park prints every field, and a failed bootstrap as a warning", (t) => {
    const r = setup(t, "started");
    r.write(".swarm/config.json", asText({ ...JSON.parse(r.read(".swarm/config.json")), worktree: { bootstrap: [process.execPath, "-e", "process.exit(3)"] } }));
    r.write("src/app.js", "half\n");
    const { runId } = JSON.parse(r.read(".swarm/current/run.json"));
    const lines = linesOf(park(r.root, r.token));
    assert.deepEqual(lines.slice(0, 5), [`parked: ${PLAN}`, `branch: swarm-parked/${SPEC}/${runId}`, `handover: ${HANDOVER}`, `archived: .swarm/archive/${SPEC}/${runId}`, "warnings: 1"]);
    assert.match(lines[5], /^warning: .*bootstrap/);
  });

  test("AC-9: park without a run prints none for the branch and the archive", (t) => {
    const r = setup(t, "idle");
    startPlan(r.root, PLAN);
    fs.rmSync(r.at(".swarm/current"), { recursive: true });
    assert.deepEqual(linesOf(runSwarmCli(["park", PLAN_REL, "--reason", "not possible"], { cwd: r.root })), [`parked: ${PLAN}`, "branch: none", `handover: ${HANDOVER}`, "archived: none"]);
  });

  test("AC-7, AC-9: the help names both commands", () => {
    const { stdout } = runSwarmCli(["--help"], { cwd: REPO_ROOT });
    assert.match(stdout, /^ {2}settle <spec-dir>/m);
    assert.match(stdout, /^ {2}park (\[?<plan-dir>|--reason)/m);
  });
});
