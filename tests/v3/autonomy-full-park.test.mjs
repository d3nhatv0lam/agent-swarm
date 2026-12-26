/**
 * Parking a stuck plan (docs/specs/2026-12-25-autonomy-full, plan 04). Every oracle comes from contracts.md, C-02, C-03 and C-07.
 * The worst failure is lost work, so refusals and cut-offs compare every file, the index and the branches with those before.
 */
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { baselineChanges, ensureBaseline, readBaseline, updateBaseline } from "../../scripts/lib/baseline.mjs";
import * as abortCmd from "../../scripts/lib/cmd/abort.mjs";
import * as checkCmd from "../../scripts/lib/cmd/check.mjs";
import * as ownerCmd from "../../scripts/lib/cmd/owner.mjs";
import * as specControl from "../../scripts/lib/cmd/spec-control.mjs";
import * as statusCmd from "../../scripts/lib/cmd/status.mjs";
import { git } from "../../scripts/lib/git.mjs";
import * as plancheck from "../../scripts/lib/plancheck.mjs";
import { readRun, resolveRun, writeRun } from "../../scripts/lib/run.mjs";
import { REPO_ROOT, gitRun, listFilesRecursive, makeCmdCtx, makeMockIo, makePlanObject, makeSpecObject, makeTempDir, makeTestFirstRepo, runSwarmCli, toPosix } from "./helpers.mjs";

const SPEC = "2026-12-20-demo";
const SPEC_REL = `docs/specs/${SPEC}`;
const PLAN = "01-a";
const PLAN_REL = `${SPEC_REL}/plans/${PLAN}`;
const HANDOVER = `${PLAN_REL}/handover.md`;
const DRAFT = "# Draft\n\n## Pitfalls & Lessons\n- half written\n";
const REASON = "the library has no such call";
const T = "2026-12-20T12:00:00.000Z";
const FP = `sha256:${"0".repeat(64)}`;
const REVIEWER = "claude:rev-a";
const PARK_URL = new URL("../../scripts/lib/cmd/park.mjs", import.meta.url).href;
const POSIX = process.platform !== "win32";
const NEEDS_HUMAN = ["--reason", REASON, "--needs-human"];

