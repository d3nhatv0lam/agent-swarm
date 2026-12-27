/**
 * The test command is checked before a run starts (docs/specs/2026-12-27-project-init/contracts.md, C-01).
 * Plan 01-root-fixes: TC-01 to TC-06. Every text is copied from C-01.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as startCmd from "../../scripts/lib/cmd/start.mjs";
import { REPO_ROOT, gitRun, listFilesRecursive, makeCmdCtx, makePlanObject, makeTempDir, makeTempRepo, makeSpecObject, runSwarmCli, toPosix } from "./helpers.mjs";

const load = () => import("../../scripts/lib/test-command.mjs");
const WIN = process.platform === "win32";

const notSet = (why) =>
  `no test command is set, and npm test cannot work here (${why}). Run d3n-swarm init in a terminal, or set verify.test in .swarm/config.json, for example "verify": { "test": ["python", "-m", "pytest"] }, or in plan.json for this plan only`;
const NO_SCRIPT = notSet("no package.json with a test script in the repo root");
const NO_NPM = notSet("npm is not on PATH");
const notFound = (name, file) => `the program "${name}" of verify.test (${file}) is not on PATH: install it, or give its path, such as .venv/bin/python`;
const MISSING = "no-such-program-d3n";

const SCRIPT = { scripts: { test: "node --test" } };
const task = (globs, id = "t-1") => ({ id, role: "code-agent", globs, weight: "normal", deps: [], acs: ["AC-1"] });

/** A folder with these files; `mode` makes them executable or not. */
function folder(t, files = {}, mode = 0o755) {
  const dir = makeTempDir(t);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text, { mode });
  }
  return dir;
}

/** PATH that holds only an `npm` this platform can start. */
const npmPath = (t) => folder(t, { [WIN ? "npm.cmd" : "npm"]: "" });

async function problem(t, { pkg, verify, config = null, globs = ["src/**"], PATH } = {}) {
  const { testCommandProblem } = await load();
  const repoRoot = folder(t, pkg === undefined ? {} : { "package.json": typeof pkg === "string" ? pkg : JSON.stringify(pkg) });
  return testCommandProblem({
    planObj: makePlanObject({ tasks: [task(globs)], ...(verify ? { verify: { test: verify } } : {}) }),
    config,
    repoRoot,
    env: { PATH: PATH ?? npmPath(t) },
    platform: process.platform,
    fs
  });
}

describe("AC-1, AC-2: testCommandProblem without a set command", () => {
  for (const [name, pkg] of [
    ["no package.json", undefined],
    ["the npm placeholder", { scripts: { test: 'echo "Error: no test specified" && exit 1' } }],
    ["a blank test script", { scripts: { test: "   " } }],
    ["a test script that is not a string", { scripts: { test: 5 } }],
    ["invalid JSON", "{ not json"],
    ["scripts: null", { scripts: null }],
    ["a package.json that is null", "null"]
  ]) {
    test(`AC-1 (TC-02): ${name}`, async (t) => {
      assert.equal(await problem(t, { pkg }), NO_SCRIPT);
    });
  }

  test("AC-2 (TC-02): a real test script is usable", async (t) => {
    assert.equal(await problem(t, { pkg: SCRIPT }), null);
  });

  test("AC-1: a real test script without npm on PATH", async (t) => {
    assert.equal(await problem(t, { pkg: SCRIPT, PATH: folder(t) }), NO_NPM);
  });

  test("AC-1: without a script and without npm, the script is the reason", async (t) => {
    assert.equal(await problem(t, { PATH: folder(t) }), NO_SCRIPT);
  });

  test("AC-2 (TC-03): a task that owns package.json, ** or *.json can still make it work", async (t) => {
    for (const globs of [["package.json"], ["**"], ["*.json"], ["src/**", "package.json"]]) {
      assert.equal(await problem(t, { globs }), null, globs.join());
    }
  });

  test("AC-1 (TC-03): a task that owns src/** or web/package.json cannot", async (t) => {
    for (const globs of [["src/**"], ["web/package.json"]]) assert.equal(await problem(t, { globs }), NO_SCRIPT, globs.join());
  });

  test("AC-1: a task that owns package.json does not help when npm is missing", async (t) => {
    assert.equal(await problem(t, { globs: ["package.json"], PATH: folder(t) }), NO_SCRIPT);
  });
});

