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
  assert.equal(ctx.repoRoot, "D:\\Code\\swarm-probe");
});

test("agy: real write_file payload gives absolute edit path", () => {
  const ctx = normalize("agy", agy("write_file"));
  assert.deepEqual(ctx.editPaths, [path.resolve("D:\\Code\\swarm-probe\\probe.txt")]);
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
