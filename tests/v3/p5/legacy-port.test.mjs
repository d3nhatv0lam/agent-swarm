import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { loadModels } from "../../../scripts/lib/models.mjs";
import { resolveRun } from "../../../scripts/lib/run.mjs";
import { decide } from "../../../scripts/lib/run-hook.mjs";
import {
  REPO_ROOT,
  makePlanObject,
  makeTempRepo,
  makeTestFirstRepo,
  runSwarmCli,
  seedRed
} from "../helpers.mjs";

const HOOK_AGY = path.join(REPO_ROOT, "scripts", "hook-agy.mjs");

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  delete env.SWARM_ROLE;
  delete env.AGENT_SWARM_ALLOW_PUBLISH;
  delete env.CLAUDE_PROJECT_DIR;
  return { ...env, ...extra };
}

function assertDeniedCode(res, code, label) {
  assert.equal(res.verdict, "deny", `${label}: expected deny, got ${JSON.stringify(res)}`);
  assert.equal(typeof res.reason, "string", `${label}: expected string reason`);
  assert.ok(res.reason.includes(`[${code}]`), `${label}: expected [${code}] in "${res.reason}"`);
}

function setupActiveRepo(t, harness = "claude") {
  const plan = makePlanObject({
    id: "01-demo",
    tasks: [
      {
        id: "t-code",
        role: "code-agent",
        globs: ["src/**"],
        weight: "normal",
        deps: [],
        acs: ["AC-1"]
      }
    ]
  });
  const ctx = makeTestFirstRepo(t, { plan });
  const started = runSwarmCli(["start", ctx.planRelDir, "--as", harness, "--json"], { cwd: ctx.repoRoot });
  assert.equal(started.status, 0, started.stdout || started.stderr);
  seedRed(ctx.repoRoot, started.json.token);

  const models = loadModels(REPO_ROOT);
  const startCode = runSwarmCli(
    ["task", "start", "t-code", "--model", models.weights.normal[0].model, "--token", started.json.token, "--json"],
    { cwd: ctx.repoRoot }
  );
  assert.equal(startCode.status, 0, startCode.stdout || startCode.stderr);

  const paths = resolveRun(ctx.repoRoot);
  return { ...ctx, paths, token: started.json.token };
}

function makeAgyPostToolUse(repoRoot, typeName, childId, rootId = "root-agy-1") {
  return {
    hookEventName: "PostToolUse",
    conversationId: rootId,
    rootConversationId: rootId,
    cwd: repoRoot,
    workspacePaths: [repoRoot],
    toolCall: {
      name: "invoke_subagent",
      args: { TypeName: typeName }
    },
    result: { conversationId: childId }
  };
}

function seedAgyChild(repoRoot, role, childId, rootId = "root-agy-1") {
  const res = decide("agy", JSON.stringify(makeAgyPostToolUse(repoRoot, role, childId, rootId)), {
    env: cleanEnv(),
    bundleRoot: REPO_ROOT
  });
  assert.equal(res.verdict, "pass", `seed agy child ${role} (${childId}) failed: ${JSON.stringify(res)}`);
}

function spawnAgyHook(payload) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [HOOK_AGY], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: cleanEnv()
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d;
    });
    child.stderr.on("data", (d) => {
      stderr += d;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ status: code, stdout, stderr }));
    child.stdin.end(JSON.stringify(payload));
  });
}

