// Contract tests pinned to real Claude Code hook payloads captured on 2026-12-19
// (Claude Code CLI 2.1.353, `claude -p`, scripts/hook-selftest.mjs --harness claude;
// tests/fixtures/claude/live-probe-2026-12-19.jsonl). If these fail after a host update,
// re-run the selftest (spec/HARNESS_MATRIX.md) before changing policy code.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { normalize } from "../scripts/lib/normalize.mjs";

const records = fs
  .readFileSync(new URL("./fixtures/claude/live-probe-2026-12-19.jsonl", import.meta.url), "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));

const rootId = records.find((r) => r.argvEvent === "SessionStart").payload.session_id;
const tool = (event, name) => records.filter((r) => r.argvEvent === event && r.payload.tool_name === name);
const subRecords = records.filter((r) => typeof r.payload.agent_id === "string");

test("every payload carries session_id, cwd and hook_event_name matching the hook argv", () => {
  for (const { argvEvent, payload } of records) {
    for (const key of ["session_id", "cwd", "hook_event_name"]) {
      assert.ok(payload[key], `missing ${key}`);
    }
    assert.equal(payload.hook_event_name, argvEvent);
  }
});

test("Q-A5: hook process inherits harness environment (SWARM_ROLE, CLAUDE_PROJECT_DIR)", () => {
  assert.ok(records.every((r) => r.env.SWARM_ROLE === "probe-env-check"));
  assert.ok(records.every((r) => r.env.CLAUDE_PROJECT_DIR === "<REPO>"));
});

test("Q-A6: hooks fire inside subagents; session_id stays the root, agent_id/agent_type identify the subagent", () => {
  assert.ok(subRecords.length > 0, "subagent tool calls must be hooked");
  for (const { payload } of subRecords) {
    assert.equal(payload.session_id, rootId);
    assert.notEqual(payload.agent_id, rootId);
    assert.equal(payload.agent_type, "general-purpose");
  }
  assert.ok(records.filter((r) => !r.payload.agent_id).every((r) => r.payload.session_id === rootId));
});

test("subagent spawn tool is named `Agent` and its PostToolUse response carries agentId/agentType", () => {
  assert.equal(tool("PreToolUse", "Task").length, 0);
  const [post] = tool("PostToolUse", "Agent");
  assert.ok(post, "PostToolUse(Agent) captured");
  assert.equal(post.payload.tool_response.agentId, subRecords[0].payload.agent_id);
  assert.equal(post.payload.tool_response.agentType, "general-purpose");
});

test("Bash/Write/Edit tool_input shapes and Pre/Post share tool_use_id", () => {
  const [bash] = tool("PreToolUse", "Bash");
  assert.equal(bash.payload.tool_input.command, "git status --short");
  const [write] = tool("PreToolUse", "Write");
  assert.equal(write.payload.tool_input.file_path, "<REPO>/probe.txt");
  assert.equal(typeof write.payload.tool_input.content, "string");
  const [edit] = tool("PreToolUse", "Edit");
  assert.deepEqual(
    [edit.payload.tool_input.old_string, edit.payload.tool_input.new_string, edit.payload.tool_input.replace_all],
    ["hello", "world", false]
  );
  assert.equal(tool("PostToolUse", "Edit")[0].payload.tool_use_id, edit.payload.tool_use_id);
});

test("normalize() maps live payloads to root vs subagent sessions and repo-relative edits", () => {
  const env = { CLAUDE_PROJECT_DIR: "/repo" };
  const reroot = (p) => JSON.parse(JSON.stringify(p).replaceAll("<REPO>", "/repo"));

  const write = normalize("claude", reroot(tool("PreToolUse", "Write")[0].payload), env);
  assert.equal(write.sessionId, rootId);
  assert.equal(write.isSubagent, false);
  assert.deepEqual(write.editPaths.map((p) => p.replaceAll("\\", "/").replace(/^[A-Za-z]:/, "")), ["/repo/probe.txt"]);

  const bash = normalize("claude", reroot(tool("PreToolUse", "Bash")[0].payload), env);
  assert.deepEqual(bash.commands, ["git status --short"]);
  assert.deepEqual(bash.commandEntries.map((e) => [e.command, e.shell]), [["git status --short", "bash"]]);

  const sub = normalize("claude", reroot(subRecords[0].payload), env);
  assert.equal(sub.isSubagent, true);
  assert.equal(sub.sessionId, subRecords[0].payload.agent_id);
  assert.equal(sub.rootSessionId, rootId);
  assert.equal(sub.agentType, "general-purpose");
});
