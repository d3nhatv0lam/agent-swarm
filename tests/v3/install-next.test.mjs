/**
 * The installer points to `init` (docs/specs/2026-12-27-project-init/contracts.md, C-08).
 * Plan 02-init: TC-14, TC-15, AC-10.
 */
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { runInstallCli } from "../../scripts/install.mjs";
import { BUNDLE_ITEMS } from "../../scripts/self-update.mjs";
import { installFakeGh } from "./fixtures/fake-gh.mjs";
import { REPO_ROOT, gitRun, makeMockIo, makePlanObject, makeSpecObject, makeTempDir } from "./helpers.mjs";

/** A copy, because installing from the live repo is refused while it has an active run. */
const source = makeTempDir({ after }, "swarm-next-src-");
for (const item of BUNDLE_ITEMS) fs.cpSync(path.join(REPO_ROOT, item), path.join(source, item), { recursive: true });

const WIN = process.platform === "win32";

function setup(t, { git = true } = {}) {
  const home = makeTempDir(t);
  const project = makeTempDir(t);
  if (git) gitRun(project, ["init", "-q"]);
  const bin = makeTempDir(t);
  return { home, project, bin };
}

/** `envPath` holds no d3n-swarm unless a test puts one there. */
async function install(s, args, { envPath = s.bin, ...opts } = {}) {
  let stdout = "";
  let stderr = "";
  const status = await runInstallCli([...args, "--source", source, "--project", s.project], {
    stdout: { write: (x) => { stdout += x; } },
    stderr: { write: (x) => { stderr += x; } },
    homeDir: s.home,
    cwd: s.project,
    envPath,
    isTTY: false,
    checkUpdateImpl: async () => null,
    ...opts
  });
  return { status, stdout, stderr };
}

