import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { localBundleDir } from "../../scripts/install.mjs";
import { REPO_ROOT, gitRun, makeTempDir, makeTempRepo } from "./helpers.mjs";

const PKG = "@d3nhatv0lam/agent-swarm";
const OLD = "1.0.0";
const NEW = "9.9.9";
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const setVersion = (file, version) => fs.writeFileSync(file, JSON.stringify({ ...readJson(file), version }));

let src; // copies of this repo: src/1.0.0 is installed first, src/9.9.9 is "the latest on npm"

before(() => {
  src = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "swarm-update-src-")));
  for (const version of [OLD, NEW]) {
    for (const item of fs.readdirSync(REPO_ROOT)) {
      if ([".git", ".swarm", "node_modules", "tests", "docs", "benchmarks"].includes(item)) continue;
      fs.cpSync(path.join(REPO_ROOT, item), path.join(src, version, item), { recursive: true });
    }
    for (const manifest of ["package.json", "plugin.json"]) setVersion(path.join(src, version, manifest), version);
  }
});
after(() => fs.rmSync(src, { recursive: true, force: true }));

// `npm` and `npx` on PATH are fakes that log the call; the fake npx starts the real installer.
const FAKE = `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path"), { spawnSync } = require("node:child_process");
const s = JSON.parse(fs.readFileSync(process.env.FAKE_STATE, "utf8"));
const tool = path.basename(process.argv[1]), args = process.argv.slice(2), call = [tool, ...args].join(" ");
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ call, cwd: process.cwd() }) + "\\n");
if (s.failOn && call.startsWith(s.failOn)) { console.error("EACCES boom"); process.exit(1); }
if (s.ignore && call.startsWith(s.ignore)) process.exit(0);
if (args[0] === "view") console.log(s.latest);
if (args[0] === "root") console.log(s.npmRoot);
if (args[0] === "install") {
  const f = path.join(s.npmRoot, "${PKG}", "package.json");
  fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, "utf8")), version: s.latest }));
}
if (tool === "npx") process.exit(spawnSync(process.execPath, [s.installer, ...args.slice(2)], { stdio: "inherit" }).status);
`;

