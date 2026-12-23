import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { localBundleDir } from "../../scripts/install.mjs";
import { REPO_ROOT, gitRun, makeTempDir, makeTempRepo } from "./helpers.mjs";

const PKG = "@d3nhatv0lam/agent-swarm";

// The real CLI runs; `npm` and `npx` on PATH are fakes that log their call and do what the real ones would.
const FAKE = `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path");
const s = JSON.parse(fs.readFileSync(process.env.FAKE_STATE, "utf8"));
const tool = path.basename(process.argv[1]), args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ call: [tool, ...args].join(" "), cwd: process.cwd() }) + "\\n");
const setVersion = (f, v) => fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, "utf8")), version: v }));
console.log(tool === "npm" && args[0] === "view" ? s.latest : tool === "npm" && args[0] === "root" ? s.npmRoot : "noise from " + tool);
if (s.failOn && [tool, ...args].join(" ").startsWith(s.failOn)) { console.error("EACCES boom"); process.exit(1); }
if (tool === "npm" && args[0] === "install") setVersion(path.join(s.npmRoot, "${PKG}", "package.json"), s.latest);
if (tool === "npx" && !s.lazy) setVersion(path.join(args.includes("--local") ? s.localDest : s.globalDest, ".installed-meta.json"), s.latest);
`;

