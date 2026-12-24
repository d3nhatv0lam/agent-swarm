import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { branch, changedPaths, contentFp, git, head, isClean } from "../../scripts/lib/git.mjs";
import { listWorktrees } from "../../scripts/lib/worktree.mjs";
import {
  gitRun,
  makeSpecObject,
  makeTempDir,
  makeTempRepo,
  makeTestFirstRepo,
  runSwarmCli,
  toPosix
} from "./helpers.mjs";

const NULL_DEV = process.platform === "win32" ? "NUL" : "/dev/null";
const HARDENED = ["-c", "core.fsmonitor=false", "-c", `core.hooksPath=${NULL_DEV}`];
const KEYS = "^core\\.(autocrlf|eol)$";
const AUTOCRLF = "[core]\n\tautocrlf = true\n";
const isLookup = (call) => call.args.includes("config");
const read = (...parts) => fs.readFileSync(path.join(...parts), "utf8");

/** Only the given files as system and global config, whatever the machine has. */
function configEnv(dir, { system = AUTOCRLF, global = "" } = {}) {
  const env = {
    GIT_CONFIG_SYSTEM: path.join(dir, "system.cfg"),
    GIT_CONFIG_GLOBAL: path.join(dir, "global.cfg"),
    GIT_CONFIG_NOSYSTEM: undefined,
    GIT_CONFIG_COUNT: undefined,
    GIT_CONFIG_PARAMETERS: undefined,
    GIT_AUTHOR_NAME: "Swarm Test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Swarm Test",
    GIT_COMMITTER_EMAIL: "test@example.com"
  };
  if (system !== null) fs.writeFileSync(env.GIT_CONFIG_SYSTEM, system);
  fs.writeFileSync(env.GIT_CONFIG_GLOBAL, global);
  return env;
}

/** isClean() and contentFp() take no env, so they need the real one. */
function withEnv(env, fn) {
  const saved = Object.keys(env).map((k) => [k, process.env[k]]);
  const set = ([k, v]) => (v === undefined ? delete process.env[k] : (process.env[k] = v));
  Object.entries(env).forEach(set);
  try {
    return fn();
  } finally {
    saved.forEach(set);
  }
}

/** An old mtime makes git compare the contents. Otherwise the result depends on timing. */
function age(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === ".git") continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) age(full);
    else fs.utimesSync(full, 946684800, 946684800);
  }
}

/** Clones with the user's git, so the files get the line endings of the system config. */
function cloneAged(origin, dir, env) {
  const repo = path.join(dir, "checkout");
  gitRun(dir, ["clone", "-q", origin, repo], env);
  age(repo);
  return repo;
}

/** A fresh checkout of blobs with LF. The branch `side` changes f.txt. Never run a `git status` on it before the check: that hides the bug. */
function makeCheckout(t, { files = { "f.txt": "a\nb\n" }, ...config } = {}) {
  const dir = makeTempDir(t, "swarm-eol-");
  const origin = path.join(dir, "origin");
  fs.mkdirSync(origin);
  const plain = configEnv(origin, { system: "" });
  gitRun(origin, ["init", "-q", "-b", "main"], plain);
  for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(origin, rel), text);
  gitRun(origin, ["add", ...Object.keys(files)], plain);
  gitRun(origin, ["commit", "-q", "-m", "base"], plain);
  gitRun(origin, ["checkout", "-q", "-b", "side"], plain);
  fs.writeFileSync(path.join(origin, "f.txt"), "a\nside\n");
  gitRun(origin, ["add", "f.txt"], plain);
  gitRun(origin, ["commit", "-q", "-m", "side"], plain);
  gitRun(origin, ["checkout", "-q", "main"], plain);
  const env = configEnv(dir, config);
  return { dir, env, repo: cloneAged(origin, dir, env) };
}

/** Records the calls of a spawn, by default the real one. */
function spy(impl = spawnSync) {
  const calls = [];
  const spawn = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return impl(cmd, args, opts);
  };
  return {
    spawn,
    lookups: () => calls.filter(isLookup),
    commands: () => calls.filter((c) => !isLookup(c)),
    reset: () => calls.splice(0)
  };
}

