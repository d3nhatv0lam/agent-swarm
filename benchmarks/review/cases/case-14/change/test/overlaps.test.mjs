import assert from "node:assert/strict";
import { test } from "node:test";
import { dryRun } from "../src/dry-run.mjs";
import { commitOn, makeRepo, run, tempDir, writeFiles } from "./helpers.mjs";

const plans = [
  { id: "a", branch: "plan/a" },
  { id: "b", branch: "plan/b" }
];
const lines = (first, last) => [first, "2", "3", "4", "5", "6", "7", "8", last, ""].join("\n");

/** One branch per plan, each with one commit. */
function setup(t, changes) {
  const repo = makeRepo(tempDir(t), {
    files: { "README.md": "app", "src/app.mjs": lines("1", "9"), "src/old.mjs": "export const old = 1;\n", "docs/guide.md": "How to start\n" }
  });
  for (const [id, change] of Object.entries(changes)) commitOn(repo, `plan/${id}`, change);
  return repo;
}

test("plans that change different files are clean", (t) => {
  const repo = setup(t, { a: { write: { "src/a.mjs": "from a" } }, b: { write: { "src/app.mjs": lines("1", "b") } } });
  assert.deepEqual(dryRun({ repo, into: "main", plans }), {
    clean: true,
    conflicts: [],
    filesByPlan: { a: ["src/a.mjs"], b: ["src/app.mjs"] },
    overlaps: []
  });
});

test("the files of a plan come from all its commits, and not from those of the target", (t) => {
  const repo = setup(t, { a: { write: { "src/new.mjs": "a new module", "docs/résumé 1.md": "Ana" }, remove: ["src/old.mjs"] } });
  commitOn(repo, "plan/a", { write: { "README.md": "app, second edition" } });
  commitOn(repo, "main", { write: { "docs/guide.md": "changed on main" } });
  const { filesByPlan } = dryRun({ repo, into: "main", plans: [plans[0]] });
  assert.deepEqual(filesByPlan, { a: ["README.md", "docs/résumé 1.md", "src/new.mjs", "src/old.mjs"] });
});

test("a plan without commits has no files", (t) => {
  const repo = setup(t, { b: { write: { "src/b.mjs": "from b" } } });
  assert.deepEqual(dryRun({ repo, into: "main", plans: [{ id: "a", branch: "feat/work" }, plans[1]] }), {
    clean: true,
    conflicts: [],
    filesByPlan: { a: [], b: ["src/b.mjs"] },
    overlaps: []
  });
});

test("a file in two plans is an overlap, also when the merge has no conflict", (t) => {
  for (const [path, a, b] of [
    ["src/app.mjs", { write: { "src/app.mjs": lines("a", "9") } }, { write: { "src/app.mjs": lines("1", "b") } }],
    ["src/new.mjs", { write: { "src/new.mjs": "same" } }, { write: { "src/new.mjs": "same" } }],
    ["src/old.mjs", { remove: ["src/old.mjs"] }, { remove: ["src/old.mjs"] }]
  ]) {
    assert.deepEqual(dryRun({ repo: setup(t, { a, b }), into: "main", plans }), {
      clean: false,
      conflicts: [],
      filesByPlan: { a: [path], b: [path] },
      overlaps: [{ path, plans: ["a", "b"] }]
    });
  }
});

test("a file with a conflict between two plans is an overlap too", (t) => {
  const repo = setup(t, { a: { write: { "src/old.mjs": "export const old = 2;\n" } }, b: { remove: ["src/old.mjs"] } });
  const { clean, conflicts, overlaps } = dryRun({ repo, into: "main", plans });
  assert.equal(clean, false);
  assert.deepEqual(conflicts, [{ id: "b", paths: ["src/old.mjs"] }]);
  assert.deepEqual(overlaps, [{ path: "src/old.mjs", plans: ["a", "b"] }]);
});

test("a text conflict with the target alone is not clean and not an overlap", (t) => {
  const repo = setup(t, { a: { write: { "docs/guide.md": "from a" } }, b: { write: { "src/b.mjs": "from b" } } });
  commitOn(repo, "main", { write: { "docs/guide.md": "from main" } });
  assert.deepEqual(dryRun({ repo, into: "main", plans }), {
    clean: false,
    conflicts: [{ id: "a", paths: ["docs/guide.md"] }],
    filesByPlan: { a: ["docs/guide.md"], b: ["src/b.mjs"] },
    overlaps: []
  });
});

test("overlaps are sorted by path, and their plans by id", (t) => {
  const repo = setup(t, {
    a: { write: { "z.txt": "same", "m.txt": "same" } },
    b: { write: { "z.txt": "same", "b.txt": "same" } },
    c: { write: { "z.txt": "same", "m.txt": "same", "b.txt": "same" } }
  });
  for (const order of [["c", "b", "a"], ["b", "a", "c"]]) {
    const plans = order.map((id) => ({ id, branch: `plan/${id}` }));
    assert.deepEqual(dryRun({ repo, into: "main", plans }).overlaps, [
      { path: "b.txt", plans: ["b", "c"] },
      { path: "m.txt", plans: ["a", "c"] },
      { path: "z.txt", plans: ["a", "b", "c"] }
    ]);
  }
});

test("the files of a plan are sorted, also when git is set to another order", (t) => {
  const repo = setup(t, { a: { write: { "a.txt": "from a", "m.txt": "from a", "z.txt": "from a" } } });
  writeFiles(repo, { ".git/order": "z*\n" });
  run(repo, "config", "diff.orderFile", ".git/order");
  assert.deepEqual(dryRun({ repo, into: "main", plans: [plans[0]] }).filesByPlan, { a: ["a.txt", "m.txt", "z.txt"] });
});

test("the files are those of the branches, not of tags with their names", (t) => {
  for (const name of ["feat/work", "plan/a"]) {
    const repo = setup(t, {});
    commitOn(repo, "feat/work", { write: { "work.txt": "from work" } });
    run(repo, "branch", "plan/a", "feat/work");
    commitOn(repo, "plan/a", { write: { "src/a.mjs": "from a" } });
    run(repo, "tag", name, "main");
    assert.deepEqual(dryRun({ repo, into: "feat/work", plans: [plans[0]] }).filesByPlan, { a: ["src/a.mjs"] }, name);
  }
});
