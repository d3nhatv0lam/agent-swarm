import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyMerge } from "../src/verify-merge.mjs";
import { commitOn, makeRepo, run, snapshot, tempDir, writeFiles } from "./helpers.mjs";

/** `feat/epic` is the target; `plan/a` and `plan/b` change different files, `plan/c` conflicts with `plan/a`. */
function setup(t) {
  const repo = makeRepo(tempDir(t));
  commitOn(repo, "feat/epic", { write: { "epic.txt": "epic" } });
  commitOn(repo, "plan/a", { write: { "a.txt": "from a" } });
  commitOn(repo, "plan/b", { write: { "b.txt": "from b" } });
  commitOn(repo, "plan/c", { write: { "a.txt": "from c", "c.txt": "from c" } });
  return repo;
}

test("a dry run of branches that fit together is clean and changes nothing", (t) => {
  const repo = setup(t);
  const before = snapshot(repo);
  assert.deepEqual(verifyMerge({ repo, config: {}, into: "feat/epic", branches: ["plan/a", "plan/b"] }), {
    into: "feat/epic",
    clean: true,
    conflicts: []
  });
  assert.deepEqual(snapshot(repo), before);
});

test("a dry run names the branch and the files of a conflict and changes nothing", (t) => {
  const repo = setup(t);
  const before = snapshot(repo);
  assert.deepEqual(verifyMerge({ repo, config: {}, into: "feat/epic", branches: ["plan/a", "plan/c", "plan/b"] }), {
    into: "feat/epic",
    clean: false,
    conflicts: [{ branch: "plan/c", paths: ["a.txt"] }]
  });
  assert.deepEqual(snapshot(repo), before);
});

test("a conflict with the target counts too, and every file is named as it is on disk", (t) => {
  const repo = setup(t);
  commitOn(repo, "feat/epic", { write: { "a.txt": "epic", "docs/résumé 1.md": "epic" } });
  commitOn(repo, "plan/a", { write: { "docs/résumé 1.md": "from a" } });
  const { clean, conflicts } = verifyMerge({ repo, config: {}, into: "feat/epic", branches: ["plan/a"] });
  assert.equal(clean, false);
  assert.deepEqual(conflicts, [{ branch: "plan/a", paths: ["a.txt", "docs/résumé 1.md"] }]);
});

test("a dry run into a protected branch is allowed", (t) => {
  const repo = setup(t);
  assert.deepEqual(verifyMerge({ repo, config: {}, into: "main", branches: ["plan/a"] }), { into: "main", clean: true, conflicts: [] });
});

test("a missing branch is refused, also when a tag has its name", (t) => {
  const repo = setup(t);
  for (const tagged of [false, true]) {
    if (tagged) run(repo, "tag", "none", "plan/a");
    assert.throws(() => verifyMerge({ repo, config: {}, into: "none", branches: ["plan/a"] }), { code: "E_BAD_BASE" });
    assert.throws(() => verifyMerge({ repo, config: {}, into: "feat/epic", branches: ["plan/a", "none"] }), { code: "E_BAD_BASE" });
  }
});

test("a tag with the name of a branch does not hide the branch", (t) => {
  for (const name of ["feat/epic", "plan/a"]) {
    const repo = setup(t);
    commitOn(repo, "feat/epic", { write: { "a.txt": "epic" } });
    run(repo, "tag", name, "main");
    assert.equal(verifyMerge({ repo, config: {}, into: "feat/epic", branches: ["plan/a"] }).clean, false, name);
  }
});

test("a branch with a conflict is left out of the later merges", (t) => {
  const repo = setup(t);
  commitOn(repo, "plan/d", { write: { "c.txt": "from d" } });
  commitOn(repo, "plan/e", { write: { "a.txt": "from e" } });
  const { conflicts } = verifyMerge({ repo, config: {}, into: "feat/epic", branches: ["plan/a", "plan/c", "plan/d", "plan/e"] });
  assert.deepEqual(conflicts, [{ branch: "plan/c", paths: ["a.txt"] }, { branch: "plan/e", paths: ["a.txt"] }]);
});

test("a branch that builds on the target and on an earlier branch has no conflict", (t) => {
  const repo = makeRepo(tempDir(t));
  commitOn(repo, "feat/work", { write: { "work.txt": "from work" } });
  commitOn(repo, "plan/a", { write: { "a.txt": "from a" } });
  run(repo, "checkout", "-q", "-b", "plan/b", "feat/work");
  run(repo, "merge", "-q", "--no-edit", "plan/a");
  run(repo, "checkout", "-q", "feat/work");
  commitOn(repo, "plan/b", { write: { "work.txt": "from b", "a.txt": "from b" } });
  assert.deepEqual(verifyMerge({ repo, config: {}, into: "feat/work", branches: ["plan/a", "plan/b"] }).conflicts, []);
});

test("a dry run on a tree with changes answers and leaves them alone", (t) => {
  const repo = setup(t);
  writeFiles(repo, { "README.md": "my work", "a.txt": "my work" });
  const before = snapshot(repo);
  assert.equal(verifyMerge({ repo, config: {}, into: "feat/epic", branches: ["plan/a"] }).clean, true);
  assert.deepEqual(snapshot(repo), before);
});

test("when git cannot answer, the error says so", (t) => {
  assert.throws(() => verifyMerge({ repo: tempDir(t), config: {}, into: "feat/epic", branches: ["plan/a"] }), { code: "E_GIT" });

  const repo = setup(t);
  run(repo, "branch", "plan/other", run(repo, "commit-tree", "HEAD^{tree}", "-m", "another first commit"));
  assert.throws(() => verifyMerge({ repo, config: {}, into: "feat/epic", branches: ["plan/a", "plan/other"] }), { code: "E_GIT" });
});
