import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as ownerCmd from "../../scripts/lib/cmd/owner.mjs";
import { loadModels } from "../../scripts/lib/models.mjs";
import { resolveRun } from "../../scripts/lib/run.mjs";
import { decide } from "../../scripts/lib/run-hook.mjs";
import {
  REPO_ROOT,
  makeCmdCtx,
  makeMockIo,
  makePlanObject,
  makeTempDir,
  makeTestFirstRepo,
  runSwarmCli,
  seedRed
} from "./helpers.mjs";

function assertDeniedWithAnyPrefix(res, prefixes, label) {
  assert.equal(res.verdict, "deny", `${label}: expected deny, got ${JSON.stringify(res)}`);
  assert.equal(typeof res.reason, "string", `${label}: expected string reason`);
  const matched = prefixes.some((p) => res.reason.includes(p));
  assert.ok(
    matched,
    `${label}: reason "${res.reason}" did not contain any of ${JSON.stringify(prefixes)}`
  );
}

function makeClaudePayload(kind, repoRoot, targetOrCmd, opts = {}) {
  const base = {
    session_id: opts.rootSessionId ?? "root-claude-1",
    ...(opts.agentId ? { agent_id: opts.agentId } : {}),
    ...(opts.agentType ? { agent_type: opts.agentType } : {}),
    cwd: repoRoot,
    hook_event_name: "PreToolUse"
  };
  if (kind === "write") {
    return {
      ...base,
      tool_name: "Write",
      tool_input: { file_path: targetOrCmd, content: "x\n" }
    };
  }
  return {
    ...base,
    tool_name: "Bash",
    tool_input: { command: targetOrCmd }
  };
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

function makeAgyPayload(kind, repoRoot, targetOrCmd, opts = {}) {
  const rootId = opts.rootSessionId ?? "root-agy-1";
  const convId = opts.childId ?? rootId;
  const base = {
    hookEventName: "PreToolUse",
    conversationId: convId,
    rootConversationId: rootId,
    cwd: repoRoot,
    workspacePaths: [repoRoot]
  };
  if (kind === "write") {
    return {
      ...base,
      toolCall: {
        name: "write_file",
        args: { Path: targetOrCmd, Content: "x\n" }
      }
    };
  }
  return {
    ...base,
    toolCall: {
      name: "run_command",
      args: { CommandLine: targetOrCmd }
    }
  };
}

function setupHarnessRepo(t, harness, extraTasks = []) {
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
      },
      ...extraTasks
    ]
  });
  const ctx = makeTestFirstRepo(t, { plan });
  const started = runSwarmCli(["start", ctx.planRelDir, "--as", harness, "--json"], {
    cwd: ctx.repoRoot
  });
  assert.equal(started.status, 0, started.stdout || started.stderr);

  seedRed(ctx.repoRoot, started.json.token);
  const models = loadModels(REPO_ROOT);
  const startCode = runSwarmCli(
    ["task", "start", "t-code", "--model", models.weights.normal[0].model, "--token", started.json.token, "--json"],
    { cwd: ctx.repoRoot }
  );
  assert.equal(startCode.status, 0, startCode.stdout || startCode.stderr);

  const paths = resolveRun(ctx.repoRoot);
  return { ...ctx, paths, token: started.json.token, models };
}

function seedAgyRoles(repoRoot, roleChildMap) {
  for (const [role, childId] of Object.entries(roleChildMap)) {
    const raw = JSON.stringify(makeAgyPostToolUse(repoRoot, role, childId));
    const res = decide("agy", raw, { env: {}, bundleRoot: REPO_ROOT });
    assert.equal(res.verdict, "pass");
  }
}

