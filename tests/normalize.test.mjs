import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { normalize, patchPaths } from "../scripts/lib/normalize.mjs";

const agyRecords = fs
  .readFileSync(new URL("./fixtures/agy/cli-probe-main-and-subagent.jsonl", import.meta.url), "utf8")
  .trim()
  .split("\n")
  .map((l) => JSON.parse(l).payload);
const agy = (name) => agyRecords.find((p) => p.hookEventName === "PreToolUse" && p.toolCall?.name === name);

test("agy: real run_command payload", () => {
  const ctx = normalize("agy", agy("run_command"));
  assert.equal(ctx.harness, "agy");
  assert.equal(ctx.event, "PreToolUse");
  assert.deepEqual(ctx.commands, ["git status --short"]);
  assert.deepEqual(ctx.editPaths, []);
  assert.ok(ctx.sessionId && ctx.rootSessionId);
  assert.equal(ctx.repoRoot, "D:\\work\\swarm-probe");
});

test("agy: real write_file payload gives absolute edit path", () => {
  const ctx = normalize("agy", agy("write_file"));
  assert.deepEqual(ctx.editPaths, ["D:\\work\\swarm-probe\\probe.txt"]);
  assert.deepEqual(ctx.commands, []);
});

test("agy: subagent read_file keeps own session and root", () => {
  const p = agy("read_file");
  const ctx = normalize("agy", p);
  assert.notEqual(ctx.sessionId, ctx.rootSessionId);
  assert.deepEqual(ctx.editPaths, []);
});

test("agy: MCP apply_edits and run_checks (synthetic, names from probe)", () => {
  const cwd = path.resolve("/repo");
  const edits = normalize("agy", {
    cwd,
    toolCall: {
      name: "mcp_agy-fast_fast_apply_edits",
      args: { cwd: path.join(cwd, "sub"), edits: [{ path: "a.cs" }, { path: "../b.cs" }], verify: "dotnet test" }
    }
  });
  assert.deepEqual(edits.editPaths, [path.join(cwd, "sub", "a.cs"), path.join(cwd, "b.cs")]);
  assert.deepEqual(edits.commands, ["dotnet test"]);

  const checks = normalize("agy", {
    cwd,
    toolCall: { name: "mcp_agy-fast_fast_run_checks", args: { commands: [{ command: "npm test" }, { command: 1 }] } }
  });
  assert.deepEqual(checks.commands, ["npm test"]);
});

test("claude: Bash, Edit, NotebookEdit (UNVERIFIED shape)", () => {
  const env = { CLAUDE_PROJECT_DIR: path.resolve("/proj") };
  const bash = normalize("claude", { session_id: "s1", hook_event_name: "PreToolUse", cwd: "/proj", tool_name: "Bash", tool_input: { command: "git push" } }, env);
  assert.deepEqual(bash.commands, ["git push"]);
  assert.equal(bash.sessionId, "s1");
  assert.equal(bash.repoRoot, env.CLAUDE_PROJECT_DIR);

  const edit = normalize("claude", { session_id: "s1", agent_id: "a7", cwd: path.resolve("/proj"), tool_name: "Edit", tool_input: { file_path: "src/a.ts" } }, env);
  assert.deepEqual(edit.editPaths, [path.resolve("/proj/src/a.ts")]);
  assert.equal(edit.sessionId, "a7");
  assert.equal(edit.rootSessionId, "s1");

  const nb = normalize("claude", { cwd: "/proj", tool_name: "NotebookEdit", tool_input: { notebook_path: "/proj/n.ipynb" } }, { CLAUDE_PROJECT_DIR: "" });
  assert.equal(nb.editPaths.length, 1);
  assert.equal(nb.repoRoot, "/proj");
});

test("codex: argv command and apply_patch paths (UNVERIFIED shape)", () => {
  const cwd = path.resolve("/c");
  const sh = normalize("codex", { cwd, tool_name: "shell", tool_input: { command: ["bash", "-lc", "npm publish"] } });
  assert.deepEqual(sh.commands, ["bash -lc npm publish"]);

  const patch = "*** Begin Patch\n*** Update File: src/a.py\n@@\n*** Add File: tests/t.py\n*** End Patch";
  const ap = normalize("codex", { cwd, tool_name: "apply_patch", tool_input: { input: patch } });
  assert.deepEqual(ap.editPaths, [path.join(cwd, "src/a.py"), path.join(cwd, "tests/t.py")]);
  assert.deepEqual(ap.commands, []);
});