const asText = (o) => `${JSON.stringify(o, null, 2)}\n`;
const lf = (text) => text.replaceAll("\r\n", "\n");
const sha = (text) => `sha256:${crypto.createHash("sha256").update(text, "utf8").digest("hex")}`;
const entry = (model) => ({ model, effort: "high" });
const without = (o, ...keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

const NPM = ["package.json", "package-lock.json"];
const planA = ({ packages = false } = {}) =>
  makePlanObject({
    id: PLAN,
    contracts: ["shared.md"],
    models: { light: [entry("claude:light-a")], normal: [entry("claude:normal-a")], heavy: [entry("claude:heavy-a")], reviewer: [entry(REVIEWER)] },
    tasks: [
      { id: "t-test", role: "test-agent", globs: ["tests/**"], weight: "light", deps: [], acs: ["AC-1"] },
      { id: "t-1", role: "code-agent", globs: ["src/**", ...(packages ? NPM : [])], weight: "normal", deps: ["t-test"], acs: ["AC-1"], ...(packages ? { packages: ["left-pad"] } : {}) }
    ]
  });
const otherPlan = (id, over = {}) => ({
  [`plans/${id}/plan.json`]: asText(makePlanObject({ id, tasks: [{ id: "t-1", role: "code-agent", globs: [`${id}/**`], weight: "normal", deps: [], acs: ["AC-1"] }], ...over })),
  [`plans/${id}/plan.md`]: `# ${id}\n`
});

const shared = { after };
const hasLinks = (() => {
  const dir = makeTempDir(shared);
  try {
    fs.symlinkSync("x", path.join(dir, "link"));
    return true;
  } catch {
    return false; // Windows without the right to make links
  }
})();

/** The files of the repo that `change` works on. `src/i.js` is what the pattern `src/[id].js` would match. */
const TRACKED = {
  "src/gone.js": "gone\n",
  "src/old.js": "renamed\nwith\nlines\n",
  "src/both.js": "one\n",
  "src/tool.sh": "#!/bin/sh\n",
  "src/data.bin": Buffer.from([0, 13, 10, 255, 0, 1]),
  "src/with space.txt": "one\n",
  "src/\u00fc.txt": "one\n",
  "src/[id].js": "one\n",
  "src/i.js": "one\n",
  "src/swap": "a file that becomes a folder\n",
  "src/dir/x.js": "a folder that becomes a file\n",
  "package.json": "{}\n",
  "package-lock.json": "{}\n",
  ".gitignore": ".swarm/\n*.log\n"
};

/** 01-a runs; 02-b needs it, 04-d needs 02-b, 03-c is free and names the same contract. */
function build(t, { config = {}, packages = false, trackSwarm = false, start = true, badPlan = false } = {}) {
  const { repoRoot: root } = makeTestFirstRepo(t, {
    specId: SPEC,
    planId: PLAN,
    plan: badPlan ? makePlanObject({ id: PLAN, tasks: [{ id: "t-1", role: "code-agent", globs: ["src/**"], weight: "normal", deps: ["nobody"], acs: ["AC-1"] }] }) : planA({ packages }),
    config: { autonomy: "full", ...config },
    withSpecJson: makeSpecObject({ id: SPEC, plans: [{ id: PLAN }, { id: "02-b", deps: [PLAN] }, { id: "03-c" }, { id: "04-d", deps: ["02-b"] }] }),
    contracts: { "shared.md": "# Shared\n\nlimit 10\n", ...otherPlan("02-b"), ...otherPlan("03-c", { contracts: ["shared.md"] }), ...otherPlan("04-d") }
  });
  for (const [key, value] of [["user.name", "Swarm Test"], ["user.email", "test@example.com"], ["core.autocrlf", "false"], ["core.symlinks", String(hasLinks)]]) gitRun(root, ["config", key, value]);
  for (const [rel, content] of Object.entries(TRACKED)) put(root, rel, content);
  if (hasLinks) fs.symlinkSync("app.js", path.join(root, "src/link"));
  if (trackSwarm) {
    put(root, ".gitignore", "*.log\n"); // a repo that does not ignore .swarm at all
    put(root, ".swarm/notes.md", "tracked\n");
  }
  gitRun(root, ["add", "-A"]);
  gitRun(root, ["commit", "-q", "-m", "files"]);
  return { root, token: start ? startPlan(root).token : null };
}

function startPlan(root, planId = PLAN) {
  const res = runSwarmCli(["start", `${SPEC_REL}/plans/${planId}`, "--as", "claude", "--json"], { cwd: root });
  assert.equal(res.status, 0, res.stdout || res.stderr);
  return res.json;
}

function put(root, rel, content) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

/** One prepared repo of each kind; every test works on a copy. */
const TEMPLATES = {
  full: build(shared),
  auto: build(shared, { config: { autonomy: "auto" } }),
  tracked: build(shared, { trackSwarm: true }),
  bad: build(shared, { start: false, badPlan: true }),
  idle: build(shared, { start: false })
};
function setup(t, kind = "full") {
  const root = path.join(makeTempDir(t), "repo");
  fs.cpSync(TEMPLATES[kind].root, root, { recursive: true, verbatimSymlinks: true });
  return handle(root, TEMPLATES[kind].token);
}

/** Type, mode, and bytes of every file in the checkout, without `.git` and `.swarm` of its root. */
function filesOf(root) {
  const out = {};
  for (const top of fs.readdirSync(root).filter((n) => n !== ".git" && n !== ".swarm")) {
    const full = path.join(root, top);
    for (const f of fs.lstatSync(full).isDirectory() ? listFilesRecursive(full) : [full]) {
      const st = fs.lstatSync(f);
      const text = st.isSymbolicLink() ? `-> ${fs.readlinkSync(f)}` : `${POSIX && st.mode & 0o100 ? "x " : ""}${fs.readFileSync(f, "latin1")}`;
      out[toPosix(path.relative(root, f))] = text;
    }
  }
  return out;
}

const copyOf = (t, r) => {
  const root = path.join(makeTempDir(t), "repo");
  fs.cpSync(r.root, root, { recursive: true, verbatimSymlinks: true });
  return handle(root, r.token);
};

function handle(root, token) {
  const paths = resolveRun(root);
  const out = (...args) => gitRun(root, args).stdout;
  const inAuto = (name) => path.join(root, ".swarm", "auto", SPEC, name);
  const r = {
    root,
    paths,
    token,
    out,
    run: () => readRun(paths).run,
    hasRun: () => fs.existsSync(paths.currentDir),
    branch: token ? `swarm-parked/${SPEC}/${readRun(paths).run.runId}` : null,
    archive: token ? path.join(paths.archiveDir, SPEC, readRun(paths).run.runId) : null,
    /** Seeds a state through the validating writer. */
    edit(change) {
      const next = structuredClone(r.run());
      change(next);
      writeRun(paths, next, r.run().rev);
    },
    seedTask: (id, over) => r.edit((run) => Object.assign(run.tasks.find((x) => x.id === id), over)),
    read: (rel) => fs.readFileSync(path.join(root, rel), "utf8"),
    put: (rel, content) => put(root, rel, content),
    files: () => filesOf(root),
    index: () => out("ls-files", "-s", "-z"),
    refs: () => out("for-each-ref", "--format=%(refname) %(objectname)"),
    /** The commit of the parked branch, or null. */
    saved: () => out("for-each-ref", "--format=%(objectname)", `refs/heads/${r.branch}`).trim() || null,
    status: () => out("status", "--porcelain", "-z", "-uall").split("\0").filter(Boolean),
    head: () => `${out("rev-parse", "HEAD").trim()} ${out("symbolic-ref", "HEAD").trim()}`,
    /** What git and the working tree hold: nothing of it may change in a refusal. */
    work: () => ({ files: r.files(), index: r.index(), refs: r.refs(), head: r.head() }),
    swarm: () => Object.fromEntries(listFilesRecursive(path.join(root, ".swarm")).filter((f) => !f.endsWith(".lock")).sort().map((f) => [toPosix(path.relative(root, f)), fs.readFileSync(f, "utf8")])),
    baseline: () => JSON.parse(fs.readFileSync(inAuto("baseline.json"), "utf8")),
    halt: () => (fs.existsSync(inAuto("halt.json")) ? JSON.parse(fs.readFileSync(inAuto("halt.json"), "utf8")) : null),
    cli: (...args) => runSwarmCli([...args, "--token", r.token, "--json"], { cwd: root }),
    call: async (args, extra = {}) => (await import(PARK_URL)).run(args, { ...makeCmdCtx(root), ...extra }),
    park: (args = NEEDS_HUMAN, extra) => r.call([...args, "--token", r.token], extra),
    /** Runs park in its own process, which `stop` ends without any cleanup. */
    spawnDriver(args, stop, env = {}) {
      const tmp = path.join(root, ".git", "tmp"); // a killed park leaves its temporary folder; here it goes with the test
      fs.mkdirSync(tmp, { recursive: true });
      return spawnSync(process.execPath, [DRIVER, JSON.stringify({ url: PARK_URL, root, bundleRoot: REPO_ROOT, stop, args: args[0]?.startsWith(SPEC_REL) ? args : [...args, "--token", r.token] })], { cwd: root, encoding: "utf8", env: { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp, ...env } });
    },
    driver(args, stop, env) {
      const res = r.spawnDriver(args, stop, env);
      assert.equal(res.status, stop ? 99 : 0, `${JSON.stringify(stop)}: ${res.stdout}${res.stderr}`);
      return stop ? null : JSON.parse(res.stdout);
    },
    async resume() {
      const { exitCode, result } = await ownerCmd.resume(["--as", "claude"], makeCmdCtx(root));
      assert.equal(exitCode, 0, JSON.stringify(result));
      r.token = result.token;
      return result;
    },
    commit() {
      gitRun(root, ["add", "-A"]);
      gitRun(root, ["commit", "-q", "-m", "chore: by hand, as settle does it"]);
    },
    start: (planId) => runSwarmCli(["start", `${SPEC_REL}/plans/${planId}`, "--as", "claude", "--json"], { cwd: root })
  };
  return r;
}

/** Half-written work of every kind, with a draft of the handover. */
function change(r) {
  const p = (rel) => path.join(r.root, rel);
  r.put("src/both.js", "two\n");
  r.put("src/staged.js", "staged\n");
  gitRun(r.root, ["add", "src/both.js", "src/staged.js"]);
  r.put("src/both.js", "three, not staged\n");
  fs.mkdirSync(p("src/new dir"));
  gitRun(r.root, ["mv", "src/old.js", "src/new dir/new.js"]);
  r.put("src/app.js", "export const version = 2; // half\n");
  fs.rmSync(p("src/gone.js"));
  r.put("src/data.bin", Buffer.from([0, 10, 13, 10, 254, 0]));
  for (const f of ["src/with space.txt", "src/\u00fc.txt", "src/[id].js"]) r.put(f, "two\n");
  fs.rmSync(p("src/swap"));
  r.put("src/swap/a.js", "in the folder\n");
  fs.rmSync(p("src/dir"), { recursive: true });
  r.put("src/dir", "now a file\n");
  r.put("src/new.bin", Buffer.from([0, 255, 13, 10]));
  r.put("src/new \u00fc file.txt", "new\n");
  r.put("src/empty.txt", "");
  r.put("src/run.sh", "#!/bin/sh\n");
  if (POSIX) for (const f of ["src/tool.sh", "src/run.sh"]) fs.chmodSync(p(f), 0o755);
  if (hasLinks) {
    fs.rmSync(p("src/link"));
    fs.symlinkSync("both.js", p("src/link"));
    fs.symlinkSync("nowhere", p("src/dead link"));
  }
  r.put("gen/x.js", "new\n");
  r.put(HANDOVER, DRAFT);
  for (const f of IGNORED) r.put(f, "ignored\n");
}
const IGNORED = ["debug.log", "gen/debug.log"];
const ignoredFiles = Object.fromEntries(IGNORED.map((f) => [f, "ignored\n"]));

function ok({ exitCode, result }) {
  assert.equal(exitCode, 0, JSON.stringify(result));
  assert.equal(result.ok, true);
  return result;
}
/** Expects a refusal that leaves every file, the index, the branches and the state of the run as they were. */
async function refused(r, act, code, status = 2) {
  const before = { ...r.work(), swarm: r.swarm() };
  const { exitCode, result } = await act();
  assert.equal(result?.code, code, JSON.stringify(result));
  assert.equal(exitCode, status);
  assert.deepEqual({ ...r.work(), swarm: r.swarm() }, before, "nothing may change");
  return result.details;
}
/** Expects a halt that names `rel` and loses nothing. */
async function halted(r, act, rel, before = r.work()) {
  const { exitCode, result } = await act();
  assert.equal(result.code, "E_SPEC_HALTED", JSON.stringify(result));
  assert.equal(exitCode, 2);
  assert.ok(r.halt()?.reason.includes(rel), `the halt names ${rel}: ${r.halt()?.reason}`);
  assert.deepEqual(r.work(), before, "every file stays");
}

const ctxOf = (r) => ({ paths: r.paths, bundleRoot: REPO_ROOT, fs, gitOpts: {}, now: () => new Date(T) });
const specDirOf = (r) => path.join(r.root, SPEC_REL);
const fileChanges = (r) => baselineChanges(ctxOf(r), readBaseline(ctxOf(r), specDirOf(r))).filter((c) => !c.startsWith("commit "));
const command = async (fn, r, args = [SPEC_REL], io) => fn(args, makeCmdCtx(r.root, io ? { io } : {}));
const specStatus = async (r) => Object.fromEntries(ok(await command(checkCmd.specStatus, r)).plans.map((p) => [p.id, p.status]));
const approve = (r, args, answers = [SPEC], tty = {}) => command(specControl.approve, r, [SPEC_REL, ...args], makeMockIo(answers, tty));

const PARKED_STATUS = { [PLAN]: "PARKED", "02-b": "BLOCKED", "03-c": "READY", "04-d": "BLOCKED" };

const MOVED = "Files that git ignores at HEAD, now only in this branch:";

/** The files that the commit holds, read by a clone. */
function savedFiles(t, r) {
  const dir = path.join(makeTempDir(t), "clone");
  gitRun(r.root, ["clone", "-q", "-c", "core.autocrlf=false", "-c", `core.symlinks=${hasLinks}`, "-b", r.branch, r.root, dir]);
  return filesOf(dir);
}

/** The subcommand of a git call. */
const subOf = (args) => args.find((a, i) => !a.startsWith("-") && args[i - 1] !== "-c");
/** `ctx.spawn` that runs `act` after the nth call of a git command. */
function afterGit(name, act, nth = 1) {
  const spawn = (file, args, opts) => {
    const res = spawnSync(file, args, opts);
    if (subOf(args) === name && ++spawn.seen === nth) act();
    return res;
  };
  spawn.seen = 0;
  return spawn;
}

describe("AC-1, AC-2: the work is saved, then the tree is clean", () => {
  test("AC-1, AC-2 (TC-01): every kind of change is in the commit, and the tree is as in HEAD", async (t) => {
    const r = setup(t);
    const head = r.files();
    const index = r.index();
    const at = r.head();
    change(r);
    const work = r.files();
    const res = ok(await r.park());

    assert.deepEqual({ parked: res.parked, branch: res.branch, handover: res.handover, archived: res.archived, warnings: res.warnings }, {
      parked: PLAN, branch: r.branch, handover: HANDOVER, archived: toPosix(path.relative(r.root, r.archive)), warnings: []
    });
    assert.equal(r.head(), at);
    assert.equal(r.out("rev-list", "--parents", `HEAD..${r.branch}`).trim(), `${r.saved()} ${at.split(" ")[0]}`, "one commit on top of HEAD");
    assert.deepEqual(savedFiles(t, r), without(work, ...IGNORED));
    assert.deepEqual(without(r.files(), HANDOVER), { ...head, ...ignoredFiles });
    assert.equal(r.index(), index);
    assert.deepEqual(r.status(), [`?? ${HANDOVER}`]);
    assert.ok(!r.read(HANDOVER).includes(MOVED), "ignored files that stay are not named");
  });

  test("AC-1: a run without any change is parked too", async (t) => {
    const r = setup(t);
    const head = r.files();
    assert.equal(ok(await r.park()).branch, r.branch);
    assert.deepEqual(savedFiles(t, r), head);
    assert.deepEqual(without(r.files(), HANDOVER), head);
  });

  test("AC-1 (TC-04): tracked files of .swarm stay as they are and are not in the commit", async (t) => {
    const r = setup(t, "tracked");
    const config = asText({ ...JSON.parse(r.read(".swarm/config.json")), retries: { maxAttempts: 1 } });
    r.put(".swarm/config.json", config);
    fs.rmSync(path.join(r.root, ".swarm/notes.md"));
    r.put("src/app.js", "half\n");
    ok(await r.park());
    assert.equal(r.read(".swarm/config.json"), config);
    assert.equal(fs.existsSync(path.join(r.root, ".swarm/notes.md")), false);
    assert.deepEqual(r.out("diff", "--name-only", "HEAD", r.branch).trim().split("\n"), ["src/app.js"]);
  });

  const again = "changed again\n";
  const RACES = {
    "after the files were read, a file is edited": ["add", 1, (r) => r.put("src/app.js", again)],
    "after the commit, a new file comes": ["commit-tree", 1, (r) => r.put("src/late.js", again)],
    "after the branch, a file is deleted": ["update-ref", 1, (r) => fs.rmSync(path.join(r.root, "src/both.js"))],
    "after the branch, a deleted file comes back": ["update-ref", 1, (r) => r.put("src/gone.js", again)]
  };
  for (const [name, [sub, nth, act]] of Object.entries(RACES)) {
    test(`AC-2 (TC-02): ${name}: nothing is restored, and the next park works`, async (t) => {
      const r = setup(t);
      const head = r.files();
      change(r);
      const { index, refs } = r.work();
      let work;
      const spawn = afterGit(sub, () => {
        act(r);
        work = r.files();
      }, nth);
      const { exitCode, result } = await r.park(NEEDS_HUMAN, { spawn });
      assert.ok(work, `git ${sub} ran`);
      assert.deepEqual([result.code, exitCode], ["E_BAD_TASK_STATE", 2], JSON.stringify(result));
      assert.deepEqual({ files: r.files(), index: r.index(), refs: r.refs() }, { files: work, index, refs });
      assert.equal("parking" in r.run(), false);
      assert.equal(r.halt(), null);

      ok(await r.park());
      assert.deepEqual(savedFiles(t, r), without(work, ...IGNORED));
      assert.deepEqual(without(r.files(), HANDOVER), { ...head, ...ignoredFiles });
    });
  }

  test("AC-2: a file that is edited after the second look is not overwritten", async (t) => {
    const r = setup(t);
    r.put("src/app.js", "half\n");
    const { index } = r.work();
    const spawn = afterGit("write-tree", () => r.put("src/app.js", again), 2);
    const { result } = await r.park(NEEDS_HUMAN, { spawn });
    assert.equal(result.code, "E_SPEC_HALTED", JSON.stringify(result));
    assert.match(r.halt().reason, /src\/app\.js/);
    assert.equal(r.read("src/app.js"), again);
    assert.equal(r.index(), index);
    assert.equal(r.out("show", `${r.branch}:src/app.js`), "half\n");
  });

  const IN_THE_WAY = {
    "a tracked file became a folder that holds an ignored file": ["src/swap/notes.log", (r, rel) => {
      fs.rmSync(path.join(r.root, "src/swap"));
      r.put("src/swap/a.js", "in the folder\n");
      r.put(rel, "only here\n");
    }],
    "a tracked folder became an ignored file": ["src/dir", (r, rel) => {
      fs.rmSync(path.join(r.root, rel), { recursive: true });
      r.put(".gitignore", `${TRACKED[".gitignore"]}/src/dir\n`);
      r.put(rel, "only here\n");
    }]
  };
  for (const [name, [rel, make]] of Object.entries(IN_THE_WAY)) {
    test(`AC-2, INV-03: ${name}: a halt that names it, and the file is kept`, async (t) => {
      const r = setup(t);
      const head = r.files();
      r.put("src/app.js", "half\n");
      make(r, rel);
      gitRun(r.root, ["check-ignore", "-q", "--no-index", rel]);
      const { files, index } = r.work();
      const { exitCode, result } = await r.park();
      assert.equal(r.files()[rel], "only here\n", "it is in no commit");
      assert.deepEqual([result.code, exitCode], ["E_SPEC_HALTED", 2], JSON.stringify(result));
      assert.ok(r.halt().reason.includes(rel), r.halt().reason);
      assert.deepEqual({ files: r.files(), index: r.index() }, { files, index }, "nothing is restored");

      fs.renameSync(path.join(r.root, rel), path.join(r.root, "moved.log"));
      ok(await r.park([]));
      assert.deepEqual(without(r.files(), HANDOVER), { ...head, "moved.log": "only here\n" });
    });
  }

  const nested = (r) => {
    r.put("vendor/lib/a.js", "nested\n");
    gitRun(path.join(r.root, "vendor/lib"), ["init", "-q"]);
  };
  const UNSAVABLE = {
    "a nested repository without a commit": ["vendor/lib", nested],
    "a nested repository with a commit": ["vendor/lib", (r) => {
      nested(r);
      gitRun(path.join(r.root, "vendor/lib"), ["add", "-A"]);
      gitRun(path.join(r.root, "vendor/lib"), ["commit", "-q", "-m", "inner"]);
      r.put("vendor/lib/b.js", "not committed\n");
    }],
    "a file whose required filter is missing": ["src/big.dat", (r) => {
      r.put("src/big.dat", "large\n");
      r.put(".gitattributes", "*.dat filter=gone\n");
      gitRun(r.root, ["config", "filter.gone.clean", "d3n-no-such-program"]);
      gitRun(r.root, ["config", "filter.gone.required", "true"]);
    }],
    ...(POSIX && process.getuid() !== 0
      ? { "a file that nobody can read": ["src/secret.txt", (r) => r.put("src/secret.txt", "x"), (r, mode) => fs.chmodSync(path.join(r.root, "src/secret.txt"), mode)] }
      : {})
  };
  for (const [name, [rel, make, chmod = () => {}]] of Object.entries(UNSAVABLE)) {
    test(`AC-2 (TC-03): ${name}: a halt that names it, and every file stays`, async (t) => {
      const r = setup(t);
      change(r);
      make(r);
      const before = { ...r.work(), run: r.run() };
      chmod(r, 0o000);
      const { exitCode, result } = await r.park();
      chmod(r, 0o644);
      assert.deepEqual([result.code, exitCode], ["E_SPEC_HALTED", 2], JSON.stringify(result));
      assert.ok(r.halt().reason.includes(rel), r.halt().reason);
      assert.deepEqual({ ...r.work(), run: r.run() }, before);
    });
  }

  test("AC-1, AC-5: a branch of that name that park did not make is not overwritten", async (t) => {
    const r = setup(t);
    change(r);
    gitRun(r.root, ["branch", r.branch, "HEAD"]);
    const before = r.work();
    const { result } = await r.park();
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.deepEqual(r.work(), before);
  });

  test("AC-2: system-wide line endings: the files come back with them, also after a stop", async (t) => {
    const r = setup(t);
    const system = path.join(makeTempDir(t), "gitconfig");
    fs.writeFileSync(system, "[core]\n\tautocrlf = true\n");
    const env = { GIT_CONFIG_SYSTEM: system };
    gitRun(r.root, ["config", "--unset", "core.autocrlf"]);
    gitRun(r.root, ["rm", "-q", "-r", "--cached", "."], env);
    gitRun(r.root, ["reset", "-q", "--hard"], env);
    assert.match(r.read("src/both.js"), /\r\n$/);
    const head = r.files();
    r.put("src/both.js", "one\r\ntwo\r\n");
    r.put("src/new.js", "new\r\n");
    r.driver(NEEDS_HUMAN, STOPS["the branch"][0], env);
    ok(r.driver([], null, env));
    assert.equal(r.out("show", `${r.branch}:src/both.js`), "one\ntwo\n");
    assert.deepEqual(r.out("diff", "--name-only", "HEAD", r.branch).trim().split("\n"), ["src/both.js", "src/new.js"]);
    assert.deepEqual(without(r.files(), HANDOVER), head);
  });

  test("AC-1, AC-2, NFR: a thousand new files, and no command line is too long for Windows", async (t) => {
    const r = setup(t);
    const head = r.files();
    for (let i = 0; i < 1000; i++) r.put(`src/many/a-file-with-a-long-name-${i}.js`, `${i}\n`);
    let longest = 0;
    const spawn = (file, args, opts) => {
      longest = Math.max(longest, args.join(" ").length);
      return spawnSync(file, args, opts);
    };
    ok(await r.park(NEEDS_HUMAN, { spawn }));
    assert.equal(r.out("ls-tree", "-r", "--name-only", r.branch, "src/many/").trim().split("\n").length, 1000);
    assert.deepEqual(without(r.files(), HANDOVER), head);
    assert.ok(longest > 0 && longest < 32_000, `${longest} characters; Windows allows 32767`);
  });

  /** A run that takes `.env` and `cache/` out of .gitignore, with `files` that HEAD ignores. */
  function unignored(t, files) {
    const idle = setup(t, "idle");
    idle.put(".gitignore", `${idle.read(".gitignore")}.env\ncache/\n`);
    idle.put("cache/kept.txt", "in HEAD\n");
    gitRun(idle.root, ["add", "-f", "cache/kept.txt"]);
    idle.commit();
    const r = handle(idle.root, startPlan(idle.root).token);
    const head = r.files();
    r.put(".gitignore", TRACKED[".gitignore"]);
    r.put("cache/kept.txt", "changed\n");
    r.put("src/new.js", "new\n");
    for (const f of files) r.put(f, `${f}\n`);
    return { r, head };
  }
  /** The part of the handover that lists the moved files, up to the next empty line that follows a name. */
  function movedPart(r) {
    const lines = r.read(HANDOVER).split("\n");
    const at = lines.indexOf(MOVED);
    assert.notEqual(at, -1, "the handover has the line");
    const rest = lines.slice(at + 1).join("\n").trimStart();
    return rest.split("\n\n")[0];
  }

  test("AC-1, AC-3: files that only HEAD ignores are named in a warning and in the handover", async (t) => {
    const files = [".env", "cache/a.txt", "cache/deep/\u00fc x.txt"];
    const { r, head } = unignored(t, files);
    const { warnings } = ok(await r.park());
    assert.deepEqual(without(r.files(), HANDOVER), head);
    for (const f of files) assert.equal(savedFiles(t, r)[f], Buffer.from(`${f}\n`).toString("latin1"));

    assert.equal(warnings.length, 1);
    assert.deepEqual(Object.keys(warnings[0]).sort(), ["kind", "message"]);
    assert.equal(warnings[0].kind, "ignored-files-moved");
    assert.ok(warnings[0].message.includes(r.branch), warnings[0].message);
    for (const text of [warnings[0].message, movedPart(r)]) {
      for (const f of files) assert.ok(text.includes(f), `${f}: ${text}`);
      for (const f of ["src/new.js", "kept.txt", ".gitignore"]) assert.ok(!text.includes(f), `${f} is not such a file: ${text}`);
    }
  });

  for (const [count, more] of [[10, 0], [11, 1], [13, 3]]) {
    test(`AC-3: ${count} moved files: at most ten names, then the number of the rest`, async (t) => {
      const files = Array.from({ length: count }, (_, i) => `cache/n${i + 10}.txt`);
      const { r } = unignored(t, files);
      const { warnings } = ok(await r.park());
      assert.deepEqual(warnings.map((w) => w.kind), ["ignored-files-moved"]);
      for (const text of [warnings[0].message.replaceAll(r.branch, ""), movedPart(r)]) {
        assert.equal(files.filter((f) => text.includes(f)).length, 10, text);
        const left = files.reduce((rest, f) => rest.replaceAll(f, ""), text);
        assert.deepEqual(left.match(/\d+/g) ?? [], more ? [String(more)] : [], text);
      }
    });
  }

  test("AC-3: a changed .gitignore without such a file gives no warning and no list", async (t) => {
    const { r } = unignored(t, []);
    assert.deepEqual(ok(await r.park()).warnings, []);
    assert.ok(!r.read(HANDOVER).includes(MOVED));
  });

  for (const name of ["run.parking", "the branch", "the first restored file or index entry", "the restore", "the handover"]) {
    test(`AC-3, AC-5: killed after ${name}, the handover names the same moved files`, async (t) => {
      const { r } = unignored(t, [".env", "cache/a.txt"]);
      const reference = copyOf(t, r);
      ok(await reference.park());
      movedPart(reference);
      r.driver(NEEDS_HUMAN, STOPS[name][0]);
      ok(await r.park([]));
      assert.equal(r.read(HANDOVER).replaceAll(r.saved(), "<commit>"), reference.read(HANDOVER).replaceAll(reference.saved(), "<commit>"));
    });
  }

  test("AC-1: a run in a linked worktree uses the baseline of the primary checkout", async (t) => {
    const main = setup(t, "idle");
    const wt = path.join(makeTempDir(t), "wt");
    gitRun(main.root, ["worktree", "add", "-q", wt, "-b", "feat/wt"]);
    const r = handle(wt, startPlan(wt).token);
    const before = main.files();
    const head = r.files();
    change(r);
    ok(await r.park());
    assert.deepEqual(without(r.files(), HANDOVER), { ...head, ...ignoredFiles });
    assert.deepEqual(r.status(), [`?? ${HANDOVER}`]);
    assert.equal(main.baseline().parked[PLAN].branch, r.branch);
    assert.equal(fs.existsSync(path.join(wt, ".swarm", "auto")), false);
    assert.deepEqual(main.files(), before);
  });

  test("C-07: git() uses another index only when asked", (t) => {
    const { root, index } = setup(t, "idle");
    const other = path.join(makeTempDir(t), "index");
    const before = index();
    const res = git(root, ["read-tree", "HEAD"], { indexFile: other });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(git(root, ["rm", "-q", "--cached", "README.md"], { indexFile: other }).status, 0);
    assert.equal(index(), before);
    assert.doesNotMatch(git(root, ["ls-files"], { indexFile: other }).stdout, /README/);
    assert.match(git(root, ["ls-files"], { env: { ...process.env, GIT_INDEX_FILE: other } }).stdout, /README/);
  });
});

describe("AC-3: what a parked run leaves", () => {
  const fail = (model) => [{ at: T, event: "start", model }, { at: T, event: "fail", model, exit: "error" }];
  const FINDING = "- [Critical] src/app.js:3 \u2014 the total is wrong";
  const SECOND = "- [Important] src/app.js:9 \u2014 no check of an empty list";

  test("AC-3 (TC-06): the handover, the archive and the baseline", async (t) => {
    const r = setup(t);
    r.edit((run) => {
      Object.assign(run.tasks[0], { state: "failed", attempts: 1, model: "claude:light-a", history: fail("claude:light-a") });
      Object.assign(run.tasks[1], { state: "failed", attempts: 2, model: "claude:heavy-a", history: [...fail("claude:normal-a"), ...fail("claude:heavy-a")] });
      run.escalated = { at: T, reason: "twice" };
    });
    r.put(".swarm/current/reviews/quality.md", `# Review: quality\nVerdict: FAIL\nReason: wrong total\nFindings:\n${FINDING}\n  Scenario: two items -> 1\n${SECOND}\nEvidence:\n- \`node --test\` -> exit 1\n`);
    r.put(".swarm/current/reviews/spec.md", "# Review: spec\nVerdict: PASS\nEvidence:\n- src/app.js:1\n");
    const runId = r.run().runId;
    const res = ok(await r.park(["--reason", REASON]));

    const lines = r.read(HANDOVER).split("\n");
    assert.equal(lines[0], "Outcome: parked");
    assert.ok(lines.some((l) => l.includes(REASON)), "the reason");
    assert.ok(lines.some((l) => l.includes(r.branch)), "the branch");
    for (const [task, model] of [["t-test", "claude:light-a"], ["t-1", "claude:normal-a"], ["t-1", "claude:heavy-a"]]) {
      assert.ok(lines.some((l) => l.includes(task) && l.includes(model)), `the failed attempt of ${task} with ${model}`);
    }
    for (const finding of [FINDING, SECOND]) assert.ok(lines.includes(finding), finding);

    assert.equal(r.hasRun(), false);
    assert.equal(res.archived, `.swarm/archive/${SPEC}/${runId}`);
    const archived = JSON.parse(fs.readFileSync(path.join(r.archive, "run.json"), "utf8"));
    assert.deepEqual([archived.outcome, archived.runId], ["parked", runId]);
    assert.ok(fs.existsSync(path.join(r.archive, "reviews", "quality.md")));
    assert.deepEqual(r.baseline().parked, { [PLAN]: { branch: r.branch, reason: REASON } });
    assert.equal(r.halt(), null);
  });

  test("AC-3 (TC-18): an accepted amendment of the plan and a contract goes with the run, and the next plan starts", async (t) => {
    const r = setup(t);
    const plan = JSON.parse(r.read(`${PLAN_REL}/plan.json`));
    plan.tasks[1].globs.push("lib/**");
    r.put(`${PLAN_REL}/plan.json`, asText(plan));
    fs.appendFileSync(path.join(r.root, PLAN_REL, "plan.md"), "\nScope: lib too.\n");
    r.put(`${SPEC_REL}/shared.md`, "# Shared\n\nlimit 10, and 20 for lists\n");
    const amended = [`${PLAN_REL}/plan.json`, `${PLAN_REL}/plan.md`, `${SPEC_REL}/shared.md`].map((f) => [f, r.read(f)]);
    assert.equal(r.cli("plan", "amend", "--propose", "--reason", "wider", "--model", REVIEWER).status, 0);
    r.put(".swarm/current/reviews/amend.md", "Verdict: PASS\nEvidence:\n- plan.md:3\n");
    assert.equal(r.cli("plan", "amend", "--reviewed").status, 0);
    const other = { planId: "03-c", newFp: FP, reason: "of another plan" };
    await updateBaseline(ctxOf(r), specDirOf(r), (b) => void b.amendments.push(other));

    ok(await r.park());
    const { files, amendments } = r.baseline();
    for (const [f, text] of amended) {
      assert.equal(r.out("show", `${r.branch}:${f}`), text);
      assert.notEqual(r.read(f), text);
      assert.equal(files[f.slice(SPEC_REL.length + 1)], sha(lf(r.out("show", `HEAD:${f}`))), f);
    }
    assert.deepEqual(amendments, [other]);
    assert.deepEqual(fileChanges(r), []);
    r.commit();
    const next = r.start("03-c");
    assert.equal(next.status, 0, next.stdout);
    assert.equal(r.halt(), null);
  });

  test("AC-3: plan files that were edited or broken without an approval do not stop park", async (t) => {
    const r = setup(t);
    const head = r.files();
    const { files } = r.baseline();
    r.put(`${PLAN_REL}/plan.json`, "{ broken");
    fs.rmSync(path.join(r.root, PLAN_REL, "plan.md"));
    r.put(`${SPEC_REL}/shared.md`, "none\n");
    ok(await r.park());
    assert.deepEqual(without(r.files(), HANDOVER), head);
    assert.deepEqual(r.baseline().files, files);
    assert.equal(r.out("show", `${r.branch}:${PLAN_REL}/plan.json`), "{ broken");
  });

  test("AC-3: text that was committed during the run is not taken as approved", async (t) => {
    const r = setup(t);
    const { files } = r.baseline();
    fs.appendFileSync(path.join(r.root, PLAN_REL, "plan.md"), "\nless\n");
    r.put(`${SPEC_REL}/shared.md`, "# Shared\n\nlimit 9\n");
    r.commit();
    r.put("src/app.js", "half\n");
    ok(await r.park());
    assert.deepEqual(r.baseline().files, files, "the entries stay those that a human approved");
    assert.deepEqual(r.baseline().parked, { [PLAN]: { branch: r.branch, reason: REASON } });
    assert.equal(r.halt(), null);
    r.commit();
    const next = r.start("03-c");
    assert.deepEqual([next.status, next.json.code, next.json.details.changes], [2, "E_BASELINE_CHANGED", ["file shared.md"]]);
    assert.match(r.halt().reason, /shared\.md/);
  });

  const plain = Object.entries({
    "a plan that plan check refuses, without a baseline": (r) => void r,
    "a plan file that is no JSON, with a baseline": async (r) => {
      r.put(`${PLAN_REL}/plan.json`, "{ broken");
      r.commit();
      await ensureBaseline(ctxOf(r), specDirOf(r));
    },
    "a deleted plan.md": (r) => {
      fs.rmSync(path.join(r.root, PLAN_REL, "plan.md"));
      r.commit();
    }
  });
  for (const [name, make] of plain) {
    test(`AC-3, AC-6 (TC-10): park <planDir>: ${name}`, async (t) => {
      const r = setup(t, "bad");
      await make(r);
      const before = r.work();
      assert.equal((await command(checkCmd.specCheck, r)).exitCode, 2);
      const res = ok(await r.call([PLAN_REL, "--reason", REASON]));
      assert.deepEqual([res.parked, res.branch, res.handover, res.archived], [PLAN, null, HANDOVER, null]);

      const text = r.read(HANDOVER);
      assert.equal(text.split("\n")[0], "Outcome: parked");
      assert.ok(text.includes(REASON));
      const after = r.work();
      assert.deepEqual({ ...after, files: without(after.files, HANDOVER) }, before, "handover only, no branch");
      assert.equal(r.hasRun(), false);
      assert.deepEqual(r.baseline().parked, { [PLAN]: { branch: null, reason: REASON } });

      const { plans } = ok(await command(checkCmd.specCheck, r));
      assert.deepEqual([plans[0].id, plans[0].parked, plans[0].errors], [PLAN, true, []]);
      assert.deepEqual(await specStatus(r), PARKED_STATUS);
      r.commit();
      assert.equal(r.start(PLAN).json.code, "E_PLAN_PARKED");
      assert.equal(r.start("03-c").status, 0);
    });
  }

  test("AC-3, AC-5: park <planDir> that was cut off after the handover finishes when it runs again", async (t) => {
    const r = setup(t, "bad");
    r.driver([PLAN_REL, "--reason", REASON], { file: "handover.md" });
    ok(await r.call([PLAN_REL, "--reason", REASON]));
    assert.deepEqual(r.baseline().parked, { [PLAN]: { branch: null, reason: REASON } });
    assert.deepEqual(r.status(), [`?? ${HANDOVER}`]);
  });

  test("AC-3, INV-03: park <planDir> overwrites no draft and no closed plan", async (t) => {
    const r = setup(t, "bad");
    r.put(HANDOVER, DRAFT);
    await r.call([PLAN_REL, "--reason", REASON]);
    assert.ok(r.read(HANDOVER).includes(DRAFT), "the draft is in no commit, so its text must stay");

    const c = setup(t, "bad");
    c.put(HANDOVER, "Outcome: closed\n\n# Done\n");
    c.commit();
    const before = c.work();
    assert.equal((await c.call([PLAN_REL, "--reason", REASON])).result.ok, false);
    assert.deepEqual(c.work(), before);
  });

  const FREE = `${SPEC_REL}/plans/03-c`;
  const parkFree = (r) => () => r.call([FREE, "--reason", REASON]);
  const settle = (r) => assert.equal(runSwarmCli(["settle", SPEC_REL, "--json"], { cwd: r.root }).status, 0);
  const OPEN_HANDOVERS = {
    "a parked run": ["full", async (r) => ok(await r.park()), settle],
    "a plan that was parked without a run": ["idle", async (r) => ok(await r.call([PLAN_REL, "--reason", REASON])), settle],
    "a closed plan, without a baseline": ["idle", (r) => r.put(HANDOVER, "Outcome: closed\n\n# Done\n"), (r) => r.commit()],
    "a parked plan with later notes": ["idle", async (r) => {
      ok(await r.call([PLAN_REL, "--reason", REASON]));
      r.commit();
      fs.appendFileSync(path.join(r.root, HANDOVER), "a note\n");
    }, (r) => r.commit()]
  };
  for (const [name, [kind, make, finish]] of Object.entries(OPEN_HANDOVERS)) {
    test(`AC-3, AC-4: park <planDir> waits until the handover of ${name} is committed`, async (t) => {
      const r = setup(t, kind);
      await make(r);
      assert.match((await refused(r, parkFree(r), "E_BAD_TASK_STATE")).hint, /d3n-swarm settle/);
      finish(r);
      assert.deepEqual(r.status(), []);
      assert.equal(ok(await parkFree(r)()).parked, "03-c");
      assert.deepEqual(r.status(), [`?? ${FREE}/handover.md`]);
    });
  }

  test("AC-3, INV-03: the plan's own draft is no reason to refuse", async (t) => {
    const r = setup(t, "idle");
    await ensureBaseline(ctxOf(r), specDirOf(r));
    r.put(HANDOVER, DRAFT);
    ok(await r.call([PLAN_REL, "--reason", REASON]));
    assert.ok(r.read(HANDOVER).includes(DRAFT));
  });
});

describe("AC-4: when park refuses", () => {
  const escalate = (r) => r.edit((run) => void (run.escalated = { at: T, reason: "twice" }));
  const running = (r) => r.seedTask("t-1", { state: "running", model: "claude:normal-a" });
  const byReason = ["--reason", REASON];

  test("AC-4 (TC-07): running task, no escalation, --needs-human, and another autonomy", async (t) => {
    const r = setup(t);
    change(r);
    await refused(r, () => r.park(byReason), "E_BAD_TASK_STATE");
    running(r);
    for (const args of [byReason, NEEDS_HUMAN]) assert.deepEqual((await refused(r, () => r.park(args), "E_BAD_TASK_STATE")).running, ["t-1"]);
    escalate(r);
    assert.deepEqual((await refused(r, () => r.park(byReason), "E_BAD_TASK_STATE")).running, ["t-1"]);
    r.seedTask("t-1", { state: "failed" });
    assert.equal(ok(await r.park(byReason)).parked, PLAN);

    const human = setup(t);
    change(human);
    assert.equal(ok(await human.park(NEEDS_HUMAN)).parked, PLAN);

    const auto = setup(t, "auto");
    change(auto);
    escalate(auto);
    await refused(auto, () => auto.park(NEEDS_HUMAN), "E_HUMAN_REQUIRED");
    fs.rmSync(auto.paths.currentDir, { recursive: true });
    await refused(auto, () => auto.call([`${SPEC_REL}/plans/03-c`, ...byReason]), "E_HUMAN_REQUIRED");
  });

  test("AC-4: token, usage, pause, lock and no run", async (t) => {
    const r = setup(t);
    change(r);
    await refused(r, () => r.call(NEEDS_HUMAN), "E_NOT_OWNER");
    await refused(r, () => r.call([...NEEDS_HUMAN, "--token", "0".repeat(64)]), "E_NOT_OWNER");
    await refused(r, () => r.park(["--needs-human"]), "E_USAGE", 64);
    await refused(r, () => r.park(["--reason", "  ", "--needs-human"]), "E_USAGE", 64);
    await refused(r, () => r.call([PLAN_REL]), "E_USAGE", 64);
    assert.ok(["E_RUN_EXISTS", "E_BAD_TASK_STATE"].includes((await r.call([PLAN_REL, ...byReason])).result.code), "this plan has a run");
    assert.equal(r.read(HANDOVER), DRAFT);

    fs.writeFileSync(r.paths.lockFile, JSON.stringify({ pid: process.pid, host: os.hostname(), token: "held", at: T }));
    const { files, index } = r.work();
    const busy = await r.park();
    assert.deepEqual([busy.result.code, busy.exitCode], ["E_LOCK_BUSY", 73]);
    assert.deepEqual([r.files(), r.index()], [files, index]);
    fs.unlinkSync(r.paths.lockFile);

    r.edit((run) => void (run.status = "PAUSED"));
    await refused(r, () => r.park(), "E_PAUSED");
    fs.rmSync(r.paths.currentDir, { recursive: true });
    await refused(r, () => r.park(), "E_NO_RUN");
  });
});

/** Loads and runs park; `stop` names the write after or before which the process ends. */
const DRIVER = path.join(makeTempDir(shared), "driver.mjs");
fs.writeFileSync(
  DRIVER,
  `import cp from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";
const { url, root, bundleRoot, args, stop } = JSON.parse(process.argv[2]);
const die = () => process.reallyExit(99);
let left = stop?.nth ?? 1;
const hit = () => --left === 0 && die();
const subOf = ${subOf.toString()};
let trees = 0;
if (stop) {
  const spawnSync = cp.spawnSync;
  cp.spawnSync = (file, argv, ...rest) => {
    const res = spawnSync(file, argv, ...rest);
    const sub = file === "git" ? subOf(argv) : null;
    if (sub === "write-tree") trees++;
    if (stop.git === sub) hit();
    if (stop.restore && trees >= 2 && ["reset", "restore", "checkout", "checkout-index", "update-index", "read-tree"].includes(sub)) die();
    return res;
  };
  const open = new Map();
  const inTree = (f) => typeof f === "string" && !/^(\\.\\.|\\.git|\\.swarm)([\\\\/]|$)/.test(path.relative(root, f));
  const is = (f) => typeof f === "string" && stop.file === path.basename(f);
  const soon = (f) => typeof f === "string" && stop.before !== undefined && path.basename(f).includes(stop.before) && die();
  const writes = (flags) => /[wax+]/.test(String(flags ?? "r"));
  const wrap = (fn, before, done) => {
    const real = fs[fn];
    fs[fn] = (...a) => {
      before?.(a);
      const res = real(...a);
      if (done?.(a, res)) hit();
      return res;
    };
  };
  wrap("openSync", ([f, flags]) => writes(flags) && soon(f), ([f, flags], fd) => (is(f) && writes(flags) && open.set(fd, f), false));
  wrap("closeSync", null, ([fd]) => open.delete(fd));
  wrap("writeFileSync", ([f]) => soon(f), ([f]) => is(f));
  wrap("copyFileSync", ([, to]) => soon(to), ([, to]) => is(to));
  wrap("renameSync", ([, to]) => soon(to), ([from, to]) => is(to) || (stop.archive && path.basename(from) === "current"));
  for (const fn of ["unlinkSync", "rmSync"]) wrap(fn, null, ([f]) => void (stop.restore && trees >= 2 && inTree(f) && die()));
  syncBuiltinESMExports();
}
const { run } = await import(url);
const res = await run(args, { cwd: root, now: () => new Date(${JSON.stringify(T)}), bundleRoot, env: process.env });
console.log(JSON.stringify(res));
`
);

/** The points at which park is stopped, in the order of C-07, and what exists then. */
const STOPS = {
  "the tree": [{ git: "write-tree" }, {}],
  "the commit": [{ git: "commit-tree" }, {}],
  "run.parking": [{ file: "run.json" }, { parking: true }],
  "the branch": [{ git: "update-ref" }, { parking: true, branch: true }],
  "the second look": [{ git: "write-tree", nth: 2 }, { parking: true, branch: true }],
  "the first restored file or index entry": [{ restore: true }, { parking: true, branch: true, begun: true }],
  "the restore": [{ before: "handover.md" }, { parking: true, branch: true, begun: true, restored: true }],
  "the handover": [{ file: "handover.md" }, { parking: true, branch: true, begun: true, restored: true, handover: true }],
  "the baseline": [{ file: "baseline.json" }, { parking: true, branch: true, begun: true, restored: true, handover: true, baseline: true }],
  "the archive": [{ archive: true }, { parking: true, branch: true, begun: true, restored: true, handover: true, baseline: true, archived: true }]
};

/** Everything that a finished park leaves, without what may differ: the id of the commit, the owner and the count of writes. */
function finished(r) {
  const saved = r.saved();
  const files = r.files();
  files[HANDOVER] = files[HANDOVER]?.replaceAll(saved, "<commit>");
  const run = without(JSON.parse(fs.readFileSync(path.join(r.archive, "run.json"), "utf8")), "rev", "owner", "parking");
  return { files, run, index: r.index(), head: r.head(), status: r.status(), tree: r.out("rev-parse", `${saved}^{tree}`), baseline: r.baseline(), halt: r.halt(), active: r.hasRun() };
}

describe("AC-5: park that was cut off", () => {
  let whole = null;
  /** What `change` and a park that nobody stopped leave. Every copy has the same run, so one is enough. */
  async function reference(t) {
    if (whole === null) {
      const r = setup(t);
      change(r);
      ok(await r.park());
      whole = finished(r);
    }
    return whole;
  }

  for (const [name, [stop, has]] of Object.entries(STOPS)) {
    test(`AC-1, AC-5 (TC-08, TC-19): killed after ${name}, the same command finishes`, async (t) => {
      const r = setup(t);
      const head = { files: r.files(), index: r.index() };
      const expected = await reference(t);
      change(r);
      const before = r.work();
      r.driver(NEEDS_HUMAN, stop);

      const saved = r.saved();
      const now = r.work();
      const run = has.archived ? JSON.parse(fs.readFileSync(path.join(r.archive, "run.json"), "utf8")) : r.run();
      assert.equal(saved !== null, has.branch === true, "the branch");
      assert.equal(r.hasRun(), !has.archived);
      assert.equal(Object.hasOwn(r.baseline().parked, PLAN), has.baseline === true, "the baseline");
      assert.equal(now.files[HANDOVER]?.startsWith("Outcome: parked\n") ?? false, has.handover === true, "the handover");
      assert.equal(now.head, before.head);
      if (!has.begun) assert.deepEqual([now.files, now.index], [before.files, before.index], "nothing is touched before the second look");
      if (has.restored) assert.deepEqual([without(now.files, HANDOVER), now.index], [{ ...head.files, ...ignoredFiles }, head.index]);
      if (!has.archived) {
        assert.equal("parking" in run, has.parking === true);
        if (has.parking) {
          assert.deepEqual(without(run.parking, "commit"), { at: T, reason: REASON, needsHuman: true });
          if (saved) assert.equal(run.parking.commit, saved);
        }
        const { parking } = await r.resume();
        assert.deepEqual(parking, has.parking ? { at: T, reason: REASON } : null);
        const res = ok(await r.park(has.parking ? [] : NEEDS_HUMAN));
        assert.deepEqual([res.parked, res.branch, res.handover, res.archived], [PLAN, r.branch, HANDOVER, toPosix(path.relative(r.root, r.archive))]);
      } else await refused(r, () => r.park(), "E_NO_RUN");

      if (saved) assert.equal(r.saved(), saved, "the saved commit is not replaced");
      assert.deepEqual(finished(r), expected);
    });
  }

  const HALVES = {
    "only the index": (r) => gitRun(r.root, ["reset", "-q"]),
    "the index and some files": (r) => {
      gitRun(r.root, ["reset", "-q"]);
      gitRun(r.root, ["checkout", "-q", "HEAD", "--", "src/app.js", "src/gone.js"]);
      for (const f of ["src/new.bin", "src/swap", HANDOVER]) fs.rmSync(path.join(r.root, f), { recursive: true });
    }
  };
  for (const [name, act] of Object.entries(HALVES)) {
    test(`AC-5 (TC-19): stopped in the middle of the restore, with ${name} restored`, async (t) => {
      const r = setup(t);
      const expected = await reference(t);
      change(r);
      r.driver(NEEDS_HUMAN, STOPS["the branch"][0]);
      const saved = r.saved();
      act(r);
      await r.resume();
      ok(await r.park([]));
      assert.equal(r.saved(), saved);
      assert.deepEqual(finished(r), expected);
    });
  }

  const EDITS = {
    "a changed file": "src/app.js",
    "a new file": "src/new \u00fc file.txt",
    "a deleted file that came back": "src/gone.js",
    "the draft of the handover": HANDOVER
  };
  for (const [name, rel] of Object.entries(EDITS)) {
    test(`AC-2, AC-5 (TC-08): ${name} is edited in between: a halt, and the file is kept`, async (t) => {
      const r = setup(t);
      change(r);
      r.driver(NEEDS_HUMAN, STOPS["the branch"][0]);
      r.put(rel, "newer work\n");
      await r.resume();
      await halted(r, () => r.park([]), rel);
      assert.equal(r.hasRun(), true);
    });
  }

  test("AC-2, AC-5: a file that is edited after it was restored, or that is new, is kept", async (t) => {
    const r = setup(t);
    change(r);
    r.driver(NEEDS_HUMAN, STOPS["the restore"][0]);
    r.put("src/app.js", "newer work\n");
    await halted(r, () => r.park([]), "src/app.js");

    const n = setup(t);
    change(n);
    n.driver(NEEDS_HUMAN, STOPS["the branch"][0]);
    n.put("src/late.js", "newer work\n");
    await n.park([]);
    assert.equal(n.read("src/late.js"), "newer work\n");
  });

  test("AC-2, AC-5: edited before the branch exists: refused, and the next park saves the edit", async (t) => {
    const r = setup(t);
    change(r);
    r.driver(NEEDS_HUMAN, STOPS["run.parking"][0]);
    r.put("src/app.js", "newer work\n");
    const before = r.work();
    const { result } = await r.park([]);
    assert.equal(result.code, "E_BAD_TASK_STATE", JSON.stringify(result));
    assert.deepEqual(r.work(), before);
    assert.equal("parking" in r.run(), false);
    ok(await r.park());
    assert.equal(r.out("show", `${r.branch}:src/app.js`), "newer work\n");
  });

  test("AC-5: the stored reason counts, not the one of the second call", async (t) => {
    const r = setup(t);
    r.driver(NEEDS_HUMAN, STOPS["the branch"][0]);
    ok(await r.park(["--reason", "something else"]));
    assert.equal(r.baseline().parked[PLAN].reason, REASON);
    assert.ok(r.read(HANDOVER).includes(REASON));
    assert.ok(!r.read(HANDOVER).includes("something else"));
  });

  test("AC-5 (TC-08): until it is finished, only status, resume, abort and park work", async (t) => {
    const r = setup(t);
    change(r);
    assert.equal(ok(await command(statusCmd.run, r, [])).parking, null);
    r.driver(NEEDS_HUMAN, STOPS["the branch"][0]);
    const viaCli = (...args) => async () => {
      const res = r.cli(...args);
      return { exitCode: res.status, result: res.json };
    };
    const typed = (fn, ...args) => () => command(fn, r, args, makeMockIo([PLAN]));
    const others = {
      "task start": viaCli("task", "start", "t-test", "--model", "claude:light-a"),
      "task done": viaCli("task", "done", "t-test"),
      "task fail": viaCli("task", "fail", "t-test", "--exit", "error"),
      "task reopen": viaCli("task", "reopen", "t-test"),
      "task brief": async () => {
        const res = runSwarmCli(["task", "brief", "t-test", "--json"], { cwd: r.root });
        return { exitCode: res.status, result: res.json };
      },
      verify: viaCli("verify"),
      "review start": viaCli("review", "start", "spec", "--model", REVIEWER),
      escalate: viaCli("escalate", "--reason", "x"),
      "plan amend": viaCli("plan", "amend", "--reset-task", "t-test", "--reason", "x"),
      "plan amend --propose": viaCli("plan", "amend", "--propose", "--reason", "x", "--model", REVIEWER),
      "plan amend --reviewed": viaCli("plan", "amend", "--reviewed"),
      "plan amend --discard": viaCli("plan", "amend", "--discard"),
      close: viaCli("close"),
      pause: typed(ownerCmd.pause),
      takeover: typed(ownerCmd.takeover, "--as", "agy")
    };
    const wrong = [];
    for (const [name, act] of Object.entries(others)) {
      try {
        assert.match((await refused(r, act, "E_BAD_TASK_STATE")).hint, /park/);
      } catch (err) {
        wrong.push(`${name}: ${err.message}`);
      }
    }
    assert.deepEqual(wrong, []);

    assert.deepEqual(ok(await command(statusCmd.run, r, [])).parking, { at: T, reason: REASON });
    assert.deepEqual((await r.resume()).parking, { at: T, reason: REASON });
    const work = r.work();
    ok(await command(abortCmd.abort, r, [], makeMockIo([PLAN])));
    assert.equal(r.hasRun(), false);
    assert.deepEqual(r.work(), work, "abort leaves the branch and the files");
  });
});

describe("AC-3, AC-5: worktree.bootstrap", () => {
  /** A parked run whose bootstrap runs `script`, which gets the log file as its argument. */
  function withBootstrap(t, script, packages = true) {
    const dir = makeTempDir(t);
    const log = path.join(dir, "log");
    const file = path.join(dir, "bootstrap.mjs");
    fs.writeFileSync(file, `import fs from "node:fs";\nconst log = process.argv[2];\n${script}\n`);
    const { root, token } = build(t, { packages, config: { worktree: { bootstrap: [process.execPath, file, log] } } });
    const r = handle(root, token);
    r.put("package.json", '{"dependencies":{"left-pad":"1"}}\n');
    return { r, log: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "") };
  }
  const record = 'fs.appendFileSync(log, fs.readFileSync("package.json", "utf8"));';

  test("AC-3: it runs on the restored files, and only when a task had packages", async (t) => {
    const { r, log } = withBootstrap(t, record);
    assert.deepEqual(ok(await r.park()).warnings, []);
    assert.equal(log(), "{}\n");
    const none = withBootstrap(t, record, false);
    ok(await none.r.park());
    assert.equal(none.log(), "");
  });

  test("AC-3: a failure is a warning, and the plan is parked", async (t) => {
    const { r } = withBootstrap(t, "process.exit(3);");
    const { warnings } = ok(await r.park());
    assert.equal(warnings.length, 1);
    assert.match(JSON.stringify(warnings), /bootstrap/);
    assert.equal(r.hasRun(), false);
    assert.ok(Object.hasOwn(r.baseline().parked, PLAN));
  });

  test("AC-5 (TC-19): killed while it runs, the next call runs it to the end", async (t) => {
    const { r, log } = withBootstrap(t, `if (!fs.existsSync(log)) {\n  fs.writeFileSync(log, "");\n  process.kill(process.ppid, "SIGKILL");\n} else fs.appendFileSync(log, "done");`);
    r.put(HANDOVER, DRAFT);
    const res = r.spawnDriver(NEEDS_HUMAN, null);
    assert.notEqual(res.status, 0);
    const saved = r.saved();
    assert.equal(r.read(HANDOVER).split("\n")[0], "Outcome: parked", "the handover comes before the bootstrap");
    assert.deepEqual(r.baseline().parked, {});
    await r.resume();
    ok(await r.park([]));
    assert.equal(log(), "done");
    assert.equal(r.saved(), saved);
    assert.equal(r.out("show", `${r.branch}:${HANDOVER}`), DRAFT);
    assert.deepEqual(r.status(), [`?? ${HANDOVER}`]);
  });
});

