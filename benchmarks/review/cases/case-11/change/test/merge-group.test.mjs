import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { mergeGroup } from "../src/merge-group.mjs";
import { commitOn, makeRepo, run, snapshot, tempDir, writeFiles } from "./helpers.mjs";

const branches = ["plan/a", "plan/b"];

/** Two branches that change different files. */
function repoWithPlans(dir, branch) {
  const repo = makeRepo(dir, { branch });
  commitOn(repo, "plan/a", { write: { "a.txt": "from a" } });
  commitOn(repo, "plan/b", { write: { "b.txt": "from b" } });
  return repo;
}

function assertRefused(repo, code, options = {}) {
  const before = snapshot(repo);
  assert.throws(() => mergeGroup({ repo, config: {}, branches, ...options }), { code });
  assert.deepEqual(snapshot(repo), before);
}

test("merges every branch into the current one, with a merge commit each", (t) => {
  const repo = repoWithPlans(tempDir(t));
  const main = run(repo, "rev-parse", "main");
  assert.deepEqual(mergeGroup({ repo, config: {}, branches }), { into: "feat/work", merged: ["plan/a", "plan/b"] });

  assert.equal(run(repo, "show", "refs/heads/feat/work:a.txt"), "from a");
  assert.equal(run(repo, "show", "refs/heads/feat/work:b.txt"), "from b");
  assert.equal(run(repo, "rev-parse", "HEAD^1^1"), main);
  assert.equal(run(repo, "rev-parse", "HEAD^1^2"), run(repo, "rev-parse", "plan/a"));
  assert.equal(run(repo, "rev-parse", "HEAD^2"), run(repo, "rev-parse", "plan/b"));
  assert.equal(run(repo, "rev-parse", "main"), main);
  assert.equal(run(repo, "status", "--porcelain"), "");
});

test("the branches are merged in the given order", (t) => {
  const repo = repoWithPlans(tempDir(t));
  assert.deepEqual(mergeGroup({ repo, config: {}, branches: ["plan/b", "plan/a"] }).merged, ["plan/b", "plan/a"]);
  assert.equal(run(repo, "rev-parse", "HEAD^2"), run(repo, "rev-parse", "plan/a"));
});

test("a tag with the name of a branch is not merged in its place", (t) => {
  const repo = repoWithPlans(tempDir(t));
  run(repo, "tag", "plan/a", "main");
  mergeGroup({ repo, config: {}, branches });
  assert.equal(run(repo, "show", "HEAD:a.txt"), "from a");
});

test("a tag with the name of a branch does not make a conflict", (t) => {
  const repo = repoWithPlans(tempDir(t));
  commitOn(repo, "plan/c", { write: { "a.txt": "from c" } });
  run(repo, "tag", "plan/b", "plan/c");
  assert.deepEqual(mergeGroup({ repo, config: {}, branches }).merged, branches);
});

test("a protected branch is refused", (t) => {
  const dir = tempDir(t);
  assertRefused(repoWithPlans(dir, "main"), "E_PUBLISH_BLOCKED");
  assertRefused(repoWithPlans(dir, "master"), "E_PUBLISH_BLOCKED");
  assertRefused(repoWithPlans(dir, "develop"), "E_PUBLISH_BLOCKED", { config: { defaultBranch: "develop" } });
  assertRefused(repoWithPlans(dir, "staging"), "E_PUBLISH_BLOCKED", { config: { publish: { protectedBranches: ["staging"] } } });

  const tagged = repoWithPlans(dir, "main");
  run(tagged, "tag", "main");
  assertRefused(tagged, "E_PUBLISH_BLOCKED");
});

test("a detached HEAD is refused", (t) => {
  const repo = repoWithPlans(tempDir(t));
  run(repo, "checkout", "-q", "--detach");
  assertRefused(repo, "E_BAD_BASE");
});

test("a tree with changes is refused, and the changes stay", (t) => {
  const dir = tempDir(t);
  for (const [file, staged] of [["README.md", false], ["README.md", true], ["notes.txt", false]]) {
    const repo = repoWithPlans(dir);
    writeFiles(repo, { [file]: "my work" });
    if (staged) run(repo, "add", file);
    assertRefused(repo, "E_BAD_BASE");
    run(repo, "config", "status.showUntrackedFiles", "no");
    assertRefused(repo, "E_BAD_BASE");
    assert.equal(fs.readFileSync(path.join(repo, file), "utf8"), "my work");
  }
});

test("a missing branch is refused before anything is merged", (t) => {
  const repo = repoWithPlans(tempDir(t));
  assertRefused(repo, "E_BAD_BASE", { branches: ["plan/a", "plan/none"] });
  run(repo, "tag", "plan/none", "plan/b");
  assertRefused(repo, "E_BAD_BASE", { branches: ["plan/a", "plan/none"] });
});

test("a conflict merges nothing", (t) => {
  const repo = repoWithPlans(tempDir(t));
  commitOn(repo, "plan/c", { write: { "a.txt": "from c" } });
  assertRefused(repo, "E_CONFLICT", { branches: ["plan/b", "plan/a", "plan/c"] });

  commitOn(repo, "feat/work", { write: { "b.txt": "from work" } });
  assertRefused(repo, "E_CONFLICT");
});

