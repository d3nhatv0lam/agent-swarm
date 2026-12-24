import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { installBundle, localBundleDir, runInstallCli } from "../../scripts/install.mjs";
import * as worktreeLib from "../../scripts/lib/worktree.mjs";
import { BUNDLE_ITEMS } from "../../scripts/self-update.mjs";
import { REPO_ROOT, gitRun, makeTempDir } from "./helpers.mjs";

let source; // a copy: this repository has a run while the suite runs under `d3n-swarm verify`

before(() => {
  source = makeTempDir(null, "swarm-runs-src-");
  for (const item of BUNDLE_ITEMS) fs.cpSync(path.join(REPO_ROOT, item), path.join(source, item), { recursive: true });
});
after(() => fs.rmSync(source, { recursive: true, force: true }));

function initRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  gitRun(dir, ["init", "-q"]);
  gitRun(dir, ["commit", "-q", "--allow-empty", "-m", "seed"]);
  return dir;
}

/** One folder that holds everything an install could write: a home, a shim folder, a repository and its linked worktree. */
function setup(t) {
  const base = makeTempDir(t, "swarm-runs-");
  const at = (...parts) => path.join(base, ...parts);
  fs.mkdirSync(at("home"));
  const repo = initRepo(at("repo"));
  gitRun(repo, ["worktree", "add", "-q", "-b", "wt", at("wt")]);
  return { base, at, home: at("home"), bin: at("bin"), repo, wt: at("wt") };
}

const mkdir = (dir) => {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
const startRun = (dir) => mkdir(path.join(dir, ".swarm", "current"));
const endRun = (dir) => fs.rmSync(path.join(dir, ".swarm"), { recursive: true });
const LOCAL = ["--local", "--harness", "claude"];
const GLOBAL = ["--global", "--harness", "claude"];
const agyDest = (home) => path.join(home, ".gemini", "config", "plugins", "agent-swarm");
const neutralDest = (home) => path.join(home, ".agents", "plugins", "agent-swarm");
const isBundle = (dir) => fs.existsSync(path.join(dir, "scripts", "swarm.mjs"));

async function install(s, args, { cwd = s.base, homeDir = s.home, ...opts } = {}) {
  let stdout = "";
  let stderr = "";
  const status = await runInstallCli([...args, "--source", source, "--shim-dir", s.bin], {
    stdout: { write: (x) => { stdout += x; } },
    stderr: { write: (x) => { stderr += x; } },
    isTTY: false,
    cwd,
    homeDir,
    ...opts
  });
  return { status, stdout, stderr };
}

/** The same in a process of its own, for tests that change its environment. */
function installProcess(s, args, { cwd = s.base, env = {}, timeout } = {}) {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !("PATH" in env && key.toUpperCase() === "PATH")));
  return spawnSync(process.execPath, [path.join(REPO_ROOT, "scripts", "install.mjs"), ...args, "--source", source, "--shim-dir", s.bin], {
    cwd,
    encoding: "utf8",
    timeout,
    env: { ...inherited, HOME: s.home, USERPROFILE: s.home, ...env }
  });
}

/** Path -> content of everything below `dir`, without git's own folders: git may refresh its index at any time. */
function contents(dir) {
  const found = new Map();
  const walk = (folder) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isSymbolicLink()) found.set(full, `link ${fs.readlinkSync(full)}`);
      else if (!entry.isDirectory()) found.set(full, createHash("sha256").update(fs.readFileSync(full)).digest("hex"));
      else if (entry.name !== ".git") {
        found.set(full, "folder");
        walk(full);
      }
    }
  };
  walk(dir);
  return found;
}

async function assertRefused(s, args, { via = install, error, label = args.join(" "), ...opts }) {
  const was = contents(s.base);
  const res = await via(s, [...args, "--json"], opts);
  const is = contents(s.base);
  assert.equal(res.status, 2, `${label}: ${res.stdout}${res.stderr}`);
  const json = JSON.parse(res.stdout);
  assert.equal(json.ok, false, label);
  for (const part of error) {
    assert.ok(part instanceof RegExp ? part.test(json.error) : json.error.includes(part), `${label}: expected ${part} in: ${json.error}`);
  }
  assert.deepEqual([...new Set([...was.keys(), ...is.keys()])].filter((file) => was.get(file) !== is.get(file)), [], `${label}: must write nothing`);
}

