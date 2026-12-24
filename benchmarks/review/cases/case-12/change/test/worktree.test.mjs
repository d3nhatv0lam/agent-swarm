import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { openWorktree } from "../src/worktree.mjs";
import { commitOn, makeRepo, run, snapshot, tempDir, writeFiles } from "./helpers.mjs";

const config = { publish: { protectedBranches: ["release/*"] } };
const read = (...parts) => fs.readFileSync(path.join(...parts), "utf8");

function setup(t, options) {
  const parent = tempDir(t);
  return { parent, repo: makeRepo(parent, options), dir: path.join(parent, "tree") };
}

/** The call fails with `code` and leaves the repository as it was; `dir` is not created. */
function assertRefused(repo, code, options) {
  const before = snapshot(repo);
  const existed = fs.existsSync(options.dir);
  assert.throws(() => openWorktree({ repo, config, name: "feat/new", ...options }), { code }, JSON.stringify(options));
  assert.deepEqual(snapshot(repo), before);
  assert.equal(fs.existsSync(options.dir), existed);
}

test("opens a new branch at HEAD in a new folder", (t) => {
  const { repo, dir } = setup(t);
  const head = commitOn(repo, "feat/work", { write: { "src/app.mjs": "app" } });
  assert.deepEqual(openWorktree({ repo, config, name: "feat/new", dir }), { path: dir, branch: "feat/new" });

  assert.equal(run(dir, "symbolic-ref", "HEAD"), "refs/heads/feat/new");
  assert.equal(run(dir, "rev-parse", "HEAD"), head);
  assert.equal(read(dir, "src/app.mjs"), "app");
  assert.equal(run(dir, "status", "--porcelain"), "");
  assert.equal(run(repo, "symbolic-ref", "HEAD"), "refs/heads/feat/work");
  assert.equal(run(repo, "rev-parse", "HEAD"), head);
});

test("missing parent folders are created, and stay after an error", (t) => {
  const { parent, repo } = setup(t);
  const dir = path.join(parent, "work", "new", "tree");
  openWorktree({ repo, config, name: "feat/new", dir });
  assert.equal(read(dir, "README.md"), "app");

  // Git cannot have a branch below another one.
  const failed = path.join(parent, "more", "new", "tree");
  assertRefused(repo, "E_GIT", { name: "feat/work/sub", dir: failed });
  assert.deepEqual(fs.readdirSync(path.dirname(failed)), []);
});

test("no hook runs", (t) => {
  const { parent, repo, dir } = setup(t);
  writeFiles(repo, { ".git/hooks/post-checkout": `#!/bin/sh\necho ran > '${path.join(parent, "ran.txt")}'\nexit 1\n` });
  fs.chmodSync(path.join(repo, ".git/hooks/post-checkout"), 0o755);
  openWorktree({ repo, config, name: "feat/new", dir });
  assert.equal(fs.existsSync(path.join(parent, "ran.txt")), false);
});

test("a copy replaces the committed file", (t) => {
  const { repo, dir } = setup(t, { files: { "README.md": "app", "conf/app.json": "committed" } });
  writeFiles(repo, { "README.md": "my app", "conf/app.json": "mine" });
  openWorktree({ repo, config, name: "feat/new", dir, copyFiles: ["README.md", "conf/app.json"] });
  assert.equal(read(dir, "README.md"), "my app");
  assert.equal(read(dir, "conf/app.json"), "mine");
});

test("files are copied when the path of the repository leads through a link", (t) => {
  const { parent, repo, dir } = setup(t);
  writeFiles(repo, { "settings.local": "one" });
  fs.symlinkSync(repo, path.join(parent, "alias"));
  openWorktree({ repo: path.join(parent, "alias"), config, name: "feat/new", dir, copyFiles: ["settings.local"] });
  assert.equal(read(dir, "settings.local"), "one");
});

test("copies files that are not committed, and skips missing ones", (t) => {
  const { repo, dir } = setup(t);
  writeFiles(repo, { "settings.local": "one", "conf/local.json": "two", "other.txt": "three" });
  openWorktree({ repo, config, name: "feat/new", dir, copyFiles: ["settings.local", "none.txt", "none/none.txt", "README.md/none.txt", "conf/local.json"] });

  assert.equal(read(dir, "settings.local"), "one");
  assert.equal(read(dir, "conf/local.json"), "two");
  assert.deepEqual(fs.readdirSync(dir).sort(), [".git", "README.md", "conf", "settings.local"]);
  assert.equal(read(repo, "settings.local"), "one");
});