const LOCAL = ["--local", "--harness", "claude", "-y"];
const GLOBAL = ["--global", "--harness", "claude", "-y"];
const nextLines = (out) => out.split("\n").filter((l) => l.includes("Next:")).map((l) => l.trim());
const notes = (out) => out.split("\n").filter((l) => l.includes("is not a git repository")).map((l) => l.trim());
const bundleOf = (res) => /^INSTALLED (.+?) \(target:/m.exec(res.stdout)?.[1];
const next = (cmd) => `Next: run "${cmd} init" in your project`;
const nodeCmd = (bundle) => `node "${path.join(bundle, "scripts", "swarm.mjs")}"`;
const stubCli = (dir) => {
  const file = path.join(dir, WIN ? "d3n-swarm.cmd" : "d3n-swarm");
  fs.writeFileSync(file, "#!/bin/sh\n");
  fs.chmodSync(file, 0o755);
};
function ok(res) {
  assert.equal(res.status, 0, res.stdout + res.stderr);
  return res;
}

describe("AC-10 (TC-14): the line after a first install", () => {
  test("first install without d3n-swarm → the node command; the same again → no Next:", async (t) => {
    const s = setup(t);
    const first = ok(await install(s, LOCAL));
    assert.deepEqual(nextLines(first.stdout), [next(nodeCmd(bundleOf(first)))]);
    assert.deepEqual(nextLines(ok(await install(s, LOCAL)).stdout), []);
  });

  test("an install of another version is not a first install, and an update is none", async (t) => {
    const s = setup(t);
    const bundle = bundleOf(ok(await install(s, LOCAL)));
    const meta = path.join(bundle, ".installed-meta.json");
    fs.writeFileSync(meta, JSON.stringify({ ...JSON.parse(fs.readFileSync(meta, "utf8")), version: "0.0.1" }));
    assert.deepEqual(nextLines(ok(await install(s, LOCAL)).stdout), []);
    assert.deepEqual(nextLines(ok(await install(s, ["--local", "--update"])).stdout), []);
  });

  test("d3n-swarm on PATH", async (t) => {
    const s = setup(t);
    stubCli(s.bin);
    assert.deepEqual(nextLines(ok(await install(s, LOCAL)).stdout), [next("d3n-swarm")]);
  });

  test("a shim written into a folder on PATH", async (t) => {
    const s = setup(t);
    assert.deepEqual(nextLines(ok(await install(s, [...LOCAL, "--shim-dir", s.bin])).stdout), [next("d3n-swarm")]);
  });

  test("a shim written into a folder that is not on PATH", async (t) => {
    const s = setup(t);
    const res = ok(await install(s, [...LOCAL, "--shim-dir", path.join(s.home, "elsewhere")]));
    assert.deepEqual(nextLines(res.stdout), [next(nodeCmd(bundleOf(res)))]);
  });

  test("dry run, --json and a failed install have no Next:", async (t) => {
    const s = setup(t, { git: false });
    const dry = ok(await install(s, [...LOCAL, "--dry-run"]));
    assert.deepEqual(nextLines(dry.stdout), []);
    fs.writeFileSync(path.join(s.bin, WIN ? "d3n-swarm.cmd" : "d3n-swarm"), "someone else's\n");
    const failed = await install(s, [...LOCAL, "--shim-dir", s.bin]);
    assert.notEqual(failed.status, 0);
    assert.deepEqual(nextLines(failed.stdout), []);

    const other = setup(t);
    const res = ok(await install(other, [...LOCAL, "--json"]));
    assert.equal(JSON.parse(res.stdout).ok, true);
    assert.equal(res.stdout.includes("Next:"), false);
  });

  test("a global install names init, also in a folder without git, and a later local one is a first install", async (t) => {
    const s = setup(t, { git: false });
    const first = ok(await install(s, GLOBAL));
    assert.deepEqual(nextLines(first.stdout), [next(nodeCmd(bundleOf(first)))]);
    assert.deepEqual(notes(first.stdout), []);
    assert.deepEqual(nextLines(ok(await install(s, GLOBAL)).stdout), []);
    gitRun(s.project, ["init", "-q"]);
    const local = ok(await install(s, LOCAL));
    assert.deepEqual(nextLines(local.stdout), [next(nodeCmd(bundleOf(local)))]);
  });

  test("--local in a folder without git → the note; with git → none", async (t) => {
    const s = setup(t, { git: false });
    const res = ok(await install(s, LOCAL));
    assert.deepEqual(notes(res.stdout), [`Note: ${s.project} is not a git repository yet: run git init there first`]);
    assert.equal(nextLines(res.stdout).length, 1);
    assert.deepEqual(notes(ok(await install(setup(t), LOCAL)).stdout), []);
  });

  for (const [name, onPath] of [["the shim folder is on PATH", true], ["no d3n-swarm on PATH", false]]) {
    test(`the closing line of the wizard names the same command: ${name}`, { timeout: 30000 }, async (t) => {
      const s = setup(t);
      const stdin = new PassThrough();
      stdin.isTTY = true;
      stdin.setRawMode = () => stdin;
      // Enter takes every default of the wizard.
      const keys = setInterval(() => stdin.push("\r"), 30);
      t.after(() => clearInterval(keys));
      const shimDir = onPath ? s.bin : path.join(s.home, "elsewhere");
      const res = ok(await install(s, ["--harness", "claude", "--shim-dir", shimDir], { isTTY: true, stdin, platform: process.platform }));
      clearInterval(keys);
      // eslint-disable-next-line no-control-regex
      const text = res.stdout.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
      const cmd = onPath ? "d3n-swarm" : nodeCmd(bundleOf({ stdout: text }) ?? "");
      const closing = text.split("\n").find((l) => l.includes("Done!"));
      assert.ok(closing?.includes(`${cmd} init`), `closing line: ${closing}\n${text}`);
    });
  }
});

test("TC-15: from an empty folder: install, git init, init, commit, start → a run", async (t) => {
  const s = setup(t, { git: false });
  const res = ok(await install(s, LOCAL));
  const bundle = bundleOf(res);
  const root = s.project;
  gitRun(root, ["init", "-q"]);
  gitRun(root, ["symbolic-ref", "HEAD", "refs/heads/main"]);

  const { run } = await import("../../scripts/lib/cmd/init.mjs");
  const answers = [["Write", "y"], ["Share", "n"], ["autonomy", ""], ["Test command", "node --test"], ["not on PATH", ""]];
  const io = makeMockIo([]);
  io.readLine = async (prompt) => answers.find(([word]) => prompt.includes(word))?.[1] ?? "";
  // The checks of init call `gh auth status`: never the real one.
  const gh = installFakeGh({ bin: makeTempDir(t), dir: makeTempDir(t), remote: root });
  const env = { ...process.env, ...gh.env, HOME: s.home, USERPROFILE: s.home, GH_CONFIG_DIR: path.join(s.home, "gh"), AGENT_SWARM_NO_UPDATE_CHECK: "1" };
  delete env.SWARM_ROLE;
  const initialized = await run([], { cwd: root, env, io, bundleRoot: bundle, platform: process.platform });
  assert.equal(initialized.exitCode, 0, JSON.stringify(initialized.result));
  assert.deepEqual(gh.calls().map((c) => c.cmd), ["auth status"], "the stub was asked");

  const planDir = path.join("docs", "specs", "2026-12-20-demo", "plans", "01-demo");
  fs.mkdirSync(path.join(root, planDir), { recursive: true });
  fs.writeFileSync(path.join(root, planDir, "plan.json"), JSON.stringify(makePlanObject({ tasks: [{ id: "t-test", role: "test-agent", globs: ["tests/**"], weight: "normal", deps: [], acs: ["AC-1"] }] })));
  fs.writeFileSync(path.join(root, planDir, "plan.md"), "# Demo\n");
  fs.writeFileSync(path.join(root, planDir, "..", "..", "spec.json"), JSON.stringify(makeSpecObject()));
  gitRun(root, ["add", "-A"]);
  gitRun(root, ["commit", "-qm", "seed"]);
  gitRun(root, ["checkout", "-q", "-b", "feat/first"]);

  const started = spawnSync(process.execPath, [path.join(bundle, "scripts", "swarm.mjs"), "start", planDir, "--as", "claude", "--json"], { cwd: root, env, encoding: "utf8" });
  assert.equal(started.status, 0, started.stdout + started.stderr);
  assert.equal(fs.existsSync(path.join(root, ".swarm", "current", "run.json")), true);
});