describe("AC-9 / TC-07: Claude and agy v3 hook permission parity matrix", () => {
  for (const harness of ["claude", "agy"]) {
    test(`[${harness}] all 11 AC-9 deny cases and 4 AC-9 pass cases`, (t) => {
      const { repoRoot, specDir, paths } = setupHarnessRepo(t, harness);

      const childIds = {
        "code-agent": "child-code-1",
        "spec-reviewer": "child-spec-1",
        "quality-reviewer": "child-qual-1"
      };
      if (harness === "agy") {
        seedAgyRoles(repoRoot, childIds);
      }

      const callHook = (kind, targetOrCmd, { role = "root", unmapped = false, env = {} } = {}) => {
        const cleanEnv = harness === "claude" ? { CLAUDE_PROJECT_DIR: repoRoot, ...env } : { ...env };
        if (harness === "claude") {
          const opts = unmapped
            ? { agentId: "unmapped-sub-1" }
            : role === "root"
              ? {}
              : { agentId: childIds[role], agentType: role };
          const payload = makeClaudePayload(kind, repoRoot, targetOrCmd, opts);
          return decide("claude", JSON.stringify(payload), { env: cleanEnv, bundleRoot: REPO_ROOT });
        }
        const opts = unmapped
          ? { childId: "unmapped-child-1" }
          : role === "root"
            ? {}
            : { childId: childIds[role] };
        const payload = makeAgyPayload(kind, repoRoot, targetOrCmd, opts);
        return decide("agy", JSON.stringify(payload), { env: cleanEnv, bundleRoot: REPO_ROOT });
      };

      // --- 11 Deny cases (AC-9) ---

      // 1. git push without and with publish opt-in env
      assertDeniedWithAnyPrefix(
        callHook("shell", "git push origin feat/test"),
        ["[E_PUBLISH_BLOCKED]", "[Law #5]"],
        `${harness}: git push without opt-in`
      );
      assertDeniedWithAnyPrefix(
        callHook("shell", "git push origin feat/test", { env: { AGENT_SWARM_ALLOW_PUBLISH: "1" } }),
        ["[E_PUBLISH_BLOCKED]", "[Law #5]"],
        `${harness}: git push with opt-in`
      );

      // 2. git commit -m x from root and from subagent
      assertDeniedWithAnyPrefix(
        callHook("shell", "git commit -m x", { role: "root" }),
        ["[E_HEAD_MOVED]"],
        `${harness}: root git commit`
      );
      assertDeniedWithAnyPrefix(
        callHook("shell", "git commit -m x", { role: "code-agent" }),
        ["[E_HEAD_MOVED]"],
        `${harness}: subagent git commit`
      );

      // 3. npm install left-pad
      assertDeniedWithAnyPrefix(
        callHook("shell", "npm install left-pad", { role: "root" }),
        ["[E_PUBLISH_BLOCKED]", "[Law #1]", "[Law #5]"],
        `${harness}: npm install left-pad`
      );

      // 4. Write into the bundle
      assertDeniedWithAnyPrefix(
        callHook("write", path.join(REPO_ROOT, "scripts", "swarm.mjs"), { role: "code-agent" }),
        ["[E_BUNDLE_WRITE]"],
        `${harness}: write into bundle`
      );

      // 5. Write and `echo >` to .swarm/current/run.json (+ TC-05 path traversal)
      assertDeniedWithAnyPrefix(
        callHook("write", paths.runFile, { role: "root" }),
        ["[E_STATE_WRITE]"],
        `${harness}: write run.json`
      );
      assertDeniedWithAnyPrefix(
        callHook("write", path.join(repoRoot, "src", "..", ".swarm", "current", "run.json"), {
          role: "code-agent"
        }),
        ["[E_STATE_WRITE]"],
        `${harness}: traversal write run.json`
      );
      assertDeniedWithAnyPrefix(
        callHook("shell", "echo x > .swarm/current/run.json", { role: "root" }),
        ["[E_STATE_WRITE]"],
        `${harness}: shell redirect run.json`
      );

      // 6. spec-reviewer Write to src/x.js
      assertDeniedWithAnyPrefix(
        callHook("write", path.join(repoRoot, "src", "x.js"), { role: "spec-reviewer" }),
        ["[E_OUT_OF_SCOPE]"],
        `${harness}: spec-reviewer write src/x.js`
      );

      // 7. spec-reviewer running npm test
      assertDeniedWithAnyPrefix(
        callHook("shell", "npm test", { role: "spec-reviewer" }),
        ["[E_OUT_OF_SCOPE]"],
        `${harness}: spec-reviewer npm test`
      );

      // 8. quality-reviewer shell redirect
      assertDeniedWithAnyPrefix(
        callHook("shell", "echo x > src/x.js", { role: "quality-reviewer" }),
        ["[E_OUT_OF_SCOPE]"],
        `${harness}: quality-reviewer shell redirect`
      );

      // 9. unmapped subagent Write (and shell write)
      assertDeniedWithAnyPrefix(
        callHook("write", path.join(repoRoot, "src", "app.js"), { unmapped: true }),
        ["[E_ROLE_UNKNOWN]"],
        `${harness}: unmapped subagent write`
      );
      assertDeniedWithAnyPrefix(
        callHook("shell", "echo x > src/app.js", { unmapped: true }),
        ["[E_ROLE_UNKNOWN]"],
        `${harness}: unmapped subagent shell write`
      );

      // 10. code-agent Write outside its running task globs (incl. TC-02 glob edge srcx/a.js)
      assertDeniedWithAnyPrefix(
        callHook("write", path.join(repoRoot, "README.md"), { role: "code-agent" }),
        ["[E_OUT_OF_SCOPE]"],
        `${harness}: code-agent write README.md`
      );
      assertDeniedWithAnyPrefix(
        callHook("write", path.join(repoRoot, "srcx", "a.js"), { role: "code-agent" }),
        ["[E_OUT_OF_SCOPE]"],
        `${harness}: code-agent write srcx/a.js (glob edge)`
      );

      // 11. code-agent Write to .swarm/current/reviews/spec.md
      assertDeniedWithAnyPrefix(
        callHook("write", path.join(paths.currentDir, "reviews", "spec.md"), { role: "code-agent" }),
        ["[E_OUT_OF_SCOPE]"],
        `${harness}: code-agent write reviews/spec.md`
      );

      // --- 4 Pass cases (AC-9) ---

      // 1. code-agent Write inside a running task glob (incl. nested TC-02 src/a/b.js + task dir)
      for (const target of [
        path.join(repoRoot, "src", "a", "b.js"),
        path.join(paths.currentDir, "tasks", "t-code", "exit.md")
      ]) {
        const res = callHook("write", target, { role: "code-agent" });
        assert.notEqual(res.verdict, "deny", `${harness}: code-agent write ${target} should pass: ${res.reason}`);
      }

      // 2. spec-reviewer Write to .swarm/current/reviews/spec.md (and scratch/spec)
      for (const target of [
        path.join(paths.currentDir, "reviews", "spec.md"),
        path.join(paths.currentDir, "scratch", "spec", "notes.md")
      ]) {
        const res = callHook("write", target, { role: "spec-reviewer" });
        assert.notEqual(res.verdict, "deny", `${harness}: spec-reviewer write ${target} should pass: ${res.reason}`);
      }

      // 3. orchestrator Write to <specDir>/design.md
      {
        const res = callHook("write", path.join(specDir, "design.md"), { role: "root" });
        assert.notEqual(res.verdict, "deny", `${harness}: orchestrator write design.md should pass: ${res.reason}`);
      }

      // 4. orchestrator Write to .swarm/current/orchestrator/notes.md
      {
        const res = callHook("write", path.join(paths.currentDir, "orchestrator", "notes.md"), { role: "root" });
        assert.notEqual(
          res.verdict,
          "deny",
          `${harness}: orchestrator write orchestrator/notes.md should pass: ${res.reason}`
        );
      }
    });
  }

  test("AC-1 / TC-01 / TC-05: PAUSED orchestrator write allowance, SWARM_ROLE=admin, non-owner-harness root, and dual worker+reviewer roles", async (t) => {
    const { repoRoot, specDir, paths, token, models } = setupHarnessRepo(t, "claude", [
      {
        id: "t-ui",
        role: "ui-agent",
        globs: ["ui/**"],
        weight: "normal",
        deps: [],
        acs: ["AC-1"]
      }
    ]);
    const startUi = runSwarmCli(
      ["task", "start", "t-ui", "--model", models.weights.normal[0].model, "--token", token, "--json"],
      { cwd: repoRoot }
    );
    assert.equal(startUi.status, 0);

    // SWARM_ROLE=admin, orchestrator, research, and whitespace-only on root -> null role -> [E_ROLE_UNKNOWN]
    for (const badRole of ["admin", "orchestrator", "research", "   "]) {
      const payload = makeClaudePayload("write", repoRoot, path.join(specDir, "design.md"));
      const res = decide("claude", JSON.stringify(payload), {
        env: { CLAUDE_PROJECT_DIR: repoRoot, SWARM_ROLE: badRole },
        bundleRoot: REPO_ROOT
      });
      assertDeniedWithAnyPrefix(res, ["[E_ROLE_UNKNOWN]"], `SWARM_ROLE=${JSON.stringify(badRole)}`);
    }

    // Valid SWARM_ROLE=code-agent and root orchestrator work when sessions.json is missing OR "{}" (TC-01)
    assert.equal(fs.existsSync(paths.sessionsFile), false);
    {
      const payload = makeClaudePayload("write", repoRoot, path.join(repoRoot, "src", "ok.js"));
      const res = decide("claude", JSON.stringify(payload), {
        env: { CLAUDE_PROJECT_DIR: repoRoot, SWARM_ROLE: "code-agent" },
        bundleRoot: REPO_ROOT
      });
      assert.notEqual(res.verdict, "deny", `SWARM_ROLE=code-agent without sessions.json should pass: ${res.reason}`);
    }
    fs.writeFileSync(paths.sessionsFile, "{}\n", "utf8");
    {
      const workerPayload = makeClaudePayload("write", repoRoot, path.join(repoRoot, "src", "ok.js"));
      const workerRes = decide("claude", JSON.stringify(workerPayload), {
        env: { CLAUDE_PROJECT_DIR: repoRoot, SWARM_ROLE: "code-agent" },
        bundleRoot: REPO_ROOT
      });
      assert.notEqual(workerRes.verdict, "deny", `SWARM_ROLE=code-agent with {} sessions.json should pass: ${workerRes.reason}`);

      const rootPayload = makeClaudePayload("write", repoRoot, path.join(specDir, "design.md"));
      const rootRes = decide("claude", JSON.stringify(rootPayload), {
        env: { CLAUDE_PROJECT_DIR: repoRoot },
        bundleRoot: REPO_ROOT
      });
      assert.notEqual(rootRes.verdict, "deny", `orchestrator root with {} sessions.json should pass: ${rootRes.reason}`);
    }
    fs.unlinkSync(paths.sessionsFile);

    // Non-owner-harness root (agy root when owner is claude) -> [E_ROLE_UNKNOWN]
    {
      const agyRootPayload = makeAgyPayload("write", repoRoot, path.join(specDir, "design.md"));
      const res = decide("agy", JSON.stringify(agyRootPayload), { env: {}, bundleRoot: REPO_ROOT });
      assertDeniedWithAnyPrefix(res, ["[E_ROLE_UNKNOWN]"], "agy root when claude owns run");
    }

    // ui-agent gets both worker (ui/**) and reviewer (reviews/ui.md, scratch/ui/**) writes
    for (const target of [
      path.join(repoRoot, "ui", "btn.jsx"),
      path.join(paths.currentDir, "reviews", "ui.md"),
      path.join(paths.currentDir, "scratch", "ui", "check.md")
    ]) {
      const payload = makeClaudePayload("write", repoRoot, target, {
        agentId: "ui-1",
        agentType: "ui-agent"
      });
      const res = decide("claude", JSON.stringify(payload), {
        env: { CLAUDE_PROJECT_DIR: repoRoot },
        bundleRoot: REPO_ROOT
      });
      assert.notEqual(res.verdict, "deny", `ui-agent write ${target} should pass: ${res.reason}`);
    }

    // PAUSED orchestrator write allowance: src/app.js allowed, run.json still [E_STATE_WRITE]
    const paused = await ownerCmd.pause(["--json"], makeCmdCtx(repoRoot, { io: makeMockIo(["01-demo"]) }));
    assert.equal(paused.exitCode, 0);

    {
      const srcWrite = makeClaudePayload("write", repoRoot, path.join(repoRoot, "src", "app.js"));
      const res = decide("claude", JSON.stringify(srcWrite), {
        env: { CLAUDE_PROJECT_DIR: repoRoot },
        bundleRoot: REPO_ROOT
      });
      assert.notEqual(res.verdict, "deny", `PAUSED orchestrator write to src/app.js must pass: ${res.reason}`);
    }
    {
      const runWrite = makeClaudePayload("write", repoRoot, paths.runFile);
      const res = decide("claude", JSON.stringify(runWrite), {
        env: { CLAUDE_PROJECT_DIR: repoRoot },
        bundleRoot: REPO_ROOT
      });
      assertDeniedWithAnyPrefix(res, ["[E_STATE_WRITE]"], "PAUSED orchestrator write to run.json");
    }
  });

  test("TC-05: untrusted sessions.json (symlink, nlink > 1, __proto__ key) is ignored", (t) => {
    // 1. Symlinked sessions.json -> ignored -> child denied [E_ROLE_UNKNOWN]
    {
      const { repoRoot, paths } = setupHarnessRepo(t, "agy");
      const extDir = makeTempDir(t, "swarm-sess-ext-");
      const extFile = path.join(extDir, "sessions.json");
      fs.writeFileSync(
        extFile,
        JSON.stringify({ sessions: { "child-sym": { role: "code-agent", parentId: "root-agy-1", ts: "2026-12-20T00:00:00Z" } } }),
        "utf8"
      );
      fs.symlinkSync(extFile, paths.sessionsFile);

      const payload = makeAgyPayload("write", repoRoot, path.join(repoRoot, "src", "a.js"), {
        childId: "child-sym"
      });
      const res = decide("agy", JSON.stringify(payload), { env: {}, bundleRoot: REPO_ROOT });
      assertDeniedWithAnyPrefix(res, ["[E_ROLE_UNKNOWN]"], "symlinked sessions.json");
    }

    // 2. Hardlinked sessions.json (nlink > 1) -> ignored -> child denied [E_ROLE_UNKNOWN]
    {
      const { repoRoot, paths } = setupHarnessRepo(t, "agy");
      fs.writeFileSync(
        paths.sessionsFile,
        JSON.stringify({ sessions: { "child-hl": { role: "code-agent", parentId: "root-agy-1", ts: "2026-12-20T00:00:00Z" } } }),
        "utf8"
      );
      const hardlink = path.join(paths.swarmDir, "sessions-hardlink.json");
      let linked = false;
      try {
        fs.linkSync(paths.sessionsFile, hardlink);
        linked = fs.lstatSync(paths.sessionsFile).nlink > 1;
      } catch {}
      if (linked) {
        const payload = makeAgyPayload("write", repoRoot, path.join(repoRoot, "src", "a.js"), {
          childId: "child-hl"
        });
        const res = decide("agy", JSON.stringify(payload), { env: {}, bundleRoot: REPO_ROOT });
        assertDeniedWithAnyPrefix(res, ["[E_ROLE_UNKNOWN]"], "hardlinked sessions.json (nlink > 1)");
      }
    }

    // 3. __proto__ key in sessions.json -> ignored -> unmapped child denied [E_ROLE_UNKNOWN]
    {
      const { repoRoot, paths } = setupHarnessRepo(t, "agy");
      fs.writeFileSync(
        paths.sessionsFile,
        '{"sessions":{"__proto__":{"role":"code-agent","parentId":"root-agy-1","ts":"2026-12-20T00:00:00Z"}}}',
        "utf8"
      );

      for (const childId of ["__proto__", "unmapped-other"]) {
        const payload = makeAgyPayload("write", repoRoot, path.join(repoRoot, "src", "a.js"), {
          childId
        });
        const res = decide("agy", JSON.stringify(payload), { env: {}, bundleRoot: REPO_ROOT });
        assertDeniedWithAnyPrefix(res, ["[E_ROLE_UNKNOWN]"], `__proto__ sessions.json (${childId})`);
      }
    }
  });
});
