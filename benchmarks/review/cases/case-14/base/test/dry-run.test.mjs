import assert from "node:assert/strict";
import { test } from "node:test";
import { dryRun } from "../src/dry-run.mjs";
import { commitOn, makeRepo, run, snapshot, tempDir } from "./helpers.mjs";

const plans = [
  { id: "a", branch: "plan/a" },
  { id: "b", branch: "plan/b" }
];
const setup = (t) => makeRepo(tempDir(t), { files: { "README.md": "app", "src/app.mjs": "app" } });

test("plans that change different files have no conflict", (t) => {
  const repo = setup(t);
  commitOn(repo, "plan/a", { write: { "src/a.mjs": "from a" } });
  commitOn(repo, "plan/b", { write: { "src/b.mjs": "from b" } });
  const { clean, conflicts } = dryRun({ repo, into: "main", plans });
  assert.equal(clean, true);
  assert.deepEqual(conflicts, []);
});

test("a conflict between two plans names the later one and its files", (t) => {
  const repo = setup(t);
  commitOn(repo, "plan/a", { write: { "src/app.mjs": "from a", "docs/résumé 1.md": "from a" } });
  commitOn(repo, "plan/b", { write: { "src/app.mjs": "from b", "docs/résumé 1.md": "from b", "src/b.mjs": "from b" } });
  const { clean, conflicts } = dryRun({ repo, into: "main", plans });
  assert.equal(clean, false);
  assert.deepEqual(conflicts, [{ id: "b", paths: ["docs/résumé 1.md", "src/app.mjs"] }]);
});

test("a conflict with the target is found", (t) => {
  const repo = setup(t);
  commitOn(repo, "plan/a", { write: { "src/app.mjs": "from a" } });
  commitOn(repo, "plan/b", { write: { "src/b.mjs": "from b" } });
  commitOn(repo, "main", { write: { "src/app.mjs": "from main" } });
  const { clean, conflicts } = dryRun({ repo, into: "main", plans });
  assert.equal(clean, false);
  assert.deepEqual(conflicts, [{ id: "a", paths: ["src/app.mjs"] }]);
});

test("the dry run changes nothing", (t) => {
  const repo = setup(t);
  commitOn(repo, "plan/a", { write: { "src/app.mjs": "from a" } });
  commitOn(repo, "plan/b", { write: { "src/app.mjs": "from b" } });
  const before = snapshot(repo);
  dryRun({ repo, into: "main", plans });
  assert.deepEqual(snapshot(repo), before);
});

test("a tag with the name of a branch does not hide the branch", (t) => {
  for (const name of ["feat/work", "plan/a"]) {
    const repo = setup(t);
    commitOn(repo, "feat/work", { write: { "src/app.mjs": "from work" } });
    commitOn(repo, "plan/a", { write: { "src/app.mjs": "from a" } });
    run(repo, "tag", name, "main");
    const { conflicts } = dryRun({ repo, into: "feat/work", plans: [plans[0]] });
    assert.deepEqual(conflicts, [{ id: "a", paths: ["src/app.mjs"] }], name);
  }
});

test("a missing branch is refused", (t) => {
  const repo = setup(t);
  commitOn(repo, "plan/a", { write: { "src/a.mjs": "from a" } });
  assert.throws(() => dryRun({ repo, into: "main", plans }), { code: "E_BAD_BASE" });
  assert.throws(() => dryRun({ repo, into: "none", plans: [plans[0]] }), { code: "E_BAD_BASE" });
});

test("a plan with a conflict is left out of the later merges", (t) => {
  const repo = setup(t);
  commitOn(repo, "plan/a", { write: { "src/app.mjs": "from a" } });
  commitOn(repo, "plan/b", { write: { "src/app.mjs": "from b", "src/b.mjs": "from b" } });
  commitOn(repo, "plan/c", { write: { "src/b.mjs": "from c" } });
  commitOn(repo, "plan/d", { write: { "src/app.mjs": "from d" } });
  const { conflicts } = dryRun({ repo, into: "main", plans: ["a", "b", "c", "d"].map((id) => ({ id, branch: `plan/${id}` })) });
  assert.deepEqual(conflicts, [{ id: "b", paths: ["src/app.mjs"] }, { id: "d", paths: ["src/app.mjs"] }]);
});

test("a branch that builds on the target and on an earlier branch has no conflict", (t) => {
  const repo = makeRepo(tempDir(t));
  commitOn(repo, "feat/work", { write: { "work.txt": "from work" } });
  commitOn(repo, "plan/a", { write: { "a.txt": "from a" } });
  run(repo, "checkout", "-q", "-b", "plan/b", "feat/work");
  run(repo, "merge", "-q", "--no-edit", "plan/a");
  run(repo, "checkout", "-q", "feat/work");
  commitOn(repo, "plan/b", { write: { "work.txt": "from b", "a.txt": "from b" } });
  assert.deepEqual(dryRun({ repo, into: "feat/work", plans }).conflicts, []);
});

test("when git cannot answer, the error says so", (t) => {
  assert.throws(() => dryRun({ repo: tempDir(t), into: "main", plans }), { code: "E_GIT" });

  const repo = setup(t);
  run(repo, "branch", "plan/a", run(repo, "commit-tree", "HEAD^{tree}", "-m", "another first commit"));
  assert.throws(() => dryRun({ repo, into: "main", plans: [plans[0]] }), { code: "E_GIT" });
});