describe("AC-1, AC-2: testCommandProblem with a set command", () => {
  const config = (test) => ({ verify: { test } });

  test("AC-1 (TC-04): a missing bare name in the plan names plan.json", async (t) => {
    assert.equal(await problem(t, { verify: [MISSING, "-x"], pkg: SCRIPT }), notFound(MISSING, "plan.json"));
  });

  test("AC-1 (TC-04): a missing bare name in the config names the config", async (t) => {
    assert.equal(await problem(t, { config: config([MISSING]), pkg: SCRIPT }), notFound(MISSING, ".swarm/config.json"));
  });

  test("AC-1, AC-2 (TC-04): the plan wins over the config, both ways", async (t) => {
    const PATH = folder(t, { [WIN ? "found.exe" : "found"]: "" });
    assert.equal(await problem(t, { verify: ["found"], config: config([MISSING]), PATH }), null);
    assert.equal(await problem(t, { verify: [MISSING], config: config(["found"]), PATH }), notFound(MISSING, "plan.json"));
  });

  test("AC-2 (TC-05): a program with a path is not checked, and needs no npm", async (t) => {
    for (const program of [".venv/bin/python", "bin\\py", "/no/such/program", "./run"]) {
      assert.equal(await problem(t, { verify: [program], PATH: folder(t) }), null, program);
    }
  });
});

describe("AC-2 (TC-05): isOnPath", () => {
  const on = async (t, program, files, { platform = "win32", env, mode = 0o644 } = {}) => {
    const { isOnPath } = await load();
    const dir = folder(t, Object.fromEntries(files.map((f) => [f, ""])), mode);
    return isOnPath(program, { env: env ? env(dir, folder(t)) : { Path: dir }, platform, fs });
  };

  test("win32: the name of the variable is matched without case, and entries are split at ;", async (t) => {
    for (const key of ["Path", "PATH", "pAtH"]) {
      assert.equal(await on(t, "x", ["x.exe"], { env: (dir, empty) => ({ [key]: `${empty};;${dir}` }) }), true, key);
    }
  });

  test("win32: only what can be started counts", async (t) => {
    for (const [program, file, found] of [
      ["x", "x.exe", true],
      ["x", "x.com", true],
      ["x", "x.cmd", false],
      ["x", "x.bat", false],
      ["x", "x", false],
      ["x.cmd", "x.cmd", true],
      ["x.bat", "x.bat", true],
      ["x.exe", "x.exe", true],
      ["x.com", "x.com", true],
      ["npm", "npm.cmd", true],
      ["npx", "npx.cmd", true],
      ["pnpm", "pnpm.cmd", true],
      ["yarn", "yarn.cmd", true],
      ["npm", "npm.exe", false]
    ]) {
      assert.equal(await on(t, program, [file]), found, `${program} with ${file}`);
    }
  });

  test("win32: a folder of that name does not count", async (t) => {
    assert.equal(await on(t, "x", ["x.exe/inside"]), false);
  });

  test("win32: an entry that only lstat finds counts, as the python.exe of the Store", { skip: WIN && "links need a right that CI lacks" }, async (t) => {
    const { isOnPath } = await load();
    const dir = folder(t);
    fs.symlinkSync("gone", path.join(dir, "python.exe"));
    assert.equal(isOnPath("python", { env: { Path: dir }, platform: "win32", fs }), true);
  });

  test("POSIX: only PATH by this spelling", { skip: WIN && "executable bits" }, async (t) => {
    assert.equal(await on(t, "x", ["x"], { platform: "linux", mode: 0o755, env: (dir) => ({ Path: dir }) }), false);
  });

  test("POSIX: the executable bit and a regular file are needed", { skip: WIN && "executable bits" }, async (t) => {
    const { isOnPath } = await load();
    const found = (files, mode, name = "x") => isOnPath(name, { env: { PATH: folder(t, files, mode) }, platform: "linux", fs });
    assert.equal(found({ x: "" }, 0o755), true);
    assert.equal(found({ x: "" }, 0o644), false);
    assert.equal(found({ "x/inside": "" }, 0o755), false);
  });

  test("an empty PATH entry does not find a program in the current folder", async (t) => {
    const { isOnPath } = await load();
    const name = WIN ? "here-d3n.exe" : "here-d3n";
    const dir = folder(t, { [name]: "" });
    const before = process.cwd();
    process.chdir(dir);
    try {
      for (const PATH of ["", path.delimiter]) assert.equal(isOnPath("here-d3n", { env: { PATH }, platform: process.platform, fs }), false, JSON.stringify(PATH));
      assert.equal(isOnPath("here-d3n", { env: { PATH: dir }, platform: process.platform, fs }), true);
    } finally {
      process.chdir(before);
    }
  });
});