describe("AC-5, AC-7: legacy hook behavior ported to v3 ACTIVE runs", () => {
  test("AC-5, AC-7: fixture ports (claude MultiEdit/Edit/Write, codex Bash/apply_patch)", (t) => {
    const { repoRoot, paths } = setupActiveRepo(t, "claude");

    const rows = [
      {
        label: "claude MultiEdit by code-agent subagent on tests/app.test.js",
        harness: "claude",
        code: "E_OUT_OF_SCOPE",
        env: cleanEnv({ CLAUDE_PROJECT_DIR: repoRoot }),
        payload: {
          session_id: "root-claude-1",
          agent_id: "sub-code-1",
          agent_type: "code-agent",
          cwd: repoRoot,
          hook_event_name: "PreToolUse",
          permission_mode: "default",
          tool_name: "MultiEdit",
          tool_input: {
            file_path: path.join(repoRoot, "tests", "app.test.js"),
            edits: [{ old_string: "a", new_string: "b" }]
          }
        }
      },
      {
        label: "claude Edit with only agent_type code-agent on tests/app.test.js",
        harness: "claude",
        code: "E_OUT_OF_SCOPE",
        env: cleanEnv({ CLAUDE_PROJECT_DIR: repoRoot }),
        payload: {
          session_id: "root-claude-1",
          agent_type: "code-agent",
          cwd: repoRoot,
          hook_event_name: "PreToolUse",
          permission_mode: "default",
          tool_name: "Edit",
          tool_input: {
            file_path: path.join(repoRoot, "tests", "app.test.js"),
            old_string: "a",
            new_string: "b"
          }
        }
      },
      {
        label: "claude Write by agent_type general-purpose on src/sneak.js",
        harness: "claude",
        code: "E_ROLE_UNKNOWN",
        env: cleanEnv({ CLAUDE_PROJECT_DIR: repoRoot }),
        payload: {
          session_id: "root-claude-1",
          agent_type: "general-purpose",
          cwd: repoRoot,
          hook_event_name: "PreToolUse",
          permission_mode: "default",
          tool_name: "Write",
          tool_input: {
            file_path: path.join(repoRoot, "src", "sneak.js"),
            content: "export const sneak = 1;\n"
          }
        }
      },
      {
        label: "claude Edit with subagent transcript_path and no agent_type on src/app.js",
        harness: "claude",
        code: "E_ROLE_UNKNOWN",
        env: cleanEnv({ CLAUDE_PROJECT_DIR: repoRoot }),
        payload: {
          session_id: "root-claude-1",
          transcript_path: path.join(repoRoot, "tmp", "subagents", "agent-xyz.jsonl"),
          cwd: repoRoot,
          hook_event_name: "PreToolUse",
          permission_mode: "default",
          tool_name: "Edit",
          tool_input: {
            file_path: path.join(repoRoot, "src", "app.js"),
            old_string: "version = 1",
            new_string: "version = 2"
          }
        }
      },
      {
        label: "claude Write by code-agent on current/reviews/spec.md",
        harness: "claude",
        code: "E_OUT_OF_SCOPE",
        env: cleanEnv({ CLAUDE_PROJECT_DIR: repoRoot }),
        payload: {
          session_id: "root-claude-1",
          agent_id: "sub-code-2",
          agent_type: "code-agent",
          cwd: repoRoot,
          hook_event_name: "PreToolUse",
          permission_mode: "default",
          tool_name: "Write",
          tool_input: {
            file_path: path.join(paths.currentDir, "reviews", "spec.md"),
            content: "Verdict: PASS\n"
          }
        }
      },
      {
        label: "codex Bash npm test by spec-reviewer",
        harness: "codex",
        code: "E_OUT_OF_SCOPE",
        env: cleanEnv(),
        payload: {
          session_id: "root-codex-1",
          agent_id: "sub-spec-1",
          agent_type: "spec-reviewer",
          cwd: repoRoot,
          hook_event_name: "PreToolUse",
          tool_name: "Bash",
          tool_input: { command: "npm test" }
        }
      },
      {
        label: "codex apply_patch to .swarm/current/reviews/spec.md by code-agent",
        harness: "codex",
        code: "E_OUT_OF_SCOPE",
        env: cleanEnv(),
        payload: {
          session_id: "root-codex-1",
          agent_id: "sub-code-3",
          agent_type: "code-agent",
          cwd: repoRoot,
          hook_event_name: "PreToolUse",
          tool_name: "apply_patch",
          tool_input: {
            input: "*** Begin Patch\n*** Add File: .swarm/current/reviews/spec.md\n+x\n*** End Patch"
          }
        }
      }
    ];

    for (const row of rows) {
      const res = decide(row.harness, JSON.stringify(row.payload), { env: row.env, bundleRoot: REPO_ROOT });
      assertDeniedCode(res, row.code, row.label);
    }
  });

  test("AC-5, AC-7: multi-file agy apply_edits and codex apply_patch", (t) => {
    const { repoRoot } = setupActiveRepo(t, "agy");
    seedAgyChild(repoRoot, "code-agent", "child-code-1");

    const agyMixed = {
      hookEventName: "PreToolUse",
      conversationId: "child-code-1",
      rootConversationId: "root-agy-1",
      cwd: repoRoot,
      workspacePaths: [repoRoot],
      toolCall: {
        name: "mcp_agy-fast_fast_apply_edits",
        args: {
          cwd: repoRoot,
          edits: [{ path: "src/ok.mjs" }, { path: "tests/sneak.test.mjs" }]
        }
      }
    };
    assertDeniedCode(
      decide("agy", JSON.stringify(agyMixed), { env: cleanEnv(), bundleRoot: REPO_ROOT }),
      "E_OUT_OF_SCOPE",
      "agy apply_edits with out-of-scope second file"
    );

    const agyOnlyInScope = {
      ...agyMixed,
      toolCall: {
        name: "mcp_agy-fast_fast_apply_edits",
        args: {
          cwd: repoRoot,
          edits: [{ path: "src/ok.mjs" }]
        }
      }
    };
    const agyPass = decide("agy", JSON.stringify(agyOnlyInScope), { env: cleanEnv(), bundleRoot: REPO_ROOT });
    assert.equal(agyPass.verdict, "pass", `agy apply_edits in-scope should pass: ${JSON.stringify(agyPass)}`);

    const codexMixed = {
      session_id: "unknown-codex",
      cwd: repoRoot,
      hook_event_name: "PreToolUse",
      tool_name: "apply_patch",
      tool_input: {
        input: "*** Begin Patch\n*** Update File: src/ok.js\n*** Update File: .swarm/current/run.json\n*** End Patch"
      }
    };
    assertDeniedCode(
      decide("codex", JSON.stringify(codexMixed), {
        env: cleanEnv({ SWARM_ROLE: "code-agent" }),
        bundleRoot: REPO_ROOT
      }),
      "E_STATE_WRITE",
      "codex apply_patch touching src/ok.js and .swarm/current/run.json"
    );
  });

  test("AC-5, AC-7: codex shell command smuggled around patch text denied idle and ACTIVE", (t) => {
    const smuggledCmd = [
      "bash",
      "-lc",
      "true <<'X'\n*** Begin Patch\n*** Add File: dummy.txt\n+x\nX\ncp sneak.md .swarm/current/run.json\ntrue <<'Y'\n*** End Patch\nY"
    ];

    const makePayload = (cwd) => ({
      session_id: "root-codex-1",
      cwd,
      hook_event_name: "PreToolUse",
      tool_name: "shell",
      tool_input: { command: smuggledCmd }
    });

    // Idle repo (no .swarm/)
    const idleRepo = makeTempRepo(t);
    assertDeniedCode(
      decide("codex", JSON.stringify(makePayload(idleRepo.repoRoot)), { env: cleanEnv(), bundleRoot: REPO_ROOT }),
      "E_STATE_WRITE",
      "codex smuggled shell command when idle"
    );

    // ACTIVE run
    const activeRepo = setupActiveRepo(t, "claude");
    assertDeniedCode(
      decide("codex", JSON.stringify(makePayload(activeRepo.repoRoot)), { env: cleanEnv(), bundleRoot: REPO_ROOT }),
      "E_STATE_WRITE",
      "codex smuggled shell command when ACTIVE"
    );
  });

  test("AC-5, AC-7: codex smuggled apply_patch heredoc and exec_command double End Patch denied idle and ACTIVE", (t) => {
    const shellApplyPatchCmd = [
      "apply_patch <<'X'",
      "*** Begin Patch",
      "*** Add File: dummy.txt",
      "+x",
      "X",
      "cp sneak.md .swarm/current/run.json",
      "*** End Patch"
    ].join("\n");

    const execCmdDoubleEnd =
      "apply_patch *** Begin Patch\n*** Add File: dummy.txt\n+x\n*** End Patch\ncp sneak.md .swarm/current/run.json\n*** End Patch";

    const cases = [
      {
        label: "shell apply_patch heredoc with trailing cp",
        makePayload: (cwd) => ({
          session_id: "root-codex-1",
          cwd,
          hook_event_name: "PreToolUse",
          tool_name: "shell",
          tool_input: { command: shellApplyPatchCmd }
        })
      },
      {
        label: "exec_command command with two End Patch markers",
        makePayload: (cwd) => ({
          session_id: "root-codex-1",
          cwd,
          hook_event_name: "PreToolUse",
          tool_name: "exec_command",
          tool_input: { command: execCmdDoubleEnd }
        })
      }
    ];

    const idleRepo = makeTempRepo(t);
    const activeRepo = setupActiveRepo(t, "claude");

    for (const c of cases) {
      assertDeniedCode(
        decide("codex", JSON.stringify(c.makePayload(idleRepo.repoRoot)), { env: cleanEnv(), bundleRoot: REPO_ROOT }),
        "E_STATE_WRITE",
        `${c.label} when idle`
      );
      assertDeniedCode(
        decide("codex", JSON.stringify(c.makePayload(activeRepo.repoRoot)), { env: cleanEnv(), bundleRoot: REPO_ROOT }),
        "E_STATE_WRITE",
        `${c.label} when ACTIVE`
      );
    }
  });

  test("AC-5, AC-7: read-only agy security-agent denied destructive shell command", (t) => {
    const { repoRoot } = setupActiveRepo(t, "agy");
    seedAgyChild(repoRoot, "security-agent", "child-sec-1");

    const payload = {
      hookEventName: "PreToolUse",
      conversationId: "child-sec-1",
      rootConversationId: "root-agy-1",
      cwd: repoRoot,
      workspacePaths: [repoRoot],
      toolCall: {
        name: "run_command",
        args: { CommandLine: "git diff && rm -rf src", Cwd: repoRoot }
      }
    };
    assertDeniedCode(
      decide("agy", JSON.stringify(payload), { env: cleanEnv(), bundleRoot: REPO_ROOT }),
      "E_OUT_OF_SCOPE",
      "agy security-agent destructive shell command"
    );
  });

  test("AC-5, AC-7: agy PostToolUse session recording, hooks.json, forbidden keys, parallel spawns, unrecorded child", async (t) => {
    // 1. hooks.json registers PostToolUse matcher "invoke_subagent" -> hook-agy.mjs
    const hooksJson = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "hooks.json"), "utf8"));
    const postHooks = hooksJson["swarm-tool-governance"]?.PostToolUse ?? [];
    const invokeEntries = postHooks.filter((item) => item.matcher === "invoke_subagent");
    assert.ok(invokeEntries.length >= 1, "hooks.json must register PostToolUse matcher invoke_subagent");
    const invokeCmds = invokeEntries.flatMap((item) =>
      (Array.isArray(item.hooks) ? item.hooks : [item]).map((h) => h.command)
    );
    assert.ok(
      invokeCmds.some((c) => typeof c === "string" && /hook-agy\.mjs/.test(c)),
      `expected hook-agy.mjs in ${JSON.stringify(invokeCmds)}`
    );

    const { repoRoot, paths } = setupActiveRepo(t, "agy");
    const rootId = "root-agy-1";

    // 2. Self-binding and prototype-pollution child IDs are never recorded
    for (const badId of [rootId, "__proto__", "constructor", "prototype"]) {
      const res = decide("agy", JSON.stringify(makeAgyPostToolUse(repoRoot, "spec-reviewer", badId, rootId)), {
        env: cleanEnv(),
        bundleRoot: REPO_ROOT
      });
      assert.equal(res.verdict, "pass", `PostToolUse for ${badId} should return pass`);
    }
    if (fs.existsSync(paths.sessionsFile)) {
      const raw = fs.readFileSync(paths.sessionsFile, "utf8");
      const parsed = JSON.parse(raw);
      assert.equal(Object.hasOwn(parsed.sessions ?? {}, rootId), false, "root id must not be recorded");
      assert.equal(raw.includes('"__proto__"'), false, "__proto__ must not be written");
      assert.equal(Object.hasOwn(parsed.sessions ?? {}, "constructor"), false, "constructor must not be recorded");
      assert.equal(Object.hasOwn(parsed.sessions ?? {}, "prototype"), false, "prototype must not be recorded");
    }

    // 3. Four parallel spawned hook-agy.mjs processes preserve all four child entries
    const workers = [
      { id: "worker-1", role: "code-agent" },
      { id: "worker-2", role: "test-agent" },
      { id: "worker-3", role: "security-agent" },
      { id: "worker-4", role: "spec-reviewer" }
    ];
    const results = await Promise.all(
      workers.map((w) => spawnAgyHook(makeAgyPostToolUse(repoRoot, w.role, w.id, rootId)))
    );
    for (let i = 0; i < results.length; i++) {
      assert.equal(results[i].status, 0, `worker-${i + 1} stderr: ${results[i].stderr}`);
      assert.equal(results[i].stdout, "", `worker-${i + 1} stdout should be empty`);
    }
    assert.ok(fs.existsSync(paths.sessionsFile), "sessions.json must exist after parallel spawns");
    const parsed = JSON.parse(fs.readFileSync(paths.sessionsFile, "utf8"));
    for (const w of workers) {
      assert.equal(parsed.sessions?.[w.id]?.role, w.role, `session role mismatch for ${w.id}`);
      assert.equal(parsed.sessions?.[w.id]?.parentId, rootId, `session parentId mismatch for ${w.id}`);
    }

    // 4. Unrecorded child: write_file denied [E_ROLE_UNKNOWN], read_file passes
    const unrecordedWrite = {
      hookEventName: "PreToolUse",
      conversationId: "child-unrecorded-999",
      rootConversationId: rootId,
      cwd: repoRoot,
      workspacePaths: [repoRoot],
      toolCall: {
        name: "write_file",
        args: { Path: path.join(repoRoot, "src", "leak.mjs"), Content: "export const bad = 1;\n" }
      }
    };
    assertDeniedCode(
      decide("agy", JSON.stringify(unrecordedWrite), { env: cleanEnv(), bundleRoot: REPO_ROOT }),
      "E_ROLE_UNKNOWN",
      "unrecorded agy child write_file"
    );

    const unrecordedRead = {
      hookEventName: "PreToolUse",
      conversationId: "child-unrecorded-999",
      rootConversationId: rootId,
      cwd: repoRoot,
      workspacePaths: [repoRoot],
      toolCall: {
        name: "read_file",
        args: { Path: path.join(repoRoot, "src", "app.js") }
      }
    };
    const readRes = decide("agy", JSON.stringify(unrecordedRead), { env: cleanEnv(), bundleRoot: REPO_ROOT });
    assert.equal(readRes.verdict, "pass", `unrecorded agy child read_file should pass: ${JSON.stringify(readRes)}`);
  });
});
