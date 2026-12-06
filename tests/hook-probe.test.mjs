import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildRecord, truncate } from "../scripts/hook-probe.mjs";

const SCRIPT = fileURLToPath(new URL("../scripts/hook-probe.mjs", import.meta.url));

test("appends payload to <cwd>/.swarm/hook-probe.jsonl and prints nothing", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "probe-"));
  try {
    const payload = { hookEventName: "PreToolUse", cwd: repo, toolCall: { id: "t1", name: "run_command" } };
    const run = spawnSync(process.execPath, [SCRIPT, "PreToolUse"], { input: JSON.stringify(payload), encoding: "utf8" });
    assert.equal(run.status, 0);
    assert.equal(run.stdout, "");
    const lines = fs.readFileSync(path.join(repo, ".swarm", "hook-probe.jsonl"), "utf8").trim().split("\n");
    assert.equal(lines.length, 1);
    const record = JSON.parse(lines[0]);
    assert.equal(record.argvEvent, "PreToolUse");
    assert.equal(record.payload.toolCall.name, "run_command");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("survives empty and malformed stdin", () => {
  for (const input of ["", "not json"]) {
    const run = spawnSync(process.execPath, [SCRIPT], { input, encoding: "utf8", cwd: os.tmpdir() });
    assert.equal(run.status, 0);
    assert.equal(run.stdout, "");
  }
  fs.rmSync(path.join(os.tmpdir(), ".swarm", "hook-probe.jsonl"), { force: true });
});

test("keeps only whitelisted env keys and truncates long strings", () => {
  const record = buildRecord(JSON.stringify({ a: "x".repeat(2500) }), "Stop", { SWARM_ROLE: "code-agent", SECRET: "s" });
  assert.deepEqual(record.env, { SWARM_ROLE: "code-agent" });
  assert.match(record.payload.a, /\.\.\.\[\+500\]$/);
  assert.deepEqual(truncate([1, "a"]), [1, "a"]);
});
