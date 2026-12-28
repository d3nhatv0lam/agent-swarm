/**
 * `d3n-swarm init` (docs/specs/2026-12-27-project-init/contracts.md, C-06).
 * Plan 02-init: TC-01 to TC-12, AC-1 to AC-9.
 */
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { localBundleDir } from "../../scripts/install.mjs";
import { SwarmError, envelope, exitFor } from "../../scripts/lib/cmd/common.mjs";
import * as startCmd from "../../scripts/lib/cmd/start.mjs";
import * as verifyCmd from "../../scripts/lib/cmd/verify.mjs";
import { configErrors, loadSchemas } from "../../scripts/lib/schema.mjs";
import { installFakeGh } from "./fixtures/fake-gh.mjs";
import { REPO_ROOT, SWARM_CLI, gitRun, makeCmdCtx, makeTempDir, makeTestFirstRepo, toPosix } from "./helpers.mjs";

const WIN = process.platform === "win32";
const POSIX_ONLY = WIN ? "needs shell scripts as programs" : false;
const PTY = !WIN && (spawnSync("/usr/bin/script", ["--version"], { encoding: "utf8" }).stdout ?? "").includes("util-linux")
  ? false
  : "no util-linux `script` to give the CLI a terminal";

// ---------------------------------------------------------------------------
// Isolation: no real home, global git config, gh or network. One process per test file, so process.env may change.

const base = makeTempDir({ after }, "swarm-init-");
const HOME = path.join(base, "home");
fs.mkdirSync(HOME);
fs.writeFileSync(path.join(base, "gitconfig"), "");

function whichAll(name) {
  const names = WIN ? [`${name}.exe`] : [name];
  for (const dir of (process.env.PATH ?? process.env.Path ?? "").split(path.delimiter).filter(Boolean)) {
    for (const file of names) if (fs.existsSync(path.join(dir, file))) return path.join(dir, file);
  }
  return null;
}
const REAL_PATH = process.env.PATH ?? process.env.Path;
const REAL_GIT = whichAll("git");
const REAL_PYTHON = whichAll("python3") ?? whichAll("python");

/** A PATH folder that holds only the given stub programs. `body` is a shell script; on Windows the file only has to exist. */
function binDir(names, { body = () => "exit 0" } = {}) {
  const dir = fs.mkdtempSync(path.join(base, "bin-"));
  for (const name of names) {
    const file = WIN ? (["npm", "pnpm", "yarn", "d3n-swarm"].includes(name) ? `${name}.cmd` : `${name}.exe`) : name;
    fs.writeFileSync(path.join(dir, file), `#!/bin/sh\n${body(name)}\n`);
    fs.chmodSync(path.join(dir, file), 0o755);
  }
  return dir;
}

const gitBin = (() => {
  if (WIN) return path.dirname(REAL_GIT);
  const dir = fs.mkdtempSync(path.join(base, "git-"));
  fs.symlinkSync(REAL_GIT, path.join(dir, "git"));
  return dir;
})();

const gh = installFakeGh({ bin: path.join(base, "ghbin"), dir: path.join(base, "ghstate"), remote: base });
const ghBin = path.join(base, "ghbin");

const TOOLS = ["npm", "pnpm", "yarn", "bun", "pytest", "pytest.exe", "python", "python3", "cargo", "go", "d3n-swarm"];
const toolBin = binDir(TOOLS);
const pathOf = (...dirs) => dirs.join(path.delimiter);
const DEFAULT_PATH = pathOf(toolBin, ghBin, gitBin);

for (const key of ["GH_TOKEN", "GITHUB_TOKEN", "SWARM_ROLE", "SWARM_UNATTENDED", "SWARM_SESSION_ID", "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "EMAIL", "GIT_DIR", "GIT_WORK_TREE", "Path"]) delete process.env[key];
Object.assign(process.env, {
  HOME,
  USERPROFILE: HOME,
  XDG_CONFIG_HOME: path.join(HOME, ".config"),
  GIT_CONFIG_GLOBAL: path.join(base, "gitconfig"),
  GIT_CONFIG_NOSYSTEM: "1",
  GH_CONFIG_DIR: path.join(base, "gh-config"),
  AGENT_SWARM_NO_UPDATE_CHECK: "1",
  NODE_OPTIONS: gh.env.NODE_OPTIONS,
  FAKE_GH: gh.env.FAKE_GH,
  PATH: DEFAULT_PATH
});

// ---------------------------------------------------------------------------
// Fixtures

function put(root, rel, content) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return full;
}
const read = (root, rel) => fs.readFileSync(path.join(root, rel), "utf8");
const exists = (root, rel) => fs.existsSync(path.join(root, rel));
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const config = (root) => JSON.parse(read(root, ".swarm/config.json"));

/** An empty repository on `main`, no commit, with the given files. */
function repo(t, files = {}) {
  const root = makeTempDir(t, "swarm-init-repo-");
  gitRun(root, ["init", "-q"]);
  gitRun(root, ["symbolic-ref", "HEAD", "refs/heads/main"]);
  for (const [rel, content] of Object.entries(files)) put(root, rel, content);
  return root;
}
const commit = (root) => {
  gitRun(root, ["add", "-A"]);
  gitRun(root, ["commit", "-q", "--allow-empty", "-m", "seed"]);
};

const DEFAULTS = Object.freeze({
  schema: "d3n-swarm/config@1",
  verify: { timeoutSec: 900 },
  autonomy: "manual",
  publish: { mode: "pr-only", protectedBranches: ["main", "master"] },
  retries: { maxAttempts: 2, maxReopens: 2, maxReviewStarts: 3, maxQuotaRetries: 6 }
});
const COMPLETE = { ...DEFAULTS, verify: { test: ["npm", "test"], timeoutSec: 900 } };
const SCRIPT_PKG = json({ scripts: { test: "node --test" } });
const exampleSource = () => fs.readFileSync(path.join(REPO_ROOT, "spec", "config.example.jsonc"), "utf8");

/** Every file, folder and link of the project, without git's own folder. */
function snapshot(root) {
  const found = {};
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const full = path.join(dir, entry.name);
      const rel = toPosix(path.relative(root, full));
      if (entry.isSymbolicLink()) found[rel] = `link ${fs.readlinkSync(full)}`;
      else if (entry.isDirectory()) {
        found[rel] = "folder";
        walk(full);
      } else found[rel] = fs.readFileSync(full).toString("base64");
    }
  };
  walk(root);
  return found;
}

const ignored = (root, rel) => {
  const res = spawnSync("git", ["check-ignore", "--no-index", "-q", rel], { cwd: root });
  assert.ok(res.status === 0 || res.status === 1, `git check-ignore ${rel}: ${res.status}`);
  return res.status === 0;
};
const STATE_FILES = [".swarm/current/run.json", ".swarm/archive/x.json", ".swarm/auto/x.json"];
function assertGitResult(root, { shared }) {
  assert.equal(ignored(root, ".swarm/config.json"), !shared, "config");
  for (const file of STATE_FILES) assert.equal(ignored(root, file), true, file);
}

// ---------------------------------------------------------------------------
// The function, with a mocked terminal

const KEYS = ["not on PATH", "Write", "Share", "autonomy", "Test command"];
const YES = { Write: ["y"] };
/** Answers for a repository without a config. */
const fresh = (over = {}) => ({ "Test command": [""], autonomy: [""], Share: ["n"], ...YES, ...over });

async function init(root, answers = {}, { args = [], isTTY = true, env = {}, cwd = root, onPrompt, platform = process.platform } = {}) {
  const queues = Object.fromEntries(Object.entries(answers).map(([key, list]) => [key, [...list]]));
  const asked = [];
  const log = [];
  const unexpected = [];
  const io = {
    isTTY,
    async readLine(prompt = "") {
      const key = KEYS.find((k) => prompt.includes(k));
      asked.push(key ?? prompt);
      log.push({ key, text: prompt });
      if (!queues[key]?.length) {
        unexpected.push(prompt);
        throw new Error(`unexpected prompt: ${prompt}`);
      }
      await onPrompt?.(key);
      return queues[key].shift();
    },
    write(text) {
      log.push({ text: String(text) });
    }
  };
  const { run } = await import("../../scripts/lib/cmd/init.mjs");
  let res;
  try {
    res = await run(args, { cwd, env: { ...process.env, ...env }, io, bundleRoot: REPO_ROOT, platform });
  } catch (err) {
    if (!(err instanceof SwarmError)) {
      assert.deepEqual(unexpected, [], "a prompt that should not come");
      throw err;
    }
    res = { exitCode: exitFor(err.code), result: envelope(err) };
  }
  assert.deepEqual(unexpected, [], "a prompt that should not come");
  const output = log.map((e) => e.text).join("\n");
  /** All text from the start up to and with the first prompt `key`. */
  const before = (key) => {
    const at = log.findIndex((e) => e.key === key);
    assert.notEqual(at, -1, `no prompt ${key}`);
    return log.slice(0, at + 1).map((e) => e.text).join("\n");
  };
  return { ...res, asked, log, output, before };
}

