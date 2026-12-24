import assert from "node:assert/strict";
import { test } from "node:test";
import { start } from "../src/start.mjs";
import { commitOn, makeRepo, run, snapshot, tempDir } from "./helpers.mjs";

/** The error of a start that must be refused and change nothing. */
function refusal(repo, config = {}) {
  const before = snapshot(repo);
  let error;
  assert.throws(() => start({ repo, config, runId: "run-1" }), (err) => {
    error = err;
    return err.code === "E_BAD_BASE";
  });
  assert.deepEqual(snapshot(repo), before);
  return error;
}

test("starts on a clean feature branch and writes nothing", (t) => {
  const repo = makeRepo(tempDir(t));
  const head = commitOn(repo, "feat/work", { write: { "src/app.mjs": "app" } });
  const before = snapshot(repo);
  const result = start({ repo, config: { publish: { protectedBranches: ["release/*"] } }, runId: "run-1" });
  assert.deepEqual(result, { runId: "run-1", base: head });
  assert.match(result.base, /^[0-9a-f]{40}$/);
  assert.deepEqual(snapshot(repo), before);
});

test("a protected branch is refused", (t) => {
  const dir = tempDir(t);
  refusal(makeRepo(dir, { branch: "main" }));
  refusal(makeRepo(dir, { branch: "master" }));
  refusal(makeRepo(dir, { branch: "develop" }), { defaultBranch: "develop" });
  refusal(makeRepo(dir, { branch: "release/1.0" }), { publish: { protectedBranches: ["release/*"] } });
});

test("a detached HEAD is refused", (t) => {
  const dir = tempDir(t);
  const repo = makeRepo(dir);
  run(repo, "checkout", "-q", "--detach");
  assert.notEqual(refusal(repo).message, refusal(makeRepo(dir, { branch: "main" })).message);
});

test("a tag with the name of the branch does not hide it", (t) => {
  const dir = tempDir(t);
  const onMain = makeRepo(dir, { branch: "main" });
  run(onMain, "tag", "main");
  refusal(onMain);

  const repo = makeRepo(dir);
  run(repo, "tag", "feat/work");
  const head = commitOn(repo, "feat/work", { write: { "src/app.mjs": "app" } });
  assert.equal(start({ repo, config: {}, runId: "run-1" }).base, head);
});