async function assertInstalls(s, args, { via = install, dest, label = args.join(" "), ...opts }) {
  const res = await via(s, [...args, "--json"], opts);
  assert.equal(res.status, 0, `${label}: ${res.stdout}${res.stderr}`);
  const json = JSON.parse(res.stdout);
  assert.equal(json.ok, true, label);
  assert.equal(json.dest, dest, label);
  assert.equal(isBundle(dest), !args.includes("--dry-run"), label);
}

const runIn = (dir) => [dir, ".swarm/current", "close or abort"];
const INSIDE_REPO = [/repository/i];

describe("AC-1: a run in any worktree of the repository", () => {
  const places = [
    ["in the project", (s) => ({ project: s.repo, busy: s.repo, cwd: s.repo })],
    ["in the primary worktree, for a project in a linked one", (s) => ({ project: s.wt, busy: s.repo, args: ["--project", s.wt] })],
    ["in a linked worktree, for a project in the primary one", (s) => ({ project: s.repo, busy: s.wt, cwd: s.repo })],
    ["seen from a subfolder", (s) => ({ project: mkdir(path.join(s.repo, "deep", "er")), busy: s.repo, cwd: path.join(s.repo, "deep", "er") })],
    ["seen from a project folder that does not exist", (s) => ({ project: path.join(s.repo, "new-folder"), busy: s.repo, args: ["--project", path.join(s.repo, "new-folder")] })]
  ];
  for (const [name, place] of places) {
    test(`TC-01: refuses every install and update with a run ${name}, and installs without it`, async (t) => {
      const s = setup(t);
      const { project, busy, args = [], cwd } = place(s);
      const refuseAll = async (when) => {
        for (const mode of [
          LOCAL,
          GLOBAL,
          ["--update", "--local"],
          ["--update", "--global"],
          ["--update"],
          ["--update", ...GLOBAL, "--dest", neutralDest(s.home)] // the call of `d3n-swarm update`
        ]) {
          for (const dry of [[], ["--dry-run"]]) {
            const all = ["-y", ...mode, ...dry, ...args];
            await assertRefused(s, all, { cwd, error: runIn(busy), label: `${when}: ${all.join(" ")}` });
          }
        }
      };
      startRun(busy);
      await refuseAll("nothing installed yet");

      endRun(busy);
      await assertInstalls(s, [...LOCAL, ...args], { cwd, dest: localBundleDir(s.home, project) });
      await assertInstalls(s, [...GLOBAL, ...args], { cwd, dest: neutralDest(s.home) });

      startRun(busy);
      await refuseAll("installed before");
    });
  }

  test("TC-01: the real command exits with 2 and prints the worktree on stderr", (t) => {
    const s = setup(t);
    startRun(s.wt);
    const res = installProcess(s, GLOBAL, { cwd: s.repo });
    assert.equal(res.status, 2, res.stderr);
    for (const part of runIn(s.wt)) assert.ok(res.stderr.includes(part), `${part} in: ${res.stderr}`);
    assert.deepEqual(fs.readdirSync(s.home), []);
  });

  test("installBundle checks for itself, and returns the refusal", (t) => {
    const s = setup(t);
    startRun(s.wt);
    for (const target of ["local", "global"]) {
      const res = installBundle({ sourceRoot: source, projectRoot: s.repo, homeDir: s.home, target, harnesses: ["claude"] });
      assert.equal(res.ok, false, target);
      for (const part of runIn(s.wt)) assert.ok(res.error.includes(part), `${target}: ${part} in: ${res.error}`);
    }
    assert.deepEqual(fs.readdirSync(s.home), []);
  });

  test("refuses before it looks for a harness, but a usage error still exits with 1", async (t) => {
    const s = setup(t);
    startRun(s.repo);
    for (const scope of ["--local", "--global"]) await assertRefused(s, ["-y", scope], { cwd: s.repo, error: runIn(s.repo) });
    for (const [args, message] of [
      [["--bogus"], /Unknown argument/],
      [["--local", "--global"], /Conflicting flags/],
      [["--dest"], /Missing value/],
      [["--local", "--harness", "agy"], /only supported for global/],
      [["--global", "--harness", "generic"], /only supported for local/]
    ]) {
      const res = await runInstallCli([...args, "--json"], {
        cwd: s.repo,
        homeDir: s.home,
        stdout: { write: (x) => assert.match(JSON.parse(x).error, message) },
        stderr: { write() {} }
      });
      assert.equal(res, 1, args.join(" "));
    }
  });

  test("with the wizard, only the folder chosen there counts", async (t) => {
    const s = setup(t);
    startRun(s.repo);
    const clean = mkdir(s.at("clean"));
    const wizard = (projectRoot, target = "local") => ({ isTTY: true, wizardRunner: async () => ({ aborted: false, target, projectRoot, harnesses: ["claude"] }) });

    const chosen = await install(s, [], { cwd: s.repo, ...wizard(clean) });
    assert.equal(chosen.status, 0, chosen.stderr);
    assert.equal(isBundle(localBundleDir(s.home, clean)), true);

    const cancelled = await install(s, [], { cwd: s.repo, isTTY: true, wizardRunner: async () => ({ aborted: true }) });
    assert.equal(cancelled.status, 0, cancelled.stderr);

    for (const target of ["local", "global"]) {
      const was = contents(s.base);
      const busy = await install(s, [], { cwd: clean, ...wizard(s.repo, target) });
      assert.equal(busy.status, 2, target);
      for (const part of runIn(s.repo)) assert.ok(busy.stderr.includes(part), `${target}: ${part} in: ${busy.stderr}`);
      assert.deepEqual(contents(s.base), was, target);
    }
  });

  test("TC-02: a run in an unrelated repository does not matter, also when the command starts there", async (t) => {
    const s = setup(t);
    const other = initRepo(s.at("other"));
    startRun(other);
    await assertInstalls(s, [...LOCAL, "--project", s.repo], { cwd: other, dest: localBundleDir(s.home, s.repo) });
    await assertInstalls(s, [...GLOBAL, "--project", s.repo], { cwd: other, dest: neutralDest(s.home) });
    await assertRefused(s, [...GLOBAL, "--project", other], { cwd: s.repo, error: runIn(other) });
  });

  test("a linked worktree whose folder was deleted does not stop an install", async (t) => {
    const s = setup(t);
    fs.rmSync(s.wt, { recursive: true });
    await assertInstalls(s, GLOBAL, { cwd: s.repo, dest: neutralDest(s.home) });
  });
});