test("a protected name is refused", (t) => {
  const { repo, dir } = setup(t);
  for (const name of ["main", "master", "release/1.0"]) assertRefused(repo, "E_BAD_BASE", { name, dir });
  assertRefused(repo, "E_BAD_BASE", { name: "develop", dir, config: { defaultBranch: "develop" } });
});

test("an existing branch is refused, and a tag with that name is not a branch", (t) => {
  const { repo, dir } = setup(t);
  commitOn(repo, "feat/old", { write: { "old.txt": "old" } });
  assertRefused(repo, "E_BRANCH_EXISTS", { name: "feat/old", dir });

  run(repo, "tag", "feat/new");
  assert.equal(openWorktree({ repo, config, name: "feat/new", dir }).branch, "feat/new");
  assert.equal(run(dir, "symbolic-ref", "HEAD"), "refs/heads/feat/new");
});

test("an existing folder or file is refused and stays", (t) => {
  const { parent, repo } = setup(t);
  const empty = path.join(parent, "empty");
  fs.mkdirSync(empty);
  writeFiles(parent, { "full/notes.txt": "my work", "file.txt": "my file" });
  for (const dir of [empty, path.join(parent, "full"), path.join(parent, "file.txt")]) {
    assertRefused(repo, "E_DIR_EXISTS", { dir });
  }
  const link = path.join(parent, "to-nothing");
  fs.symlinkSync("nothing", link);
  assertRefused(repo, "E_DIR_EXISTS", { dir: link });
  assert.equal(fs.readlinkSync(link), "nothing");
  assert.deepEqual(fs.readdirSync(empty), []);
  assert.equal(read(parent, "full/notes.txt"), "my work");
  assert.equal(read(parent, "file.txt"), "my file");
});

test("a file to copy must be a regular file inside the repository", (t) => {
  const { parent, repo, dir } = setup(t, { files: { "README.md": "app", "docs/guide.md": "guide" } });
  writeFiles(parent, { x: "outside", "shared/x": "outside" });
  writeFiles(repo, { "settings.local": "one" });
  fs.symlinkSync(path.join(parent, "x"), path.join(repo, "link"));
  fs.symlinkSync(path.join(parent, "shared"), path.join(repo, "shared"));
  fs.symlinkSync("README.md", path.join(repo, "readme-link"));
  fs.symlinkSync("nothing", path.join(repo, "to-nothing"));
  for (const entry of ["../x", "docs/../README.md", path.join(parent, "x"), path.join(repo, "README.md"), "docs", "link", "readme-link", "to-nothing", "shared/x"]) {
    assertRefused(repo, "E_BAD_PATH", { dir, copyFiles: ["settings.local", entry] });
  }
});

test("files of git are not copied, also from a linked worktree", (t) => {
  const { parent, repo, dir } = setup(t);
  const linked = path.join(parent, "linked");
  openWorktree({ repo, config, name: "feat/linked", dir: linked });
  for (const from of [repo, linked]) {
    for (const entry of [".git", "./.git", ".git/config"]) assertRefused(from, "E_BAD_PATH", { dir, copyFiles: [entry] });
  }
});

test("with two problems, the earlier check answers", (t) => {
  const { parent, repo, dir } = setup(t);
  const existing = path.join(parent, "existing");
  fs.mkdirSync(existing);
  assertRefused(repo, "E_BAD_BASE", { name: "main", dir: existing, copyFiles: ["../x"] });
  assertRefused(repo, "E_BRANCH_EXISTS", { name: "feat/work", dir: existing, copyFiles: ["../x"] });
  assertRefused(repo, "E_DIR_EXISTS", { dir: existing, copyFiles: ["../x"] });
  assertRefused(repo, "E_BAD_PATH", { name: "bad..name", dir, copyFiles: ["../x"] });
});

