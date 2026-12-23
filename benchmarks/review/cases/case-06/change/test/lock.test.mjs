import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { runImport } from "../src/import.mjs";
import { acquireLock, releaseLock } from "../src/lock.mjs";

function makeDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lock-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, lock: path.join(dir, "import.lock") };
}

function age(file, minutes) {
  const at = new Date(Date.now() - minutes * 60 * 1000);
  fs.utimesSync(file, at, at);
}

test("AC-1, AC-2 (TC-01): a second import is skipped while the first runs", async (t) => {
  const { dir } = makeDir(t);
  let finish;
  const first = runImport(dir, () => new Promise((resolve) => (finish = resolve)));
  let ran = false;
  assert.deepEqual(await runImport(dir, async () => (ran = true)), { skipped: true });
  assert.equal(ran, false);
  finish(3);
  assert.deepEqual(await first, { skipped: false, rows: 3 });
});

test("AC-3 (TC-02): the lock is free after success and after a failure", async (t) => {
  const { dir, lock } = makeDir(t);
  await runImport(dir, async () => 1);
  assert.equal(fs.existsSync(lock), false);
  await assert.rejects(runImport(dir, async () => { throw new Error("bad row"); }), /bad row/);
  assert.equal(fs.existsSync(lock), false);
});

test("AC-4 (TC-03): a lock older than 10 minutes is taken over, a younger one is not", (t) => {
  const { lock } = makeDir(t);
  const old = acquireLock(lock);
  age(lock, 9);
  assert.equal(acquireLock(lock), null);
  age(lock, 11);
  const next = acquireLock(lock);
  assert.notEqual(next, null);
  assert.notEqual(next, old);
  assert.equal(fs.readFileSync(lock, "utf8"), next);
  assert.equal(acquireLock(lock), null, "the new owner holds a fresh lock");
});

test("AC-3 (TC-04): another token does not release the lock", (t) => {
  const { lock } = makeDir(t);
  const token = acquireLock(lock);
  releaseLock(lock, "someone-else");
  assert.equal(fs.readFileSync(lock, "utf8"), token);
  releaseLock(lock, token);
  assert.equal(fs.existsSync(lock), false);
  releaseLock(lock, token);
});