describe("AC-1, AC-3: a project path that is no folder", () => {
  test("a path at or below a file belongs to the repository around the file", async (t) => {
    const s = setup(t);
    const file = path.join(s.repo, "file.txt");
    fs.writeFileSync(file, "text");
    for (const project of [file, path.join(file, "x")]) {
      await assertInstalls(s, [...GLOBAL, "--project", project, "--dry-run"], { dest: neutralDest(s.home) });
      startRun(s.wt);
      for (const mode of [LOCAL, GLOBAL]) await assertRefused(s, [...mode, "--project", project], { error: runIn(s.wt) });
      endRun(s.wt);
    }
  });

  test("a path at or below a file outside a repository does not stop a global install", async (t) => {
    const s = setup(t);
    fs.writeFileSync(s.at("file.txt"), "text");
    for (const project of [s.at("file.txt"), s.at("file.txt", "x")]) {
      await assertInstalls(s, [...GLOBAL, "--project", project, "--dry-run"], { dest: neutralDest(s.home) });
    }
  });

  test("a path whose root does not exist ends the installer", (t) => {
    const s = setup(t);
    let project;
    const env = {};
    if (process.platform === "win32") {
      const letter = [..."ZYXWVUTSRQPONMLKJIHGFED"].find((l) => !fs.existsSync(`${l}:\\`));
      assert.ok(letter, "needs an unused drive letter");
      project = `${letter}:\\work\\app`;
    } else {
      // "/" always exists here, so a preload says that it does not, as existsSync says of a missing drive.
      const preload = 'import fs from "node:fs"; const real = fs.existsSync; fs.existsSync = (p) => p !== "/" && real(p);';
      env.NODE_OPTIONS = `--import=data:text/javascript,${encodeURIComponent(preload)}`;
      project = "/swarm-no-such-folder/app";
    }
    const res = installProcess(s, [...GLOBAL, "--project", project, "--dry-run", "--json"], { env, timeout: 15000 });
    assert.equal(res.error, undefined, "must end by itself");
    assert.ok([0, 2].includes(res.status), `${res.status}: ${res.stderr}`);
    assert.equal(JSON.parse(res.stdout).ok, res.status === 0);
    assert.deepEqual(fs.readdirSync(s.home), []);
  });
});