function assertOk(res) {
  assert.equal(res.exitCode, 0, JSON.stringify(res.result));
  assert.equal(res.result.ok, true, JSON.stringify(res.result));
  return res.result;
}

/** Runs without a terminal: the proposal, and nothing written. */
async function propose(root, opts = {}) {
  const res = await init(root, {}, { isTTY: false, ...opts });
  assert.equal(res.exitCode, 2, JSON.stringify(res.result));
  assert.equal(res.result.code, "E_HUMAN_REQUIRED", JSON.stringify(res.result));
  return res.result.details;
}

// ---------------------------------------------------------------------------
// The real CLI

function cli(root, args, { env = {}, input = "" } = {}) {
  return spawnSync(process.execPath, [SWARM_CLI, ...args], { cwd: root, env: { ...process.env, ...env }, input, encoding: "utf8", timeout: 30000 });
}

const EOF = "\x04";
/** The CLI in a pseudo terminal. `steps`: [word of the prompt, keys to send]. */
function pty(root, steps, args = []) {
  return new Promise((resolve) => {
    const command = [process.execPath, SWARM_CLI, "init", ...args].map((a) => `'${a}'`).join(" ");
    const child = spawn("/usr/bin/script", ["-qec", command, "/dev/null"], { cwd: root, env: { ...process.env, SHELL: "/bin/sh", TERM: "dumb" } });
    let output = "";
    let from = 0;
    let next = 0;
    let hung = false;
    const timer = setTimeout(() => {
      hung = true;
      child.kill("SIGKILL");
    }, 20000);
    child.stdout.on("data", (chunk) => {
      // eslint-disable-next-line no-control-regex
      output += String(chunk).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
      if (next >= steps.length) return;
      const [word, keys] = steps[next];
      const at = output.indexOf(word, from);
      if (at === -1) return;
      from = output.length;
      next += 1;
      // readline has to be open before the keys arrive.
      setTimeout(() => child.stdin.write(keys), 100);
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, output, answered: next, hung });
    });
  });
}

// ---------------------------------------------------------------------------

describe("AC-1 (TC-01): where init cannot work, it refuses before any question and writes nothing", () => {
  async function refused(root, code, { cwd = root, watch = root } = {}) {
    const was = snapshot(watch);
    const res = await init(root, {}, { cwd });
    assert.equal(res.exitCode, 2, JSON.stringify(res.result));
    assert.equal(res.result.code, code, JSON.stringify(res.result));
    assert.deepEqual(res.asked, []);
    assert.deepEqual(snapshot(watch), was);
    if (code === "E_BAD_BASE") assert.ok(res.result.details.hint?.includes(res.result.message), `hint: ${res.result.details.hint}`);
    return res.result;
  }

  test("no repository", async (t) => {
    const dir = makeTempDir(t);
    put(dir, "a.txt", "a");
    const res = await refused(dir, "E_NO_REPO");
    assert.match(res.details.hint, /git init/);
  });

  test("a linked worktree names the primary checkout, also when it holds a run", async (t) => {
    const root = repo(t);
    commit(root);
    const wt = path.join(makeTempDir(t), "wt");
    gitRun(root, ["worktree", "add", "-q", "-b", "side", wt]);
    fs.mkdirSync(path.join(wt, ".swarm", "current"), { recursive: true });
    const res = await refused(wt, "E_BAD_BASE");
    assert.ok(res.message.includes(root) || res.message.includes(toPosix(root)), res.message);
  });

  test("a linked worktree of a bare repository", async (t) => {
    const root = repo(t);
    commit(root);
    const dir = makeTempDir(t);
    gitRun(dir, ["clone", "-q", "--bare", root, "bare.git"]);
    gitRun(path.join(dir, "bare.git"), ["worktree", "add", "-q", path.join(dir, "wt"), "main"]);
    const res = await refused(path.join(dir, "wt"), "E_BAD_BASE");
    assert.ok(res.message.includes("run init in a checkout that is not a linked worktree"), res.message);
  });

  test("a submodule works and is the root", async (t) => {
    const source = repo(t, { "a.txt": "a" });
    commit(source);
    const parent = repo(t);
    // git-submodule is a shell script that needs the usual tools.
    gitRun(parent, ["-c", "protocol.file.allow=always", "submodule", "add", "-q", source, "lib"], { PATH: REAL_PATH });
    const sub = path.join(parent, "lib");
    const result = assertOk(await init(sub, fresh({ "Test command": ["-"] })));
    assert.equal(path.resolve(result.root), sub);
    assert.equal(exists(sub, ".swarm/config.json"), true);
    assert.equal(exists(parent, ".swarm"), false);
  });

  test("a subfolder of the primary checkout uses the root", async (t) => {
    const root = repo(t, { "src/a.txt": "a" });
    const result = assertOk(await init(root, fresh(), { cwd: path.join(root, "src") }));
    assert.equal(path.resolve(result.root), root);
    assert.equal(exists(root, ".swarm/config.json"), true);
    assert.equal(exists(root, "src/.swarm"), false);
    assert.equal(exists(root, "src/.gitignore"), false);
  });

  test("a run in this checkout and in another worktree names the folder", async (t) => {
    const root = repo(t);
    commit(root);
    const wt = path.join(makeTempDir(t), "wt");
    gitRun(root, ["worktree", "add", "-q", "-b", "side", wt]);
    fs.mkdirSync(path.join(wt, ".swarm", "current"), { recursive: true });
    const other = await refused(root, "E_RUN_EXISTS");
    assert.ok(other.message.includes(wt) || other.message.includes(toPosix(wt)), other.message);
    fs.rmSync(path.join(wt, ".swarm"), { recursive: true });
    fs.mkdirSync(path.join(root, ".swarm", "current"), { recursive: true });
    const own = await refused(root, "E_RUN_EXISTS");
    assert.ok(own.message.includes(root) || own.message.includes(toPosix(root)), own.message);
  });

  test(".swarm is a file", async (t) => {
    const res = await refused(repo(t, { ".swarm": "x" }), "E_BAD_BASE");
    assert.match(res.message, /\.swarm/);
  });

  test(".swarm is a link to a folder", { skip: WIN ? "links need rights on Windows" : false }, async (t) => {
    const root = repo(t);
    const outside = makeTempDir(t);
    fs.symlinkSync(outside, path.join(root, ".swarm"));
    const res = await refused(root, "E_BAD_BASE");
    assert.match(res.message, /\.swarm/);
    assert.deepEqual(fs.readdirSync(outside), []);
  });

  for (const rel of [".swarm/config.json", ".swarm/config.example.jsonc", ".gitignore"]) {
    test(`${rel} is a link`, { skip: WIN ? "links need rights on Windows" : false }, async (t) => {
      const root = repo(t, { "target.txt": json(COMPLETE) });
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.symlinkSync(path.join(root, "target.txt"), path.join(root, rel));
      const res = await refused(root, "E_BAD_BASE");
      assert.ok(res.message.includes(path.basename(rel)), res.message);
    });

    test(`${rel} is a folder`, async (t) => {
      const root = repo(t);
      fs.mkdirSync(path.join(root, rel), { recursive: true });
      const res = await refused(root, "E_BAD_BASE");
      assert.ok(res.message.includes(path.basename(rel)), res.message);
    });
  }

  for (const [name, text] of [
    ["out of range", json({ schema: "d3n-swarm/config@1", retries: { maxAttempts: 99 } })],
    ["not JSON", "{ nope"]
  ]) {
    test(`an invalid config (${name}) → E_PLAN_INVALID with details.errors`, async (t) => {
      const res = await refused(repo(t, { ".swarm/config.json": text }), "E_PLAN_INVALID");
      assert.ok(res.details.errors.length > 0);
    });
  }

  test("the plain output prints the errors of an invalid config", (t) => {
    const root = repo(t, { ".swarm/config.json": json({ schema: "d3n-swarm/config@1", retries: { maxAttempts: 99 } }) });
    const res = cli(root, ["init"]);
    assert.equal(res.status, 2, res.stdout + res.stderr);
    assert.match(res.stdout + res.stderr, /E_PLAN_INVALID/);
    assert.match(res.stdout + res.stderr, /maxAttempts/);
  });

  test("any other argument → E_USAGE", async (t) => {
    const root = repo(t);
    for (const args of [["extra"], ["--force"], ["--json", "x"]]) {
      const res = await init(root, {}, { args });
      assert.equal(res.result.code, "E_USAGE", args.join(" "));
      assert.deepEqual(res.asked, []);
    }
    assert.deepEqual(snapshot(root), {});
  });
});