describe("AC-6: a parked plan in the spec", () => {
  /** 01-a is parked and its handover committed. */
  async function parked(t) {
    const r = setup(t);
    change(r);
    ok(await r.park());
    r.commit();
    return r;
  }

  test("AC-6 (TC-09): PARKED, BLOCKED, READY, and start refuses, also when the handover is gone", async (t) => {
    const r = await parked(t);
    assert.deepEqual(await specStatus(r), PARKED_STATUS);
    const expectParked = () => {
      const { status, json } = r.start(PLAN);
      assert.deepEqual([status, json.code, json.details], [2, "E_PLAN_PARKED", { planId: PLAN, branch: r.branch }]);
    };
    expectParked();
    assert.equal(r.start("02-b").json.code, "E_DEPS_OPEN");
    fs.rmSync(path.join(r.root, HANDOVER));
    r.commit();
    assert.deepEqual(await specStatus(r), PARKED_STATUS);
    expectParked();
    const res = r.start("03-c");
    assert.equal(res.status, 0, res.stdout);
  });

  test("AC-6: the handover alone is enough, and closed comes before parked, parked before active", async (t) => {
    const r = setup(t, "auto");
    r.put(HANDOVER, "Outcome: parked\r\n\r\nx\r\n");
    assert.deepEqual(await specStatus(r), PARKED_STATUS, "the run of 01-a is still active");

    const c = await parked(t);
    c.put(HANDOVER, "Outcome: closed\n");
    assert.equal((await specStatus(c))[PLAN], "CLOSED");
    const schema = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "scripts/schemas/spec.schema.json"), "utf8"));
    assert.deepEqual(schema["x-derivedStatusPrecedence"], ["CLOSED", "PARKED", "ACTIVE", "PAUSED", "INVALID", "BLOCKED", "READY"]);
  });

  test("AC-6: spec check leaves a parked plan out of the overlap check of its group", (t) => {
    const r = setup(t, "idle");
    const globs = { tasks: [{ id: "t-1", role: "code-agent", globs: ["same/**"], weight: "normal", deps: [], acs: ["AC-1"] }] };
    for (const id of ["02-b", "03-c"]) for (const [f, text] of Object.entries(otherPlan(id, globs))) r.put(`${SPEC_REL}/${f}`, text);
    r.put(`${SPEC_REL}/spec.json`, asText(makeSpecObject({ id: SPEC, plans: [{ id: PLAN }, { id: "02-b", group: "g" }, { id: "03-c", group: "g" }] })));
    assert.deepEqual(plancheck.checkSpec(specDirOf(r)).errors.map((e) => e.kind), ["overlap"]);
    r.put(`${SPEC_REL}/plans/02-b/handover.md`, "Outcome: parked\n");
    const { errors, plans } = plancheck.checkSpec(specDirOf(r));
    assert.deepEqual(errors, []);
    assert.deepEqual(plans.filter((p) => p.parked).map((p) => p.id), ["02-b"]);
  });

  test("AC-6: parkedOutcome reads the first line only", (t) => {
    const dir = makeTempDir(t);
    const rows = { "Outcome: parked": true, "Outcome: parked\r\nx": true, "Outcome: parked later\n": false, "Outcome: closed\nOutcome: parked\n": false, "\nOutcome: parked\n": false, "": false };
    for (const [text, want] of Object.entries(rows)) {
      put(dir, "plans/01-a/handover.md", text);
      assert.equal(plancheck.parkedOutcome(dir, "01-a"), want, JSON.stringify(text));
    }
    assert.equal(plancheck.parkedOutcome(dir, "02-b"), false);
  });

  test("AC-6 (TC-09): blockedByParked follows deps to the end", () => {
    const { blockedByParked } = plancheck;
    const plans = [{ id: "d", deps: ["b"] }, { id: "a" }, { id: "b", deps: ["a"] }, { id: "c", deps: [] }, { id: "e", deps: ["c", "d"] }];
    assert.deepEqual(blockedByParked(plans.slice(0, 4), ["a"]).sort(), ["b", "d"]);
    assert.deepEqual(blockedByParked(plans, ["a"]).sort(), ["b", "d", "e"]);
    assert.deepEqual(blockedByParked(plans, ["c"]), ["e"]);
    assert.deepEqual(blockedByParked(plans, ["e"]), []);
    assert.deepEqual(blockedByParked(plans, []), []);
    assert.deepEqual(blockedByParked([], ["a"]), []);
    assert.deepEqual(blockedByParked([{ id: "a" }, { id: "x", deps: ["a", "y"] }, { id: "y", deps: ["x"] }], ["a"]).sort(), ["x", "y"], "a cycle ends");
  });

  test("INV-01, NFR: with auto, status and spec status start no git process beyond those of 0.7.2", async (t) => {
    const r = setup(t, "auto");
    const count = async (fn, args) => {
      let calls = 0;
      ok(await fn(args, { ...makeCmdCtx(r.root), spawn: (...a) => (calls++, spawnSync(...a)) }));
      return calls;
    };
    assert.equal(await count(checkCmd.specStatus, [SPEC_REL]), 1);
    assert.equal(await count(checkCmd.specCheck, [SPEC_REL]), 1);
    assert.equal(await count(statusCmd.run, []), 2);
  });

  test("AC-10 (TC-17): spec approve --retry makes the plan READY, commits that, and start works", async (t) => {
    const r = await parked(t);
    const at = r.head().split(" ")[0];
    const saved = r.saved();
    r.put("README.md", "work of the human\n");
    gitRun(r.root, ["add", "README.md"]);
    const { retried, specDir } = ok(await approve(r, ["--retry", PLAN]));
    assert.deepEqual([retried, specDir], [PLAN, SPEC_REL]);

    assert.equal(r.out("rev-parse", "HEAD~1").trim(), at, "one commit");
    assert.equal(r.out("diff", "--name-status", "HEAD~1", "HEAD").trim(), `D\t${HANDOVER}`, "with the handover only");
    assert.deepEqual(r.status(), ["M  README.md"], "what the human staged stays staged");
    assert.equal(r.baseline().ledger.find((e) => e.commit === r.head().split(" ")[0])?.kind, "approve");
    assert.deepEqual(r.baseline().parked, {});
    assert.equal(r.saved(), saved);
    assert.deepEqual(await specStatus(r), { ...PARKED_STATUS, [PLAN]: "READY" });
    gitRun(r.root, ["checkout", "-q", "HEAD", "--", "README.md"]);
    assert.deepEqual(baselineChanges(ctxOf(r), readBaseline(ctxOf(r), specDirOf(r))), []);
    const res = r.start(PLAN);
    assert.equal(res.status, 0, res.stdout);
  });

  const NOTES = "\nNotes of the human: try the other library.\n";
  const UNCOMMITTED = {
    "was never committed": async (t) => {
      const r = setup(t);
      r.edit((run) => Object.assign(run.tasks[0], { state: "failed", history: [{ at: T, event: "fail", model: "claude:light-a", exit: "error" }] }));
      ok(await r.park());
      return r;
    },
    "got notes after it was committed": async (t) => {
      const r = await parked(t);
      fs.appendFileSync(path.join(r.root, HANDOVER), NOTES);
      return r;
    },
    "holds a draft that park <planDir> kept": async (t) => {
      const r = setup(t, "idle");
      await ensureBaseline(ctxOf(r), specDirOf(r));
      r.put(HANDOVER, DRAFT);
      ok(await r.call([PLAN_REL, "--reason", REASON]));
      assert.ok(r.read(HANDOVER).includes(DRAFT));
      return r;
    }
  };
  /** The handover is gone, its last text is in the commit before, and both commits are known. */
  async function retried(r, at, text) {
    assert.equal(r.out("rev-parse", "HEAD~2").trim(), at, "two commits");
    assert.equal(r.out("show", `HEAD~1:${HANDOVER}`), text, "the full text is in git");
    assert.equal(r.out("diff", "--name-only", "HEAD~2", "HEAD~1").trim(), HANDOVER);
    assert.equal(r.out("diff", "--name-status", "HEAD~1", "HEAD").trim(), `D\t${HANDOVER}`);
    const { ledger, parked: left } = r.baseline();
    for (const rev of ["HEAD~1", "HEAD"]) assert.deepEqual(ledger.filter((e) => e.commit === r.out("rev-parse", rev).trim()).map((e) => e.kind), ["approve"], rev);
    assert.deepEqual(left, {});
    assert.equal((await specStatus(r))[PLAN], "READY");
  }
  for (const [name, make] of Object.entries(UNCOMMITTED)) {
    test(`AC-10, INV-03: --retry keeps the text in git when the handover ${name}`, async (t) => {
      const r = await make(t);
      const at = r.head().split(" ")[0];
      const text = r.read(HANDOVER);
      r.put("README.md", "work of the human\n");
      gitRun(r.root, ["add", "README.md"]);
      ok(await approve(r, ["--retry", PLAN]));
      await retried(r, at, text);
      assert.deepEqual(r.status(), ["M  README.md"], "what the human staged stays staged");
      gitRun(r.root, ["checkout", "-q", "HEAD", "--", "README.md"]);
      assert.deepEqual(r.status(), []);
      const res = r.start(PLAN);
      assert.equal(res.status, 0, res.stdout);
    });
  }

  test("AC-10, INV-03: when git cannot commit, the text stays in the file, and the next --retry works", async (t) => {
    const r = setup(t);
    ok(await r.park());
    const at = r.head().split(" ")[0];
    const text = r.read(HANDOVER);
    const lock = path.join(r.root, ".git", "index.lock");
    fs.writeFileSync(lock, "");
    assert.equal((await approve(r, ["--retry", PLAN])).result.ok, false);
    assert.equal(r.read(HANDOVER), text);
    assert.ok(Object.hasOwn(r.baseline().parked, PLAN));
    fs.unlinkSync(lock);
    ok(await approve(r, ["--retry", PLAN]));
    await retried(r, at, text);
  });

  test("AC-10: --retry works when the handover is already gone, without a commit", async (t) => {
    const r = setup(t);
    ok(await r.park());
    fs.rmSync(path.join(r.root, HANDOVER));
    const at = r.head();
    ok(await approve(r, ["--retry", PLAN]));
    assert.equal(r.head(), at);
    assert.deepEqual(r.status(), []);
    assert.deepEqual(r.baseline().parked, {});
    assert.equal(r.start(PLAN).status, 0);
  });

  test("AC-10: without a human, and for a plan that is not parked, nothing changes", async (t) => {
    const r = await parked(t);
    await refused(r, () => approve(r, ["--retry", PLAN], [SPEC], { isTTY: false }), "E_HUMAN_REQUIRED");
    await refused(r, () => approve(r, ["--retry", PLAN], [PLAN]), "E_HUMAN_REQUIRED");
    await refused(r, () => approve(r, ["--retry", "03-c"]), "E_USAGE", 64);
    await refused(r, () => approve(r, ["--retry", "99-none"]), "E_USAGE", 64);
  });
});