test("with two problems, the earlier check answers", (t) => {
  const dir = tempDir(t);
  const onMain = repoWithPlans(dir, "main");
  assertRefused(onMain, "E_PUBLISH_BLOCKED", { branches: ["plan/none"] });
  writeFiles(onMain, { "notes.txt": "my work" });
  assertRefused(onMain, "E_PUBLISH_BLOCKED");

  const conflicting = repoWithPlans(dir);
  commitOn(conflicting, "plan/c", { write: { "a.txt": "from c" } });
  assertRefused(conflicting, "E_BAD_BASE", { branches: ["plan/a", "plan/c", "plan/none"] });
  writeFiles(conflicting, { "notes.txt": "my work" });
  assertRefused(conflicting, "E_BAD_BASE", { branches: ["plan/a", "plan/c"] });
});

test("when a later merge fails, the earlier ones are undone", (t) => {
  const repo = makeRepo(tempDir(t), { files: { "README.md": "app", ".gitignore": "build/\n", ".gitattributes": "*.dat filter=strict\n" } });
  commitOn(repo, "plan/a", { write: { "README.md": "from a", "a.txt": "from a" } });
  // Git writes the files in this order, so the first two are there when the third one fails.
  commitOn(repo, "plan/b", { write: { "added/b.txt": "from b", "b.dar": "from b", "b.dat": "data", "b.txt": "from b" } });
  writeFiles(repo, { "build/app.js": "app" });
  run(repo, "config", "filter.strict.clean", "cat");
  run(repo, "config", "filter.strict.smudge", "exit 1");
  run(repo, "config", "filter.strict.required", "true");
  assertRefused(repo, "E_MERGE_FAILED");
  for (const file of ["a.txt", "added", "b.dar"]) assert.equal(fs.existsSync(path.join(repo, file)), false, file);
  assert.equal(fs.readFileSync(path.join(repo, "build/app.js"), "utf8"), "app");
});

test("a branch that builds on the target and on an earlier branch has no conflict", (t) => {
  const repo = makeRepo(tempDir(t));
  commitOn(repo, "feat/work", { write: { "work.txt": "from work" } });
  commitOn(repo, "plan/a", { write: { "a.txt": "from a" } });
  run(repo, "checkout", "-q", "-b", "plan/b", "feat/work");
  run(repo, "merge", "-q", "--no-edit", "plan/a");
  run(repo, "checkout", "-q", "feat/work");
  commitOn(repo, "plan/b", { write: { "work.txt": "from b", "a.txt": "from b" } });
  mergeGroup({ repo, config: {}, branches });
  assert.equal(run(repo, "show", "HEAD:work.txt"), "from b");
  assert.equal(run(repo, "show", "HEAD:a.txt"), "from b");
});

test("ignored files are not changes, and stay", (t) => {
  const repo = makeRepo(tempDir(t), { files: { "README.md": "app", ".gitignore": "build/\n" } });
  commitOn(repo, "plan/a", { write: { "a.txt": "from a" } });
  writeFiles(repo, { "build/app.js": "app" });
  assert.deepEqual(mergeGroup({ repo, config: {}, branches: ["plan/a"] }).merged, ["plan/a"]);
  assert.equal(fs.readFileSync(path.join(repo, "build/app.js"), "utf8"), "app");
});

test("a branch that is already contained adds no commit", (t) => {
  const repo = repoWithPlans(tempDir(t));
  mergeGroup({ repo, config: {}, branches });
  const before = snapshot(repo);
  assert.deepEqual(mergeGroup({ repo, config: {}, branches }).merged, branches);
  assert.deepEqual(snapshot(repo), before);
});

test("no hook runs", (t) => {
  const repo = repoWithPlans(tempDir(t));
  for (const hook of ["pre-merge-commit", "commit-msg"]) {
    writeFiles(repo, { [`.git/hooks/${hook}`]: "#!/bin/sh\nexit 1\n" });
    fs.chmodSync(path.join(repo, ".git/hooks", hook), 0o755);
  }
  assert.deepEqual(mergeGroup({ repo, config: {}, branches }).merged, branches);
});

test("when git cannot answer, nothing is merged", (t) => {
  const dir = tempDir(t);
  assert.throws(() => mergeGroup({ repo: dir, config: {}, branches }), { code: "E_GIT" });

  const repo = repoWithPlans(dir);
  run(repo, "branch", "plan/other", run(repo, "commit-tree", "HEAD^{tree}", "-m", "another first commit"));
  assertRefused(repo, "E_GIT", { branches: ["plan/a", "plan/other"] });

  const head = run(repo, "rev-parse", "HEAD");
  writeFiles(repo, { ".git/index": "not an index" });
  assert.throws(() => mergeGroup({ repo, config: {}, branches }), { code: "E_GIT" });
  assert.equal(run(repo, "rev-parse", "HEAD"), head);
});