describe("AC-2 (TC-02, TC-04): the questions", () => {
  test("TC-02: an empty repository, Enter to everything but Write", async (t) => {
    const root = repo(t);
    const res = await init(root, fresh({ Share: [""] }));
    const result = assertOk(res);
    assert.deepEqual(res.asked, ["Test command", "autonomy", "Share", "Write"]);
    assert.equal(result.cancelled, false);
    assert.deepEqual(config(root), DEFAULTS);
    assert.equal(read(root, ".swarm/config.json"), json(config(root)), "two spaces, one line break at the end");
    assert.deepEqual(configErrors(config(root), loadSchemas(REPO_ROOT)), []);
    assert.equal(read(root, ".gitignore"), ".swarm/\n");
    assert.equal(read(root, ".swarm/config.example.jsonc"), exampleSource());
    assert.deepEqual([...result.written].sort(), [".gitignore", ".swarm/config.example.jsonc", ".swarm/config.json"]);
  });

  test("the text before autonomy says what auto and full push", async (t) => {
    const res = await init(repo(t), fresh({ Write: [""] }));
    const text = res.before("autonomy");
    for (const word of [/no human/i, /push/i, /feature branch/i, /draft PR/i]) assert.match(text, word);
  });

  for (const [answer, value] of [["", "manual"], ["1", "manual"], ["manual", "manual"], ["2", "auto"], ["auto", "auto"], ["3", "full"], ["full", "full"]]) {
    test(`autonomy ${JSON.stringify(answer)} → ${value}`, async (t) => {
      const root = repo(t);
      assertOk(await init(root, fresh({ autonomy: [answer] })));
      assert.equal(config(root).autonomy, value);
    });
  }

  test("an unknown autonomy answer prints a reason and asks again", async (t) => {
    const root = repo(t);
    const res = await init(root, fresh({ autonomy: ["yes", "4", "automatic", "2"] }));
    assertOk(res);
    assert.deepEqual(res.asked, ["Test command", "autonomy", "autonomy", "autonomy", "autonomy", "Share", "Write"]);
    assert.equal(config(root).autonomy, "auto");
    const asks = res.log.flatMap((e, i) => (e.key === "autonomy" ? [i] : []));
    for (let i = 1; i < asks.length; i++) assert.ok(asks[i] - asks[i - 1] > 1, "a reason is printed before the question comes again");
  });

  test("the text before Share names the risk and a chosen full", async (t) => {
    const res = await init(repo(t), fresh({ autonomy: ["3"], Write: [""] }));
    const from = res.log.findIndex((e) => e.key === "autonomy") + 1;
    const to = res.log.findIndex((e) => e.key === "Share") + 1;
    const text = res.log.slice(from, to).map((e) => e.text).join("\n");
    for (const word of [/right/i, /pull/i, /switch/i, /\bfull\b/]) assert.match(text, word);
  });

  for (const answer of ["y", "yes", "", "n", "sure"]) {
    const shared = answer === "y" || answer === "yes";
    test(`Share ${JSON.stringify(answer)} → ${shared ? "shared" : "not shared"}`, async (t) => {
      const root = repo(t);
      assertOk(await init(root, fresh({ Share: [answer] })));
      assert.equal(read(root, ".gitignore"), shared ? ".swarm/*\n!.swarm/config.json\n" : ".swarm/\n");
      assertGitResult(root, { shared });
    });
  }

  test("nothing is asked about what the config has, and Share is not asked when a config exists", async (t) => {
    const root = repo(t, { ".swarm/config.json": json({ schema: "d3n-swarm/config@1", verify: { test: ["npm", "test"] }, autonomy: "auto" }) });
    const res = await init(root, YES);
    assertOk(res);
    assert.deepEqual(res.asked, ["Write"]);
    assert.equal(config(root).autonomy, "auto");
  });

  for (const rule of [".swarm", ".swarm/", ".swarm/*", ".swarm/**", "/.swarm", "**/.swarm/"]) {
    test(`Share is asked when the only rule is ${rule}`, async (t) => {
      const res = await init(repo(t, { ".gitignore": `${rule}\n` }), fresh({ Write: [""] }));
      assert.deepEqual(res.asked, ["Test command", "autonomy", "Share", "Write"]);
    });
  }

  for (const text of [".swarm/current/\n", ".swarm/*\n!.swarm/config.json\n", ".swarm/\n.swarm/current/\n"]) {
    test(`Share is not asked with its own rules ${JSON.stringify(text)}`, async (t) => {
      const res = await init(repo(t, { ".gitignore": text }), fresh({ Write: [""] }));
      assert.deepEqual(res.asked, ["Test command", "autonomy", "Write"]);
    });
  }

  async function typed(t, answers) {
    const root = repo(t);
    const res = await init(root, fresh(answers));
    assertOk(res);
    return { root, res, test: config(root).verify.test };
  }

  test("TC-04: a typed command is split at spaces", async (t) => {
    const r = await typed(t, { "Test command": ["python -m unittest"] });
    assert.deepEqual(r.test, ["python", "-m", "unittest"]);
    assert.deepEqual(r.res.asked, ["Test command", "autonomy", "Share", "Write"]);
  });

  test("TC-04: a JSON list is taken as it is, also with characters that a shell reads", async (t) => {
    const r = await typed(t, { "Test command": ['["python","-c","a && b $x"]'] });
    assert.deepEqual(r.test, ["python", "-c", "a && b $x"]);
  });

  for (const bad of ["a && b", "x 'y'", 'x "y"', "x & y", "x | y", "x; y", "x < y", "x > y", "x $Y", "x `y`", "x\\y", "[1]", "[]", '[""]', '["a"', "9"]) {
    test(`TC-04: ${JSON.stringify(bad)} is refused and the question comes again`, async (t) => {
      const r = await typed(t, { "Test command": [bad, "python -m unittest"] });
      assert.deepEqual(r.res.asked, ["Test command", "Test command", "autonomy", "Share", "Write"]);
      assert.deepEqual(r.test, ["python", "-m", "unittest"]);
      const asks = r.res.log.flatMap((e, i) => (e.key === "Test command" ? [i] : []));
      assert.ok(asks[1] - asks[0] > 1, "a reason is printed");
    });
  }

  test("TC-04: - skips also when there is a suggestion", async (t) => {
    const root = repo(t, { "package.json": SCRIPT_PKG });
    assertOk(await init(root, fresh({ "Test command": ["-"] })));
    assert.deepEqual(config(root).verify, { timeoutSec: 900 });
  });

  test("TC-04: a program not on PATH: Enter keeps it", async (t) => {
    const r = await typed(t, { "Test command": ['["a b","c"]'], "not on PATH": [""] });
    assert.deepEqual(r.res.asked, ["Test command", "not on PATH", "autonomy", "Share", "Write"]);
    assert.deepEqual(r.test, ["a b", "c"]);
  });

  test("TC-04: a program not on PATH: n asks for the command again", async (t) => {
    const r = await typed(t, { "Test command": ["no-such-runner -x", "python -m unittest"], "not on PATH": ["n"] });
    assert.deepEqual(r.res.asked, ["Test command", "not on PATH", "Test command", "autonomy", "Share", "Write"]);
    assert.deepEqual(r.test, ["python", "-m", "unittest"]);
  });

  test("an unknown word at not on PATH asks the same question again", async (t) => {
    const r = await typed(t, { "Test command": ["no-such-runner"], "not on PATH": ["maybe", "y", ""] });
    assert.deepEqual(r.res.asked, ["Test command", "not on PATH", "not on PATH", "not on PATH", "autonomy", "Share", "Write"]);
    assert.deepEqual(r.test, ["no-such-runner"]);
  });

  test("repeated spaces in a typed command give no empty argument", async (t) => {
    const r = await typed(t, { "Test command": ["python   -m    unittest"] });
    assert.deepEqual(r.test, ["python", "-m", "unittest"]);
  });

  test("TC-04: a program with a path is not looked up on PATH", async (t) => {
    const r = await typed(t, { "Test command": [".venv/bin/python -m pytest"] });
    assert.deepEqual(r.test, [".venv/bin/python", "-m", "pytest"]);
    assert.deepEqual(r.res.asked, ["Test command", "autonomy", "Share", "Write"]);
  });

  test("a suggestion whose program is not on PATH asks too", async (t) => {
    const root = repo(t, { "Cargo.toml": "[package]\n" });
    const res = await init(root, fresh({ "not on PATH": [""] }), { env: { PATH: pathOf(ghBin, gitBin) } });
    assertOk(res);
    assert.deepEqual(res.asked, ["Test command", "not on PATH", "autonomy", "Share", "Write"]);
    assert.deepEqual(config(root).verify.test, ["cargo", "test"]);
  });
});