describe("AC-2: git cannot list the worktrees", () => {
  const MODES = [LOCAL, GLOBAL, [...GLOBAL, "--dry-run"], ["--update", "--global"]];

  test("TC-03: a repository with a broken .git/config is refused with the message of git, and works once it is repaired", async (t) => {
    const s = setup(t);
    const config = path.join(s.repo, ".git", "config");
    const good = fs.readFileSync(config);
    fs.writeFileSync(config, "[broken\n");
    for (const mode of MODES) await assertRefused(s, mode, { cwd: s.repo, error: [/bad config line 1/] });
    fs.writeFileSync(config, good);
    await assertInstalls(s, GLOBAL, { cwd: s.repo, dest: neutralDest(s.home) });
  });

  test("TC-03: a .git file that points to a missing folder, or is no git file, is refused with the message of git", async (t) => {
    const s = setup(t);
    for (const [name, text] of [["moved", `gitdir: ${s.at("gone", ".git")}\n`], ["garbage", "garbage\n"]]) {
      const project = mkdir(s.at(name));
      fs.writeFileSync(path.join(project, ".git"), text);
      const own = spawnSync("git", ["worktree", "list", "--porcelain"], { cwd: project, encoding: "utf8", env: { ...process.env, LC_ALL: "C" } });
      assert.equal(own.status, 128, own.stderr);
      // git before 2.56 reports a missing folder like no repository at all, which the plan leaves out of scope.
      if (name === "moved" && /not a git repository/i.test(own.stderr)) continue;
      for (const mode of MODES) await assertRefused(s, mode, { cwd: project, error: [own.stderr.trim()], label: `${name}: ${mode.join(" ")}` });
    }
  });

  test("a repository of another user is refused, because it may hide a run", async (t) => {
    const s = setup(t);
    await assertRefused(s, GLOBAL, { via: installProcess, cwd: s.repo, env: { GIT_TEST_ASSUME_DIFFERENT_OWNER: "1" }, error: [/dubious ownership/] });
  });
});

describe("AC-3: without a repository or without git", () => {
  test("TC-04: outside a repository installs work, and a run counts only in the project folder itself", async (t) => {
    const s = setup(t);
    const plain = mkdir(s.at("plain"));
    const missing = s.at("not", "there", "yet");
    await assertInstalls(s, LOCAL, { cwd: plain, dest: localBundleDir(s.home, plain) });
    await assertInstalls(s, [...LOCAL, "--project", missing], { dest: localBundleDir(s.home, missing) });
    await assertInstalls(s, GLOBAL, { cwd: plain, dest: neutralDest(s.home) });

    startRun(plain);
    for (const mode of [LOCAL, GLOBAL, ["--update", "--local"], ["--update", "--global"], [...GLOBAL, "--dry-run"]]) {
      await assertRefused(s, mode, { cwd: plain, error: runIn(plain) });
    }
    const sub = mkdir(path.join(plain, "sub"));
    await assertInstalls(s, LOCAL, { cwd: sub, dest: localBundleDir(s.home, sub) });
  });

  test("TC-04: without git on PATH installs work, and a run in the project folder is still refused", async (t) => {
    const s = setup(t);
    const env = { PATH: mkdir(s.at("empty")) };
    assert.equal(spawnSync("git", ["--version"], { cwd: s.base, env }).error?.code, "ENOENT");
    const opts = { via: installProcess, env };
    const missing = path.join(s.repo, "new-folder");
    await assertInstalls(s, LOCAL, { ...opts, cwd: s.repo, dest: localBundleDir(s.home, s.repo) });
    await assertInstalls(s, GLOBAL, { ...opts, cwd: s.repo, dest: neutralDest(s.home) });
    await assertInstalls(s, [...LOCAL, "--project", missing], { ...opts, dest: localBundleDir(s.home, missing) });
    startRun(s.repo);
    for (const mode of [LOCAL, GLOBAL]) await assertRefused(s, mode, { ...opts, cwd: s.repo, error: runIn(s.repo) });
  });
});