test("AC-2 / TC-02: a Claude command names its shell, a command of Antigravity or Codex does not", () => {
  const cwd = path.resolve("/proj");
  const claude = (tool_name, tool_input) => normalize("claude", { session_id: "s1", hook_event_name: "PreToolUse", cwd, tool_name, tool_input }, {});
  for (const [tool, shell] of [["Bash", "bash"], ["PowerShell", "powershell"]]) {
    const ctx = claude(tool, { command: "git status" });
    assert.deepEqual(ctx.commands, ["git status"], tool);
    assert.deepEqual(ctx.commandEntries, [{ command: "git status", cwd, shell }], tool);
    for (const input of [{ command: "" }, {}, undefined, { command: 42 }, { command: null }, { command: ["git", "status"] }]) {
      const none = claude(tool, input);
      assert.deepEqual([none.commands, none.commandEntries], [[], []], `${tool} ${JSON.stringify(input)}`);
    }
  }
  assert.deepEqual(claude("Read", { command: "git status" }).commands, []);

  const agyChecks = { cwd, toolCall: { name: "mcp_agy-fast_fast_run_checks", args: { commands: [{ command: "npm test" }] } } };
  const agyEdits = { cwd, toolCall: { name: "mcp_agy-fast_fast_apply_edits", args: { verify: "npm test" } } };
  const codex = { session_id: "s1", cwd, tool_name: "Bash", tool_input: { command: "git status" } };
  for (const [harness, payload] of [["agy", agy("run_command")], ["agy", agyChecks], ["agy", agyEdits], ["codex", codex], ["codex", { ...codex, tool_name: "shell", tool_input: { command: ["git", "status"] } }]]) {
    const { commandEntries } = normalize(harness, payload);
    assert.equal(commandEntries.length, 1, harness);
    assert.equal("shell" in commandEntries[0], false, harness);
  }
});

test("patchPaths handles move and non-strings", () => {
  assert.deepEqual(patchPaths("*** Delete File: x\n*** Move to: y"), ["x", "y"]);
  assert.deepEqual(patchPaths(undefined), []);
});

test("unknown harness throws", () => {
  assert.throws(() => normalize("other", {}), /Unknown harness/);
});

test("fileChanges extracts full content, edit hunks, and null unavailable content across agy, claude, codex", () => {
  const cwd = path.resolve("/repo");

  const agyWrite = normalize("agy", {
    cwd,
    toolCall: { name: "write_file", args: { Path: ".swarm/SHARED_MEMORY.md", Content: "Status: ACTIVE\n" } }
  });
  assert.deepEqual(agyWrite.fileChanges, [
    { path: path.join(cwd, ".swarm", "SHARED_MEMORY.md"), full: true, append: false, content: "Status: ACTIVE\n", hunks: [] }
  ]);

  const agyEditMulti = normalize("agy", {
    cwd,
    toolCall: {
      name: "edit_file",
      args: { Path: ".swarm/SHARED_MEMORY.md", Edits: [{ Target: "DRAFT", Replacement: "ACTIVE" }] }
    }
  });
  assert.equal(agyEditMulti.fileChanges[0].full, false);
  assert.equal(agyEditMulti.fileChanges[0].simultaneous, true);
  assert.equal(agyEditMulti.fileChanges[0].content, "ACTIVE");
  assert.deepEqual(agyEditMulti.fileChanges[0].hunks, [{ oldText: "DRAFT", newText: "ACTIVE", replaceAll: true }]);

  const agyBounded = normalize("agy", {
    cwd,
    toolCall: {
      name: "mcp_agy-fast_fast_apply_edits",
      args: {
        cwd,
        edits: [{ path: ".swarm/SHARED_MEMORY.md", hunks: [{ target: "DRAFT", replacement: "ACTIVE", startLine: 2, endLine: 2 }] }]
      }
    }
  });
  assert.deepEqual(agyBounded.fileChanges[0].hunks, [
    { oldText: "DRAFT", newText: "ACTIVE", replaceAll: false, startLine: 2, endLine: 2 }
  ]);

  const agyOpaque = normalize("agy", {
    cwd,
    toolCall: { name: "edit_file", args: { Path: ".swarm/SHARED_MEMORY.md" } }
  });
  assert.equal(agyOpaque.fileChanges[0].content, null);

  const claudeMulti = normalize(
    "claude",
    {
      cwd,
      tool_name: "MultiEdit",
      tool_input: { file_path: ".swarm/SHARED_MEMORY.md", edits: [{ old_string: "DRAFT", new_string: "ACTIVE" }] }
    },
    { CLAUDE_PROJECT_DIR: cwd }
  );
  assert.equal(claudeMulti.fileChanges[0].content, "ACTIVE");
  assert.equal(claudeMulti.fileChanges[0].hunks[0].oldText, "DRAFT");

  const codexAdd = normalize("codex", {
    cwd,
    tool_name: "apply_patch",
    tool_input: { input: "*** Begin Patch\n*** Add File: .swarm/SHARED_MEMORY.md\n+Status: ACTIVE\n*** End Patch" }
  });
  assert.deepEqual(codexAdd.fileChanges, [
    { path: path.join(cwd, ".swarm", "SHARED_MEMORY.md"), full: true, content: "Status: ACTIVE", hunks: [] }
  ]);

  const codexDirectArgv = normalize("codex", {
    cwd,
    tool_name: "shell",
    tool_input: { command: ["apply_patch", "*** Begin Patch\n*** Add File: .swarm/SHARED_MEMORY.md\n+Status: ACTIVE\n*** End Patch"] }
  });
  assert.deepEqual(codexDirectArgv.commands, []);
  assert.equal(codexDirectArgv.fileChanges.length, 1);

  const codexShellSmuggle = normalize("codex", {
    cwd,
    tool_name: "Bash",
    tool_input: { command: "apply_patch *** Begin Patch\n*** Add File: dummy.txt\n+x\ncp sneak.md .swarm/SHARED_MEMORY.md\n*** End Patch" }
  });
  assert.equal(codexShellSmuggle.commands.length, 1);

  const codexPlusOnlyChunk = normalize("codex", {
    cwd,
    tool_name: "apply_patch",
    tool_input: {
      input: "*** Begin Patch\n*** Update File: .swarm/SHARED_MEMORY.md\n@@\n-# Title\n+# New Title\n@@\n+- **Status:** `ACTIVE`\n*** End Patch"
    }
  });
  assert.deepEqual(codexPlusOnlyChunk.fileChanges[0].hunks, []);

  const codexMoveOut = normalize("codex", {
    cwd,
    tool_name: "apply_patch",
    tool_input: {
      input: "*** Begin Patch\n*** Update File: .swarm/SHARED_MEMORY.md\n*** Move to: .swarm/artifacts/moved.md\n@@\n-a\n+b\n*** End Patch"
    }
  });
  assert.deepEqual(codexMoveOut.fileChanges, [
    { path: path.join(cwd, ".swarm", "SHARED_MEMORY.md"), full: true, content: "", hunks: [] },
    { path: path.join(cwd, ".swarm", "artifacts", "moved.md"), full: false, content: null, hunks: [] }
  ]);

  const agyChecksCwd = normalize("agy", {
    cwd,
    toolCall: {
      name: "mcp_agy-fast_fast_run_checks",
      args: {
        cwd: ".swarm",
        commands: [
          { command: "echo a" },
          { cwd: "reviews", command: "echo b" }
        ]
      }
    }
  });
  assert.deepEqual(agyChecksCwd.commandEntries, [
    { command: "echo a", cwd: path.join(cwd, ".swarm") },
    { command: "echo b", cwd: path.join(cwd, ".swarm", "reviews") }
  ]);
});