function setup(t, { global, local, npmCli, latest = "9.9.9", ...state } = {}) {
  const { repoRoot } = makeTempRepo(t);
  const home = fs.realpathSync(makeTempDir(t, "swarm-home-"));
  const real = fs.realpathSync(repoRoot);
  const globalDest = path.join(home, ".gemini", "config", "plugins", "agent-swarm");
  const localDest = localBundleDir(home, real);
  const npmRoot = path.join(home, "npm", "node_modules");
  const install = (dest, version) => {
    fs.mkdirSync(dest, { recursive: true });
    fs.writeFileSync(path.join(dest, ".installed-meta.json"), JSON.stringify({ version, harnesses: ["claude"] }));
  };
  if (global) install(globalDest, global);
  if (local) install(localDest, local);
  let cli = path.join(REPO_ROOT, "scripts", "swarm.mjs");
  if (npmCli) {
    const root = path.join(npmRoot, PKG);
    fs.mkdirSync(root, { recursive: true });
    fs.cpSync(path.join(REPO_ROOT, "scripts"), path.join(root, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: npmCli, type: "module" }));
    cli = path.join(root, "scripts", "swarm.mjs");
  }
  const bin = path.join(home, "bin");
  fs.mkdirSync(bin);
  for (const tool of ["npm", "npx"]) fs.writeFileSync(path.join(bin, tool), FAKE, { mode: 0o755 });
  const log = path.join(home, "log");
  fs.writeFileSync(log, "");
  fs.writeFileSync(path.join(home, "state.json"), JSON.stringify({ latest, npmRoot, globalDest, localDest, ...state }));
  const run = (args = [], cwd = repoRoot) => {
    const res = spawnSync(process.execPath, [cli, "update", ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH}`, FAKE_LOG: log, FAKE_STATE: path.join(home, "state.json") }
    });
    const calls = fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    return { ...res, json: args.includes("--json") ? JSON.parse(res.stdout) : null, calls: calls.map((c) => c.call), cwds: calls.map((c) => c.cwd) };
  };
  return { repoRoot, real, home, globalDest, localDest, run };
}

const VIEW = `npm view ${PKG}@latest version`;

describe("d3n-swarm update", { skip: process.platform === "win32" && "the fake npm and npx are POSIX scripts" }, () => {
  test("updates a global install to the exact latest version, from the home folder", (t) => {
    const s = setup(t, { global: "0.3.0" });
    const res = s.run(["--json"]);
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(res.calls, [VIEW, `npx --yes ${PKG}@9.9.9 --update --global`]);
    assert.deepEqual(new Set(res.cwds), new Set([s.home]), "a repository's .npmrc must not apply");
    assert.equal(res.json.updated, true);
    assert.deepEqual([res.json.from, res.json.to, res.json.target], ["0.3.0", "9.9.9", "global"]);
    assert.match(res.stderr, /noise from npx/, "npm output goes to stderr, so --json stays valid");
  });

  test("plain output names the versions and asks to restart agent sessions", (t) => {
    const res = setup(t, { global: "0.3.0" }).run();
    assert.match(res.stdout, /^updated: 0\.3\.0 -> 9\.9\.9\ntarget: global /);
    assert.match(res.stdout, /Restart open agent sessions/);
  });

  test("changes nothing when the install is current or newer than npm", (t) => {
    for (const version of ["9.9.9", "10.0.0"]) {
      const res = setup(t, { global: version }).run();
      assert.equal(res.status, 0, res.stderr);
      assert.deepEqual(res.calls, [VIEW]);
      assert.match(res.stdout, new RegExp(`^up to date: ${version.replaceAll(".", "\\.")}\n`));
      assert.doesNotMatch(res.stdout, /Restart/);
    }
  });

  test("prefers the project's local install, also from a subfolder and a linked worktree, and reports an old global one", (t) => {
    for (const place of ["root", "sub", "worktree"]) {
      const s = setup(t, { global: "0.2.0", local: "0.3.0" });
      let cwd = s.repoRoot;
      if (place === "sub") fs.mkdirSync((cwd = path.join(s.repoRoot, "deep", "er")), { recursive: true });
      if (place === "worktree") gitRun(s.repoRoot, ["worktree", "add", "-q", "-b", "wt", (cwd = path.join(s.home, "wt"))]);
      const res = s.run(["--json"], cwd);
      assert.equal(res.status, 0, `${place}: ${res.stderr}`);
      assert.equal(res.calls.at(-1), `npx --yes ${PKG}@9.9.9 --update --local --project ${s.real}`, place);
      assert.equal(res.json.dest, s.localDest);
      assert.ok(res.json.warnings.some((w) => /global install is still 0\.2\.0/.test(w)), place);
    }
  });

  test("refuses while a run exists here, in the primary checkout or in a linked worktree, before calling npm", (t) => {
    for (const [runIn, from] of [["root", "root"], ["worktree", "root"], ["root", "worktree"]]) {
      const s = setup(t, { global: "0.3.0" });
      const dirs = { root: s.repoRoot, worktree: path.join(s.home, "wt") };
      gitRun(s.repoRoot, ["worktree", "add", "-q", "-b", "wt", dirs.worktree]);
      fs.mkdirSync(path.join(dirs[runIn], ".swarm", "current"), { recursive: true });
      const res = s.run(["--json"], dirs[from]);
      assert.equal(res.status, 2, `${runIn} from ${from}`);
      assert.equal(res.json.code, "E_RUN_EXISTS");
      assert.deepEqual(res.calls, []);
    }
  });

  test("with npm install -g, updates npm's copy first, and also when only that copy is old", (t) => {
    const both = setup(t, { global: "0.3.0", npmCli: "0.3.0" }).run(["--json"]);
    assert.equal(both.status, 0, both.stderr);
    assert.deepEqual(both.calls, [VIEW, "npm root -g", `npm install -g ${PKG}@9.9.9`, `npx --yes ${PKG}@9.9.9 --update --global`]);
    assert.deepEqual(both.json.warnings, []);

    const cliOnly = setup(t, { global: "9.9.9", npmCli: "0.3.0" }).run(["--json"]);
    assert.equal(cliOnly.calls.at(-1), `npm install -g ${PKG}@9.9.9`);
    assert.deepEqual([cliOnly.json.updated, cliOnly.json.from, cliOnly.json.to], [true, "0.3.0", "9.9.9"]);
  });

  test("a failed npm install -g stops before the hooks and skills change", (t) => {
    const s = setup(t, { global: "0.3.0", npmCli: "0.3.0", failOn: "npm install" });
    const res = s.run();
    assert.equal(res.status, 2);
    assert.match(res.stderr, /E_UPDATE_FAILED.*hooks and skills were not changed/);
    assert.ok(!res.calls.some((c) => c.startsWith("npx")));
  });

  test("reports every other failure instead of success", (t) => {
    const cases = [
      ["no install", {}, /No agent-swarm installation found/],
      ["npm offline", { global: "0.3.0", failOn: "npm view" }, /Cannot read the latest version from npm: EACCES boom/],
      ["odd version", { global: "0.3.0", latest: "1.0.0; echo x" }, /unexpected version/],
      ["installer fails", { global: "0.3.0", failOn: "npx" }, /The installer failed/],
      ["installer changes nothing", { global: "0.3.0", lazy: true }, /installed version is 0\.3\.0, not 9\.9\.9/]
    ];
    for (const [name, opts, message] of cases) {
      const res = setup(t, opts).run();
      assert.equal(res.status, 2, name);
      assert.match(res.stderr, message, name);
      assert.equal(res.stdout, "", name);
    }
  });

  test("warns when the d3n-swarm that runs is not the updated copy", (t) => {
    const res = setup(t, { global: "0.3.0" }).run(["--json"]);
    assert.ok(res.json.warnings.some((w) => /this d3n-swarm runs from .* not updated/.test(w)));
  });

  test("rejects unknown arguments without calling npm", (t) => {
    const res = setup(t, { global: "0.3.0" }).run(["--dry-run"]);
    assert.equal(res.status, 64);
    assert.deepEqual(res.calls, []);
  });
});