/** The values of the `-c` pairs between the two hardening pairs and the subcommand, sorted. */
function addedFlags(call, subcommand) {
  assert.deepEqual(call.args.slice(0, 4), HARDENED);
  const extra = call.args.slice(4, call.args.indexOf(subcommand, 4));
  assert.ok(extra.every((a, i) => i % 2 === 1 || a === "-c"), `not only -c pairs: ${extra}`);
  assert.equal(extra.length % 2, 0, `odd number of arguments: ${extra}`);
  return extra.filter((_, i) => i % 2 === 1).sort();
}

const onlyFlags = (s, subcommand) => {
  assert.equal(s.commands().length, 1);
  return addedFlags(s.commands()[0], subcommand);
};

describe("system line-ending config (docs/specs/2026-12-24-backlog-batch, C-01)", () => {
  test("AC-1 / TC-01: isClean is true on an unmodified CRLF checkout", (t) => {
    const { repo, env } = makeCheckout(t);
    assert.equal(read(repo, "f.txt"), "a\r\nb\r\n", "the fixture must have CRLF");
    withEnv(env, () => assert.equal(isClean(repo), true));
  });

  // Its own checkout, because isClean() refreshes the index and would hide a `diff` without the flag.
  test("AC-1 / TC-01: changedPaths is empty on an unmodified CRLF checkout, and lists a real edit", (t) => {
    const { repo, env } = makeCheckout(t);
    assert.equal(read(repo, "f.txt"), "a\r\nb\r\n", "the fixture must have CRLF");
    const opts = { env: { ...process.env, ...env } };
    assert.deepEqual(changedPaths(repo, "HEAD", opts), []);
    fs.writeFileSync(path.join(repo, "f.txt"), "a\r\nedited\r\n");
    assert.deepEqual(changedPaths(repo, "HEAD", opts), ["f.txt"]);
    withEnv(env, () => assert.equal(isClean(repo), false));
  });

  test("AC-1: exactly status, diff, merge, worktree add and worktree remove get the flags", (t) => {
    const s = spy((_cmd, args) =>
      args.includes("--system")
        ? { status: 0, stdout: "core.autocrlf\ntrue\0core.eol\ncrlf\0", stderr: "" }
        : { status: args.includes("config") ? 1 : 0, stdout: "", stderr: "" }
    );
    const repo = makeTempDir(t);
    const env = configEnv(repo);
    for (const [args, flags] of [
      [["status", "--porcelain"], true],
      [["diff", "HEAD"], true],
      [["merge", "--no-ff", "x"], true],
      [["merge", "--abort"], true],
      [["worktree", "add", "../w"], true],
      [["worktree", "remove", "--force", "../w"], true],
      [["worktree", "list", "--porcelain"], false],
      [["worktree", "prune"], false],
      [["log", "status"], false],
      [["show", "HEAD:diff"], false],
      [["ls-files", "-z"], false],
      [["merge-base", "a", "b"], false],
      [["merge-tree", "--write-tree", "a", "b"], false],
      [["branch", "-D", "merge"], false],
      [["rev-parse", "HEAD"], false]
    ]) {
      s.reset();
      git(repo, args, { spawn: s.spawn, env });
      assert.deepEqual(onlyFlags(s, args[0]), flags ? ["core.autocrlf=true", "core.eol=crlf"] : [], args.join(" "));
    }
  });

  describe("AC-1, AC-2 / TC-02: which config wins", () => {
    const EOL_TOO = "[core]\n\tautocrlf = true\n\teol = crlf\n";
    for (const [name, { system, global, local = [], env: extra = {}, lookups }, expected] of [
      ["only the system sets autocrlf", {}, ["core.autocrlf=true"]],
      ["only the system sets eol", { system: "[core]\n\teol = crlf\n" }, ["core.eol=crlf"]],
      ["the system sets both", { system: EOL_TOO }, ["core.autocrlf=true", "core.eol=crlf"]],
      ["the repository sets autocrlf=false", { local: [["core.autocrlf", "false"]] }, []],
      ["the repository sets the same value", { local: [["core.autocrlf", "true"]] }, []],
      ["the global config sets autocrlf=input", { global: "[core]\n\tautocrlf = input\n" }, []],
      ["the global config names the key without a value and in capitals", { global: "[CORE]\n\tAutoCRLF\n" }, []],
      ["the worktree config sets autocrlf=false", { local: [["extensions.worktreeConfig", "true"], ["--worktree", "core.autocrlf", "false"]] }, []],
      ["the environment sets autocrlf=input", { env: { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.autocrlf", GIT_CONFIG_VALUE_0: "input" } }, []],
      ["the repository sets only eol=lf", { system: EOL_TOO, local: [["core.eol", "lf"]] }, ["core.autocrlf=true"]],
      ["the repository sets only autocrlf=input", { system: EOL_TOO, local: [["core.autocrlf", "input"]] }, ["core.eol=crlf"]],
      ["autocrlf without a value", { system: "[core]\n\tautocrlf\n" }, ["core.autocrlf"]],
      ["autocrlf twice, the last one false", { system: "[core]\n\tautocrlf = true\n\tautocrlf = false\n" }, ["core.autocrlf=false"]],
      ["autocrlf comes from an included file", { system: "[include]\n\tpath = included.cfg\n" }, ["core.autocrlf=input"]],
      ["the system file is missing", { system: null, lookups: 1 }, []],
      ["the system file is empty", { system: "", lookups: 1 }, []],
      ["the system file sets other keys only", { system: "[core]\n\tabbrev = 12\n[user]\n\tname = x\n", lookups: 1 }, []],
      ["the caller has GIT_CONFIG_NOSYSTEM=1", { env: { GIT_CONFIG_NOSYSTEM: "1" }, lookups: 0 }, []]
    ]) {
      test(`${name} -> ${expected.join(" ") || "no flag"}`, (t) => {
        const dir = makeTempDir(t, "swarm-eol-row-");
        const repo = path.join(dir, "repo");
        fs.mkdirSync(repo);
        fs.writeFileSync(path.join(dir, "included.cfg"), "[core]\n\tautocrlf = input\n");
        const env = configEnv(dir, { system, global });
        gitRun(repo, ["init", "-q"], env);
        for (const args of local) gitRun(repo, ["config", ...args], env);

        const s = spy();
        const res = git(repo, ["status", "--porcelain"], { spawn: s.spawn, env: { ...process.env, ...env, ...extra } });
        assert.equal(res.status, 0, res.stderr);
        assert.deepEqual(onlyFlags(s, "status"), expected);
        assert.equal(s.lookups().length, lookups ?? 2);
      });
    }
  });

  test("AC-2: every true form of GIT_CONFIG_NOSYSTEM stops the lookup, every false form does not", (t) => {
    const { dir, env } = makeCheckout(t);
    const run = (value, i) => {
      const repo = path.join(dir, `r${i}`);
      gitRun(dir, ["init", "-q", repo], env);
      const s = spy();
      git(repo, ["status"], { spawn: s.spawn, env: { ...process.env, ...env, GIT_CONFIG_NOSYSTEM: value } });
      return [onlyFlags(s, "status"), s.lookups().length];
    };
    ["1", "true", "yes", "on", "TRUE", "Yes", "oN", "2", "-1"].forEach((v, i) =>
      assert.deepEqual(run(v, `t${i}`), [[], 0], `GIT_CONFIG_NOSYSTEM="${v}"`)
    );
    ["0", "false", "no", "off", "OFF", ""].forEach((v, i) =>
      assert.deepEqual(run(v, `f${i}`), [["core.autocrlf=true"], 2], `GIT_CONFIG_NOSYSTEM="${v}"`)
    );
  });

  test("AC-2, AC-4: GIT_CONFIG_NOSYSTEM is checked before the kept result, and does not replace it", (t) => {
    const { repo, env } = makeCheckout(t);
    const s = spy();
    const run = (extra) => {
      s.reset();
      git(repo, ["status"], { spawn: s.spawn, env: { ...process.env, ...env, ...extra } });
      return [onlyFlags(s, "status"), s.lookups().length];
    };
    assert.deepEqual(run({ GIT_CONFIG_NOSYSTEM: "1" }), [[], 0]);
    assert.deepEqual(run({}), [["core.autocrlf=true"], 2]);
    assert.deepEqual(run({ GIT_CONFIG_NOSYSTEM: "1" }), [[], 0]);
    assert.deepEqual(run({}), [["core.autocrlf=true"], 0]);
  });

  test("AC-2 / TC-03: worktree add writes LF when the repository sets autocrlf=false", (t) => {
    const { dir, repo, env } = makeCheckout(t);
    gitRun(repo, ["config", "core.autocrlf", "false"], env);
    const res = git(repo, ["worktree", "add", "-b", "w", path.join(dir, "w"), "HEAD"], { env: { ...process.env, ...env } });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(read(dir, "w", "f.txt"), "a\nb\n");
  });

  test("AC-1 / TC-03: worktree add writes CRLF with only the system value; remove takes an unmodified worktree and refuses an edited one", (t) => {
    const { dir, repo, env } = makeCheckout(t);
    const opts = { env: { ...process.env, ...env } };
    const wt = path.join(dir, "w");
    const add = git(repo, ["worktree", "add", "-b", "w", wt, "HEAD"], opts);
    assert.equal(add.status, 0, add.stderr);
    assert.equal(read(wt, "f.txt"), "a\r\nb\r\n");

    fs.writeFileSync(path.join(wt, "f.txt"), "a\r\nedited\r\n");
    assert.notEqual(git(repo, ["worktree", "remove", wt], opts).status, 0);
    assert.equal(read(wt, "f.txt"), "a\r\nedited\r\n");

    fs.writeFileSync(path.join(wt, "f.txt"), "a\r\nb\r\n");
    age(wt);
    const remove = git(repo, ["worktree", "remove", wt], opts);
    assert.equal(remove.status, 0, remove.stderr);
    assert.equal(fs.existsSync(wt), false);
  });

  test("AC-1: core.eol=crlf of the system decides the line endings of worktree add", (t) => {
    const { dir, repo, env } = makeCheckout(t, {
      files: { "f.txt": "a\nb\n", ".gitattributes": "*.txt text\n" },
      system: "[core]\n\teol = crlf\n"
    });
    assert.equal(read(repo, "f.txt"), "a\r\nb\r\n", "the user's git writes CRLF");
    const res = git(repo, ["worktree", "add", "-b", "w", path.join(dir, "w"), "HEAD"], { env: { ...process.env, ...env } });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(read(dir, "w", "f.txt"), "a\r\nb\r\n");
  });

  test("AC-1: merge works on an unmodified CRLF checkout and writes CRLF", (t) => {
    const { repo, env } = makeCheckout(t);
    const res = git(repo, ["merge", "--no-ff", "-m", "m", "origin/side"], { env: { ...process.env, ...env } });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(read(repo, "f.txt"), "a\r\nside\r\n");
    assert.equal(gitRun(repo, ["cat-file", "blob", "HEAD:f.txt"], env).stdout, "a\nside\n");
  });

  test("AC-3 / TC-04: no other key of the system config reaches a command, and no script of it runs", (t) => {
    const { dir, repo, env } = makeCheckout(t, {
      files: { "f.txt": "a\nb\n", "g.txt": "g\n", ".gitattributes": "*.txt filter=x\n" }
    });
    const marks = path.join(dir, "marks");
    const hooks = path.join(dir, "hooks");
    fs.mkdirSync(marks);
    fs.mkdirSync(hooks);
    const script = (file, mark, more = "") => {
      fs.writeFileSync(file, `#!/bin/sh\n: > "${toPosix(path.join(marks, mark))}"\n${more}`);
      fs.chmodSync(file, 0o755);
      return toPosix(file);
    };
    script(path.join(hooks, "post-checkout"), "hook");
    script(path.join(hooks, "post-merge"), "hook");
    fs.writeFileSync(
      env.GIT_CONFIG_SYSTEM,
      `${AUTOCRLF}\tfsmonitor = ${script(path.join(dir, "fsmonitor.sh"), "fsmonitor")}
\thooksPath = ${toPosix(hooks)}
\tpager = ${script(path.join(dir, "pager.sh"), "pager", "cat\n")}
[diff]
\texternal = ${script(path.join(dir, "external.sh"), "external")}
[filter "x"]
\tclean = ${script(path.join(dir, "clean.sh"), "filter", "cat\n")}
[alias]
\tstatus = "!${script(path.join(dir, "alias.sh"), "alias")}"
`
    );
    const s = spy();
    const wt = path.join(dir, "w");
    const run = (...args) => {
      s.reset();
      const res = git(repo, args, { spawn: s.spawn, env: { ...process.env, ...env } });
      assert.equal(res.status, 0, res.stderr);
      assert.deepEqual(onlyFlags(s, args[0]), ["core.autocrlf=true"], args.join(" "));
      return res.stdout;
    };
    run("merge", "--no-ff", "-m", "m", "origin/side");
    run("worktree", "add", "-b", "w", wt, "HEAD");
    run("worktree", "remove", wt);
    fs.writeFileSync(path.join(repo, "g.txt"), "edited\r\n");
    assert.equal(run("status", "--porcelain"), " M g.txt\n");
    assert.match(run("diff", "HEAD"), /^\+edited/m);
    assert.deepEqual(fs.readdirSync(marks), []);

    // Control: with the user's git the same config does run the scripts.
    gitRun(repo, ["status", "--porcelain"], env);
    gitRun(repo, ["diff", "HEAD"], env);
    gitRun(repo, ["worktree", "add", "-q", "-b", "w2", wt, "HEAD"], env);
    assert.deepEqual(fs.readdirSync(marks).sort(), ["external", "filter", "fsmonitor", "hook"]);
  });

  test("AC-3: both lookups have the hardening flags, the cleaned environment and the agreed arguments", (t) => {
    const { repo, env } = makeCheckout(t);
    const s = spy();
    const scrubbed = {
      GIT_DIR: "/evil/git",
      GIT_WORK_TREE: "/evil/wt",
      GIT_INDEX_FILE: "/evil/index",
      GIT_COMMON_DIR: "/evil/common",
      GIT_OBJECT_DIRECTORY: "/evil/objects",
      GIT_ALTERNATE_OBJECT_DIRECTORIES: "/evil/alternates"
    };
    const res = git(repo, ["status", "--porcelain"], { spawn: s.spawn, env: { ...process.env, ...env, ...scrubbed } });
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(s.lookups().map((c) => c.args), [
      [...HARDENED, "config", "--system", "--includes", "-z", "--get-regexp", KEYS],
      [...HARDENED, "config", "-z", "--get-regexp", KEYS]
    ]);
    for (const call of [...s.lookups(), ...s.commands()]) {
      assert.equal(call.cmd, "git");
      assert.equal(call.opts.cwd, repo);
      assert.equal(call.opts.env.GIT_CONFIG_NOSYSTEM, "1");
      assert.equal(call.opts.env.GIT_CONFIG_SYSTEM, env.GIT_CONFIG_SYSTEM);
      for (const key of Object.keys(scrubbed)) assert.equal(call.opts.env[key], undefined, `${key} in ${call.args}`);
    }
  });

  test("AC-4 / TC-05: one lookup per repository and system file; other commands start one process", (t) => {
    const { dir, repo, env } = makeCheckout(t);
    const s = spy();
    const opts = { spawn: s.spawn, env: { ...process.env, ...env } };
    const counts = () => [s.commands().length, s.lookups().length];

    // Before the first lookup, so that a kept result cannot hide one.
    for (const run of [() => head(repo, opts), () => branch(repo, opts), () => listWorktrees(repo, opts)]) {
      s.reset();
      run();
      assert.deepEqual(counts(), [1, 0], s.commands()[0].args.join(" "));
    }

    s.reset();
    for (let i = 0; i < 3; i++) assert.equal(git(repo, ["status"], opts).status, 0);
    assert.deepEqual(counts(), [3, 2]);
    assert.deepEqual(s.commands().map((c) => addedFlags(c, "status")), Array(3).fill(["core.autocrlf=true"]));

    // The other commands use the same kept result.
    s.reset();
    git(repo, ["diff", "HEAD"], opts);
    assert.deepEqual(counts(), [1, 0]);

    const second = path.join(dir, "second");
    gitRun(dir, ["init", "-q", second], env);
    gitRun(second, ["config", "core.autocrlf", "false"], env);
    s.reset();
    git(second, ["status"], opts);
    assert.deepEqual(counts(), [1, 2]);
    assert.deepEqual(onlyFlags(s, "status"), []);

    const other = path.join(dir, "other.cfg");
    fs.writeFileSync(other, "[core]\n\tautocrlf = input\n");
    s.reset();
    git(repo, ["status"], { ...opts, env: { ...opts.env, GIT_CONFIG_SYSTEM: other } });
    assert.deepEqual(counts(), [1, 2]);
    assert.deepEqual(onlyFlags(s, "status"), ["core.autocrlf=input"]);
  });

  test("AC-4: an empty result is kept too", (t) => {
    const { repo, env } = makeCheckout(t, { system: "" });
    const s = spy();
    for (let i = 0; i < 3; i++) git(repo, ["status"], { spawn: s.spawn, env: { ...process.env, ...env } });
    assert.deepEqual([s.commands().length, s.lookups().length], [3, 1]);
  });

  describe("AC-1, AC-4 / TC-06: a failed lookup adds no flag, is kept, and the command still runs", () => {
    const enoent = { error: Object.assign(new Error("spawnSync git ENOENT"), { code: "ENOENT" }), status: null, stdout: null, stderr: null };
    const fatal = { status: 128, stdout: "core.autocrlf\ntrue\0", stderr: "fatal: bad config line 3\n" };
    const found = { status: 0, stdout: "core.autocrlf\ntrue\0", stderr: "" };
    for (const [name, first, second, lookups] of [
      ["the first one returns an error", enoent, found, 1],
      ["the first one exits with 128", fatal, found, 1],
      ["the second one returns an error", found, enoent, 2],
      ["the second one exits with 128", found, { ...fatal, stdout: "" }, 2]
    ]) {
      test(name, (t) => {
        const repo = makeTempDir(t);
        const done = { status: 0, stdout: "the command ran", stderr: "" };
        const s = spy((_cmd, args) => (args.includes("--system") ? first : args.includes("config") ? second : done));
        const opts = { spawn: s.spawn, env: { ...process.env, ...configEnv(repo) } };
        assert.equal(git(repo, ["status"], opts), done);
        assert.equal(git(repo, ["status"], opts), done);
        assert.deepEqual(s.commands().map((c) => addedFlags(c, "status")), [[], []]);
        assert.equal(s.lookups().length, lookups);
      });
    }

    test("a real system file with a syntax error", (t) => {
      const { repo, env } = makeCheckout(t, { system: "" });
      fs.writeFileSync(env.GIT_CONFIG_SYSTEM, "[core]\n\tautocrlf = true\n[broken\n");
      const s = spy();
      withEnv(env, () => assert.equal(isClean(repo, { spawn: s.spawn }), true));
      assert.deepEqual(onlyFlags(s, "status"), []);
      assert.equal(s.lookups().length, 1);
    });
  });

  test("AC-5 / TC-07: contentFp depends on the bytes only", (t) => {
    // sha256 of "f.txt\0<sha256 hex of the bytes>\n", computed with sha256sum.
    const FP = {
      "a\r\nb\r\n": "sha256:ed66084f74ec5b51978bc986e75bb519908a0e823cf53c1db52b7105077e133d",
      "a\r\nc\r\n": "sha256:14d849b9ef345ec983e82f10c13135941cf19f8d40ea37a525c92c409c82b068"
    };
    const { repo, env } = makeCheckout(t);
    const fp = (system) => withEnv({ ...env, ...(system ? {} : { GIT_CONFIG_SYSTEM: env.GIT_CONFIG_GLOBAL }) }, () => contentFp(repo));
    assert.equal(fp(true), FP["a\r\nb\r\n"]);
    assert.equal(fp(false), FP["a\r\nb\r\n"]);

    const index = path.join(repo, ".git", "index");
    const before = fs.readFileSync(index);
    gitRun(repo, ["status"], env);
    assert.notDeepEqual(fs.readFileSync(index), before, "git status must have refreshed the index");
    assert.equal(fp(true), FP["a\r\nb\r\n"]);
    assert.equal(fp(false), FP["a\r\nb\r\n"]);

    fs.writeFileSync(path.join(repo, "f.txt"), "a\r\nc\r\n");
    assert.equal(fp(true), FP["a\r\nc\r\n"]);
    assert.equal(fp(false), FP["a\r\nc\r\n"]);
  });

  test("AC-5 / TC-07: rewriting CRLF to LF changes contentFp although git sees no change", (t) => {
    const { repo, env } = makeCheckout(t);
    withEnv(env, () => {
      const [crlf, lf] = ["ed66084f74ec5b51978bc986e75bb519908a0e823cf53c1db52b7105077e133d", "d075b8ab989b7ac1e88d90d74053b49b14a15f945adf9ecee7277c709da67b0e"];
      assert.equal(contentFp(repo), `sha256:${crlf}`);
      assert.equal(isClean(repo), true);
      fs.writeFileSync(path.join(repo, "f.txt"), "a\nb\n");
      assert.equal(contentFp(repo), `sha256:${lf}`);
      // The size differs from the one in the index, so git calls the file modified until `git add` compares the blobs.
      gitRun(repo, ["add", "f.txt"]);
      assert.equal(isClean(repo), true);
      assert.equal(contentFp(repo), `sha256:${lf}`);
    });
  });

  test("AC-1 / TC-09: isClean is true with 200 CRLF files, and one edit among them is seen", (t) => {
    const files = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`n${i}.txt`, `line ${i}\nend\n`]));
    const { repo, env } = makeCheckout(t, { files });
    assert.equal(read(repo, "n199.txt"), "line 199\r\nend\r\n", "the fixture must have CRLF");
    withEnv(env, () => {
      assert.equal(isClean(repo), true);
      fs.writeFileSync(path.join(repo, "n199.txt"), "line 199\r\nEND\r\n");
      assert.equal(isClean(repo), false);
    });
  });

  describe("AC-6 / TC-08: the CLI on a fresh CRLF checkout", () => {
    const startable = (t) => {
      const origin = makeTestFirstRepo(t);
      const dir = makeTempDir(t, "swarm-eol-cli-");
      const env = configEnv(dir);
      const repo = cloneAged(origin.repoRoot, dir, env);
      assert.equal(read(repo, "src", "app.js"), "export const version = 1;\r\n", "the fixture must have CRLF");
      return { repo, start: () => runSwarmCli(["start", origin.planRelDir, "--as", "claude", "--json"], { cwd: repo, env }) };
    };

    test("start accepts the unmodified checkout", (t) => {
      const res = startable(t).start();
      assert.equal(res.status, 0, res.stdout || res.stderr);
      assert.equal(res.json.ok, true);
    });

    test("start refuses one edited line as a dirty working tree", (t) => {
      const { repo, start } = startable(t);
      fs.writeFileSync(path.join(repo, "src", "app.js"), "export const version = 3;\r\n");
      const res = start();
      assert.notEqual(res.status, 0);
      assert.equal(res.json?.code, "E_BAD_BASE", res.stdout || res.stderr);
      assert.equal(res.json.details.reason, "dirty working tree");
      assert.equal(fs.existsSync(path.join(repo, ".swarm", "current")), false);
    });

    test("verify-merge accepts an unmodified plan worktree and lists an edited one as worktree-dirty", (t) => {
      const { repoRoot, specId, planId, planRelDir } = makeTempRepo(t, {
        withSpecJson: makeSpecObject({ plans: [{ id: "01-demo", group: "g" }] })
      });
      const planBranch = `swarm/${specId}/${planId}`;
      gitRun(repoRoot, ["checkout", "-q", "-b", planBranch]);
      fs.writeFileSync(path.join(repoRoot, planRelDir, "handover.md"), "Outcome: closed\n");
      gitRun(repoRoot, ["add", "."]);
      gitRun(repoRoot, ["commit", "-q", "-m", "plan"]);
      gitRun(repoRoot, ["checkout", "-q", "feat/test"]);

      const dir = makeTempDir(t, "swarm-eol-cli-");
      const env = configEnv(dir);
      const repo = cloneAged(repoRoot, dir, env);
      const wt = path.join(dir, "w");
      gitRun(repo, ["worktree", "add", "-q", "-b", planBranch, wt, `origin/${planBranch}`], env);
      age(wt);
      assert.equal(read(wt, "src", "app.js"), "export const version = 1;\r\n", "the fixture must have CRLF");
      const verify = () =>
        runSwarmCli(["spec", "worktree", "verify-merge", `docs/specs/${specId}`, "--group", "g", "--json"], { cwd: repo, env });

      const ok = verify();
      assert.equal(ok.status, 0, ok.stdout || ok.stderr);
      assert.equal(ok.json.clean, true);

      fs.writeFileSync(path.join(wt, "src", "app.js"), "export const version = 3;\r\n");
      const dirty = verify();
      assert.notEqual(dirty.status, 0);
      assert.equal(dirty.json?.code, "E_TASKS_OPEN", dirty.stdout || dirty.stderr);
      assert.deepEqual(dirty.json.details.notReady, [{ planId, branch: planBranch, reason: "worktree-dirty" }]);
    });
  });
});

test("a -c pair of the caller comes after the system value, so it wins, and does not hide the subcommand", (t) => {
  const { repo, env } = makeCheckout(t);
  const { spawn, commands } = spy();
  git(repo, ["-c", "core.autocrlf=false", "status", "--porcelain"], { spawn, env: { ...process.env, ...env } });
  assert.deepEqual(commands()[0].args, [...HARDENED, "-c", "core.autocrlf=true", "-c", "core.autocrlf=false", "status", "--porcelain"]);
});
