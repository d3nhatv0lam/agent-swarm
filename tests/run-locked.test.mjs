import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LOCK_BUSY_EXIT, isPidAlive, parseArgs, releaseLock, tryAcquire } from "../scripts/run-locked.mjs";

const wrapper = fileURLToPath(new URL("../scripts/run-locked.mjs", import.meta.url));

function tempLock(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-lock-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, ".swarm", ".runner.lock");
}

function runSync(args, env = {}) {
  return spawnSync(process.execPath, ["--throw-deprecation", wrapper, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env }
  });
}

function runAsync(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--throw-deprecation", wrapper, ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("exit", (status) => resolve({ status, stdout, stderr, endedAt: Date.now() }));
  });
}

test("isPidAlive identifies current process and rejects invalid or dead PIDs", () => {
  assert.equal(isPidAlive(process.pid), true);
  assert.equal(isPidAlive(0), false);
  assert.equal(isPidAlive(-5), false);
  assert.equal(isPidAlive(99999999), false);
});

test("passes through stdout, exit code, and cleans up lock on exit", (t) => {
  const lock = tempLock(t);
  const ok = runSync(["--lock", lock, "--", process.execPath, "-e", "process.stdout.write('ok')"]);
  assert.equal(ok.status, 0);
  assert.equal(ok.stdout, "ok");
  assert.equal(fs.existsSync(lock), false);

  const fail = runSync(["--lock", lock, "--", process.execPath, "-e", "process.exit(7)"]);
  assert.equal(fail.status, 7);
  assert.equal(fs.existsSync(lock), false);
});

test("reclaims stale dead-PID and corrupt locks automatically", (t) => {
  const lock = tempLock(t);
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, JSON.stringify({ pid: 99999999, role: "exec-1", cmd: "old" }));

  const r1 = runSync(["--lock", lock, "--", process.execPath, "-e", "process.exit(0)"]);
  assert.equal(r1.status, 0);
  assert.equal(fs.existsSync(lock), false);

  fs.writeFileSync(lock, "{not-json");
  const old = new Date(Date.now() - 1000);
  fs.utimesSync(lock, old, old);
  const r2 = runSync(["--lock", lock, "--", process.execPath, "-e", "process.exit(0)"]);
  assert.equal(r2.status, 0);
  assert.equal(fs.existsSync(lock), false);
});

test("reclaims lock left behind by a crashed child holder", (t) => {
  const lock = tempLock(t);
  const crashed = spawnSync(process.execPath, [
    "-e",
    `const fs=require('fs'),path=require('path');fs.mkdirSync(path.dirname(${JSON.stringify(lock)}),{recursive:true});fs.writeFileSync(${JSON.stringify(lock)},JSON.stringify({pid:process.pid,role:'crashed'}));process.exit(1);`
  ]);
  assert.equal(crashed.status, 1);
  assert.equal(fs.existsSync(lock), true);

  const next = runSync(["--lock", lock, "--", process.execPath, "-e", "process.stdout.write('recovered')"]);
  assert.equal(next.status, 0);
  assert.equal(next.stdout, "recovered");
  assert.equal(fs.existsSync(lock), false);
});

test("contention: fails fast without --wait and preserves live holder lock", async (t) => {
  const lock = tempLock(t);
  const holder = runAsync(["--lock", lock, "--role", "test-agent", "--", process.execPath, "-e", "setTimeout(()=>{}, 600)"]);
  while (!fs.existsSync(lock)) {
    await new Promise((r) => setTimeout(r, 20));
  }

  const contender = runSync(["--lock", lock, "--", process.execPath, "-e", "process.exit(0)"]);
  assert.equal(contender.status, LOCK_BUSY_EXIT);
  assert.match(contender.stderr, /Lock busy.*role=test-agent/);
  assert.equal(fs.existsSync(lock), true);

  const done = await holder;
  assert.equal(done.status, 0);
  assert.equal(fs.existsSync(lock), false);
});

test("contention: --wait queues behind live holder and serialises execution", async (t) => {
  const lock = tempLock(t);
  const first = runAsync([
    "--lock",
    lock,
    "--",
    process.execPath,
    "-e",
    "setTimeout(()=>{process.stdout.write(String(Date.now()));}, 350)"
  ]);
  while (!fs.existsSync(lock)) {
    await new Promise((r) => setTimeout(r, 20));
  }
  const second = runAsync([
    "--lock",
    lock,
    "--wait",
    "5",
    "--",
    process.execPath,
    "-e",
    "process.stdout.write(String(Date.now()))"
  ]);

  const [r1, r2] = await Promise.all([first, second]);
  assert.equal(r1.status, 0);
  assert.equal(r2.status, 0);
  assert.ok(Number(r2.stdout) >= Number(r1.stdout), `expected ${r2.stdout} >= ${r1.stdout}`);
  assert.equal(fs.existsSync(lock), false);
});

test("supports single shell string and .cmd shims without deprecation warnings", (t) => {
  const lock = tempLock(t);
  const single = runSync(["--lock", lock, "--", `${JSON.stringify(process.execPath)} -e "process.stdout.write('sh')"`]);
  assert.equal(single.status, 0);
  assert.equal(single.stdout, "sh");
  assert.equal(single.stderr, "");

  const npmVer = runSync(["--lock", lock, "--", "npm", "--version"]);
  assert.equal(npmVer.status, 0);
  assert.equal(npmVer.stderr, "");
  assert.match(npmVer.stdout.trim(), /^\d+\.\d+/);
});

test("releaseLock never deletes another PID's lock and CLI validates usage", (t) => {
  const lock = tempLock(t);
  assert.equal(tryAcquire(lock, { pid: process.pid }).acquired, true);
  releaseLock(lock, process.pid + 1);
  assert.equal(fs.existsSync(lock), true);
  releaseLock(lock, process.pid);
  assert.equal(fs.existsSync(lock), false);

  assert.equal(runSync(["--bad-flag"]).status, 2);
  assert.equal(runSync(["--wait", "-1", "--", "echo"]).status, 2);
  assert.equal(runSync([]).status, 2);
  assert.equal(parseArgs(["--wait", "2", "--", "npm", "test"]).waitMs, 2000);
});
