import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { verifyMerge } from "../src/verify-merge.mjs";
import { commitOn, makeRepo, run, snapshot, tempDir, writeFiles } from "./helpers.mjs";

const branches = ["plan/a", "plan/b"];

/** Two branches that change different files. */
function setup(dir, into = "feat/epic") {
  const repo = makeRepo(dir, { branch: into });
  commitOn(repo, "plan/a", { write: { "a.txt": "from a" } });
  commitOn(repo, "plan/b", { write: { "b.txt": "from b" } });
  return repo;
}

function assertRefused(repo, code, options = {}) {
  const before = snapshot(repo);
  assert.throws(() => verifyMerge({ repo, config: {}, into: "feat/epic", branches, apply: true, ...options }), { code });
  assert.deepEqual(snapshot(repo), before);
}

test("apply merges every branch into the target, in order, with a merge commit each", (t) => {
  const repo = setup(tempDir(t));
  const others = () => ["main", ...branches].map((name) => run(repo, "rev-parse", name));
  const before = others();
  assert.deepEqual(verifyMerge({ repo, config: {}, into: "feat/epic", branches, apply: true }), {
    into: "feat/epic",
    clean: true,
    conflicts: [],
    applied: true,
    merged: ["plan/a", "plan/b"]
  });

  const [main, a, b] = before;
  assert.deepEqual(others(), before);
  assert.equal(run(repo, "rev-parse", "refs/heads/feat/epic^1^1"), main);
  assert.equal(run(repo, "rev-parse", "refs/heads/feat/epic^1^2"), a);
  assert.equal(run(repo, "rev-parse", "refs/heads/feat/epic^2"), b);
  assert.equal(run(repo, "show", "refs/heads/feat/epic:a.txt"), "from a");
  assert.equal(run(repo, "show", "refs/heads/feat/epic:b.txt"), "from b");
  assert.equal(run(repo, "status", "--porcelain"), "");
});

test("apply merges the branch, not a tag with its name", (t) => {
  const repo = setup(tempDir(t));
  run(repo, "tag", "plan/a", "main");
  verifyMerge({ repo, config: {}, into: "feat/epic", branches, apply: true });
  assert.equal(run(repo, "show", "HEAD:a.txt"), "from a");
});

test("apply into a protected branch is refused", (t) => {
  const dir = tempDir(t);
  for (const [into, config] of [
    ["main", {}],
    ["master", {}],
    ["develop", { defaultBranch: "develop" }],
    ["staging", { publish: { protectedBranches: ["staging"] } }],
    ["release/1.0", { publish: { protectedBranches: ["release/*"] } }]
  ]) {
    assertRefused(setup(dir, into), "E_PUBLISH_BLOCKED", { into, config });
  }
});

test("apply on a tree with changes is refused, and the changes stay", (t) => {
  const dir = tempDir(t);
  for (const [file, staged] of [["README.md", false], ["README.md", true], ["notes.txt", false]]) {
    const repo = setup(dir);
    writeFiles(repo, { [file]: "my work" });
    if (staged) run(repo, "add", file);
    assertRefused(repo, "E_BAD_BASE");
    run(repo, "config", "status.showUntrackedFiles", "no");
    assertRefused(repo, "E_BAD_BASE");
    assert.equal(fs.readFileSync(path.join(repo, file), "utf8"), "my work");
  }
});

test("apply with a missing branch or target merges nothing", (t) => {
  const repo = setup(tempDir(t));
  assertRefused(repo, "E_BAD_BASE", { branches: ["plan/a", "none"] });
  assertRefused(repo, "E_BAD_BASE", { into: "none" });
});

test("apply with a conflict merges nothing", (t) => {
  const repo = setup(tempDir(t));
  commitOn(repo, "plan/c", { write: { "a.txt": "from c" } });
  assertRefused(repo, "E_CONFLICT", { branches: ["plan/b", "plan/a", "plan/c"] });
});

test("when a later merge fails, the earlier ones are undone", (t) => {
  const repo = makeRepo(tempDir(t), { branch: "feat/epic", files: { "README.md": "app", ".gitignore": "build/\n", ".gitattributes": "*.dat filter=strict\n" } });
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

test("with two problems, the earlier check answers", (t) => {
  const dir = tempDir(t);
  const onMain = setup(dir, "main");
  commitOn(onMain, "plan/c", { write: { "a.txt": "from c" } });
  assertRefused(onMain, "E_PUBLISH_BLOCKED", { into: "main", branches: ["plan/a", "none"] });
  assertRefused(onMain, "E_PUBLISH_BLOCKED", { into: "main", branches: ["plan/a", "plan/c"] });
  writeFiles(onMain, { "notes.txt": "my work" });
  assertRefused(onMain, "E_PUBLISH_BLOCKED", { into: "main" });

  const conflicting = setup(dir);
  commitOn(conflicting, "plan/c", { write: { "a.txt": "from c" } });
  assertRefused(conflicting, "E_BAD_BASE", { branches: ["plan/a", "plan/c", "none"] });
  writeFiles(conflicting, { "notes.txt": "my work" });
  assertRefused(conflicting, "E_BAD_BASE", { branches: ["plan/a", "plan/c"] });
});

test("ignored files are not changes, and stay", (t) => {
  const repo = makeRepo(tempDir(t), { branch: "feat/epic", files: { "README.md": "app", ".gitignore": "build/\n" } });
  commitOn(repo, "plan/a", { write: { "a.txt": "from a" } });
  writeFiles(repo, { "build/app.js": "app" });
  assert.deepEqual(verifyMerge({ repo, config: {}, into: "feat/epic", branches: ["plan/a"], apply: true }).merged, ["plan/a"]);
  assert.equal(fs.readFileSync(path.join(repo, "build/app.js"), "utf8"), "app");
});

test("a branch that is already contained adds no commit", (t) => {
  const repo = setup(tempDir(t));
  verifyMerge({ repo, config: {}, into: "feat/epic", branches, apply: true });
  const before = snapshot(repo);
  assert.deepEqual(verifyMerge({ repo, config: {}, into: "feat/epic", branches, apply: true }).merged, branches);
  assert.deepEqual(snapshot(repo), before);
});

test("no hook runs", (t) => {
  const repo = setup(tempDir(t));
  for (const hook of ["pre-merge-commit", "commit-msg"]) {
    writeFiles(repo, { [`.git/hooks/${hook}`]: "#!/bin/sh\nexit 1\n" });
    fs.chmodSync(path.join(repo, ".git/hooks", hook), 0o755);
  }
  assert.deepEqual(verifyMerge({ repo, config: {}, into: "feat/epic", branches, apply: true }).merged, branches);
});

test("when git cannot read the tree, nothing is merged", (t) => {
  const repo = setup(tempDir(t));
  const epic = run(repo, "rev-parse", "HEAD");
  writeFiles(repo, { ".git/index": "not an index" });
  assert.throws(() => verifyMerge({ repo, config: {}, into: "feat/epic", branches, apply: true }), { code: "E_GIT" });
  assert.equal(run(repo, "rev-parse", "HEAD"), epic);
});