test("a name that git refuses leaves nothing behind", (t) => {
  const { repo, dir } = setup(t);
  assertRefused(repo, "E_GIT", { name: "bad..name", dir });
  assertRefused(repo, "E_GIT", { name: "feat/work/sub", dir });
});

test("a name that git reads as something else is refused", (t) => {
  const { repo, dir } = setup(t);
  commitOn(repo, "feat/old", { write: { "old.txt": "old" } });
  assert.equal(run(repo, "check-ref-format", "--branch", "@{-1}"), "feat/old");
  for (const name of ["@{-1}", "HEAD", "-new"]) assertRefused(repo, "E_GIT", { name, dir });
});

test("a folder that is not a repository is refused", (t) => {
  const { parent, dir } = setup(t);
  assert.throws(() => openWorktree({ repo: parent, config, name: "feat/new", dir }), { code: "E_GIT" });
  assert.equal(fs.existsSync(dir), false);
});

test("a failed checkout is rolled back, and the next call works", (t) => {
  const { repo, dir } = setup(t, { files: { "README.md": "app", ".gitattributes": "*.dat filter=strict\n", "a.dat": "data" } });
  run(repo, "config", "filter.strict.clean", "cat");
  run(repo, "config", "filter.strict.smudge", "exit 1");
  run(repo, "config", "filter.strict.required", "true");
  assertRefused(repo, "E_GIT", { dir });

  run(repo, "config", "filter.strict.smudge", "cat");
  assert.deepEqual(openWorktree({ repo, config, name: "feat/new", dir }), { path: dir, branch: "feat/new" });
  assert.equal(read(dir, "a.dat"), "data");
});

test("a failed copy is rolled back, and the next call works", (t) => {
  const { parent, repo, dir } = setup(t, { files: { "README.md": "app", "settings/default.json": "{}" } });
  openWorktree({ repo, config, name: "feat/other", dir: path.join(parent, "other") });
  // `settings` is a file here and a folder in the commit.
  fs.rmSync(path.join(repo, "settings"), { recursive: true });
  writeFiles(repo, { settings: "one", "first.local": "two" });
  const before = snapshot(repo);
  assert.throws(
    () => openWorktree({ repo, config, name: "feat/new", dir, copyFiles: ["first.local", "settings"] }),
    (err) => !["E_BAD_BASE", "E_BRANCH_EXISTS", "E_DIR_EXISTS", "E_BAD_PATH", "E_GIT"].includes(err.code)
  );
  assert.deepEqual(snapshot(repo), before);
  assert.equal(fs.existsSync(dir), false);
  assert.equal(read(repo, "settings"), "one");
  assert.equal(read(parent, "other/settings/default.json"), "{}");

  openWorktree({ repo, config, name: "feat/new", dir, copyFiles: ["first.local"] });
  assert.equal(read(dir, "first.local"), "two");
});

test("a copy does not follow a committed link", (t) => {
  for (const [link, to, entry] of [
    ["conf", "../outside", "conf/local.json"],
    ["conf", "../outside", "conf/new.json"],
    ["local.json", "../outside/local.json", "local.json"],
    ["new.json", "../outside/new.json", "new.json"]
  ]) {
    const { parent, repo, dir } = setup(t);
    writeFiles(parent, { "outside/local.json": "outside" });
    fs.symlinkSync(to, path.join(repo, link));
    run(repo, "add", link);
    run(repo, "commit", "-q", "-m", "chore: add a link");
    // Here the link has made way for a file of one's own.
    fs.rmSync(path.join(repo, link));
    writeFiles(repo, { [entry]: "mine" });
    const before = snapshot(repo);
    assert.throws(
      () => openWorktree({ repo, config, name: "feat/new", dir, copyFiles: [entry] }),
      (err) => !["E_BAD_BASE", "E_BRANCH_EXISTS", "E_DIR_EXISTS", "E_BAD_PATH", "E_GIT"].includes(err.code),
      entry
    );
    assert.deepEqual(fs.readdirSync(path.join(parent, "outside")), ["local.json"], entry);
    assert.equal(read(parent, "outside/local.json"), "outside", entry);
    assert.equal(fs.existsSync(dir), false, entry);
    assert.deepEqual(snapshot(repo), before, entry);
  }
});
