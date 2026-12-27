/**
 * Parallel groups with `autonomy: "full"` (docs/specs/2026-12-25-autonomy-full, plan 05). Every oracle comes from
 * contracts.md, C-03, C-07 and C-08. The states before a command are made with git and the commands of plan 04, not with
 * the commands under test, and a cut-off command is a process that really ends there.
 */
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { baselineChanges, readBaseline, updateBaseline } from "../../scripts/lib/baseline.mjs";
import { approve } from "../../scripts/lib/cmd/spec-control.mjs";
import { open as openCommand, verifyMerge } from "../../scripts/lib/cmd/worktree.mjs";
import { resolveRun } from "../../scripts/lib/run.mjs";
import {
  REPO_ROOT, gitRun, listFilesRecursive, makeCmdCtx, makeMockIo, makePlanObject, makeSpecObject, makeTempDir, makeTestFirstRepo, runSwarmCli, seedClosable, toPosix
} from "./helpers.mjs";

const SPEC = "2026-12-20-demo";
const SPEC_REL = `docs/specs/${SPEC}`;
/** P is outside of the groups. C needs B and P. A, B, C and D are the group g, H and I the group h. */
const [P, A, B, C, D, E, H, I] = ["00-p", "01-a", "02-b", "03-c", "04-d", "05-e", "06-h", "07-i"];
const LESSONS = "docs/LESSONS.md";
const OLD_LESSONS = "# Lessons\n\n- Old lesson. \u2014 00-old\n";
const GROUP_MESSAGE = "chore(swarm): lessons and parked plans of group g";
const NOTHING = { ok: true, committed: null, planId: null, kind: null, active: null, merging: null };
const SKIPPED = [{ planId: B, status: "PARKED" }, { planId: C, status: "BLOCKED" }];

const planRel = (id) => `${SPEC_REL}/plans/${id}`;
const handoverOf = (id) => `${planRel(id)}/handover.md`;
const branchOf = (id) => `swarm/${SPEC}/${id}`;
const mergeMessage = (id) => `merge(swarm): ${SPEC}/${id} (group g)`;
const asText = (o) => `${JSON.stringify(o, null, 2)}\n`;
const git = (root, ...args) => gitRun(root, args).stdout;
const sha = (root, rev = "HEAD") => git(root, "rev-parse", rev).trim();
const linesOf = (text) => text.split("\n").filter(Boolean);

/** Notes HEAD, the tree and the baseline at the moment of the test run. Fails while .swarm/fail exists. */
const TEST_RUN = `const fs = require("fs"), cp = require("child_process");
const git = (...a) => cp.execFileSync("git", a, { encoding: "utf8" });
const file = ".swarm/auto/${SPEC}/baseline.json";
fs.appendFileSync(".swarm/tests.log", JSON.stringify({ head: git("rev-parse", "HEAD").trim(), status: git("status", "--porcelain"), baseline: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : null }) + "\\n");
process.exit(fs.existsSync(".swarm/fail") ? 1 : 0);`;
const CONFIG = { schema: "d3n-swarm/config@1", autonomy: "full", verify: { test: [process.execPath, "-e", TEST_RUN], timeoutSec: 60 } };

function ok(res) {
  const json = res.json ?? res.result;
  assert.equal(res.status ?? res.exitCode, 0, res.stdout || res.stderr || JSON.stringify(json));
  if (json) assert.equal(json.ok, true);
  return json;
}
const codeOf = (res) => (res.json ?? res.result)?.code;

// --- repos: each kind is made once, when a test first needs it, and every test works on a copy ---

const STORE = makeTempDir({ after });

const planOf = (id) => {
  const dir = id.slice(3);
  const tasks =
    id === A // the only plan that a test runs for real
      ? [
          { id: "t-test", role: "test-agent", globs: ["tests/**"], weight: "normal", deps: [], acs: ["AC-1"] },
          { id: "t-1", role: "code-agent", globs: ["src/app.js", "src/a/**"], weight: "normal", deps: ["t-test"], acs: ["AC-1"] }
        ]
      : [{ id: "t-1", role: "code-agent", globs: [`src/${dir}/**`], weight: "normal", deps: [], acs: ["AC-1"] }];
  return makePlanObject({ id, title: `Plan ${dir}`, reviews: ["spec"], tasks, verify: { test: [process.execPath, "--test"] } });
};