describe("AC-3 (TC-03): suggestions", () => {
  const PY = (module, py = "python") => [py, "-m", ...module];
  const PYTEST = PY(["pytest"]);
  const UNITTEST = PY(["unittest", "discover"]);
  const suggestion = async (t, files, env) => (await propose(repo(t, files), { env })).config.verify.test;

  for (const [name, files, expected] of [
    ["a package.json with a test script", { "package.json": SCRIPT_PKG }, ["npm", "test"]],
    ["with package-lock.json", { "package.json": SCRIPT_PKG, "package-lock.json": "{}" }, ["npm", "test"]],
    ["with pnpm-lock.yaml", { "package.json": SCRIPT_PKG, "pnpm-lock.yaml": "" }, ["pnpm", "test"]],
    ["with yarn.lock", { "package.json": SCRIPT_PKG, "yarn.lock": "" }, ["yarn", "test"]],
    ["with bun.lock", { "package.json": SCRIPT_PKG, "bun.lock": "" }, ["bun", "run", "test"]],
    ["pytest.ini", { "pytest.ini": "[pytest]\n" }, PYTEST],
    ["pyproject.toml that names pytest", { "pyproject.toml": "[tool.pytest.ini_options]\n" }, PYTEST],
    ["setup.cfg that names pytest", { "setup.cfg": "[tool:pytest]\n" }, PYTEST],
    ["tox.ini that names pytest", { "tox.ini": "[testenv]\ndeps = pytest\n" }, PYTEST],
    ["requirements-dev.txt that names pytest", { "requirements-dev.txt": "pytest==8\n" }, PYTEST],
    ["pyproject.toml without pytest", { "pyproject.toml": "[project]\nname = 'x'\n" }, UNITTEST],
    ["setup.py", { "setup.py": "" }, UNITTEST],
    ["requirements.txt without pytest", { "requirements.txt": "requests\n" }, UNITTEST],
    ["a *.py file", { "main.py": "" }, UNITTEST],
    ["Cargo.toml", { "Cargo.toml": "" }, ["cargo", "test"]],
    ["go.mod", { "go.mod": "module x\n" }, ["go", "test", "./..."]],
    ["no file", {}, undefined],
    ["the npm placeholder", { "package.json": json({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }) }, undefined],
    ["a blank test script", { "package.json": json({ scripts: { test: "  " } }) }, undefined],
    ["an invalid package.json", { "package.json": "{ nope" }, undefined],
    ["files of a subfolder", { "web/package.json": SCRIPT_PKG, "app/main.py": "" }, undefined]
  ]) {
    test(`${name} → ${expected ? expected.join(" ") : "none"}`, async (t) => {
      assert.deepEqual(await suggestion(t, files), expected);
    });
  }

  for (const [name, programs, py] of [["only python3 on PATH", ["python3"], "python3"], ["both on PATH", ["python", "python3"], "python"], ["neither on PATH", [], "python"]]) {
    test(`${name} → ${py}`, async (t) => {
      assert.deepEqual(await suggestion(t, { "main.py": "" }, { PATH: pathOf(binDir(programs), ghBin, gitBin) }), PY(["unittest", "discover"], py));
    });
  }

  test("a folder named requirements.txt does not stop the suggestions", async (t) => {
    assert.deepEqual(await suggestion(t, { "requirements.txt/a": "", "tox.ini": "deps = pytest\n" }), PYTEST);
  });

  const ALL = { "package.json": SCRIPT_PKG, "pytest.ini": "", "Cargo.toml": "", "go.mod": "" };
  for (const [number, expected] of [["1", ["npm", "test"]], ["2", PYTEST], ["3", ["cargo", "test"]], ["4", ["go", "test", "./..."]]]) {
    test(`the order npm, Python, Cargo, Go: number ${number} → ${expected.join(" ")}`, async (t) => {
      const root = repo(t, ALL);
      assertOk(await init(root, fresh({ "Test command": [number] })));
      assert.deepEqual(config(root).verify.test, expected);
    });
  }

  test("a number that no suggestion has is refused", async (t) => {
    const root = repo(t, ALL);
    const res = await init(root, fresh({ "Test command": ["5", "0", ""] }));
    assertOk(res);
    assert.deepEqual(res.asked.slice(0, 3), ["Test command", "Test command", "Test command"]);
    assert.deepEqual(config(root).verify.test, ["npm", "test"]);
  });

  test("neither a suggested nor a typed command is run", { skip: POSIX_ONLY }, async (t) => {
    const marker = path.join(makeTempDir(t), "ran");
    const env = { PATH: pathOf(binDir([...TOOLS, "marker-run"], { body: (name) => `echo ${name} >> '${marker}'` }), ghBin, gitBin) };
    for (const answer of ["", "marker-run x"]) {
      const root = repo(t, ALL);
      assertOk(await init(root, fresh({ "Test command": [answer] }), { env }));
    }
    assert.equal(fs.existsSync(marker), false, fs.existsSync(marker) ? fs.readFileSync(marker, "utf8") : "");
    // The marker itself works.
    spawnSync("marker-run", [], { env: { ...process.env, ...env } });
    assert.equal(fs.existsSync(marker), true);
  });

  test("10,000 entries in the root take under 2 seconds", async (t) => {
    const root = repo(t, { "main.py": "" });
    for (let i = 0; i < 10000; i++) fs.writeFileSync(path.join(root, `f${i}.txt`), "");
    const start = Date.now();
    assert.deepEqual((await propose(root)).config.verify.test, UNITTEST);
    assert.ok(Date.now() - start < 2000, `${Date.now() - start} ms`);
  });
});