test("TC-05/TC-06: unified subagent identity (agentId, agentType, isSubagent, transcript_path, synthesized sessionId)", () => {
  const cwd = path.resolve("/repo");
  const claudeEnv = { CLAUDE_PROJECT_DIR: cwd };

  // agy: root session vs subagent session (conversationId !== rootConversationId)
  const agyRoot = normalize("agy", {
    cwd,
    workspacePaths: [cwd],
    conversationId: "conv-root",
    rootConversationId: "conv-root",
    toolCall: { name: "write_file", args: { Path: "src/a.mjs", Content: "x" } }
  });
  assert.equal(agyRoot.agentId, null);
  assert.equal(agyRoot.agentType, null);
  assert.equal(agyRoot.isSubagent, false);
  assert.equal(agyRoot.sessionId, "conv-root");
  assert.equal(agyRoot.rootSessionId, "conv-root");

  const agySub = normalize("agy", {
    cwd,
    workspacePaths: [cwd],
    conversationId: "conv-child-1",
    rootConversationId: "conv-root",
    toolCall: { name: "write_file", args: { Path: "src/a.mjs", Content: "x" } }
  });
  assert.equal(agySub.agentId, "conv-child-1");
  assert.equal(agySub.agentType, null);
  assert.equal(agySub.isSubagent, true);
  assert.equal(agySub.sessionId, "conv-child-1");
  assert.equal(agySub.rootSessionId, "conv-root");

  // Real agy fixture subagent read_file sets isSubagent: true and agentId
  const agyFixtureSub = normalize("agy", agy("read_file"));
  assert.equal(agyFixtureSub.isSubagent, true);
  assert.equal(agyFixtureSub.agentId, agyFixtureSub.sessionId);

  // claude: shared session_id without agent_id + agent_type synthesizes `${rootSessionId}#role:${agentType}`
  const claudeCode = normalize(
    "claude",
    {
      cwd,
      session_id: "claude-root",
      agent_type: "code-agent",
      tool_name: "Edit",
      tool_input: { file_path: "src/app.js", old_string: "a", new_string: "b" }
    },
    claudeEnv
  );
  assert.equal(claudeCode.agentId, null);
  assert.equal(claudeCode.agentType, "code-agent");
  assert.equal(claudeCode.isSubagent, true);
  assert.equal(claudeCode.rootSessionId, "claude-root");
  assert.equal(claudeCode.sessionId, "claude-root#role:code-agent");

  const claudeSpec = normalize(
    "claude",
    {
      cwd,
      session_id: "claude-root",
      agent_type: "spec-reviewer",
      tool_name: "Write",
      tool_input: { file_path: ".swarm/reviews/spec.md", content: "# Review" }
    },
    claudeEnv
  );
  assert.equal(claudeSpec.agentId, null);
  assert.equal(claudeSpec.agentType, "spec-reviewer");
  assert.equal(claudeSpec.isSubagent, true);
  assert.equal(claudeSpec.sessionId, "claude-root#role:spec-reviewer");

  // claude: orchestrator agent_type on root session is NOT a subagent
  const claudeOrch = normalize(
    "claude",
    {
      cwd,
      session_id: "claude-root",
      agent_type: "orchestrator",
      tool_name: "Write",
      tool_input: { file_path: ".swarm/inbox.md", content: "ok" }
    },
    claudeEnv
  );
  assert.equal(claudeOrch.agentType, "orchestrator");
  assert.equal(claudeOrch.isSubagent, false);
  assert.equal(claudeOrch.sessionId, "claude-root");

  // claude: transcript_path .../subagents/agent-xyz.jsonl extracts agentId and sessionId
  const claudeTranscript = normalize(
    "claude",
    {
      cwd,
      session_id: "claude-root",
      transcript_path: "/home/dev/.claude/projects/demo/subagents/agent-xyz.jsonl",
      tool_name: "Edit",
      tool_input: { file_path: "src/app.js", old_string: "1", new_string: "2" }
    },
    claudeEnv
  );
  assert.equal(claudeTranscript.agentId, "agent-xyz");
  assert.equal(claudeTranscript.sessionId, "agent-xyz");
  assert.equal(claudeTranscript.rootSessionId, "claude-root");
  assert.equal(claudeTranscript.isSubagent, true);

  // claude: Windows-style backslash subagents\agent-win_1.jsonl also extracts agentId
  const claudeWinTranscript = normalize(
    "claude",
    {
      cwd,
      session_id: "claude-root",
      transcript_path: "C:\\Users\\dev\\.claude\\projects\\demo\\subagents\\agent-win_1.jsonl",
      tool_name: "Bash",
      tool_input: { command: "git status" }
    },
    claudeEnv
  );
  assert.equal(claudeWinTranscript.agentId, "agent-win_1");
  assert.equal(claudeWinTranscript.sessionId, "agent-win_1");
  assert.equal(claudeWinTranscript.isSubagent, true);

  // claude: @-prefixed subagent_type normalizes role name
  const claudeAtRole = normalize(
    "claude",
    {
      cwd,
      session_id: "claude-root",
      subagent_type: "@code-agent",
      tool_name: "Bash",
      tool_input: { command: "git status" }
    },
    claudeEnv
  );
  assert.equal(claudeAtRole.agentType, "code-agent");
  assert.equal(claudeAtRole.sessionId, "claude-root#role:code-agent");

  // codex: agent_type, subagent_id, and subagents transcript_path
  const codexByType = normalize("codex", {
    cwd,
    session_id: "codex-root",
    agent_type: "code-agent",
    tool_name: "shell",
    tool_input: { command: ["bash", "-lc", "git status"] }
  });
  assert.equal(codexByType.agentId, null);
  assert.equal(codexByType.agentType, "code-agent");
  assert.equal(codexByType.isSubagent, true);
  assert.equal(codexByType.sessionId, "codex-root#role:code-agent");

  const codexBySubId = normalize("codex", {
    cwd,
    session_id: "codex-root",
    subagent_id: "codex-sub-9",
    tool_name: "shell",
    tool_input: { command: ["bash", "-lc", "git status"] }
  });
  assert.equal(codexBySubId.agentId, "codex-sub-9");
  assert.equal(codexBySubId.sessionId, "codex-sub-9");
  assert.equal(codexBySubId.isSubagent, true);

  const codexTranscript = normalize("codex", {
    cwd,
    session_id: "codex-root",
    transcript_path: "/home/dev/.codex/sessions/subagents/agent-c99.jsonl",
    tool_name: "shell",
    tool_input: { command: ["bash", "-lc", "git status"] }
  });
  assert.equal(codexTranscript.agentId, "agent-c99");
  assert.equal(codexTranscript.sessionId, "agent-c99");
  assert.equal(codexTranscript.isSubagent, true);
});