const PLAN = "docs/specs/2026-12-20-demo/plans/01-demo";

/** Every file outside .git, with its text. */
const snapshot = (root) =>
  Object.fromEntries(
    listFilesRecursive(root)
      .map((f) => [toPosix(path.relative(root, f)), f])
      .filter(([rel]) => !rel.startsWith(".git/"))
      .map(([rel, f]) => [rel, fs.readFileSync(f, "utf8")])
  );

function setConfig(root, config) {
  fs.mkdirSync(path.join(root, ".swarm"), { recursive: true });
  fs.writeFileSync(path.join(root, ".swarm", "config.json"), JSON.stringify({ schema: "d3n-swarm/config@1", ...config }));
}

function repo(t, { pkg = null, tasks = [task(["src/**"])], verify, config } = {}) {
  const { repoRoot } = makeTempRepo(t, {
    packageJson: null,
    plan: makePlanObject({ tasks, ...(verify ? { verify: { test: verify } } : {}) }),
    ...(pkg === null ? {} : { extraFiles: { "package.json": typeof pkg === "string" ? pkg : JSON.stringify(pkg) } }),
    withSpecJson: makeSpecObject()
  });
  if (config) setConfig(repoRoot, config);
  const run = (...args) => runSwarmCli(args, { cwd: repoRoot });
  return {
    repoRoot,
    start: (...flags) => run("start", PLAN, "--as", "claude", ...flags),
    check: (...flags) => run("plan", "check", PLAN, ...flags),
    specCheck: () => run("spec", "check", "docs/specs/2026-12-20-demo", "--json")
  };
}

function refused(r, text) {
  const before = snapshot(r.repoRoot);
  const res = r.start("--json");
  assert.equal(res.status, 2, res.stdout || res.stderr);
  assert.deepEqual(res.json, {
    ok: false,
    code: "E_PLAN_INVALID",
    rule: "R-033",
    message: "No usable test command",
    details: { errors: [{ path: "verify.test", message: text }] }
  });
  const plain = r.start();
  assert.equal(plain.status, 2);
  assert.ok(plain.stderr.split("\n").includes(`verify.test: ${text}`), plain.stderr);
  assert.deepEqual(snapshot(r.repoRoot), before, "nothing may be written");
  for (const dir of ["current", "auto"]) assert.equal(fs.existsSync(path.join(r.repoRoot, ".swarm", dir)), false, dir);
}