describe("AC-4 (TC-05, TC-06): the config", () => {
  test("TC-05: existing values stay, also inside verify, publish and retries; the missing keys are added", async (t) => {
    const before = {
      schema: "d3n-swarm/config@1",
      verify: { timeoutSec: 5 },
      publish: { mode: "allow" },
      retries: { maxReopens: 3 },
      uiGlobs: ["ui/**"],
      defaultBranch: "trunk"
    };
    const root = repo(t, { ".swarm/config.json": json(before) });
    const res = await init(root, { "Test command": ["python -m unittest"], autonomy: ["2"], ...YES });
    assertOk(res);
    assert.deepEqual(res.asked, ["Test command", "autonomy", "Write"]);
    assert.deepEqual(config(root), {
      ...before,
      verify: { timeoutSec: 5, test: ["python", "-m", "unittest"] },
      autonomy: "auto",
      publish: { mode: "allow", protectedBranches: ["main", "master"] },
      retries: { maxAttempts: 2, maxReopens: 3, maxReviewStarts: 3, maxQuotaRetries: 6 }
    });
    assert.deepEqual(configErrors(config(root), loadSchemas(REPO_ROOT)), []);
    assert.equal(read(root, ".swarm/config.json"), json(config(root)));
  });

  test("own protectedBranches stay", async (t) => {
    const root = repo(t, { ".swarm/config.json": json({ schema: "d3n-swarm/config@1", publish: { protectedBranches: ["release/*"] } }) });
    assertOk(await init(root, { "Test command": ["-"], autonomy: [""], ...YES }));
    assert.deepEqual(config(root).publish, { mode: "pr-only", protectedBranches: ["release/*"] });
  });

  test("TC-05: a complete config keeps its bytes, also when the other files are written", async (t) => {
    const text = JSON.stringify(COMPLETE, null, 4).replaceAll("\n", "\r\n");
    const root = repo(t, { ".swarm/config.json": text });
    const res = await init(root, YES);
    assertOk(res);
    assert.deepEqual(res.asked, ["Write"]);
    assert.equal(read(root, ".swarm/config.json"), text);
    assert.equal(exists(root, ".swarm/config.example.jsonc"), true);
    assert.deepEqual([...res.result.written].sort(), [".gitignore", ".swarm/config.example.jsonc"]);
  });

  test("TC-05: with nothing to write there is no question at all", async (t) => {
    const root = repo(t, { ".swarm/config.json": json(COMPLETE), ".swarm/config.example.jsonc": exampleSource(), ".gitignore": ".swarm/\n" });
    const was = snapshot(root);
    const res = await init(root, {});
    const result = assertOk(res);
    assert.deepEqual(res.asked, []);
    assert.deepEqual(result.written, []);
    assert.equal(result.cancelled, false);
    assert.deepEqual(snapshot(root), was);
  });

  test("an existing defaultBranch stays when origin/HEAD names another branch", async (t) => {
    const root = repo(t, { ".swarm/config.json": json({ ...COMPLETE, defaultBranch: "trunk" }) });
    gitRun(root, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop"]);
    assertOk(await init(root, YES));
    assert.equal(config(root).defaultBranch, "trunk");
  });

  for (const [head, expected] of [["develop", "develop"], ["release/next", "release/next"], ["main", undefined], ["master", undefined], [null, undefined]]) {
    test(`TC-06: origin/HEAD ${head ?? "absent"} → defaultBranch ${expected ?? "not written"}`, async (t) => {
      const root = repo(t);
      if (head) gitRun(root, ["symbolic-ref", "refs/remotes/origin/HEAD", `refs/remotes/origin/${head}`]);
      assertOk(await init(root, fresh()));
      assert.equal(config(root).defaultBranch, expected);
      assert.equal(Object.hasOwn(config(root), "defaultBranch"), expected !== undefined);
    });
  }
});

describe("AC-5 (TC-07, TC-08): .gitignore", () => {
  /** Without a config, so Share may be asked; `-` keeps the patterns out. */
  async function gitignore(t, text, { share = null, files = {}, command = "-" } = {}) {
    const root = repo(t, { ...(text === null ? {} : { ".gitignore": text }), ...files });
    const res = await init(root, fresh({ "Test command": [command], Share: share === null ? [] : [share ? "y" : "n"] }));
    assertOk(res);
    return { root, res, text: read(root, ".gitignore") };
  }

  for (const [name, input, share, expected, shared] of [
    ["no file, not shared", null, false, ".swarm/\n", false],
    ["no file, shared", null, true, ".swarm/*\n!.swarm/config.json\n", true],
    ["other lines, not shared", "a\nb\n", false, "a\nb\n.swarm/\n", false],
    ["no line break at the end", "a", false, "a\n.swarm/\n", false],
    [".swarm/, not shared", "a\n.swarm/\nb\n", false, "a\n.swarm/\nb\n", false],
    [".swarm/, shared: replaced in place", "a\n.swarm/\nb\n", true, "a\n.swarm/*\n!.swarm/config.json\nb\n", true],
    ["two whole rules, shared: at the first one", "x\n.swarm\ny\n**/.swarm/**\n", true, "x\n.swarm/*\n!.swarm/config.json\ny\n", true],
    ["other lines, shared: at the end", "a\n", true, "a\n.swarm/*\n!.swarm/config.json\n", true],
    ["CRLF, not shared", "a\r\n", false, "a\r\n.swarm/\r\n", false],
    ["CRLF, shared", "/.swarm/*\r\nfoo\r\n", true, ".swarm/*\r\n!.swarm/config.json\r\nfoo\r\n", true],
    ["the two lines", ".swarm/*\n!.swarm/config.json\n", null, ".swarm/*\n!.swarm/config.json\n", true],
    ["repair: the two lines with .swarm/ after them", ".swarm/*\n!.swarm/config.json\n.swarm/\n", null, ".swarm/*\n!.swarm/config.json\n", true],
    ["repair: !.swarm/config.json then .swarm/", "a\n!.swarm/config.json\n.swarm/\n", null, "a\n.swarm/*\n!.swarm/config.json\n", true]
  ]) {
    test(`TC-07: ${name}`, async (t) => {
      const r = await gitignore(t, input, { share });
      assert.equal(r.text, expected);
      assertGitResult(r.root, { shared });
    });
  }

  test("TC-07: repair happens with a complete config too", async (t) => {
    const root = repo(t, { ".swarm/config.json": json(COMPLETE), ".gitignore": "!.swarm/config.json\n.swarm/\n" });
    const res = await init(root, YES);
    assertOk(res);
    assert.deepEqual(res.asked, ["Write"]);
    assertGitResult(root, { shared: true });
  });

  test("TC-07: other own rules stay; only the patterns are added", async (t) => {
    const r = await gitignore(t, ".swarm/current/\n", { command: "npm test" });
    assert.equal(r.text, ".swarm/current/\nnode_modules/\n");
    assert.equal(ignored(r.root, ".swarm/current/run.json"), true);
    assert.equal(ignored(r.root, ".swarm/config.json"), false);
  });

  for (const [name, files, command, patterns] of [
    ["a package.json", { "package.json": "{}" }, "-", ["node_modules/"]],
    ["npm test", {}, "npm test", ["node_modules/"]],
    ["pnpm test", {}, "pnpm test", ["node_modules/"]],
    ["yarn test", {}, "yarn test", ["node_modules/"]],
    ["bun run test", {}, "bun run test", ["node_modules/"]],
    ["a *.py file", { "main.py": "" }, "-", ["__pycache__/"]],
    ["python -m unittest", {}, "python -m unittest", ["__pycache__/"]],
    ["python -m pytest", {}, "python -m pytest", [".pytest_cache/", "__pycache__/"]],
    ["a bare pytest", {}, "pytest", [".pytest_cache/", "__pycache__/"]],
    ["pytest.exe", {}, "pytest.exe", [".pytest_cache/", "__pycache__/"]],
    ["a path to pytest.exe", {}, ".venv/Scripts/pytest.exe", [".pytest_cache/", "__pycache__/"]],
    ["pytest.ini", { "pytest.ini": "" }, "-", [".pytest_cache/", "__pycache__/"]],
    ["Cargo.toml", { "Cargo.toml": "" }, "-", ["target/"]],
    ["cargo test", {}, "cargo test", ["target/"]],
    ["go.mod", { "go.mod": "" }, "-", []]
  ]) {
    test(`patterns for ${name}`, async (t) => {
      const r = await gitignore(t, null, { share: false, files, command });
      assert.deepEqual(r.text.split("\n").filter(Boolean).sort(), [".swarm/", ...patterns].sort());
    });
  }

  test("TC-07: patterns that git ignores already are not added, also for a missing folder", async (t) => {
    const root = repo(t, { ".gitignore": "node_modules\n__pycache__/\n", "package.json": "{}", "main.py": "", "Cargo.toml": "" });
    put(root, ".git/info/exclude", "target/\n");
    assertOk(await init(root, fresh({ "Test command": ["-"] })));
    assert.equal(read(root, ".gitignore"), "node_modules\n__pycache__/\n.swarm/\n");
  });

  describe("a repair that only moves the two rules shows them", () => {
    const RULES = ["!.swarm/config.json", ".swarm/*"];
    const project = (t) => repo(t, { "package.json": SCRIPT_PKG, ".gitignore": "dist/\n!.swarm/config.json\n.swarm/*\n" });

    test("in the preview", async (t) => {
      const root = project(t);
      assert.equal(ignored(root, ".swarm/config.json"), true, "before: git ignores the config");
      const res = await init(root, fresh({ "Test command": [""], Share: [] }));
      assertOk(res);
      const shown = res.before("Write").split("\n").map((l) => l.trim());
      for (const line of [...RULES.flatMap((rule) => [`- ${rule}`, `+ ${rule}`]), "+ node_modules/"]) assert.ok(shown.includes(line), `${line} in:\n${shown.join("\n")}`);
      for (const line of ["- dist/", "+ dist/"]) assert.equal(shown.includes(line), false, line);
      assert.equal(ignored(root, ".swarm/config.json"), false, "after: git does not");
    });

    test("in --json", async (t) => {
      const d = await propose(project(t));
      assert.deepEqual([...d.gitignoreAdded].sort(), [...RULES, "node_modules/"].sort());
      assert.deepEqual([...d.gitignoreRemoved].sort(), [...RULES].sort());
    });
  });

  test("node_modules as a link to a folder outside: the rule is not added again", { skip: WIN ? "links need rights on Windows" : false }, async (t) => {
    const text = ".swarm/\nnode_modules/\n";
    const root = repo(t, { "package.json": SCRIPT_PKG, ".gitignore": text });
    fs.symlinkSync(makeTempDir(t), path.join(root, "node_modules"));
    assert.equal(spawnSync("git", ["check-ignore", "--no-index", "-q", "node_modules/"], { cwd: root }).status, 128, "the fixture: git cannot answer with the slash");
    assert.deepEqual((await propose(root)).gitignoreAdded, []);
    assertOk(await init(root, fresh({ Share: ["n"] })));
    assert.equal(read(root, ".gitignore"), text);
  });

  test("a .gitignore that is not UTF-8 keeps its other bytes", async (t) => {
    const bytes = Buffer.from([0x23, 0x20, 0xff, 0xe9, 0x0a, 0x61, 0x0a]);
    const root = repo(t, { ".gitignore": bytes });
    assertOk(await init(root, fresh({ "Test command": ["-"] })));
    assert.deepEqual(fs.readFileSync(path.join(root, ".gitignore")), Buffer.concat([bytes, Buffer.from(".swarm/\n")]));
  });

  test("the preview shows the lines when only their order changes", async (t) => {
    const root = repo(t, { ".swarm/config.json": json(COMPLETE), ".swarm/config.example.jsonc": exampleSource(), ".gitignore": "!.swarm/config.json\n.swarm/*\n" });
    const res = await init(root, YES);
    assertOk(res);
    for (const line of [".swarm/*", "!.swarm/config.json"]) assert.ok(res.before("Write").includes(line), `${line} in:\n${res.before("Write")}`);
    assert.equal(read(root, ".gitignore"), ".swarm/*\n!.swarm/config.json\n");
  });

  test("the preview names root, config, lines, example and the publish gate", async (t) => {
    const root = repo(t, { ".gitignore": ".swarm/\n" });
    const res = await init(root, fresh({ "Test command": ["cargo test"], Share: ["y"], Write: [""] }));
    const text = res.before("Write");
    assert.ok(text.includes(root) || text.includes(toPosix(root)), "root");
    for (const part of ["d3n-swarm/config@1", "pr-only", "cargo", "target/", ".swarm/*", "!.swarm/config.json", "config.example.jsonc"]) assert.ok(text.includes(part), part);
    assert.match(text, /gate/i);
    assert.doesNotMatch(text, /replace/i);
  });

  test("the preview says that an old example is replaced, and no gate is new with .swarm/", async (t) => {
    const root = repo(t, { ".swarm/config.example.jsonc": "// old\n" });
    const res = await init(root, fresh({ Write: ["y"] }));
    const text = res.before("Write");
    assert.match(text, /replace/i);
    assert.doesNotMatch(text, /gate/i);
    assert.equal(read(root, ".swarm/config.example.jsonc"), exampleSource(), "a different copy is replaced");
  });

  test("TC-08: Python typed in an empty repository, and the first verify after a test run passes", { skip: REAL_PYTHON ? false : "no python" }, async (t) => {
    const made = makeTestFirstRepo(t, {
      config: null,
      withSpecJson: true,
      packageJson: null,
      extraFiles: { "helper.txt": "", "tests/test_a.py": "import unittest\nimport helper\n\nclass T(unittest.TestCase):\n    def test_a(self):\n        self.assertEqual(helper.ONE, 1)\n" }
    });
    const root = made.repoRoot;
    const py = [REAL_PYTHON, "-m", "unittest", "discover", "-s", "tests", "-t", "."];
    // Added after init, so that no file of the project says Python.
    assertOk(await init(root, fresh({ "Test command": [JSON.stringify(py)] })));
    assert.ok(read(root, ".gitignore").split("\n").includes("__pycache__/"), read(root, ".gitignore"));
    put(root, "helper.py", "ONE = 1\n");
    put(root, "tests/__init__.py", "");
    commit(root);
    const ctx = () => makeCmdCtx(root, { env: { PATH: pathOf(path.dirname(REAL_PYTHON), ghBin, gitBin), PYTHONDONTWRITEBYTECODE: "" } });
    const started = await startCmd.run([made.planRelDir, "--as", "claude"], ctx());
    assert.equal(started.exitCode, 0, JSON.stringify(started.result));
    const verified = await verifyCmd.run(["--token", started.result.token], ctx());
    assert.equal(verified.result.pass, true, JSON.stringify(verified.result));
    assert.notEqual(verified.result.treeChanged, true, JSON.stringify(verified.result));
    assert.equal(exists(root, "__pycache__"), true, "the test run did make the folder");
  });
});

describe("AC-6 (TC-09, TC-10): no confirmation, changes while init is open, and a second run", () => {
  for (const answer of ["", "n", "no", "1", "yes please"]) {
    test(`Write ${JSON.stringify(answer)} writes nothing`, async (t) => {
      const root = repo(t, { ".gitignore": "a\n", "package.json": SCRIPT_PKG });
      const was = snapshot(root);
      const result = assertOk(await init(root, fresh({ Write: [answer] })));
      assert.equal(result.cancelled, true);
      assert.deepEqual(result.written, []);
      assert.deepEqual(snapshot(root), was);
    });
  }

  test("Write yes writes", async (t) => {
    const root = repo(t);
    assert.equal(assertOk(await init(root, fresh({ Write: ["yes"] }))).cancelled, false);
    assert.equal(exists(root, ".swarm/config.json"), true);
  });

  const PROMPTS = ["Test command", "autonomy", "Share", "Write"];
  for (const [index, at] of PROMPTS.entries()) {
    test(`end of input at ${at} changes no file (own process)`, { skip: PTY }, async (t) => {
      const root = repo(t, { ".gitignore": "a\n" });
      const was = snapshot(root);
      const res = await pty(root, [...PROMPTS.slice(0, index).map((p) => [p, "\r"]), [at, EOF]]);
      assert.equal(res.hung, false, res.output);
      assert.equal(res.answered, index + 1, res.output);
      assert.equal(res.status, 0, res.output);
      // The plain form of `cancelled: true`.
      assert.ok(res.output.includes("cancelled: nothing was written"), res.output);
      assert.doesNotMatch(res.output, /AbortError|^\s+at /m);
      assert.deepEqual(snapshot(root), was, res.output);
    });
  }

  test("end of input at not on PATH writes nothing (own process)", { skip: PTY }, async (t) => {
    const root = repo(t, { ".gitignore": "a\n" });
    const was = snapshot(root);
    const res = await pty(root, [["Test command", "no-such-runner\r"], ["not on PATH", EOF]]);
    assert.equal(res.hung, false, res.output);
    assert.equal(res.answered, 2, res.output);
    assert.equal(res.status, 0, res.output);
    assert.ok(res.output.includes("cancelled: nothing was written"), res.output);
    assert.doesNotMatch(res.output, /AbortError|^\s+at /m);
    assert.deepEqual(snapshot(root), was, res.output);
  });

  /** init that must refuse at the end; `change` runs while the Write prompt is open. */
  async function changed(t, files, change, { code, file, keeps }) {
    const root = repo(t, files);
    const res = await init(root, fresh(), { onPrompt: (key) => key === "Write" && change(root) });
    assert.equal(res.exitCode, 2, JSON.stringify(res.result));
    assert.equal(res.result.code, code, JSON.stringify(res.result));
    if (file) {
      assert.match(res.result.message, new RegExp(`${file.replaceAll(".", "\\.")} changed while init was open`));
      assert.ok(res.result.details.hint?.includes(res.result.message), res.result.details.hint);
    }
    for (const [rel, content] of Object.entries(keeps)) {
      if (content === null) assert.equal(exists(root, rel), false, `${rel} must not be written`);
      else assert.equal(read(root, rel), content, rel);
    }
  }

  test("a run appears during the Write prompt → nothing written", async (t) => {
    await changed(t, { ".gitignore": "a\n" }, (root) => fs.mkdirSync(path.join(root, ".swarm", "current"), { recursive: true }), {
      code: "E_RUN_EXISTS",
      keeps: { ".gitignore": "a\n", ".swarm/config.json": null, ".swarm/config.example.jsonc": null }
    });
  });

  test(".gitignore changes during the Write prompt → nothing written", async (t) => {
    await changed(t, { ".gitignore": "a\n" }, (root) => put(root, ".gitignore", "theirs\n"), {
      code: "E_BAD_BASE",
      file: ".gitignore",
      keeps: { ".gitignore": "theirs\n", ".swarm/config.json": null, ".swarm/config.example.jsonc": null }
    });
  });

  test("a .gitignore appears during the Write prompt → it stays", async (t) => {
    await changed(t, {}, (root) => put(root, ".gitignore", "theirs\n"), {
      code: "E_BAD_BASE",
      file: ".gitignore",
      keeps: { ".gitignore": "theirs\n", ".swarm/config.json": null }
    });
  });

  test("the example changes during the Write prompt → it stays", async (t) => {
    await changed(t, { ".swarm/config.example.jsonc": "// old\n" }, (root) => put(root, ".swarm/config.example.jsonc", "// theirs\n"), {
      code: "E_BAD_BASE",
      file: "config.example.jsonc",
      keeps: { ".swarm/config.example.jsonc": "// theirs\n", ".swarm/config.json": null }
    });
  });

  const THEIRS = json({ schema: "d3n-swarm/config@1", autonomy: "full" });
  test("a config appears during the Write prompt → it stays", async (t) => {
    await changed(t, {}, (root) => put(root, ".swarm/config.json", THEIRS), {
      code: "E_BAD_BASE",
      file: "config.json",
      keeps: { ".swarm/config.json": THEIRS }
    });
  });

  test("a config changes during the Write prompt → it stays", async (t) => {
    await changed(t, { ".swarm/config.json": json({ schema: "d3n-swarm/config@1" }) }, (root) => put(root, ".swarm/config.json", THEIRS), {
      code: "E_BAD_BASE",
      file: "config.json",
      keeps: { ".swarm/config.json": THEIRS }
    });
  });

  for (const [rel, content] of [
    [".gitignore", "a\n"],
    [".swarm/config.example.jsonc", "// old\n"],
    [".swarm/config.json", json({ schema: "d3n-swarm/config@1" })]
  ]) {
    test(`${rel} turns into a link during the Write prompt → refused, the target stays`, { skip: WIN ? "links need rights on Windows" : false }, async (t) => {
      const root = repo(t, { [rel]: content });
      const target = path.join(makeTempDir(t), "target");
      fs.writeFileSync(target, content);
      const link = path.join(root, rel);
      const res = await init(root, fresh(), {
        onPrompt: (key) => {
          if (key !== "Write") return;
          fs.rmSync(link);
          fs.symlinkSync(target, link);
        }
      });
      assert.equal(res.result.code, "E_BAD_BASE", JSON.stringify(res.result));
      assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
      assert.equal(fs.readFileSync(target, "utf8"), content);
    });
  }

  /** Calls `after(n, target)` around the renames of the atomic writes into `root`. */
  function onRename(t, root, hook) {
    const rename = fs.renameSync.bind(fs);
    const targets = [];
    const mock = t.mock.method(fs, "renameSync", (from, to) => {
      const rel = toPosix(path.relative(root, String(to)));
      if (rel.startsWith("..")) return rename(from, to);
      return hook(rel, () => {
        rename(from, to);
        targets.push(rel);
      });
    });
    return { targets, restore: () => mock.mock.restore() };
  }

  test("the order of the writes is .gitignore, example, config", async (t) => {
    const root = repo(t);
    const spy = onRename(t, root, (rel, go) => go());
    assertOk(await init(root, fresh()));
    spy.restore();
    assert.deepEqual(spy.targets, [".gitignore", ".swarm/config.example.jsonc", ".swarm/config.json"]);
  });

  for (const [name, change, code, stays] of [
    ["a run starts", (root) => fs.mkdirSync(path.join(root, ".swarm", "current"), { recursive: true }), "E_RUN_EXISTS", null],
    ["a config appears", (root) => put(root, ".swarm/config.json", THEIRS), "E_BAD_BASE", THEIRS]
  ]) {
    test(`${name} between the writes → the check comes before each write`, async (t) => {
      const root = repo(t);
      const spy = onRename(t, root, (rel, go) => {
        go();
        if (rel === ".gitignore") change(root);
      });
      const res = await init(root, fresh());
      spy.restore();
      assert.equal(res.result.code, code, JSON.stringify(res.result));
      if (stays === null) {
        assert.equal(exists(root, ".swarm/config.example.jsonc"), false);
        assert.equal(exists(root, ".swarm/config.json"), false);
      } else assert.equal(read(root, ".swarm/config.json"), stays);
    });
  }

  test("a failure at the third write → the next init finishes", async (t) => {
    const root = repo(t);
    const spy = onRename(t, root, (rel, go) => {
      if (rel === ".swarm/config.json") throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
      return go();
    });
    const failed = await init(root, fresh()).then((res) => res.exitCode, () => "threw");
    spy.restore();
    assert.notEqual(failed, 0);
    assert.equal(read(root, ".gitignore"), ".swarm/\n");
    assert.equal(exists(root, ".swarm/config.example.jsonc"), true);
    assert.equal(exists(root, ".swarm/config.json"), false);
    assertOk(await init(root, fresh()));
    assert.deepEqual(config(root), DEFAULTS);
    assert.equal(read(root, ".gitignore"), ".swarm/\n");
  });

  test("TC-10: a second run after a skipped command asks only Test command", async (t) => {
    const root = repo(t);
    assertOk(await init(root, fresh({ Share: ["y"] })));
    const was = snapshot(root);
    const res = await init(root, { "Test command": [""] });
    assertOk(res);
    assert.deepEqual(res.asked, ["Test command"]);
    assert.deepEqual(res.result.written, []);
    assert.deepEqual(snapshot(root), was);
  });

  test("TC-10: a second run after a full answer asks nothing", async (t) => {
    const root = repo(t, { "package.json": SCRIPT_PKG });
    assertOk(await init(root, fresh({ autonomy: ["2"] })));
    const was = snapshot(root);
    const res = await init(root, {});
    assertOk(res);
    assert.deepEqual(res.asked, []);
    assert.deepEqual(snapshot(root), was);
  });
});

describe("AC-7 (TC-11): without a terminal, or with --json", () => {
  const HINT = "run d3n-swarm init in a terminal; nothing was written";

  for (const [name, opts] of [["no terminal", { isTTY: false }], ["--json in a terminal", { args: ["--json"] }]]) {
    test(`${name}: exit 2, the proposal in details, nothing written`, async (t) => {
      const root = repo(t, { "package.json": SCRIPT_PKG, ".gitignore": "a\n" });
      const was = snapshot(root);
      const res = await init(root, {}, opts);
      assert.equal(res.exitCode, 2);
      assert.equal(res.result.code, "E_HUMAN_REQUIRED");
      assert.deepEqual(res.asked, []);
      const d = res.result.details;
      assert.equal(d.hint, HINT);
      assert.equal(path.resolve(d.root), root);
      assert.deepEqual(d.config, COMPLETE);
      assert.equal(d.gitignore.startsWith("a\n"), true);
      assert.deepEqual(d.gitignore.split("\n").filter(Boolean).sort(), [".swarm/", "a", "node_modules/"]);
      assert.deepEqual([...d.gitignoreAdded].sort(), [".swarm/", "node_modules/"]);
      assert.deepEqual(d.gitignoreRemoved, []);
      assert.equal(d.checks.length, 9);
      assert.deepEqual(snapshot(root), was);
    });
  }

  test("a repair shows the removed line", async (t) => {
    const d = await propose(repo(t, { ".gitignore": "!.swarm/config.json\n.swarm/\n" }));
    assert.equal(d.gitignore, ".swarm/*\n!.swarm/config.json\n");
    assert.ok(d.gitignoreRemoved.includes(".swarm/"), JSON.stringify(d.gitignoreRemoved));
    assert.ok(d.gitignoreAdded.includes(".swarm/*"), JSON.stringify(d.gitignoreAdded));
  });

  test("the real CLI with --json prints one JSON document", (t) => {
    const root = repo(t);
    const res = cli(root, ["init", "--json"]);
    assert.equal(res.status, 2, res.stdout + res.stderr);
    const out = JSON.parse(res.stdout);
    assert.equal(out.code, "E_HUMAN_REQUIRED");
    assert.equal(out.details.hint, HINT);
    assert.deepEqual(snapshot(root), {});
  });

  test("the real CLI without a terminal prints the config, the lines and the checks", (t) => {
    const root = repo(t, { "package.json": SCRIPT_PKG, ".gitignore": "!.swarm/config.json\n.swarm/\n" });
    const was = snapshot(root);
    const res = cli(root, ["init"]);
    assert.equal(res.status, 2, res.stdout + res.stderr);
    const text = res.stdout + res.stderr;
    for (const part of ["E_HUMAN_REQUIRED", "nothing was written", "d3n-swarm/config@1", "timeoutSec", "node_modules/", ".swarm/*", "git switch -c feat/<name>", "git remote add origin <url>"]) assert.ok(text.includes(part), `${part} in:\n${text}`);
    assert.deepEqual(snapshot(root), was);
  });

  test("--json in a real terminal", { skip: PTY }, async (t) => {
    const root = repo(t);
    const res = await pty(root, [], ["--json"]);
    assert.equal(res.status, 2, res.output);
    assert.equal(JSON.parse(res.output).code, "E_HUMAN_REQUIRED", res.output);
    assert.deepEqual(snapshot(root), {});
  });
});

describe("AC-8 (TC-12): the checks", () => {
  const IDS = ["git-identity", "first-commit", "clean-tree", "branch", "hooks", "cli", "origin", "gh", "ui-globs"];
  const byId = (checks) => {
    assert.deepEqual(checks.map((c) => c.id).sort(), [...IDS].sort());
    for (const c of checks) {
      assert.equal(typeof c.text === "string" && c.text.length > 0, true, `${c.id}: text`);
      assert.equal(typeof c.command, "string", `${c.id}: command`);
    }
    return Object.fromEntries(checks.map((c) => [c.id, c]));
  };

  /** A project with nothing to write, so that the checks see it as the fixture left it. */
  const ready = (t, over = {}) =>
    repo(t, { ".swarm/config.json": json({ ...COMPLETE, ...over }), ".swarm/config.example.jsonc": exampleSource(), ".gitignore": ".swarm/\n" });
  async function checks(root, { env } = {}) {
    const res = await init(root, {}, { env });
    const result = assertOk(res);
    assert.deepEqual(res.asked, []);
    return byId(result.checks);
  }

  function complete(t, over) {
    const root = ready(t, over);
    gitRun(root, ["config", "user.name", "Someone"]);
    gitRun(root, ["config", "user.email", "someone@example.invalid"]);
    gitRun(root, ["symbolic-ref", "HEAD", "refs/heads/feat/x"]);
    gitRun(root, ["remote", "add", "origin", "https://example.invalid/x.git"]);
    commit(root);
    return root;
  }
  const withHooks = (t, root) => {
    const bundle = localBundleDir(fs.realpathSync(HOME), root);
    put(bundle, ".installed-meta.json", json({ version: "0.0.1", harnesses: ["claude"] }));
    t.after(() => fs.rmSync(bundle, { recursive: true, force: true }));
  };

  test("everything set up: all true, exit 0", async (t) => {
    gh.set({ auth: true });
    const root = complete(t);
    withHooks(t, root);
    const all = await checks(root);
    for (const id of IDS) assert.equal(all[id].ok, true, `${id}: ${JSON.stringify(all[id])}`);
  });

  test("nothing set up: all false with level and command, exit 0", async (t) => {
    gh.set({ auth: false });
    t.after(() => gh.set({ auth: true }));
    const root = ready(t);
    const all = await checks(root, { env: { PATH: pathOf(binDir(["npm"]), ghBin, gitBin) } });
    for (const [id, command] of [
      ["git-identity", 'git config user.name "<name>"; git config user.email "<email>"'],
      ["first-commit", "git add -A; git commit"],
      ["clean-tree", "git add -A; git commit"],
      ["branch", "git switch -c feat/<name>"],
      ["hooks", "npx @d3nhatv0lam/agent-swarm"],
      ["cli", null],
      ["origin", "git remote add origin <url>"],
      ["gh", "gh auth login"]
    ]) {
      assert.equal(all[id].ok, false, `${id}: ${JSON.stringify(all[id])}`);
      assert.equal(all[id].level, id === "origin" || id === "gh" ? "note" : "missing", id);
      // C-06 names the installer with --shim-dir, not the whole line.
      if (command === null) assert.ok(all[id].command.includes("--shim-dir"), all[id].command);
      else assert.equal(all[id].command, command, id);
    }
  });

  test("ui-globs: a note with the kinds of UI files that git sees, until the config has uiGlobs", async (t) => {
    const root = ready(t);
    put(root, "app/a.css", "");
    put(root, "main.tsx", "");
    put(root, "b.css", "");
    put(root, "node_modules/x/c.vue", "");
    put(root, ".gitignore", ".swarm/\nnode_modules/\n");
    const { ok, level, command } = (await checks(root))["ui-globs"];
    assert.deepEqual([ok, level, command], [false, "note", 'add "uiGlobs": ["**/*.css","**/*.tsx"] to .swarm/config.json']);
    for (const uiGlobs of [["app/**"], []]) { // [] is a choice too
      put(root, ".swarm/config.json", json({ ...COMPLETE, uiGlobs }));
      assert.equal((await checks(root))["ui-globs"].ok, true);
    }
  });

  test("the plain output names a command once: the first commit also commits the files", (t) => {
    const res = cli(repo(t, { "a.txt": "a" }), ["init"]);
    assert.equal((res.stdout + res.stderr).split("git add -A; git commit").length, 2, res.stdout + res.stderr);
  });

  for (const autonomy of ["auto", "full"]) {
    test(`with ${autonomy}, origin and gh are missing, not notes`, async (t) => {
      const root = ready(t, { autonomy });
      const all = await checks(root);
      assert.equal(all.origin.level, "missing");
      assert.equal(all.gh.level, "missing");
    });
  }

  test("only one of user.name and user.email → git-identity false", async (t) => {
    for (const key of ["user.name", "user.email"]) {
      const root = ready(t);
      gitRun(root, ["config", key, "x"]);
      assert.equal((await checks(root))["git-identity"].ok, false, key);
    }
  });

  test("untracked files under .swarm/ do not make the tree dirty; one outside does", async (t) => {
    const root = complete(t);
    put(root, ".gitignore", ".swarm/*\n!.swarm/config.json\n");
    gitRun(root, ["add", ".gitignore"]);
    gitRun(root, ["commit", "-qm", "share"]);
    assert.equal((await checks(root))["clean-tree"].ok, true);
    put(root, "stray.txt", "x");
    const all = await checks(root);
    assert.equal(all["clean-tree"].ok, false);
    assert.equal(all["first-commit"].ok, true);
  });

  test("branch follows protectedBranches of the config", async (t) => {
    const root = complete(t, { publish: { mode: "pr-only", protectedBranches: ["release/*"] } });
    assert.equal((await checks(root)).branch.ok, true);
    gitRun(root, ["checkout", "-q", "-b", "release/1"]);
    assert.equal((await checks(root)).branch.ok, false);
  });

  test("cli on Windows: d3n-swarm.cmd, as the real shim, is found", async (t) => {
    const cmd = makeTempDir(t);
    // platform "win32" splits PATH at ";"; elsewhere git and gh are still found through ":".
    const env = { PATH: WIN ? pathOf(cmd, ghBin, gitBin) : `${cmd};:${ghBin}:${gitBin}` };
    const cli = async () => byId(assertOk(await init(ready(t), {}, { env, platform: "win32" })).checks).cli.ok;
    assert.equal(await cli(), false);
    put(cmd, "d3n-swarm.cmd", "@echo off\r\n");
    assert.equal(await cli(), true);
  });

  test("gh missing is false, exit 0", async (t) => {
    const all = await checks(ready(t), { env: { PATH: pathOf(toolBin, gitBin) } });
    assert.equal(all.gh.ok, false);
  });

  test("gh that hangs → null within the 5-second limit", { skip: POSIX_ONLY }, async (t) => {
    const slow = binDir(["gh"], { body: () => "exec /bin/sleep 30" });
    const root = ready(t);
    const start = Date.now();
    const all = await checks(root, { env: { PATH: pathOf(slow, toolBin, gitBin) } });
    const took = Date.now() - start;
    assert.equal(all.gh.ok, null);
    assert.ok(took >= 4500 && took < 12000, `${took} ms`);
  });

  test("a gh in the project folder is never started", { skip: POSIX_ONLY }, (t) => {
    const marker = path.join(makeTempDir(t), "ran");
    const root = repo(t);
    put(root, "gh", `#!/bin/sh\n: > '${marker}'\n`);
    fs.chmodSync(path.join(root, "gh"), 0o755);
    // "." first: a gh started in the project folder would be this one.
    const res = cli(root, ["init", "--json"], { env: { PATH: pathOf(".", DEFAULT_PATH) } });
    assert.equal(JSON.parse(res.stdout).details.checks.length, 9, res.stdout + res.stderr);
    assert.equal(fs.existsSync(marker), false);
  });

  test("the plain output lists what is open and ends with the next step", { skip: PTY }, async (t) => {
    const root = ready(t);
    const res = await pty(root, []);
    assert.equal(res.status, 0, res.output);
    for (const part of ["git switch -c feat/<name>", "git remote add origin <url>", "git config user.name"]) assert.ok(res.output.includes(part), `${part} in:\n${res.output}`);
    assert.match(res.output.trim().split("\n").slice(-2).join("\n"), /\/d3n-(brainstorm|plan-intake)/);
  });
});

test("--help and --help --json name init", (t) => {
  const root = repo(t);
  assert.match(cli(root, ["--help"]).stdout, /^\s+init\b/m);
  assert.ok(JSON.parse(cli(root, ["--help", "--json"]).stdout).commands.includes("init"));
});

describe("which skills each role has", () => {
  const SKILL = "---\nname: x\n---\n";
  const setup = (skills, files = {}) => ({
    ".swarm/config.json": json({ ...COMPLETE, ...(skills ? { skills } : {}) }), ".swarm/config.example.jsonc": exampleSource(), ".gitignore": ".swarm/\n", ...files
  });

  test("lists the built-in skills from the role prompts and those of the config, for all seven roles", async (t) => {
    const root = repo(t, setup({ "code-agent": ["agent-skills/mine"] }, { "agent-skills/mine/SKILL.md": SKILL }));
    const { skills } = assertOk(await init(root, {}));
    assert.deepEqual(Object.keys(skills.roles), ["code-agent", "test-agent", "docs-agent", "spec-reviewer", "quality-reviewer", "security-agent", "ui-agent"]);
    assert.ok(skills.roles["code-agent"].builtin.includes("d3n-ui-audit"));
    assert.deepEqual(skills.roles["code-agent"].config, ["agent-skills/mine"]);
    assert.deepEqual(skills.roles["docs-agent"], { builtin: [], config: [], missing: [] });
    assert.deepEqual(skills.unlisted, []);
  });

  test("names a copied skill that no role lists, but not a folder without SKILL.md", async (t) => {
    const root = repo(t, setup({ "ui-agent": ["agent-skills/used"], "test-agent": ["agent-skills/typo"] }, {
      "agent-skills/used/SKILL.md": SKILL, "agent-skills/forgotten/SKILL.md": SKILL, "agent-skills/notes/README.md": "x\n"
    }));
    assert.deepEqual(assertOk(await init(root, {})).skills.unlisted, ["agent-skills/forgotten"]);
    const text = cli(root, ["init"]);
    const out = text.stdout + text.stderr;
    assert.match(out, /^skills ui-agent: d3n-ui-audit.*, agent-skills\/used$/m);
    assert.match(out, /^skills docs-agent: none$/m);
    assert.match(out, /^skills test-agent: d3n-test-audit, agent-skills\/typo \(not found\)$/m);
    assert.match(out, /^note: agent-skills\/forgotten has a SKILL\.md, but no role lists it/m);
  });

  test("the report in a real terminal has them too", { skip: PTY }, async (t) => {
    const root = repo(t, setup(null, { "agent-skills/forgotten/SKILL.md": SKILL }));
    const { status, output } = await pty(root, []);
    assert.equal(status, 0, output);
    assert.match(output, /^skills code-agent: .*d3n-ui-audit/m);
    assert.match(output, /^note: agent-skills\/forgotten has/m);
  });
});
