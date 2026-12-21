// Contract tests pinned to real Antigravity CLI hook payloads captured on 2026-12-06
// (tests/fixtures/agy/cli-probe-main-and-subagent.jsonl). If these fail after a host
// update, re-run the hook probe / selftest (spec/HARNESS_MATRIX.md) before changing policy code.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const records = fs
  .readFileSync(new URL("./fixtures/agy/cli-probe-main-and-subagent.jsonl", import.meta.url), "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));

const main = records.find((r) => r.argvEvent === "SessionStart").payload.conversationId;
const tool = (event, name) => records.filter((r) => r.argvEvent === event && r.payload.toolCall?.name === name);

test("every payload carries conversation, root, cwd and event name", () => {
  for (const { payload } of records) {
    for (const key of ["conversationId", "rootConversationId", "cwd", "hookEventName", "workspacePaths"]) {
      assert.ok(payload[key], `missing ${key}`);
    }
  }
});

test("hooks fire inside invoke_subagent conversations with root = parent", () => {
  const sub = records.filter((r) => r.payload.conversationId !== main);
  assert.ok(sub.some((r) => r.payload.toolCall?.name === "read_file"));
  assert.ok(sub.every((r) => r.payload.rootConversationId === main));
});

test("tool args use PascalCase keys and Pre/Post share toolCall.id", () => {
  const [pre] = tool("PreToolUse", "run_command");
  assert.equal(typeof pre.payload.toolCall.args.CommandLine, "string");
  assert.equal(typeof tool("PreToolUse", "write_file")[0].payload.toolCall.args.Path, "string");
  const ids = tool("PostToolUse", "run_command").map((r) => r.payload.toolCall.id);
  assert.ok(ids.includes(pre.payload.toolCall.id));
});

test("PostToolUse for a background command fires after it finishes", () => {
  const bg = (r) => r.payload.toolCall.args.WaitMsBeforeAsync === 500;
  const pre = tool("PreToolUse", "run_command").find(bg);
  const post = tool("PostToolUse", "run_command").find(bg);
  assert.ok(Date.parse(post.ts) - Date.parse(pre.ts) >= 4000, "ping -n 6 takes ~5s");
});

test("hook process inherits harness environment", () => {
  assert.ok(records.every((r) => r.env.SWARM_ROLE === "probe-role"));
});

// Antigravity Desktop, 2026-12-06: coordinator spawned `/swarm` worker exec-1 which ran
// `git status` and posted [done], yet no hook record exists for any worker conversation.
test("Desktop: plugin hooks do NOT fire inside /swarm worker conversations", () => {
  const desktop = fs
    .readFileSync(new URL("./fixtures/agy/desktop-probe-swarm.jsonl", import.meta.url), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const conversations = new Set(desktop.map((r) => r.payload.conversationId));
  assert.equal(conversations.size, 1, "only the coordinator conversation is hooked");
  assert.ok(desktop.some((r) => r.payload.toolCall?.name === "swarm" && r.payload.toolCall.args.action === "add"));
  assert.ok(desktop.some((r) => r.payload.toolCall?.name === "post_message"));
});