describe("AC-4: --dest and the repository of the project", () => {
  test("TC-05: refuses a --dest in any worktree, for local and global installs", async (t) => {
    const s = setup(t);
    const pkg = mkdir(path.join(s.repo, "pkg"));
    // So that the check for foreign content does not refuse the roots first.
    for (const root of [s.repo, s.wt]) fs.writeFileSync(path.join(root, "plugin.json"), '{"name":"agent-swarm"}');
    const link = s.at("link");
    fs.symlinkSync(s.repo, link, "junction");
    const linkToSub = s.at("link-to-sub");
    fs.symlinkSync(mkdir(path.join(s.repo, "empty")), linkToSub, "junction");
    for (const scope of [LOCAL, GLOBAL]) {
      for (const project of [s.repo, pkg]) {
        for (const dest of [
          path.join(s.repo, "x"),
          path.join(s.repo, "x", "y", "z"),
          neutralDest(s.repo),
          path.join(s.wt, "x"),
          s.repo,
          s.wt,
          path.join(link, "x"),
          linkToSub
        ]) {
          await assertRefused(s, [...scope, "--project", project, "--dest", dest], { error: INSIDE_REPO });
        }
      }
    }
    await assertRefused(s, [...GLOBAL, "--dest", "x"], { cwd: s.repo, error: INSIDE_REPO });
    await assertRefused(s, [...GLOBAL, "--dest", path.join(s.repo, "x"), "--dry-run"], { cwd: s.repo, error: INSIDE_REPO });
    await assertRefused(s, [...GLOBAL, "--dest", path.join(s.repo, "x")], { cwd: s.wt, error: INSIDE_REPO });
  });

  test("TC-05: the wizard and installBundle refuse a --dest in the repository too", async (t) => {
    const s = setup(t);
    const pkg = mkdir(path.join(s.repo, "pkg"));
    const clean = mkdir(s.at("clean"));
    const inside = path.join(s.repo, "x");
    const outside = s.at("outside");
    for (const target of ["local", "global"]) {
      const wizardRunner = async () => ({ aborted: false, target, projectRoot: pkg, harnesses: ["claude"] });
      const direct = (dest) => installBundle({ sourceRoot: source, projectRoot: pkg, homeDir: s.home, target, dest, harnesses: ["claude"], dryRun: dest === outside });
      const was = contents(s.base);

      const chosen = await install(s, ["--dest", inside], { cwd: clean, isTTY: true, wizardRunner });
      assert.equal(chosen.status, 2, `${target}: ${chosen.stdout}`);
      assert.match(chosen.stderr, /repository/i, target);
      const refused = direct(inside);
      assert.equal(refused.ok, false, target);
      assert.match(refused.error, /repository/i, target);

      const accepted = await install(s, ["--dest", outside, "--dry-run"], { cwd: clean, isTTY: true, wizardRunner });
      assert.equal(accepted.status, 0, `${target}: ${accepted.stderr}`);
      assert.equal(direct(outside).ok, true, target);
      assert.deepEqual(contents(s.base), was, `${target}: must write nothing`);
    }
  });

  test("TC-05: accepts a --dest next to the repository, also when its name begins like it", async (t) => {
    const s = setup(t);
    for (const scope of [LOCAL, GLOBAL]) {
      const tools = s.at(`repo-tools${scope[0]}`);
      await assertInstalls(s, [...scope, "--dest", tools], { cwd: s.repo, dest: tools });
      const wtTools = s.at("wt-tools", "x");
      await assertInstalls(s, [...scope, "--dest", wtTools, "--dry-run"], { cwd: s.repo, dest: wtTools });
    }
  });

  test("TC-06: accepts the default global folders when the home folder is a git repository, and no other folder in it", async (t) => {
    const s = setup(t);
    initRepo(s.home);
    const app = mkdir(path.join(s.home, "work", "app"));
    for (const cwd of [s.home, app]) {
      for (const dest of [agyDest(s.home), neutralDest(s.home)]) {
        for (const harness of ["agy", "claude"]) {
          await assertInstalls(s, ["--global", "--harness", harness, "--dest", dest, "--dry-run"], { cwd, dest });
        }
      }
      await assertInstalls(s, [...GLOBAL, "--dry-run"], { cwd, dest: neutralDest(s.home) });
      for (const other of [path.join(s.home, ".agents", "plugins", "other"), path.join(neutralDest(s.home), "x"), path.join(s.home, "x")]) {
        await assertRefused(s, [...GLOBAL, "--dest", other], { cwd, error: INSIDE_REPO });
      }
    }
    await assertInstalls(s, [...LOCAL, "--dry-run"], { cwd: app, dest: localBundleDir(s.home, app) });

    for (const dest of [agyDest(s.home), neutralDest(s.home)]) {
      await assertInstalls(s, [...GLOBAL, "--dest", dest], { cwd: app, dest });
      await assertInstalls(s, ["--update", ...GLOBAL, "--dest", dest], { cwd: app, dest });
    }
    startRun(s.home);
    await assertRefused(s, [...GLOBAL, "--dest", neutralDest(s.home)], { cwd: app, error: runIn(s.home) });
  });

  test("TC-06: accepts the default global folder through a home folder that is a symlink", async (t) => {
    const s = setup(t);
    initRepo(s.home);
    const homeLink = s.at("home-link");
    fs.symlinkSync(s.home, homeLink, "junction");
    const dest = neutralDest(homeLink);
    await assertInstalls(s, [...GLOBAL, "--dest", dest, "--dry-run"], { cwd: s.home, homeDir: homeLink, dest });
  });
});

