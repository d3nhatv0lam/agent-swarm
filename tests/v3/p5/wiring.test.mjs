import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { resolveRun } from "../../../scripts/lib/run.mjs";
import { decide } from "../../../scripts/lib/run-hook.mjs";
import { REPO_ROOT, makeTempRepo, runSwarmCli } from "../helpers.mjs";

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  delete env.SWARM_ROLE;
  delete env.AGENT_SWARM_ALLOW_PUBLISH;
  delete env.CLAUDE_PROJECT_DIR;
  return { ...env, ...extra };
}

function claudeBash(cwd, command, opts = {}) {
  return {
    session_id: opts.sessionId ?? "root-1",
    ...(opts.agentId ? { agent_id: opts.agentId } : {}),
    ...(opts.agentType ? { agent_type: opts.agentType } : {}),
    cwd,
    hook_event_name: "PreToolUse",
    permission_mode: opts.permissionMode ?? "default",
    tool_name: "Bash",
    tool_input: { command }
  };
}

function claudeWrite(cwd, filePath, opts = {}) {
  return {
    session_id: opts.sessionId ?? "root-1",
    ...(opts.agentId ? { agent_id: opts.agentId } : {}),
    ...(opts.agentType ? { agent_type: opts.agentType } : {}),
    cwd,
    hook_event_name: "PreToolUse",
    permission_mode: opts.permissionMode ?? "default",
    tool_name: "Write",
    tool_input: { file_path: filePath, content: "x\n" }
  };
}

function agyPostInvokeSubagent(cwd, typeName = "code-agent", childId = "child-1") {
  return {
    hookEventName: "PostToolUse",
    conversationId: "root-1",
    rootConversationId: "root-1",
    cwd,
    workspacePaths: [cwd],
    toolCall: {
      name: "invoke_subagent",
      args: { TypeName: typeName }
    },
    result: { conversationId: childId }
  };
}