describe("AC-1, AC-2: start", () => {
  test("AC-1 (TC-01): no command and no package.json is refused, and nothing is created", (t) => {
    const r = repo(t);
    refused(r, NO_SCRIPT);
    assert.equal(fs.existsSync(path.join(r.repoRoot, ".swarm")), false);
  });

  test("AC-1 (TC-01): the same with autonomy full: no run and no baseline", (t) => {
    refused(repo(t, { config: { autonomy: "full" } }), NO_SCRIPT);
  });

  test("AC-1 (TC-02): the npm placeholder is refused", (t) => {
    refused(repo(t, { pkg: { scripts: { test: 'echo "Error: no test specified" && exit 1' } } }), NO_SCRIPT);
  });

  test("AC-1 (TC-04): a missing program of the plan", (t) => {
    refused(repo(t, { pkg: SCRIPT, verify: [MISSING], config: { verify: { test: [process.execPath] } } }), notFound(MISSING, "plan.json"));
  });

  test("AC-1 (TC-04): a missing program of the config", (t) => {
    refused(repo(t, { pkg: SCRIPT, config: { verify: { test: [MISSING] } } }), notFound(MISSING, ".swarm/config.json"));
  });

  for (const [name, opts] of [
    ["AC-2 (TC-02): a real test script", { pkg: SCRIPT }],
    ["AC-2 (TC-03): a task that owns package.json", { tasks: [task(["src/**", "package.json"])] }],
    ["AC-2 (TC-05): a program path that does not exist", { verify: [".venv/bin/python", "-m", "pytest"] }],
    ["AC-2: a bare program on PATH", { config: { verify: { test: ["node", "--test"] } } }]
  ]) {
    test(`${name} starts`, (t) => {
      const r = repo(t, opts);
      const res = r.start("--json");
      assert.equal(res.status, 0, res.stdout || res.stderr);
      assert.equal((res.json.warnings ?? []).some((w) => w.kind === "no-test-command"), false);
      assert.equal(fs.existsSync(path.join(r.repoRoot, ".swarm", "current", "run.json")), true);
    });
  }

  test("AC-1: the other checks come first: a dirty tree", (t) => {
    const r = repo(t);
    fs.writeFileSync(path.join(r.repoRoot, "stray.txt"), "x");
    assert.equal(r.start("--json").json?.code, "E_BAD_BASE");
  });

  test("AC-1: the other checks come first: E_BUNDLE_WRITE", async (t) => {
    const r = repo(t);
    const bundleRoot = path.join(r.repoRoot, "bundle");
    for (const item of ["models.json", "scripts", "spec"]) fs.cpSync(path.join(REPO_ROOT, item), path.join(bundleRoot, item), { recursive: true });
    gitRun(r.repoRoot, ["add", "-A"]);
    gitRun(r.repoRoot, ["commit", "-qm", "bundle"]);
    const res = await startCmd.run([PLAN, "--as", "claude"], makeCmdCtx(r.repoRoot, { bundleRoot }));
    assert.equal(res.result.code, "E_BUNDLE_WRITE", JSON.stringify(res.result));
  });
});

describe("AC-3 (TC-06): plan check warns, spec check does not", () => {
  test("AC-3: one no-test-command warning and exit 0, then none after a repair", (t) => {
    const r = repo(t);
    const res = r.check("--json");
    assert.equal(res.status, 0, res.stdout || res.stderr);
    assert.deepEqual(res.json.warnings.filter((w) => w.kind === "no-test-command"), [{ kind: "no-test-command", message: NO_SCRIPT }]);
    const plain = r.check();
    assert.equal(plain.status, 0, plain.stderr);
    assert.ok(plain.stdout.includes("no-test-command") && plain.stdout.includes(NO_SCRIPT), plain.stdout);

    const spec = r.specCheck();
    assert.equal(spec.status, 0, spec.stdout || spec.stderr);
    assert.equal(spec.stdout.includes("no-test-command"), false, spec.stdout);

    setConfig(r.repoRoot, { verify: { test: ["node", "--test"] } });
    assert.equal(r.check("--json").json.warnings.some((w) => w.kind === "no-test-command"), false);
    const started = r.start("--json");
    assert.equal(started.status, 0, started.stdout || started.stderr);
    assert.equal(started.json.warnings.some((w) => w.kind === "no-test-command"), false);
  });

  test("AC-3: a missing program of the plan is warned about too", (t) => {
    const r = repo(t, { pkg: SCRIPT, verify: [MISSING] });
    const res = r.check("--json");
    assert.equal(res.status, 0, res.stdout || res.stderr);
    assert.deepEqual(res.json.warnings.filter((w) => w.kind === "no-test-command"), [{ kind: "no-test-command", message: notFound(MISSING, "plan.json") }]);
  });
});