describe("AC-4: a default global folder behind a link", () => {
  test("TC-06: is accepted when ~/.agents leads into the repository of the project, and another folder there is not", async (t) => {
    const s = setup(t);
    fs.symlinkSync(mkdir(path.join(s.repo, "agents")), path.join(s.home, ".agents"), "junction");
    const dest = neutralDest(s.home);
    for (const args of [GLOBAL, [...GLOBAL, "--dest", dest]]) await assertInstalls(s, [...args, "--dry-run"], { cwd: s.repo, dest });
    await assertRefused(s, [...GLOBAL, "--dest", path.join(s.home, ".agents", "plugins", "other")], { cwd: s.repo, error: INSIDE_REPO });
  });
});

describe("AC-6 (C-03): findTrees is shared through lib/worktree.mjs", () => {
  test("gives the worktree around the folder, the primary one and all of them", (t) => {
    const s = setup(t);
    const deep = mkdir(path.join(s.wt, "deep"));
    assert.deepEqual(worktreeLib.findTrees(s.repo, process.env), { root: s.repo, primary: s.repo, trees: [s.repo, s.wt] });
    assert.deepEqual(worktreeLib.findTrees(deep, process.env), { root: s.wt, primary: s.repo, trees: [s.wt, s.repo] });
    assert.deepEqual(worktreeLib.findTrees(s.base, process.env), { root: null, primary: null, trees: [] });
  });

  test("keeps E_UPDATE_FAILED for every other problem of git", (t) => {
    const s = setup(t);
    fs.writeFileSync(path.join(s.repo, ".git", "config"), "[broken\n");
    assert.throws(() => worktreeLib.findTrees(s.repo, process.env), { code: "E_UPDATE_FAILED", message: /^Cannot check for active runs: .*bad config line 1/ });
  });
});