describe("AC-3, AC-5, AC-6 / TC-06, TC-07, TC-08: hook wiring, recovery, and PAUSED state guard", () => {
  test("AC-5 / TC-06: corrupt run.json denies repo shell write, passes read-only/outside write, and throwing guard fails closed only during a run", (t) => {
    const { repoRoot, planRelDir } = makeTempRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const paths = resolveRun(repoRoot);
    const env = cleanEnv();

    // Throwing guard while run exists -> deny [E_STATE_CORRUPT]
    {
      const res = decide("claude", JSON.stringify(claudeWrite(repoRoot, path.join(repoRoot, "src", "app.js"))), {
        env,
        bundleRoot: REPO_ROOT,
        guard: () => {
          throw new Error("boom");
        }
      });
      assert.equal(res.verdict, "deny");
      assert.ok(String(res.reason).includes("[E_STATE_CORRUPT]"), `expected [E_STATE_CORRUPT], got ${res.reason}`);
    }

    // Corrupt run.json
    fs.writeFileSync(paths.runFile, "{corrupt json", "utf8");
    {
      const bad = decide("claude", JSON.stringify(claudeBash(repoRoot, "echo bad > src/app.js")), {
        env,
        bundleRoot: REPO_ROOT
      });
      assert.equal(bad.verdict, "deny");
      assert.ok(String(bad.reason).includes("[E_STATE_CORRUPT]"), `expected [E_STATE_CORRUPT], got ${bad.reason}`);

      for (const cmd of ["git status", "cp /tmp/a /tmp/b"]) {
        const ok = decide("claude", JSON.stringify(claudeBash(repoRoot, cmd)), { env, bundleRoot: REPO_ROOT });
        assert.equal(ok.verdict, "pass", `expected pass for "${cmd}", got ${JSON.stringify(ok)}`);
      }
    }

    // Throwing guard when idle -> pass
    {
      const idleRepo = makeTempRepo(t).repoRoot;
      const res = decide("claude", JSON.stringify(claudeWrite(idleRepo, path.join(idleRepo, "src", "app.js"))), {
        env,
        bundleRoot: REPO_ROOT,
        guard: () => {
          throw new Error("boom");
        }
      });
      assert.equal(res.verdict, "pass", `expected pass when idle, got ${JSON.stringify(res)}`);
    }
  });

  test("AC-5 / TC-07: v2.2 SHARED_MEMORY.md and roles.json change no verdict, agy PostToolUse only writes during ACTIVE run, and run-hook drops v2.2 imports", (t) => {
    const plainRepo = makeTempRepo(t).repoRoot;
    fs.mkdirSync(path.join(plainRepo, ".swarm"), { recursive: true });

    const v2Repo = makeTempRepo(t).repoRoot;
    fs.mkdirSync(path.join(v2Repo, ".swarm"), { recursive: true });
    fs.writeFileSync(path.join(v2Repo, ".swarm", "SHARED_MEMORY.md"), "- **Status:** `ACTIVE`\n", "utf8");
    fs.writeFileSync(
      path.join(v2Repo, ".swarm", "roles.json"),
      JSON.stringify({
        roles: { "code-agent": { owns: ["src/**"], mustNotTouch: ["tests/**"] } },
        sessions: { "sub-code-1": { role: "code-agent", owns: ["src/**"], mustNotTouch: ["tests/**"] } }
      }),
      "utf8"
    );

    const cases = [
      ["root git status", (cwd) => claudeBash(cwd, "git status"), {}],
      ["root npm install", (cwd) => claudeBash(cwd, "npm install left-pad"), {}],
      ["root push feat", (cwd) => claudeBash(cwd, "git push origin feat/x"), {}],
      ["root push main", (cwd) => claudeBash(cwd, "git push origin main"), {}],
      ["root write src", (cwd) => claudeWrite(cwd, path.join(cwd, "src", "app.js")), {}],
      [
        "subagent write tests",
        (cwd) => claudeWrite(cwd, path.join(cwd, "tests", "blocked.test.mjs"), { agentId: "sub-code-1", agentType: "code-agent" }),
        {}
      ],
      [
        "subagent write src",
        (cwd) => claudeWrite(cwd, path.join(cwd, "src", "app.js"), { agentId: "sub-code-1", agentType: "code-agent" }),
        {}
      ],
      ["unmapped subagent write src", (cwd) => claudeWrite(cwd, path.join(cwd, "src", "app.js"), { agentId: "unmapped-1" }), {}],
      [
        "SWARM_ROLE write tests",
        (cwd) => claudeWrite(cwd, path.join(cwd, "tests", "blocked.test.mjs")),
        { SWARM_ROLE: "code-agent" }
      ],
      ["SWARM_ROLE npm install", (cwd) => claudeBash(cwd, "npm install left-pad"), { SWARM_ROLE: "code-agent" }]
    ];

    for (const [label, mkPayload, envExtra] of cases) {
      const a = decide("claude", JSON.stringify(mkPayload(plainRepo)), { env: cleanEnv(envExtra), bundleRoot: REPO_ROOT });
      const b = decide("claude", JSON.stringify(mkPayload(v2Repo)), { env: cleanEnv(envExtra), bundleRoot: REPO_ROOT });
      assert.deepEqual(b, a, `v2.2 files changed verdict for "${label}"`);
    }

    // agy PostToolUse invoke_subagent with no .swarm/ -> creates nothing
    {
      const noSwarmRepo = makeTempRepo(t).repoRoot;
      const paths = resolveRun(noSwarmRepo);
      const res = decide("agy", JSON.stringify(agyPostInvokeSubagent(noSwarmRepo)), { env: cleanEnv(), bundleRoot: REPO_ROOT });
      assert.equal(res.verdict, "pass");
      assert.equal(fs.existsSync(paths.swarmDir), false, ".swarm/ must not be created without a run");
    }

    // agy PostToolUse invoke_subagent with .swarm/ but no run -> creates no .hook-sessions.json
    {
      const idleSwarmRepo = makeTempRepo(t).repoRoot;
      const paths = resolveRun(idleSwarmRepo);
      fs.mkdirSync(paths.swarmDir, { recursive: true });
      const res = decide("agy", JSON.stringify(agyPostInvokeSubagent(idleSwarmRepo)), { env: cleanEnv(), bundleRoot: REPO_ROOT });
      assert.equal(res.verdict, "pass");
      assert.equal(fs.existsSync(path.join(paths.swarmDir, ".hook-sessions.json")), false, ".hook-sessions.json must not be created");
      assert.equal(fs.existsSync(paths.sessionsFile), false, "sessions.json must not be created without a run");
    }

    // agy PostToolUse invoke_subagent with ACTIVE run -> recorded in paths.sessionsFile
    {
      const { repoRoot, planRelDir } = makeTempRepo(t);
      const started = runSwarmCli(["start", planRelDir, "--as", "agy", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0, started.stdout || started.stderr);
      const paths = resolveRun(repoRoot);
      const res = decide("agy", JSON.stringify(agyPostInvokeSubagent(repoRoot, "code-agent", "child-1")), {
        env: cleanEnv(),
        bundleRoot: REPO_ROOT
      });
      assert.equal(res.verdict, "pass");
      assert.equal(fs.existsSync(paths.sessionsFile), true, "sessionsFile must be created during ACTIVE run");
      const sessions = JSON.parse(fs.readFileSync(paths.sessionsFile, "utf8"));
      assert.equal(sessions.sessions?.["child-1"]?.role, "code-agent");
    }

    // Source check on scripts/lib/run-hook.mjs
    const runHookSrc = fs.readFileSync(path.join(REPO_ROOT, "scripts", "lib", "run-hook.mjs"), "utf8");
    assert.doesNotMatch(runHookSrc, /import\s+[\s\S]*?\bevaluate\b/, "run-hook.mjs must not import evaluate");
    assert.doesNotMatch(runHookSrc, /import\s+[\s\S]*?\bloadState\b/, "run-hook.mjs must not import loadState");
    assert.equal(runHookSrc.includes("hook-sessions"), false, 'run-hook.mjs must not contain "hook-sessions"');
  });

  test("AC-6 / TC-08: PAUSED root orchestrator cannot write under current/ outside current/orchestrator/ (including .. and symlinks)", (t) => {
    const { repoRoot, planRelDir } = makeTempRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const paths = resolveRun(repoRoot);
    const env = cleanEnv();

    // Control case while ACTIVE: root orchestrator cannot write src/a.js, can write current/orchestrator/notes.md
    {
      const activeSrc = decide("claude", JSON.stringify(claudeWrite(repoRoot, path.join(repoRoot, "src", "a.js"))), {
        env,
        bundleRoot: REPO_ROOT
      });
      assert.equal(activeSrc.verdict, "deny", "ACTIVE root orchestrator write to src/a.js must be denied");
      assert.ok(String(activeSrc.reason).includes("[E_OUT_OF_SCOPE]"), `expected [E_OUT_OF_SCOPE], got ${activeSrc.reason}`);

      const activeOrch = decide(
        "claude",
        JSON.stringify(claudeWrite(repoRoot, path.join(paths.currentDir, "orchestrator", "notes.md"))),
        { env, bundleRoot: REPO_ROOT }
      );
      assert.equal(activeOrch.verdict, "pass", `ACTIVE orchestrator notes must pass, got ${JSON.stringify(activeOrch)}`);
    }

    // Flip status to PAUSED directly in run.json
    const run = JSON.parse(fs.readFileSync(paths.runFile, "utf8"));
    run.status = "PAUSED";
    fs.writeFileSync(paths.runFile, `${JSON.stringify(run, null, 2)}\n`, "utf8");

    fs.mkdirSync(path.join(paths.currentDir, "reviews"), { recursive: true });
    const symlinkReviews = path.join(repoRoot, "sneak-reviews");
    fs.symlinkSync(path.join(paths.currentDir, "reviews"), symlinkReviews);

    const denyTargets = [
      ["current/reviews/spec.md", path.join(paths.currentDir, "reviews", "spec.md")],
      ["current/tasks/x/exit.md", path.join(paths.currentDir, "tasks", "x", "exit.md")],
      ["traversal into current/reviews", path.join(paths.currentDir, "orchestrator", "..", "reviews", "spec.md")],
      ["symlink into current/reviews", path.join(symlinkReviews, "spec.md")]
    ];
    for (const [label, target] of denyTargets) {
      const res = decide("claude", JSON.stringify(claudeWrite(repoRoot, target)), { env, bundleRoot: REPO_ROOT });
      assert.equal(res.verdict, "deny", `PAUSED ${label} must be denied`);
      assert.ok(String(res.reason).includes("[E_STATE_WRITE]"), `PAUSED ${label}: expected [E_STATE_WRITE], got ${res.reason}`);
    }

    const passTargets = [
      ["current/orchestrator/notes.md", path.join(paths.currentDir, "orchestrator", "notes.md")],
      ["src/a.js", path.join(repoRoot, "src", "a.js")]
    ];
    for (const [label, target] of passTargets) {
      const res = decide("claude", JSON.stringify(claudeWrite(repoRoot, target)), { env, bundleRoot: REPO_ROOT });
      assert.equal(res.verdict, "pass", `PAUSED ${label} must pass, got ${JSON.stringify(res)}`);
    }
  });

  test("AC-3: scripts/lib/guard-v3.mjs drops legacy shell helpers and rule tables", () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, "scripts", "lib", "guard-v3.mjs"), "utf8");
    const forbidden = [
      "readShellWord",
      "extractShellTargetTokens",
      "collectShellWriteTargets",
      "executedText",
      "firstRuleHit",
      "ALWAYS_RULES",
      "SWARM_RULES",
      "findDependencyMutation"
    ];
    for (const name of forbidden) {
      assert.equal(src.includes(name), false, `guard-v3.mjs must not contain "${name}"`);
    }
  });
});