/** `<outer>/repo` with the committed spec. Group worktrees go to `<outer>/.swarm-worktrees`, the default place. */
function makeFresh(outer) {
  const plans = [{ id: P }, { id: A, group: "g" }, { id: B, group: "g" }, { id: C, group: "g", deps: [B, P] }, { id: D, group: "g" }, { id: E, deps: [A] }, { id: H, group: "h" }, { id: I, group: "h" }];
  const { repoRoot } = makeTestFirstRepo(null, {
    specId: SPEC,
    planId: A,
    plan: planOf(A),
    config: CONFIG,
    withSpecJson: makeSpecObject({ id: SPEC, plans }),
    contracts: Object.fromEntries(plans.filter(({ id }) => id !== A).flatMap(({ id }) => [[`plans/${id}/plan.json`, asText(planOf(id))], [`plans/${id}/plan.md`, `# ${id}\n`]])),
    extraFiles: { "src/a/mod.js": "export const a = 1;\n", "src/a/old.js": "export const old = true;\n", "src/d/mod.js": "export const d = 1;\n", [LESSONS]: OLD_LESSONS }
  });
  // The commands commit with the identity of the repo, which a CI machine does not have.
  for (const [k, v] of [["user.name", "Swarm Test"], ["user.email", "test@example.com"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"]]) git(repoRoot, "config", k, v);
  fs.mkdirSync(outer, { recursive: true });
  fs.rmSync(path.join(repoRoot, ".git/hooks"), { recursive: true }); // samples; every copy would hold them
  fs.renameSync(repoRoot, path.join(outer, "repo"));
}

const MAKE = {
  /** No baseline, nothing parked. */
  fresh: makeFresh,
  /** P is parked, so C is blocked whatever happens to B. */
  async idle(outer) {
    copyTo("fresh", outer);
    const r = handle(outer);
    ok(r.cli("park", planRel(P), "--reason", "needs an account"));
    ok(r.settle());
  },
  /** A, B and D have new worktrees. */
  async wts(outer) {
    await template("idle");
    copyTo("idle", outer);
    const r = handle(outer);
    for (const id of [A, B, D]) r.addWt(id);
  },
  /** A and D are closed and committed, B is parked and committed. */
  async group(outer) {
    await template("wts");
    copyTo("wts", outer);
    const r = handle(outer);
    await r.closeIn(A, {
      files: { "src/a/new/deep.js": "export const deep = 1;\n", "src/a/mod.js": "export const a = 2;\n", "src/a/old.js": null },
      lessons: "- Check the lock first.\n  It can be stale.\n- Old lesson.\n- Both plans saw this."
    });
    await r.closeIn(D, { files: { "src/d/new.js": "export const d = 1;\n" }, lessons: "- Both plans saw this.\n- Only d saw this." });
    r.parkIn(B);
  },
  /** `open` was killed in the bootstrap of A and of B, both ran there all the same, and nothing is committed yet. */
  async archived(outer) {
    await template("idle");
    copyTo("idle", outer);
    const r = handle(outer);
    for (const id of [A, B]) {
      r.addWt(id);
      const { token } = ok(r.cliIn(r.wt(id), ["start", planRel(id), "--as", "claude"]));
      if (id === A) seedClosable(r.wt(A), token);
      ok(r.cliIn(r.wt(id), id === A ? ["close", "--token", token] : ["park", "--reason", "needs an account", "--needs-human", "--token", token]));
    }
    await r.update((b) => void (b.opening = [A, B]));
  }
};
/** What the group merge of the kind `group` must write, worked out by hand. */
const NEW_LESSONS = `${OLD_LESSONS}- Check the lock first. \u2014 01-a\n  It can be stale.\n- Both plans saw this. \u2014 01-a\n- Only d saw this. \u2014 04-d\n`;
const MERGED_FILES = [
  `M\t${LESSONS}`, `A\t${handoverOf(A)}`, `A\t${handoverOf(B)}`, `A\t${handoverOf(D)}`,
  "M\tsrc/a/mod.js", "A\tsrc/a/new/deep.js", "D\tsrc/a/old.js", "A\tsrc/d/new.js"
].sort();

const templates = new Map();
function template(kind) {
  if (!templates.has(kind)) {
    const outer = path.join(STORE, kind);
    templates.set(kind, Promise.resolve(kind === "fresh" ? undefined : template("fresh")).then(() => MAKE[kind](outer)));
  }
  return templates.get(kind);
}
function copyTo(kind, outer) {
  const from = path.join(STORE, kind);
  fs.cpSync(from, outer, { recursive: true });
  // The links between a repo and its worktrees are absolute paths.
  const admin = path.join(outer, "repo/.git/worktrees");
  for (const name of fs.existsSync(admin) ? fs.readdirSync(admin) : []) {
    const move = (file) => {
      const text = fs.readFileSync(file, "utf8").replace(toPosix(from), toPosix(outer));
      fs.rmSync(file); // git hides .git on Windows, and a hidden file cannot be overwritten
      fs.writeFileSync(file, text);
    };
    move(path.join(admin, name, "gitdir"));
    move(path.join(fs.readFileSync(path.join(admin, name, "gitdir"), "utf8").trim()));
  }
}

let copies = 0;
async function setup(t, kind, config) {
  await template(kind);
  const outer = path.join(STORE, `t${++copies}`);
  t.after(() => fs.rmSync(outer, { recursive: true, force: true }));
  copyTo(kind, outer);
  const r = handle(outer);
  if (config) r.write(".swarm/config.json", asText({ ...CONFIG, ...config }));
  return r;
}

function handle(outer) {
  const root = path.join(outer, "repo");
  const wt = (id) => path.join(outer, ".swarm-worktrees/repo", SPEC, id);
  const auto = path.join(root, ".swarm/auto", SPEC);
  const write = (rel, text, dir = root) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  const cliIn = (cwd, args, env) => runSwarmCli([...args, "--json"], { cwd, env: { SWARM_UNATTENDED: undefined, ...env } });
  const ctx = { paths: resolveRun(root), bundleRoot: REPO_ROOT, fs, gitOpts: {}, now: () => new Date() };
  const specDir = path.join(root, SPEC_REL);
  const r = {
    outer,
    root,
    wt,
    write,
    base: sha(root), // HEAD before the test changes anything
    at: (rel) => path.join(root, rel),
    read: (rel) => fs.readFileSync(path.join(root, rel), "utf8"),
    cli: (...args) => cliIn(root, args),
    cliIn,
    settle: (cwd = root, env) => cliIn(cwd, ["settle", SPEC_REL], env),
    open: (group = "g", env, ...flags) => cliIn(root, ["spec", "worktree", "open", SPEC_REL, "--group", group, ...flags], env),
    merge: (env, group = "g") => cliIn(root, ["spec", "worktree", "verify-merge", SPEC_REL, "--group", group, "--apply"], env),
    dryRun: (group = "g") => cliIn(root, ["spec", "worktree", "verify-merge", SPEC_REL, "--group", group]),
    /** `answer` gives the typed text; it can change files while the question is open. */
    retry: (id, answer = () => SPEC) => approve([SPEC_REL, "--retry", id], { ...makeCmdCtx(root), now: () => new Date(), io: { ...makeMockIo(), readLine: async () => answer() } }),
    status: () => Object.fromEntries(ok(cliIn(root, ["spec", "status", SPEC_REL])).plans.map((p) => [p.id, p.status])),
    baseline: () => readBaseline(ctx, specDir),
    update: (mutate) => updateBaseline(ctx, specDir, (b) => void mutate(b)),
    changes: () => baselineChanges(ctx, readBaseline(ctx, specDir)),
    halt: () => (fs.existsSync(path.join(auto, "halt.json")) ? JSON.parse(fs.readFileSync(path.join(auto, "halt.json"), "utf8")) : null),
    testRuns: () => (fs.existsSync(path.join(root, ".swarm/tests.log")) ? linesOf(r.read(".swarm/tests.log")).map((l) => JSON.parse(l)) : []),
    hasBranch: (id) => git(root, "for-each-ref", `refs/heads/${branchOf(id)}`) !== "",
    addWt: (id, ...flags) => git(root, "worktree", "add", "-q", ...flags, "-b", branchOf(id), wt(id)),
    commitIn(dir, message) {
      git(dir, "add", "-A");
      git(dir, "commit", "-q", "-m", message);
      return sha(dir);
    },
    /** What `close` and `settle` leave: one commit with the work and the handover, known to the baseline. */
    async closeIn(id, { files = {}, lessons = "Lessons: none \u2014 nothing new" } = {}) {
      for (const [rel, text] of Object.entries(files)) text === null ? fs.rmSync(path.join(wt(id), rel)) : write(rel, text, wt(id));
      write(handoverOf(id), `Outcome: closed\nRun: ${id}-x\nBase: ${sha(wt(id))}\n\n# Handover\n\n- A line of another section.\n\n## Pitfalls & Lessons\n\n${lessons}\n\n## Next Exact Action\n\n- Not a lesson.\n`, wt(id));
      const commit = r.commitIn(wt(id), `feat: Plan ${id} (${id})`);
      if (fs.existsSync(auto)) {
        await r.update((b) => {
          b.ledger.push({ commit, kind: "settle", planId: id });
          b.settled.push(id);
        });
      }
    },
    parkIn(id) {
      ok(cliIn(wt(id), ["park", planRel(id), "--reason", "needs an account"]));
      assert.equal(ok(r.settle(wt(id))).kind, "parked");
    },
    /** Every worktree, branch, record, changed path and file, without a stored halt. */
    snap() {
      const dirs = linesOf(git(root, "worktree", "list", "--porcelain")).filter((l) => l.startsWith("worktree ")).map((l) => l.slice(9)).filter((d) => fs.existsSync(d));
      const files = listFilesRecursive(outer).map((f) => [toPosix(path.relative(outer, f)), f]).filter(([rel]) => !rel.startsWith("repo/.git/") && !rel.endsWith("/halt.json"));
      return {
        worktrees: git(root, "worktree", "list", "--porcelain"),
        refs: git(root, "for-each-ref", "--format=%(refname) %(objectname)"),
        status: dirs.map((d) => [d, git(d, "status", "--porcelain", "-uall")]),
        merge: fs.existsSync(path.join(root, ".git/MERGE_HEAD")),
        files: Object.fromEntries(files.sort().map(([rel, f]) => [rel, fs.readFileSync(f, "utf8")]))
      };
    },
    /** One member: the files of its worktree, its branch and its changed paths. */
    member: (id) => ({
      tip: sha(root, `refs/heads/${branchOf(id)}`),
      status: git(wt(id), "status", "--porcelain", "-uall"),
      files: listFilesRecursive(wt(id)).sort().map((f) => [f, fs.readFileSync(f, "utf8"), fs.statSync(f).mtimeMs])
    })
  };
  return r;
}

/** Runs `act`, expects this refusal, and checks that no worktree, branch, record or file changed. */
async function refused(r, act, code) {
  const before = r.snap();
  const halt = r.halt();
  const res = await act();
  assert.equal(codeOf(res), code, res.stdout || res.stderr || JSON.stringify(res.result));
  assert.notEqual(res.status ?? res.exitCode, 0);
  assert.deepEqual(r.snap(), before, "nothing may change");
  if (code !== "E_SPEC_HALTED") assert.deepEqual(r.halt(), halt);
  return res.json ?? res.result;
}

/** Runs `act`, expects a stored halt that names `rel`, and checks that nothing changed. */
async function halted(r, act, rel) {
  const json = await refused(r, act, "E_SPEC_HALTED");
  assert.ok(r.halt()?.reason.includes(rel), `the halt names ${rel}: ${JSON.stringify(r.halt())}`);
  assert.equal(json.details.reason, r.halt().reason);
}

/** A worktree as `spec worktree open` must leave it. */
function goodWorktree(r, id, at = sha(r.root)) {
  const entry = git(r.root, "worktree", "list", "--porcelain").split("\n\n").find((e) => e.includes(`branch refs/heads/${branchOf(id)}`));
  assert.ok(entry, `${id} has a worktree`);
  assert.ok(!/^locked/m.test(entry), entry);
  assert.equal(sha(r.wt(id)), at);
  assert.equal(git(r.wt(id), "status", "--porcelain", "-uall"), "", `${id}: a clean tree`);
}

/** The commits on the target branch since the test began, the oldest first. */
const newCommits = (r) => linesOf(git(r.root, "log", "--first-parent", "--reverse", "--format=%H%x09%s", `${r.base}..HEAD`)).map((l) => l.split("\t"));

/** The finished merge of the kind `group`, the same after any number of interruptions. */
function groupMerged(r) {
  const commits = newCommits(r);
  assert.deepEqual(commits.map(([, s]) => s), [mergeMessage(A), mergeMessage(D), GROUP_MESSAGE]);
  const [mergeA, mergeD, own] = commits.map(([c]) => c);
  assert.deepEqual([sha(r.root, `${mergeA}^2`), sha(r.root, `${mergeD}^2`)], [sha(r.root, branchOf(A)), sha(r.root, branchOf(D))]);
  assert.deepEqual(linesOf(git(r.root, "diff", "--name-status", "--no-renames", r.base, "HEAD")).sort(), MERGED_FILES);
  assert.deepEqual(linesOf(git(r.root, "diff", "--name-only", `${own}^`, own)).sort(), [LESSONS, handoverOf(B)]);
  assert.equal(git(r.root, "show", `HEAD:${LESSONS}`), NEW_LESSONS);
  for (const id of [A, B, D]) assert.equal(git(r.root, "show", `HEAD:${handoverOf(id)}`), git(r.root, "show", `${branchOf(id)}:${handoverOf(id)}`));
  assert.equal(git(r.root, "status", "--porcelain", "-uall"), "", "the tree is clean");

  const { ledger, settled, merging, parked } = r.baseline();
  assert.deepEqual(ledger.filter((e) => e.commit === mergeA || e.commit === mergeD), [{ commit: mergeA, kind: "merge", planId: A }, { commit: mergeD, kind: "merge", planId: D }]);
  assert.equal(ledger.filter((e) => e.commit === own).length, 1);
  assert.equal(new Set(ledger.map((e) => e.commit)).size, ledger.length, "no commit twice");
  assert.deepEqual([...settled].sort(), [A, D]);
  assert.deepEqual(Object.keys(parked).sort(), [P, B]);
  assert.equal(merging, null);
  assert.deepEqual(r.changes(), [], "every commit is in the ledger");
  assert.equal(r.halt(), null);

  const last = r.testRuns().at(-1);
  assert.deepEqual([last?.head, last?.status], [own, ""], "the tests ran on the last commit");
  assert.equal(git(r.root, "for-each-ref", "refs/swarm/unverified"), "");
}

// --- commands that are cut off ---

/**
 * Ends the CLI process, without any cleanup, right after its write number `nth`: a git command that changes something, or
 * an fs call on a file of the test repo. `inside` ends it within its first `worktree add` or its merge number `inside.merge`.
 */
const DRIVER = path.join(STORE, "stop.mjs");
fs.writeFileSync(
  DRIVER,
  `import cp from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";
const { nth, inside, outer, log } = JSON.parse(process.env.TEST_STOP);
const GIT = /^(merge|commit|update-ref|add|reset|checkout|restore|rm|clean|read-tree|update-index|stash|worktree (add|remove|unlock|prune)|branch -[dDfmM].*)$/;
if (/swarm\\.mjs$/.test(process.argv[1])) {
  const append = fs.appendFileSync;
  let count = 0;
  let merges = 0;
  let busy = false; // one fs function uses another
  const event = (name) => {
    busy = true;
    append(log, name + "\\n");
    busy = false;
    if (++count === nth) process.reallyExit(99);
  };
  const spawnSync = cp.spawnSync;
  cp.spawnSync = (file, argv, ...rest) => {
    if (file !== "git") return spawnSync(file, argv, ...rest);
    let i = 0;
    while (argv[i]?.startsWith("-")) i += ["-c", "-C"].includes(argv[i]) ? 2 : 1;
    const name = argv[i] === "worktree" || argv[i] === "branch" ? argv[i] + " " + argv[i + 1] : argv[i];
    const cut = (...flags) => {
      const res = spawnSync(file, [...argv.slice(0, i + 1 + (name === "worktree add")), ...flags, ...argv.slice(i + 1 + (name === "worktree add"))], ...rest);
      if (res.status !== 0) throw new Error("the test cannot stop here: " + res.stderr);
    };
    if (inside?.add && name === "worktree add") {
      cut("--no-checkout", "--lock", "--reason", "initializing");
      const dir = argv.find((a) => path.isAbsolute(a));
      fs.writeFileSync(path.join(dir, "README.md"), "# De");
      fs.writeFileSync(path.join(dir, "half.txt"), "");
      process.reallyExit(99);
    }
    if (name === "merge" && !argv.includes("--abort") && ++merges === inside?.merge) {
      cut("--no-commit");
      process.reallyExit(99);
    }
    const res = spawnSync(file, argv, ...rest);
    if (GIT.test(name)) event("git " + name);
    return res;
  };
  for (const fn of ["renameSync", "writeFileSync", "copyFileSync", "appendFileSync", "rmSync", "unlinkSync"]) {
    const real = fs[fn];
    fs[fn] = (...a) => {
      if (busy) return real(...a);
      busy = true;
      let res;
      try {
        res = real(...a);
      } finally {
        busy = false;
      }
      const target = a[["renameSync", "copyFileSync"].includes(fn) ? 1 : 0];
      const rel = typeof target === "string" ? path.relative(outer, target).replaceAll("\\\\", "/") : "..";
      if (!rel.startsWith("..") && !path.isAbsolute(rel) && !/\\.lock|\\.tmp|tests\\.log/.test(rel)) event("file " + rel);
      return res;
    };
  }
  syncBuiltinESMExports();
}
`
);
function stopEnv(r, stop) {
  const log = path.join(r.outer, "events.log");
  fs.rmSync(log, { force: true });
  return { env: { NODE_OPTIONS: `--import=${pathToFileURL(DRIVER).href}`, TEST_STOP: JSON.stringify({ ...stop, outer: r.outer, log }) }, events: () => (fs.existsSync(log) ? linesOf(fs.readFileSync(log, "utf8")) : []) };
}
function cutOff(r, act, stop) {
  const res = act(stopEnv(r, stop).env);
  fs.rmSync(path.join(r.outer, "events.log"), { force: true });
  assert.equal(res.status, 99, `not cut off: ${res.stdout || res.stderr}`);
}
/** Cuts `act` off after its first write, on another copy after its second, and so on. Returns the writes of a whole run. */
async function everyStop(t, kind, config, act, check) {
  for (let nth = 1; nth < 100; nth++) {
    const r = await setup(t, kind, config);
    const { env, events } = stopEnv(r, { nth });
    const res = act(r, env);
    const done = events();
    fs.rmSync(path.join(r.outer, "events.log"), { force: true });
    if (res.status === 0) return done;
    assert.equal(res.status, 99, res.stdout || res.stderr);
    try {
      await check(r);
    } catch (err) {
      err.message = `cut off after write ${nth}, "${done.at(-1)}": ${err.message}`;
      throw err;
    }
    fs.rmSync(r.outer, { recursive: true, force: true });
  }
  throw new Error("the command never ends");
}

// --- tests ---

describe("AC-1: spec worktree open skips a stuck member", () => {
  test("AC-1 (TC-01): worktrees for the READY members only; the parked one and the one that needs it are listed", async (t) => {
    const r = await setup(t, "fresh");
    ok(r.cli("park", planRel(B), "--reason", "not possible"));
    ok(r.settle());
    const json = ok(r.open());
    assert.deepEqual(json.worktrees.map((w) => [w.planId, w.path, w.branch]), [A, D].map((id) => [id, r.wt(id), branchOf(id)]));
    assert.deepEqual(json.skipped, SKIPPED);
    for (const id of [A, D]) goodWorktree(r, id);
    for (const id of [B, C]) assert.deepEqual([r.hasBranch(id), fs.existsSync(r.wt(id))], [false, false], id);
    assert.deepEqual(r.baseline().opening, []);
    assert.equal(r.halt(), null);
  });

  test("AC-1: a member that was parked in its own worktree, before any merge, is skipped too", async (t) => {
    const r = await setup(t, "idle");
    r.addWt(B);
    r.parkIn(B);
    const before = r.member(B);
    const json = ok(r.open());
    assert.deepEqual(json.worktrees.map((w) => w.planId), [A, D]);
    assert.deepEqual(json.skipped, SKIPPED);
    assert.deepEqual(r.member(B), before);
  });

  test("AC-1 (TC-05): a group with parked and blocked members only → success, an empty list, nothing is made", async (t) => {
    const r = await setup(t, "idle");
    for (const id of [A, B, D]) {
      ok(r.cli("park", planRel(id), "--reason", "not possible"));
      ok(r.settle());
    }
    const before = r.snap();
    const json = ok(r.open());
    assert.deepEqual(json.worktrees, []);
    assert.deepEqual(json.skipped, [A, B, C, D].map((planId) => ({ planId, status: planId === C ? "BLOCKED" : "PARKED" })));
    assert.deepEqual([r.snap().refs, r.snap().worktrees], [before.refs, before.worktrees]);
  });

  test("AC-1: open works as the first command of a spec, without a baseline", async (t) => {
    const r = await setup(t, "fresh");
    const json = ok(r.open("h"));
    assert.deepEqual([json.worktrees.map((w) => w.planId), json.skipped], [[H, I], []]);
    assert.deepEqual([r.baseline().startCommit, r.baseline().opening], [r.base, []]);
  });

  test("AC-1: a member that waits for a plan that is not parked, or is invalid, still refuses the group", async (t) => {
    const r = await setup(t, "fresh");
    const json = await refused(r, () => r.open(), "E_DEPS_OPEN");
    assert.deepEqual(json.details, { plan: C, status: "BLOCKED" });
    fs.rmSync(r.at(`${planRel(H)}/plan.md`));
    r.commitIn(r.root, "no plan.md");
    await refused(r, () => r.open("h"), "E_PLAN_INVALID");
  });

  test("AC-1, AC-4, INV-04: on a protected branch, open and verify-merge --apply refuse", async (t) => {
    const r = await setup(t, "group");
    git(r.root, "checkout", "-q", "-B", "main");
    await refused(r, () => r.open(), "E_BAD_BASE");
    await refused(r, () => r.merge(), "E_PUBLISH_BLOCKED");
  });

  test("AC-1, AC-4 (INV-06): the plain output names every skipped member", async (t) => {
    const r = await setup(t, "group");
    const lines = SKIPPED.map((s) => `skipped: ${s.planId} ${s.status}`);
    for (const args of [["open"], ["verify-merge", "--apply"]]) {
      const res = runSwarmCli(["spec", "worktree", args[0], SPEC_REL, "--group", "g", ...args.slice(1)], { cwd: r.root });
      assert.equal(res.status, 0, res.stderr);
      assert.deepEqual(res.stdout.split("\n").filter((l) => l.startsWith("skipped:")), lines, args[0]);
    }
  });
});

describe("AC-2, AC-3: spec worktree open with worktrees that exist", () => {
  test("AC-2 (TC-02, TC-03): only the missing one is made; a run and an untracked file in the others stay as they are", async (t) => {
    const r = await setup(t, "fresh");
    ok(r.cli("park", planRel(P), "--reason", "needs an account"));
    ok(r.settle());
    r.addWt(A);
    r.addWt(B);
    ok(r.cliIn(r.wt(A), ["start", planRel(A), "--as", "claude"]));
    r.write("src/a/half.js", "half", r.wt(A));
    r.write("notes.txt", "notes", r.wt(B));
    const before = [r.member(A), r.member(B)];
    const json = ok(r.open());
    assert.deepEqual(json.worktrees.map((w) => w.planId), [D]);
    assert.deepEqual(json.skipped, [{ planId: C, status: "BLOCKED" }]);
    goodWorktree(r, D);
    assert.deepEqual([r.member(A), r.member(B)], before);
  });

  test("AC-2: every member has a worktree, closed or parked → success and no change at all", async (t) => {
    const r = await setup(t, "group");
    const before = r.snap();
    const json = ok(r.open());
    assert.deepEqual([json.worktrees, json.skipped], [[], SKIPPED]);
    assert.deepEqual(r.snap(), before);
  });

  test("AC-2, INV-03: when bootstrap fails for the missing one, the others keep their work, and the next try works", async (t) => {
    const r = await setup(t, "wts", { worktree: { bootstrap: [process.execPath, "-e", "process.exit(1)"] } });
    git(r.root, "worktree", "remove", r.wt(D));
    git(r.root, "branch", "-q", "-D", branchOf(D));
    r.write("src/a/half.js", "half", r.wt(A));
    const before = [r.member(A), r.member(B)];
    assert.equal(codeOf(r.open()), "E_BAD_BASE");
    assert.deepEqual([r.member(A), r.member(B)], before);
    r.write(".swarm/config.json", asText(CONFIG));
    assert.deepEqual(ok(r.open()).worktrees.map((w) => w.planId), [D]);
    goodWorktree(r, D);
    assert.deepEqual([r.member(A), r.member(B)], before);
  });

  test("AC-3 (TC-03): open is cut off after each write → settle does not halt, and open finishes the group", async (t) => {
    const bootstrap = [process.execPath, "-e", "require('fs').writeFileSync('.swarm-ready', '')"];
    const events = await everyStop(t, "fresh", { worktree: { bootstrap } }, (r, env) => {
      r.write(".git/info/exclude", ".swarm-ready\n");
      return r.open("h", env);
    }, (r) => {
      assert.deepEqual(ok(r.settle()), NOTHING);
      ok(r.open("h"));
      for (const id of [H, I]) {
        goodWorktree(r, id);
        assert.ok(fs.existsSync(path.join(r.wt(id), ".swarm-ready")), "bootstrap ran to its end");
      }
      assert.deepEqual(r.baseline().opening, []);
      assert.equal(r.halt(), null);
    });
    assert.equal(events.filter((e) => e === "git worktree add").length, 2, events.join("\n"));
  });

  test("AC-3 (TC-03): cut off inside git worktree add, with a lock, half of the files and a stray one → made again", async (t) => {
    const r = await setup(t, "idle");
    r.addWt(A);
    r.addWt(D);
    r.write("src/a/half.js", "half", r.wt(A));
    const before = r.member(A);
    cutOff(r, (env) => r.open("g", env), { inside: { add: true } });
    assert.match(git(r.root, "worktree", "list", "--porcelain"), /^locked initializing$/m);
    assert.deepEqual(r.baseline().opening.includes(B), true, "B is noted before its worktree is made");
    assert.deepEqual(ok(r.settle()), NOTHING);
    assert.deepEqual(ok(r.open()).worktrees.map((w) => w.planId), [B]);
    goodWorktree(r, B);
    assert.deepEqual(r.member(A), before);
    assert.deepEqual(r.baseline().opening, []);
  });

  test("AC-3 (TC-03): the process dies inside bootstrap → made again, without the files of the first try", async (t) => {
    const script = "const fs = require('fs'); if (fs.existsSync(process.env.TEST_KILL)) { fs.writeFileSync('half.txt', ''); process.kill(process.ppid, 'SIGKILL'); } else fs.writeFileSync('README.md', '# Demo Repo\\n')";
    const r = await setup(t, "fresh", { worktree: { bootstrap: [process.execPath, "-e", script] } });
    const flag = path.join(r.outer, "kill");
    fs.writeFileSync(flag, "");
    assert.notEqual(r.open("h", { TEST_KILL: flag }).status, 0);
    for (let i = 0; i < 100 && !fs.existsSync(path.join(r.wt(H), "half.txt")); i++) await new Promise((done) => setTimeout(done, 20));
    assert.ok(fs.existsSync(path.join(r.wt(H), "half.txt")));
    assert.ok(r.baseline().opening.includes(H), "still noted while bootstrap runs");
    fs.rmSync(flag);
    assert.deepEqual(ok(r.settle()), NOTHING);
    assert.deepEqual(ok(r.open("h", { TEST_KILL: flag })).worktrees.map((w) => w.planId), [H, I]);
    for (const id of [H, I]) goodWorktree(r, id);
  });

  test("AC-3: only the branch was made, and the target branch has moved since → made again at the new commit", async (t) => {
    const r = await setup(t, "wts");
    git(r.root, "worktree", "remove", r.wt(D));
    await r.update((b) => void (b.opening = [B, D]));
    r.write("README.md", "# New\n");
    const at = r.commitIn(r.root, "docs: newer");
    assert.deepEqual(ok(r.open()).worktrees.map((w) => w.planId), [B, D]);
    for (const id of [B, D]) goodWorktree(r, id, at);
  });

  const HOLDS_WORK = {
    ".swarm/current": (r) => ok(r.cliIn(r.wt(D), ["start", planRel(D), "--as", "claude"])),
    "a damaged run": (r) => r.write(".swarm/current/run.json", "{", r.wt(D)),
    "a commit of its own": (r) => {
      r.write("src/d/work.js", "work\n", r.wt(D));
      r.commitIn(r.wt(D), "work");
    },
    "a commit that is on no branch": (r) => {
      git(r.wt(D), "checkout", "-q", "--detach");
      r.write("src/d/work.js", "work\n", r.wt(D));
      r.commitIn(r.wt(D), "work");
    }
  };
  for (const [name, change] of Object.entries(HOLDS_WORK)) {
    test(`AC-3, INV-03: a worktree in \`opening\` with ${name} is left alone, and no longer in \`opening\``, async (t) => {
      const r = await setup(t, "wts");
      git(r.root, "worktree", "remove", r.wt(B));
      git(r.root, "branch", "-q", "-D", branchOf(B));
      change(r);
      r.write("half.txt", "half", r.wt(D));
      await r.update((b) => void (b.opening = [D]));
      const before = r.member(D);
      assert.deepEqual(ok(r.open()).worktrees.map((w) => w.planId), [B]);
      assert.deepEqual(r.member(D), before);
      assert.deepEqual(r.baseline().opening, [], "or settle would never commit this plan");
    });
  }

  const archiveOf = (r, id) => {
    const dir = path.join(r.wt(id), ".swarm/archive", SPEC);
    const names = fs.readdirSync(dir);
    assert.equal(names.length, 1);
    return path.join(dir, names[0]);
  };
  const settledA = (r) => {
    const json = ok(r.settle(r.wt(A)));
    assert.deepEqual([json.kind, json.planId, json.committed], ["closed", A, sha(r.wt(A))]);
    assert.deepEqual(r.baseline().ledger.filter((e) => e.commit === json.committed), [{ commit: json.committed, kind: "settle", planId: A }]);
    assert.ok(r.baseline().settled.includes(A));
    assert.equal(r.member(A).status, "");
  };

  test("AC-3, INV-03: a closed run in a worktree of `opening` → settle commits it, and open leaves the worktree alone", async (t) => {
    const r = await setup(t, "archived");
    settledA(r);
    const before = r.member(A);
    assert.deepEqual(ok(r.open()).worktrees.map((w) => w.planId), [D]);
    assert.deepEqual(r.member(A), before);
  });

  test("AC-3, INV-03: a closed run in a worktree of `opening`, and open comes first → its uncommitted files stay, and settle commits them", async (t) => {
    const r = await setup(t, "archived");
    const before = r.member(A);
    assert.notEqual(before.status, "");
    assert.deepEqual(ok(r.open()).worktrees.map((w) => w.planId), [D]);
    assert.deepEqual(r.member(A), before);
    assert.equal(r.baseline().opening.includes(A), false);
    settledA(r);
  });

  test("AC-3, INV-03: an aborted run in a worktree of `opening` → open leaves its files alone too", async (t) => {
    const r = await setup(t, "archived");
    const file = path.join(archiveOf(r, A), "run.json");
    fs.writeFileSync(file, asText({ ...JSON.parse(fs.readFileSync(file, "utf8")), outcome: "aborted" }));
    fs.rmSync(path.join(r.wt(A), handoverOf(A)));
    const before = r.member(A);
    assert.notEqual(before.status, "");
    assert.deepEqual(ok(r.open()).worktrees.map((w) => w.planId), [D]);
    assert.deepEqual(r.member(A), before);
  });

  test("AC-1, AC-3: a parked run in a worktree of `opening` → settle commits the handover, before or after open, which lists it as PARKED", async (t) => {
    for (const first of ["settle", "open"]) {
      const r = await setup(t, "archived");
      if (first === "open") assert.deepEqual(ok(r.open()).skipped, SKIPPED);
      const json = ok(r.settle(r.wt(B)));
      assert.deepEqual([json.kind, json.planId, json.committed], ["parked", B, sha(r.wt(B))], first);
      assert.match(git(r.root, "show", `${branchOf(B)}:${handoverOf(B)}`), /^Outcome: parked\n/);
      assert.deepEqual(ok(r.open()).skipped, SKIPPED, first);
    }
  });

  test("AC-3: only the archived run of another plan is in a worktree of `opening` → half made, made again", async (t) => {
    const r = await setup(t, "archived");
    const other = `${D}-more`; // begins with the id of D
    r.addWt(D);
    fs.cpSync(archiveOf(r, A), path.join(r.wt(D), ".swarm/archive", SPEC, `${other}-20261225T000000Z`), { recursive: true });
    const file = path.join(archiveOf(r, D), "run.json");
    fs.writeFileSync(file, asText({ ...JSON.parse(fs.readFileSync(file, "utf8")), planId: other, runId: `${other}-20261225T000000Z`, planDir: planRel(other) }));
    r.write("half.txt", "half", r.wt(D));
    await r.update((b) => void (b.opening = [D]));
    assert.deepEqual(ok(r.settle(r.wt(D))), NOTHING);
    assert.deepEqual(ok(r.open()).worktrees.map((w) => w.planId), [D]);
    goodWorktree(r, D);
    assert.equal(fs.existsSync(path.join(r.wt(D), ".swarm")), false);
  });

  test("AC-3: a half-made worktree without its .git file, which git does not remove, is made again", async (t) => {
    const r = await setup(t, "wts");
    fs.rmSync(path.join(r.wt(D), ".git"));
    r.write("half.txt", "half", r.wt(D));
    await r.update((b) => void (b.opening = [D]));
    assert.deepEqual(ok(r.open()).worktrees.map((w) => w.planId), [D]);
    goodWorktree(r, D);
  });

  test("AC-3, INV-03: the branch of a member in `opening` is checked out in the primary checkout → no success, and nothing is removed", async (t) => {
    const r = await setup(t, "wts");
    git(r.root, "worktree", "remove", r.wt(D));
    git(r.root, "checkout", "-q", branchOf(D));
    await r.update((b) => void (b.opening = [D]));
    const before = r.snap();
    assert.notEqual(r.open().status, 0);
    assert.ok(fs.existsSync(r.at("README.md")), "the primary checkout is still there");
    assert.deepEqual(r.snap(), before);
  });

  const REFUSED = {
    "a branch without a worktree that is not in `opening`": async () => {},
    "a branch without a worktree in `opening`, with a commit of its own": async (r) => {
      git(r.root, "branch", "-q", "-f", branchOf(D), git(r.root, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "work").trim());
      await r.update((b) => void (b.opening = [D]));
    },
    "a folder that is no worktree": async (r) => {
      git(r.root, "branch", "-q", "-D", branchOf(D));
      r.write("notes.txt", "notes", r.wt(D));
    }
  };
  for (const [name, change] of Object.entries(REFUSED)) {
    test(`AC-3 (TC-03), INV-03: ${name} → refused, also nothing for the other members`, async (t) => {
      const r = await setup(t, "wts");
      git(r.root, "worktree", "remove", r.wt(D));
      git(r.root, "worktree", "remove", r.wt(B));
      git(r.root, "branch", "-q", "-D", branchOf(B));
      await change(r);
      await refused(r, () => r.open(), "E_RUN_EXISTS");
    });
  }
});

describe("AC-4, AC-5: verify-merge without the stuck members", () => {
  test("AC-4, AC-5 (TC-04, TC-05): the closed ones are merged, then one commit, the ledger, and the tests; the next plan starts", async (t) => {
    const r = await setup(t, "group");
    r.write("src/b/half.js", "half\n", r.wt(B)); // the branch of a parked plan is not merged
    r.commitIn(r.wt(B), "half");
    const json = ok(r.merge());
    assert.deepEqual([json.applied, json.merged, json.skipped, json.verifyPassed], [true, [branchOf(A), branchOf(D)], SKIPPED, true]);
    groupMerged(r);
    assert.equal(r.testRuns().length, 1);
    assert.equal(fs.existsSync(r.at("src/b")), false);
    assert.deepEqual(r.status(), { [P]: "PARKED", [A]: "CLOSED", [B]: "PARKED", [C]: "BLOCKED", [D]: "CLOSED", [E]: "READY", [H]: "READY", [I]: "READY" });
    assert.deepEqual(ok(r.settle()), NOTHING);

    // A second call has nothing to merge or to commit.
    const head = sha(r.root);
    ok(r.merge());
    assert.equal(sha(r.root), head);
    groupMerged(r);
    ok(r.cli("start", planRel(E), "--as", "claude"));
  });

  test("AC-4 (TC-04): a member that was parked before the group opened, so without a branch, and one without a worktree", async (t) => {
    const r = await setup(t, "group");
    git(r.root, "worktree", "remove", r.wt(B));
    git(r.root, "branch", "-q", "-D", branchOf(B));
    await r.update((b) => {
      delete b.parked[B];
      b.settled = b.settled.filter((id) => id !== D); // its settle was cut off before the last write
    });
    ok(r.cli("park", planRel(B), "--reason", "not possible"));
    ok(r.settle());
    git(r.root, "worktree", "remove", r.wt(A));
    const before = newCommits(r).length;
    const json = ok(r.merge());
    assert.deepEqual([json.merged, json.skipped], [[branchOf(A), branchOf(D)], SKIPPED]);
    assert.deepEqual(newCommits(r).slice(before).map(([, s]) => s), [mergeMessage(A), mergeMessage(D), GROUP_MESSAGE]);
    assert.equal(git(r.root, "show", `HEAD:${LESSONS}`), NEW_LESSONS);
    assert.deepEqual([r.status()[B], r.status()[C], r.changes()], ["PARKED", "BLOCKED", []]);
    assert.deepEqual([...r.baseline().settled].sort(), [A, D]);
  });

  test("AC-4: without --apply the same members are skipped, and nothing changes, also after a cut-off", async (t) => {
    const r = await setup(t, "group");
    for (const merging of [null, { group: "g", at: "2026-12-25T00:00:00.000Z" }]) {
      await r.update((b) => void (b.merging = merging));
      const before = r.snap();
      const json = ok(r.dryRun());
      assert.deepEqual([json.applied, json.skipped, Object.keys(json.filesByPlan)], [false, SKIPPED, [A, D]]);
      assert.deepEqual(r.snap(), before);
    }
  });

  const NOT_READY = {
    "D has a run": [D, "run-active", (r) => r.write(".swarm/current/run.json", "{}", r.wt(D))],
    "D has an unsaved file": [D, "worktree-dirty", (r) => r.write("src/d/more.js", "more", r.wt(D))],
    "D is not closed": [D, "not-closed-on-branch", (r) => git(r.wt(D), "reset", "-q", "--hard", "HEAD^")],
    "D has no branch": [D, "branch-missing", (r) => (git(r.root, "worktree", "remove", r.wt(D)), git(r.root, "branch", "-q", "-D", branchOf(D)))],
    "the parked B still has a run": [B, "run-active", (r) => r.write(".swarm/current/run.json", "{}", r.wt(B))],
    "the handover of the parked B is not committed": [B, "worktree-dirty", (r) => git(r.wt(B), "reset", "-q", "--mixed", "HEAD^")]
  };
  for (const [name, [planId, reason, change]] of Object.entries(NOT_READY)) {
    test(`AC-4 (TC-04): ${name} → refused, nothing is merged`, async (t) => {
      const r = await setup(t, "group");
      change(r);
      const { details } = await refused(r, () => r.merge(), "E_TASKS_OPEN");
      assert.deepEqual(details.notReady.map((n) => [n.planId, n.reason]), [[planId, reason]]);
      assert.deepEqual(r.testRuns(), []);
    });
  }

  test("AC-4: two plans that changed the same file → refused, nothing is merged or noted", async (t) => {
    const r = await setup(t, "group");
    r.write("src/a/mod.js", "export const a = 3;\n", r.wt(D));
    r.commitIn(r.wt(D), "overlap");
    await refused(r, () => r.merge(), "E_OUT_OF_SCOPE");
  });

  test("AC-5 (TC-05): no member could be merged → the handovers are committed before the tests run", async (t) => {
    const r = await setup(t, "wts");
    for (const id of [A, B, D]) r.parkIn(id);
    const json = ok(r.merge());
    assert.deepEqual([json.applied, json.merged, json.skipped.map((s) => s.status)], [true, [], ["PARKED", "PARKED", "BLOCKED", "PARKED"]]);
    assert.deepEqual(newCommits(r).map(([, s]) => s), [GROUP_MESSAGE]);
    assert.deepEqual(linesOf(git(r.root, "diff", "--name-status", r.base, "HEAD")), [A, B, D].map((id) => `A\t${handoverOf(id)}`));
    assert.deepEqual(r.changes(), []);
    assert.deepEqual(r.testRuns().map((x) => [x.head, x.status]), [[sha(r.root), ""]]);
  });

  test("AC-5: no stuck member and no lessons → no commit besides the merges", async (t) => {
    const r = await setup(t, "idle");
    for (const id of [H, I]) {
      r.addWt(id);
      await r.closeIn(id);
    }
    assert.deepEqual(ok(r.merge({}, "h")).skipped, []);
    assert.deepEqual(newCommits(r).map(([, s]) => s), [H, I].map((id) => mergeMessage(id).replace("group g", "group h")));
    assert.deepEqual([r.changes(), r.baseline().merging, r.read(LESSONS)], [[], null, OLD_LESSONS]);
  });

  test("AC-5, AC-6: when the tests fail, all commits are in the ledger and no plan can start; the next try passes", async (t) => {
    const r = await setup(t, "group");
    r.write(".swarm/fail", "");
    assert.equal(codeOf(r.merge()), "E_NO_EVIDENCE");
    const [run] = r.testRuns();
    assert.deepEqual([run.head, run.status, run.baseline.merging], [sha(r.root), "", null]);
    const known = run.baseline.ledger.map((e) => e.commit);
    assert.deepEqual(newCommits(r).filter(([c]) => !known.includes(c)), [], "known before the tests");
    assert.deepEqual([A, D].filter((id) => !run.baseline.settled.includes(id)), []);
    assert.equal(codeOf(r.cli("start", planRel(E), "--as", "claude")), "E_MERGE_UNVERIFIED");
    fs.rmSync(r.at(".swarm/fail"));
    ok(r.merge());
    groupMerged(r);
  });

  test("AC-5: a commit on the branch of a member that the baseline does not know stays unknown after the merge", async (t) => {
    const r = await setup(t, "group");
    r.write("src/a/late.js", "late\n", r.wt(A));
    const late = r.commitIn(r.wt(A), "after the review");
    ok(r.merge());
    assert.deepEqual(r.changes(), [`commit ${late}`]);
  });
});

describe("AC-5 (TC-06): the lessons of a group", () => {
  const collected = async (t, { a, d, old }) => {
    const r = await setup(t, "wts");
    if (old === null) git(r.root, "rm", "-q", LESSONS);
    else r.write(LESSONS, old);
    r.commitIn(r.root, "lessons");
    await r.closeIn(A, { lessons: a });
    await r.closeIn(D, { lessons: d });
    r.parkIn(B);
    ok(r.merge());
    return r.read(LESSONS);
  };

  test("AC-5 (TC-06): no docs/LESSONS.md → it is made, each lesson once", async (t) => {
    const text = await collected(t, { old: null, a: "- One.\n  More of one.\n- Both.", d: "- Both.\n- Two." });
    assert.deepEqual(text.split("\n").filter((l) => /^(- | )/.test(l)), ["- One. \u2014 01-a", "  More of one.", "- Both. \u2014 01-a", "- Two. \u2014 04-d"]);
    assert.ok(text.endsWith("- Two. \u2014 04-d\n"));
  });

  test("AC-5 (TC-06): lessons that differ only after a dash are two lessons; a last line without an end and CRLF do no harm", async (t) => {
    const text = await collected(t, { old: "# Lessons\n- Cache \u2014 clear it first.", a: "- Cache \u2014 never share it.\r\n- Cache \u2014 clear it first.\r", d: "- Cache \u2014 name it." });
    assert.equal(text, "# Lessons\n- Cache \u2014 clear it first.\n- Cache \u2014 never share it. \u2014 01-a\n- Cache \u2014 name it. \u2014 04-d\n");
  });
});

describe("AC-5: what is no lesson", () => {
  test("AC-5: a bullet that says only None is no lesson; one that starts with it is", async (t) => {
    const r = await setup(t, "wts");
    await r.closeIn(A, { lessons: "- None\n- none.\n- None of the retries waits.\n- NONE" });
    await r.closeIn(D, { lessons: "- None.\n- Lessons: none \u2014 collected after the group merge\n- Lessons: none \u2014 a reason\n  of two lines" });
    r.parkIn(B);
    ok(r.merge());
    assert.equal(r.read(LESSONS), `${OLD_LESSONS}- None of the retries waits. \u2014 01-a\n`);
  });

  test("AC-5: the lessons of a parked member stay in its handover", async (t) => {
    const r = await setup(t, "wts");
    await r.closeIn(A, { lessons: "- From a." });
    await r.closeIn(D);
    r.write(handoverOf(B), "## Pitfalls & Lessons\n\n- From the parked b.\n", r.wt(B)); // park keeps a draft
    r.parkIn(B);
    ok(r.merge());
    assert.equal(r.read(LESSONS), `${OLD_LESSONS}- From a. \u2014 01-a\n`);
    assert.match(git(r.root, "show", `HEAD:${handoverOf(B)}`), /^## Pitfalls & Lessons\n\n- From the parked b\.$/m);
  });
});

describe("AC-6: verify-merge is cut off", () => {
  const inPrimary = (r) => ({ head: sha(r.root), status: git(r.root, "status", "--porcelain", "-uall"), merge: fs.existsSync(r.at(".git/MERGE_HEAD")) });

  test("AC-6 (TC-07): after each write → settle cleans up without a halt, and verify-merge gives the same result", async (t) => {
    const events = await everyStop(t, "group", undefined, (r, env) => r.merge(env), (r) => {
      const { merging } = r.baseline();
      const head = sha(r.root);
      if (head !== r.base) assert.ok(merging || r.changes().length === 0, "a commit that the ledger lacks needs the note");
      assert.deepEqual(ok(r.settle()), { ...NOTHING, merging: merging && "g" });
      assert.deepEqual(inPrimary(r), { head, status: "", merge: false });
      assert.deepEqual(r.baseline().merging, merging, "the rest is for verify-merge");
      ok(r.merge());
      groupMerged(r);
    });
    assert.deepEqual(events.filter((e) => /^git (merge|commit)$/.test(e)), ["git merge", "git merge", "git commit"], events.join("\n"));
    assert.ok(events.slice(0, events.indexOf("git merge")).some((e) => e.endsWith("/baseline.json")), "merging is noted before the first merge");
  });

  /** Within the merge number `nth`, with every kind of changed path. */
  const insideMerge = async (t, nth) => {
    const r = await setup(t, "group");
    cutOff(r, (env) => r.merge(env), { inside: { merge: nth } });
    assert.ok(fs.existsSync(r.at(".git/MERGE_HEAD")));
    return r;
  };
  /** git died after it wrote the files and before it wrote the index. */
  const withoutMergeHead = (r) => {
    for (const name of ["MERGE_HEAD", "MERGE_MODE", "MERGE_MSG", "AUTO_MERGE"]) fs.rmSync(r.at(`.git/${name}`), { force: true });
    git(r.root, "read-tree", "HEAD");
    r.write("src/a/mod.js", "export con");
  };
  /** The handovers and lessons are written, but not committed. */
  const handoversWritten = async (t) => {
    const r = await setup(t, "group");
    for (const id of [A, D]) git(r.root, "merge", "-q", "--no-ff", "-m", mergeMessage(id), branchOf(id));
    await r.update((b) => void (b.merging = { group: "g", at: "2026-12-25T00:00:00.000Z" }));
    r.write(handoverOf(B), "Outcome: par");
    r.write(LESSONS, `${OLD_LESSONS}- Che`);
    git(r.root, "add", LESSONS);
    return r;
  };
  const CUT = {
    "inside the first merge": (t) => insideMerge(t, 1),
    "inside the second merge": (t) => insideMerge(t, 2),
    "inside a merge without MERGE_HEAD": async (t) => {
      const r = await insideMerge(t, 1);
      withoutMergeHead(r);
      return r;
    },
    "while the handovers are written": handoversWritten
  };
  for (const [name, make] of Object.entries(CUT)) {
    test(`AC-6 (TC-07): ${name} → settle puts the files back, verify-merge does the rest`, async (t) => {
      const r = await make(t);
      const head = sha(r.root);
      assert.notEqual(inPrimary(r).status, "");
      assert.deepEqual(ok(r.settle()), { ...NOTHING, merging: "g" });
      assert.deepEqual(inPrimary(r), { head, status: "", merge: false });
      assert.equal(r.halt(), null);
      ok(r.merge());
      groupMerged(r);
    });

    test(`AC-6 (TC-07): ${name} → verify-merge alone finishes it too`, async (t) => {
      const r = await make(t);
      ok(r.merge());
      groupMerged(r);
    });
  }

  test("AC-6: the unfinished merge is of another group → refused, and the text says how to go on", async (t) => {
    const r = await insideMerge(t, 1);
    for (const id of [H, I]) {
      r.addWt(id);
      await r.closeIn(id);
    }
    const before = r.snap();
    const res = r.merge({}, "h");
    assert.notEqual(res.status, 0);
    assert.deepEqual(r.snap(), before);
    const { message, details } = res.json;
    assert.ok(`${message} ${details.hint}`.includes("--group g"), message);
    const plain = runSwarmCli(["spec", "worktree", "verify-merge", SPEC_REL, "--group", "h", "--apply"], { cwd: r.root });
    assert.ok((plain.stdout + plain.stderr).includes("--group g"), "also in the plain output");
    assert.equal(r.halt(), null);
    ok(r.merge());
    ok(r.merge({}, "h"));
    assert.deepEqual(r.changes(), []);
  });

  test("AC-4, AC-6: a halted spec → E_SPEC_HALTED and no change, also when the repair stored the halt", async (t) => {
    const idle = await setup(t, "group");
    ok(idle.cli("halt", SPEC_REL, "--reason", "wait for me"));
    assert.equal((await refused(idle, () => idle.merge(), "E_SPEC_HALTED")).details.reason, "wait for me");
    assert.deepEqual(idle.testRuns(), []);

    const r = await insideMerge(t, 1);
    r.write("notes.txt", "notes\n");
    await halted(r, () => r.merge(), "notes.txt");
    fs.rmSync(r.at("notes.txt")); // only a human lifts the halt
    await halted(r, () => r.merge(), "notes.txt");
  });

  test("AC-6: verify-merge without --apply does not touch an unfinished merge", async (t) => {
    const r = await insideMerge(t, 1);
    const before = r.snap();
    r.dryRun();
    assert.deepEqual(r.snap(), before);
    assert.equal(r.halt(), null);
  });

  test("AC-6: without docs/LESSONS.md in HEAD, a half-written one is removed", async (t) => {
    const r = await setup(t, "group");
    git(r.root, "rm", "-q", LESSONS);
    r.commitIn(r.root, "no lessons");
    await r.update((b) => void (b.merging = { group: "g", at: "2026-12-25T00:00:00.000Z" }));
    r.write(LESSONS, "- Che");
    ok(r.settle());
    assert.deepEqual([fs.existsSync(r.at(LESSONS)), inPrimary(r).status], [false, ""]);
  });

  test("AC-6: git left index.lock → settle of an unattended session removes it", async (t) => {
    const r = await insideMerge(t, 1);
    withoutMergeHead(r);
    r.write(".git/index.lock", "");
    assert.deepEqual(ok(r.settle(r.root, { SWARM_UNATTENDED: "1" })), { ...NOTHING, merging: "g" });
    assert.deepEqual([inPrimary(r).status, fs.existsSync(r.at(".git/index.lock"))], ["", false]);
  });

  const FOREIGN = {
    "a new file": ["notes.txt", (r) => r.write("notes.txt", "notes\n")],
    "a changed file": ["README.md", (r) => r.write("README.md", "mine\n")],
    "a staged file": ["README.md", (r) => (r.write("README.md", "mine\n"), git(r.root, "add", "README.md"))],
    "a text that is only staged": ["README.md", (r) => {
      const text = r.read("README.md");
      r.write("README.md", "mine\n");
      git(r.root, "add", "README.md");
      r.write("README.md", text);
    }],
    "a file of a parked member that is not its handover": [`${planRel(B)}/plan.md`, (r) => r.write(`${planRel(B)}/plan.md`, "mine\n")]
  };
  for (const [name, [rel, change]] of Object.entries(FOREIGN)) {
    test(`AC-6, INV-03: ${name} next to the unfinished merge → a halt that names it, and nothing is undone`, async (t) => {
      const r = await insideMerge(t, 1);
      change(r);
      await halted(r, () => r.settle(), rel);
      fs.rmSync(r.at(`.swarm/auto/${SPEC}/halt.json`));
      withoutMergeHead(r);
      change(r); // the index was read again
      await halted(r, () => r.settle(), rel);
      fs.rmSync(r.at(`.swarm/auto/${SPEC}/halt.json`));
      await halted(r, () => r.merge(), rel);
    });
  }

  test("AC-6, INV-03: an edit of a file that only the target branch changed since the group opened → a halt", async (t) => {
    const r = await setup(t, "group");
    r.write("README.md", "# Newer\n");
    r.commitIn(r.root, "docs: newer");
    cutOff(r, (env) => r.merge(env), { inside: { merge: 1 } });
    r.write("README.md", "mine\n");
    await halted(r, () => r.settle(), "README.md");
  });

  test("AC-6, INV-03: an edit of a file that a closed member of another group changes → a halt", async (t) => {
    const r = await insideMerge(t, 1);
    r.addWt(H);
    await r.closeIn(H, { files: { "README.md": "# From h\n" } });
    r.write("README.md", "mine\n");
    await halted(r, () => r.settle(), "README.md");
  });

  test("AC-6, INV-03: the unfinished merge is on another branch than --into → refused, nothing is undone", async (t) => {
    const r = await insideMerge(t, 1);
    git(r.root, "branch", "feat/other");
    git(r.root, "symbolic-ref", "HEAD", "refs/heads/feat/other");
    const into = ["spec", "worktree", "verify-merge", SPEC_REL, "--group", "g", "--into", "feat/test", "--apply"];
    await refused(r, () => r.cli(...into), "E_BAD_BASE");
  });

  test("AC-6, INV-03: a merge that verify-merge did not note is not undone", async (t) => {
    const r = await setup(t, "group");
    git(r.root, "merge", "-q", "--no-ff", "--no-commit", branchOf(A));
    await refused(r, () => r.settle(), "E_SPEC_HALTED");
    fs.rmSync(r.at(`.swarm/auto/${SPEC}/halt.json`)); // or verify-merge refuses because of it
    await refused(r, () => r.merge(), "E_BAD_BASE");
  });

  test("AC-6, INV-03: while a merge is noted, settle in the worktree of a member works as always", async (t) => {
    const r = await setup(t, "wts");
    ok(r.cliIn(r.wt(B), ["park", planRel(B), "--reason", "needs an account"]));
    r.write("src/d/half.js", "half\n", r.wt(D));
    await r.update((b) => void (b.merging = { group: "g", at: "2026-12-25T00:00:00.000Z" }));
    const json = ok(r.settle(r.wt(B)));
    assert.deepEqual([json.planId, json.kind, json.merging], [B, "parked", null]);
    await refused(r, () => r.settle(r.wt(D)), "E_SPEC_HALTED");
  });

  /** A merge of A by verify-merge that the ledger lacks, then `change`. */
  const withForeign = async (t, change) => {
    const r = await setup(t, "group");
    await r.update((b) => void (b.merging = { group: "g", at: "2026-12-25T00:00:00.000Z" }));
    git(r.root, "update-ref", `refs/swarm/unverified/${encodeURIComponent("feat/test")}`, "HEAD");
    git(r.root, "merge", "-q", "--no-ff", "-m", mergeMessage(A), branchOf(A));
    const known = sha(r.root);
    const foreign = change(r);
    ok(r.settle());
    ok(r.merge());
    const { ledger } = r.baseline();
    assert.deepEqual(ledger.filter((e) => e.commit === known), [{ commit: known, kind: "merge", planId: A }]);
    assert.deepEqual(r.changes(), foreign.map((c) => `commit ${c}`).sort(), "the foreign commits, and only they, stay unknown");
  };

  test("AC-6: a merge of another branch with the message of a member does not enter the ledger", (t) =>
    withForeign(t, (r) => {
      const side = git(r.root, "commit-tree", `${r.base}^{tree}`, "-p", r.base, "-m", "side").trim();
      git(r.root, "merge", "-q", "--no-ff", "-m", mergeMessage(D), side);
      return [side, sha(r.root)];
    }));

  const FOREIGN_COMMITS = {
    "the message of the group that changes code": { "src/app.js": "export const version = 9;\n" },
    "the message of the group that changes the lessons and code": { [LESSONS]: `${OLD_LESSONS}- X.\n`, "src/app.js": "export const version = 9;\n" },
    "the message of the group that changes the handover of a plan that is not parked": { [handoverOf(E)]: "Outcome: closed\n" },
    "another message that changes only the lessons": { [LESSONS]: `${OLD_LESSONS}- X.\n` }
  };
  for (const [name, files] of Object.entries(FOREIGN_COMMITS)) {
    test(`AC-6: a commit with ${name} does not enter the ledger`, async (t) => {
      const r = await setup(t, "group");
      await r.update((b) => void (b.merging = { group: "g", at: "2026-12-25T00:00:00.000Z" }));
      for (const [rel, text] of Object.entries(files)) r.write(rel, text);
      const foreign = r.commitIn(r.root, name.startsWith("another") ? "docs: a lesson" : GROUP_MESSAGE);
      ok(r.settle());
      ok(r.merge());
      assert.ok(r.changes().includes(`commit ${foreign}`));
      assert.equal(r.changes().filter((c) => c.startsWith("commit ")).length, 1);
    });
  }
});

describe("AC-7: an explicit manual merge policy", () => {
  test("AC-7 (TC-08): without a terminal → E_HUMAN_REQUIRED and no change; a human who types the name merges", async (t) => {
    const r = await setup(t, "group");
    r.write(`${SPEC_REL}/spec.json`, asText({ ...JSON.parse(r.read(`${SPEC_REL}/spec.json`)), groups: { g: { merge: "manual" } } }));
    r.commitIn(r.root, "manual");
    await refused(r, () => r.merge(), "E_HUMAN_REQUIRED");
    const typed = (text) => verifyMerge([SPEC_REL, "--group", "g", "--apply"], { cwd: r.root, io: makeMockIo([text]) });
    await refused(r, () => typed("g"), "E_HUMAN_REQUIRED");
    assert.deepEqual(ok(await typed(`${SPEC}/g`)).merged, [branchOf(A), branchOf(D)]);
  });
});

describe("AC-7, INV-03: a file changes while the question is open", () => {
  test("AC-7, INV-03: → refused before a merge is noted, and the edit is still there", async (t) => {
    const r = await setup(t, "group");
    r.write(`${SPEC_REL}/spec.json`, asText({ ...JSON.parse(r.read(`${SPEC_REL}/spec.json`)), groups: { g: { merge: "manual" } } }));
    r.commitIn(r.root, "manual");
    const head = sha(r.root);
    const readLine = async () => {
      r.write("README.md", "mine\n");
      return `${SPEC}/g`;
    };
    const { result } = await verifyMerge([SPEC_REL, "--group", "g", "--apply"], { cwd: r.root, io: { ...makeMockIo(), readLine } });
    assert.equal(result.code, "E_BAD_BASE", JSON.stringify(result));
    assert.deepEqual([r.baseline().merging, sha(r.root), r.read("README.md")], [null, head, "mine\n"]);
  });
});

describe("AC-8: spec approve --retry for a member of a group", () => {
  const retried = async (r) => {
    const others = [r.member(A), r.member(D)];
    assert.equal(ok(await r.retry(B)).retried, B);
    assert.deepEqual([fs.existsSync(r.wt(B)), r.hasBranch(B), git(r.root, "worktree", "list").includes(B)], [false, false, false]);
    assert.deepEqual([r.member(A), r.member(D)], others);
    assert.deepEqual([Object.keys(r.baseline().parked), r.status()[B], r.changes()], [[P], "READY", []]);
    const json = ok(r.open());
    assert.deepEqual([json.worktrees.map((w) => w.planId), json.skipped], [[B], [{ planId: C, status: "BLOCKED" }]]);
    goodWorktree(r, B);
    assert.equal(fs.existsSync(path.join(r.wt(B), handoverOf(B))), false);
  };

  test("AC-8 (TC-09): before the merge → B is READY and gets a new worktree", async (t) => {
    const r = await setup(t, "group");
    await retried(r);
    assert.equal(sha(r.root), r.base);
  });

  test("AC-8 (TC-09): after the merge → the handover goes too, and the group can be merged again", async (t) => {
    const r = await setup(t, "group");
    ok(r.merge());
    await retried(r);
    assert.equal(fs.existsSync(r.at(handoverOf(B))), false);
    await r.closeIn(B, { files: { "src/b/new.js": "b\n" } });
    ok(r.merge());
    assert.deepEqual([r.status()[B], r.changes(), r.read("src/b/new.js"), r.read(LESSONS)], ["CLOSED", [], "b\n", NEW_LESSONS]);
  });

  test("AC-8: only the branch is left, with nothing but the handover → removed", async (t) => {
    const r = await setup(t, "group");
    git(r.root, "worktree", "remove", r.wt(B));
    await retried(r);
  });

  const HOLDS_MORE = {
    "another commit": (r) => (r.write("src/b/work.js", "work\n", r.wt(B)), r.commitIn(r.wt(B), "work").slice(0, 7)),
    "another commit, without a worktree": (r) => {
      r.write("src/b/work.js", "work\n", r.wt(B));
      const commit = r.commitIn(r.wt(B), "work");
      git(r.root, "worktree", "remove", r.wt(B));
      return commit.slice(0, 7);
    },
    "another commit that changes only the handover": (r) => {
      fs.appendFileSync(path.join(r.wt(B), handoverOf(B)), "\nNotes of the human.\n");
      return r.commitIn(r.wt(B), "notes").slice(0, 7);
    },
    "more than the handover in its commit": (r) => {
      r.write("src/b/work.js", "work\n", r.wt(B));
      git(r.wt(B), "add", "-A");
      git(r.wt(B), "commit", "-q", "--amend", "--no-edit");
      return "src/b/work.js";
    },
    "a handover that is not a parked one": (r) => {
      r.write(handoverOf(B), "# Handover\n\nThe only copy.\n", r.wt(B));
      git(r.wt(B), "commit", "-q", "-a", "--amend", "--no-edit");
      return sha(r.wt(B)).slice(0, 7);
    },
    "a new file": (r) => (r.write("notes.txt", "notes\n", r.wt(B)), "notes.txt"),
    "a changed file": (r) => (r.write("README.md", "mine\n", r.wt(B)), "README.md"),
    "a run": (r) => (r.write(".swarm/current/run.json", "{}", r.wt(B)), "run")
  };
  for (const [name, change] of Object.entries(HOLDS_MORE)) {
    test(`AC-8 (TC-09), INV-03: B holds ${name} → refused with its name, nothing is approved or removed`, async (t) => {
      const r = await setup(t, "group");
      const what = change(r);
      ok(r.cli("halt", SPEC_REL, "--reason", "look at B"));
      const halt = r.halt();
      const before = r.snap();
      const { exitCode, result } = await r.retry(B);
      assert.notEqual(exitCode, 0);
      assert.ok(!["E_HUMAN_REQUIRED", "E_INTERNAL"].includes(result.code), result.code);
      assert.ok(`${result.message} ${result.details.hint}`.includes(what), `names ${what}: ${JSON.stringify(result)}`);
      assert.deepEqual(r.snap(), before);
      assert.deepEqual(r.halt(), halt, "the refusal comes before the approval");
    });
  }

  const MEANWHILE = {
    "a new file": (r) => r.write("notes.txt", "notes\n", r.wt(B)),
    "a new commit": (r) => (r.write("src/b/work.js", "work\n", r.wt(B)), r.commitIn(r.wt(B), "work"))
  };
  for (const [name, change] of Object.entries(MEANWHILE)) {
    test(`AC-8, INV-03: ${name} while the question is open is not lost`, async (t) => {
      const r = await setup(t, "group");
      let before;
      const { result } = await r.retry(B, () => {
        change(r);
        before = r.member(B);
        return SPEC;
      });
      assert.equal(result.ok, false);
      assert.deepEqual(r.member(B), before);
      assert.ok(Object.hasOwn(r.baseline().parked, B), "B is still parked");
    });
  }

  test("AC-8: while the merge of the group is not finished → refused, and the text says how to go on", async (t) => {
    const r = await setup(t, "group");
    await r.update((b) => void (b.merging = { group: "g", at: "2026-12-25T00:00:00.000Z" }));
    const { message, details } = await refused(r, () => r.retry(B), "E_BAD_BASE");
    assert.ok(`${message} ${details.hint}`.includes("--group g"), message);
  });

  test("AC-8: from a linked worktree → refused, and the text names the primary checkout", async (t) => {
    const r = await setup(t, "group");
    const io = makeMockIo([SPEC]);
    const { message } = await refused(r, () => approve([SPEC_REL, "--retry", B], { ...makeCmdCtx(r.wt(A)), io }), "E_USAGE");
    assert.ok(message.includes(r.root), message);
  });

  test("AC-8: without a human, nothing is removed", async (t) => {
    const r = await setup(t, "group");
    await refused(r, () => r.retry(B, () => "no"), "E_HUMAN_REQUIRED");
  });
});

describe('TC-10, INV-01: with "auto" nothing is different', () => {
  /** Measured with the code before this plan, without `git config`. */
  const OPEN_CALLS = 12;
  const MERGE_CALLS = 31;
  const spawnCounter = () => {
    // Not `git config`: Git for Windows sets core.autocrlf for the system, and then git.mjs asks once more.
    const spawn = (...a) => {
      if (!a[1].includes("config")) spawn.calls++;
      return spawnSync(...a);
    };
    spawn.calls = 0;
    return spawn;
  };

  test("INV-01 (TC-10): open and verify-merge give the fields of 0.7.2, start as many git processes, and write no baseline or lessons", async (t) => {
    const r = await setup(t, "fresh", { autonomy: "auto" });
    const spawn = spawnCounter();
    const opened = ok(await openCommand([SPEC_REL, "--group", "h"], { cwd: r.root, spawn }));
    assert.deepEqual(Object.keys(opened), ["ok", "specId", "group", "base", "worktrees"]);
    assert.equal(spawn.calls, OPEN_CALLS);
    await refused(r, () => r.open("h"), "E_RUN_EXISTS");
    for (const id of [H, I]) await r.closeIn(id, { files: { [`src/${id.slice(3)}/new.js`]: "new\n" }, lessons: "- A lesson." });
    spawn.calls = 0;
    const merged = ok(await verifyMerge([SPEC_REL, "--group", "h", "--apply"], { cwd: r.root, spawn }));
    assert.deepEqual(Object.keys(merged), ["ok", "specId", "group", "into", "mergePolicy", "applied", "clean", "merged", "verifyPassed", "filesByPlan"]);
    assert.equal(spawn.calls, MERGE_CALLS);
    assert.deepEqual(newCommits(r).map(([, s]) => s), [H, I].map((id) => mergeMessage(id).replace("group g", "group h")));
    assert.equal(r.read(LESSONS), OLD_LESSONS);
    assert.equal(fs.existsSync(r.at(".swarm/auto")), false);
    assert.equal(codeOf(r.open("h")), "E_USAGE", "all plans are closed");
  });

  test("INV-01 (TC-10): a stuck member still refuses the whole group", async (t) => {
    const r = await setup(t, "group", { autonomy: "auto" });
    const { details } = await refused(r, () => r.merge(), "E_TASKS_OPEN");
    assert.deepEqual(details.notReady.map((n) => [n.planId, n.reason]), [[B, "not-closed-on-branch"], [C, "branch-missing"]]);
    await refused(r, () => r.open(), "E_DEPS_OPEN");
  });
});

describe("AC-1 to AC-8: one group from its start to its end with the CLI only", () => {
  test("AC-4, AC-5, AC-8: A is closed by a run, B is parked by a run; both are settled, merged, and B is tried again", async (t) => {
    const r = await setup(t, "idle");
    assert.deepEqual(ok(r.open()).worktrees.map((w) => w.planId), [A, B, D]);
    const start = (id) => ok(r.cliIn(r.wt(id), ["start", planRel(id), "--as", "claude"])).token;
    const tokenA = start(A);
    const tokenB = start(B);
    seedClosable(r.wt(A), tokenA);
    ok(r.cliIn(r.wt(A), ["close", "--token", tokenA]));
    assert.equal(ok(r.settle(r.wt(A))).kind, "closed");
    r.write("src/b/half.js", "half\n", r.wt(B));
    const parked = ok(r.cliIn(r.wt(B), ["park", "--reason", "needs an account", "--needs-human", "--token", tokenB]));
    assert.equal(ok(r.settle(r.wt(B))).kind, "parked");
    await r.closeIn(D);

    ok(r.merge());
    assert.equal(r.read(LESSONS), `${OLD_LESSONS}- fixture \u2014 01-a\n`);
    assert.deepEqual([r.status()[A], r.status()[B], r.changes()], ["CLOSED", "PARKED", []]);
    ok(await r.retry(B));
    assert.equal(git(r.root, "show", `${parked.branch}:src/b/half.js`), "half\n", "the work of the parked run stays");
    assert.deepEqual(ok(r.open()).worktrees.map((w) => w.planId), [B]);
    start(B);
    assert.equal(r.halt(), null);
  });
});