function setup(t, { npmCli, latest = NEW, ...state } = {}) {
  const repo = fs.realpathSync(makeTempRepo(t).repoRoot);
  const home = fs.realpathSync(makeTempDir(t, "swarm-home-"));
  const npmRoot = path.join(home, "npm", "node_modules");
  let cli = path.join(src, OLD, "scripts", "swarm.mjs");
  if (npmCli) {
    const root = path.join(npmRoot, PKG);
    fs.cpSync(path.join(src, OLD), root, { recursive: true });
    setVersion(path.join(root, "package.json"), npmCli);
    cli = path.join(root, "scripts", "swarm.mjs");
  }
  const bin = path.join(home, "bin");
  fs.mkdirSync(bin);
  for (const tool of ["npm", "npx"]) fs.writeFileSync(path.join(bin, tool), FAKE, { mode: 0o755 });
  const log = path.join(home, "log");
  const stateFile = path.join(home, "state.json");
  const setState = (extra = {}) =>
    fs.writeFileSync(stateFile, JSON.stringify({ latest, npmRoot, installer: path.join(src, NEW, "scripts", "install.mjs"), ...extra }));
  setState(state);
  const env = { ...process.env, HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH}`, FAKE_LOG: log, FAKE_STATE: stateFile };
  const install = (...args) => {
    const res = spawnSync(process.execPath, [path.join(src, OLD, "scripts", "install.mjs"), "-y", ...args], { cwd: home, encoding: "utf8", env });
    assert.equal(res.status, 0, res.stderr);
  };
  const run = ({ cwd = repo, args = ["--json"], extraEnv = {} } = {}) => {
    fs.writeFileSync(log, "");
    const res = spawnSync(process.execPath, [cli, "update", ...args], { cwd, encoding: "utf8", env: { ...env, ...extraEnv } });
    const calls = fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    return { ...res, json: args.includes("--json") ? JSON.parse(res.stdout) : null, calls: calls.map((c) => c.call), cwds: calls.map((c) => c.cwd) };
  };
  const worktree = (name) => {
    const dir = path.join(home, name);
    gitRun(repo, ["worktree", "add", "-q", "-b", name, dir]);
    return dir;
  };
  return {
    repo, home, install, run, setState, worktree,
    agyDest: path.join(home, ".gemini", "config", "plugins", "agent-swarm"),
    claudeDest: path.join(home, ".agents", "plugins", "agent-swarm"),
    localDest: (project) => localBundleDir(home, project),
    settings: path.join(home, ".claude", "settings.json")
  };
}

const versionAt = (dest) => readJson(path.join(dest, ".installed-meta.json")).version;
const startRun = (dir) => fs.mkdirSync(path.join(dir, ".swarm", "current"), { recursive: true });
const VIEW = `npm view ${PKG}@latest version`;
const GLOBAL_CLAUDE = ["--global", "--harness", "claude"];

describe("d3n-swarm update", { skip: process.platform === "win32" && "the fake npm and npx are POSIX scripts" }, () => {
  test("updates a global install to the exact latest version; npm runs in the home folder and never on stdout", (t) => {
    const s = setup(t);
    s.install(...GLOBAL_CLAUDE);
    const res = s.run();
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(res.calls, [VIEW, `npx --yes ${PKG}@${NEW} --update --global --dest ${s.claudeDest} --harness claude`]);
    assert.deepEqual(new Set(res.cwds), new Set([s.home]), "a repository's .npmrc must not apply");
    assert.deepEqual(res.json.installs, [{ target: "global", dest: s.claudeDest, from: OLD, to: NEW, harnesses: ["claude"] }]);
    assert.equal(versionAt(s.claudeDest), NEW);
    assert.match(res.stderr, /INSTALLED/);
  });

  test("plain output names every install and asks to restart agent sessions", (t) => {
    const s = setup(t);
    s.install(...GLOBAL_CLAUDE);
    const first = s.run({ args: [] });
    assert.match(first.stdout, /^global: 1\.0\.0 -> 9\.9\.9 .*\[claude\]$/m);
    assert.match(first.stdout, /Restart open agent sessions/);
    const second = s.run({ args: [] });
    assert.match(second.stdout, /^global: Already the latest version \(9\.9\.9\)\. Reinstalled to make sure hooks and skills are complete\. .*\[claude\]$/m);
    assert.match(second.stdout, /Restart/, "a repair can write hooks without a new version");
  });

  test("never downgrades an install or npm's copy that is newer than npm", (t) => {
    const s = setup(t, { npmCli: "10.0.0" });
    s.install(...GLOBAL_CLAUDE);
    setVersion(path.join(s.claudeDest, ".installed-meta.json"), "10.0.0");
    const res = s.run({ args: [] });
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(res.calls, [VIEW, "npm root -g"]);
    assert.match(res.stdout, /10\.0\.0 \(newer than npm\)/);
    assert.doesNotMatch(res.stdout, /Restart/);
  });

  test("a retry repairs an update that failed after the bundle was replaced", (t) => {
    const s = setup(t);
    s.install(...GLOBAL_CLAUDE);
    fs.writeFileSync(s.settings, "{bad");
    const first = s.run();
    assert.equal(first.json.code, "E_UPDATE_FAILED");
    assert.match(first.json.message, /run the update again/);
    fs.writeFileSync(s.settings, "{}");
    assert.equal(s.run().status, 0);
    assert.match(fs.readFileSync(s.settings, "utf8"), /hook-claude\.mjs/);
  });

  test("updates both global bundles, and one in the Antigravity folder without Antigravity", (t) => {
    const two = setup(t);
    two.install("--global", "--harness", "agy");
    two.install(...GLOBAL_CLAUDE);
    const res = two.run();
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(res.json.installs.map((u) => [u.dest, u.harnesses]), [[two.agyDest, ["agy"]], [two.claudeDest, ["claude"]]]);
    assert.deepEqual([versionAt(two.agyDest), versionAt(two.claudeDest)], [NEW, NEW]);

    const odd = setup(t);
    odd.install(...GLOBAL_CLAUDE, "--dest", odd.agyDest);
    assert.equal(odd.run().status, 0);
    assert.equal(versionAt(odd.agyDest), NEW);
    assert.equal(fs.existsSync(odd.claudeDest), false);
  });

  test("updates the project's local install with the global one, from the root, a subfolder and a linked worktree", (t) => {
    for (const place of ["root", "sub", "worktree"]) {
      const s = setup(t);
      s.install("--local", "--harness", "claude", "--project", s.repo);
      s.install(...GLOBAL_CLAUDE);
      const cwd = { root: () => s.repo, sub: () => path.join(s.repo, "deep", "er"), worktree: () => s.worktree("wt") }[place]();
      fs.mkdirSync(cwd, { recursive: true });
      const res = s.run({ cwd });
      assert.equal(res.status, 0, `${place}: ${res.stderr}`);
      assert.deepEqual(res.json.installs.map((u) => u.target), ["local", "global"], place);
      assert.deepEqual([versionAt(s.localDest(s.repo)), versionAt(s.claudeDest)], [NEW, NEW], place);
    }
  });

  test("finds a local install of a package folder between the current folder and the root", (t) => {
    const s = setup(t);
    const pkgDir = path.join(s.repo, "pkg");
    fs.mkdirSync(path.join(pkgDir, "src"), { recursive: true });
    s.install("--local", "--harness", "claude", "--project", pkgDir);
    assert.equal(s.run({ cwd: path.join(pkgDir, "src") }).status, 0);
    assert.equal(versionAt(s.localDest(pkgDir)), NEW);
  });

  test("leaves other worktrees alone: warns about an old install there, ignores a deleted folder", (t) => {
    const s = setup(t);
    s.install(...GLOBAL_CLAUDE);
    const wt = s.worktree("wt");
    s.install("--local", "--harness", "claude", "--project", wt);
    const res = s.run();
    assert.equal(versionAt(s.localDest(wt)), OLD);
    assert.ok(res.json.warnings.some((w) => w.includes(`local install of ${wt} is still ${OLD}`)), JSON.stringify(res.json.warnings));

    const wtMeta = path.join(s.localDest(wt), ".installed-meta.json");
    setVersion(wtMeta, NEW);
    assert.ok(!s.run().json.warnings.some((w) => w.includes("local install")), "a current one needs no warning");
    setVersion(wtMeta, OLD);

    fs.rmSync(wt, { recursive: true });
    const gone = s.run();
    assert.equal(gone.status, 0, gone.stderr);
    assert.equal(fs.existsSync(wt), false);
    assert.ok(!gone.json.warnings.some((w) => w.includes("local install")));
  });

  test("refuses while a run exists in any worktree, names the folder, and does not call npm", (t) => {
    for (const [runIn, from] of [["repo", "repo"], ["wt", "repo"], ["repo", "wt"]]) {
      const s = setup(t);
      const dirs = { repo: s.repo, wt: s.worktree("wt") };
      startRun(dirs[runIn]);
      const res = s.run({ cwd: dirs[from] });
      assert.equal(res.status, 2, `${runIn} from ${from}`);
      assert.equal(res.json.code, "E_RUN_EXISTS");
      assert.deepEqual(res.calls, []);
      assert.ok(s.run({ cwd: dirs[from], args: [] }).stderr.includes(`the run is in ${dirs[runIn]}`));
    }
  });

  test("sees a run from the folder of a bare repository, and refuses when git cannot answer", (t) => {
    const s = setup(t);
    s.install(...GLOBAL_CLAUDE);
    const top = path.join(s.home, "p");
    gitRun(s.repo, ["clone", "-q", "--bare", s.repo, path.join(top, ".bare")]);
    fs.writeFileSync(path.join(top, ".git"), "gitdir: ./.bare\n");
    gitRun(top, ["worktree", "add", "-q", "-b", "bare-wt", path.join(top, "feat")]);
    assert.equal(s.run({ cwd: top }).status, 0);
    startRun(path.join(top, "feat"));
    assert.equal(s.run({ cwd: top }).json.code, "E_RUN_EXISTS");

    const unsafe = s.run({ extraEnv: { GIT_TEST_ASSUME_DIFFERENT_OWNER: "1" } });
    assert.equal(unsafe.json.code, "E_UPDATE_FAILED");
    assert.match(unsafe.json.message, /Cannot check for active runs/);
    assert.deepEqual(unsafe.calls, []);
  });

  test("works with a leftover worktree folder, a separate git folder and a submodule, and still sees their runs", (t) => {
    const s = setup(t);
    s.install(...GLOBAL_CLAUDE);
    const wt = s.worktree("wt");
    fs.rmSync(path.join(wt, ".git"));
    const leftover = s.run();
    assert.equal(leftover.status, 0, leftover.stdout);
    startRun(wt);
    assert.equal(s.run().json.code, "E_RUN_EXISTS");

    const split = path.join(s.home, "split");
    gitRun(s.home, ["init", "-q", "--separate-git-dir", path.join(s.home, "split.git"), split]);
    const sup = path.join(s.home, "sup");
    gitRun(s.home, ["init", "-q", sup]);
    gitRun(sup, ["-c", "protocol.file.allow=always", "submodule", "add", "-q", s.repo, "sub"]);
    for (const project of [split, path.join(sup, "sub")]) {
      s.install("--local", "--harness", "claude", "--project", project);
      const deep = path.join(project, "deep");
      fs.mkdirSync(deep);
      const res = s.run({ cwd: deep });
      assert.equal(res.status, 0, res.stdout);
      assert.equal(versionAt(s.localDest(project)), NEW, project);
      startRun(project);
      assert.deepEqual(s.run({ cwd: deep }).json.details, { path: project });
    }
  });

  test("keeps the choice of --no-gitignore", (t) => {
    const s = setup(t);
    const ignore = path.join(s.repo, ".gitignore");
    fs.writeFileSync(ignore, "node_modules/\n");
    s.install("--local", "--harness", "claude", "--project", s.repo, "--no-gitignore");
    assert.equal(s.run().status, 0);
    assert.equal(fs.readFileSync(ignore, "utf8"), "node_modules/\n");
  });

  test("works outside a repository", (t) => {
    const s = setup(t);
    s.install(...GLOBAL_CLAUDE);
    assert.equal(s.run({ cwd: s.home }).status, 0);
    assert.equal(versionAt(s.claudeDest), NEW);
  });

  test("with npm install -g, updates npm's copy first, checks it, and stops there when that fails", (t) => {
    const s = setup(t, { npmCli: OLD });
    s.install(...GLOBAL_CLAUDE);
    for (const [state, message] of [[{ failOn: "npm install" }, /exit 1/], [{ ignore: "npm install" }, /still 1\.0\.0/]]) {
      s.setState(state);
      const res = s.run();
      assert.equal(res.json.code, "E_UPDATE_FAILED");
      assert.match(res.json.message, message);
      assert.match(res.json.message, /hooks and skills were not changed/);
      assert.equal(versionAt(s.claudeDest), OLD);
    }
    s.setState({ failOn: "npx" });
    assert.match(s.run().json.message, /Already updated: .*node_modules/);
    s.setState();
    const ok = s.run();
    assert.equal(ok.status, 0, ok.stderr);
    assert.ok(!ok.calls.some((c) => c.startsWith("npm install")), "npm's copy is current by now");
    assert.deepEqual(ok.json.warnings, []);
  });

  test("reports every other failure instead of success", (t) => {
    const cases = [
      ["no install", {}, false, /No agent-swarm installation found here/],
      ["npm offline", { failOn: "npm view" }, true, /Cannot read the latest version from npm: EACCES boom/],
      ["odd version", { latest: "1.0.0; echo x" }, true, /unexpected version/],
      ["installer changes nothing", { ignore: "npx" }, true, /has version 1\.0\.0, not 9\.9\.9/]
    ];
    for (const [name, opts, installed, message] of cases) {
      const s = setup(t, opts);
      if (installed) s.install(...GLOBAL_CLAUDE);
      const res = s.run({ args: [] });
      assert.equal(res.status, 2, name);
      assert.match(res.stderr, message, name);
      assert.equal(res.stdout, "", name);
    }
  });

  test("warns when the d3n-swarm that runs was not updated", (t) => {
    const s = setup(t);
    s.install(...GLOBAL_CLAUDE);
    assert.ok(s.run().json.warnings.some((w) => /this d3n-swarm runs from .* not updated/.test(w)));
  });

  test("rejects unknown arguments without calling npm", (t) => {
    const res = setup(t).run({ args: ["--dry-run"] });
    assert.equal(res.status, 64);
    assert.deepEqual(res.calls, []);
  });
});
