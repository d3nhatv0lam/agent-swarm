import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { decide } from "../../scripts/lib/run-hook.mjs";
import { exportAdapters } from "../../scripts/sync-adapters.mjs";
import { REPO_ROOT, makePlanObject, makeTempDir, makeTestFirstRepo, runSwarmCli } from "./helpers.mjs";

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  delete env.SWARM_ROLE;
  delete env.SWARM_TASK;
  delete env.AGENT_SWARM_ALLOW_PUBLISH;
  delete env.CLAUDE_PROJECT_DIR;
  return { ...env, ...extra };
}

function makeParallelRepo(t, { config = null } = {}) {
  const plan = makePlanObject({
    id: "01-demo",
    tasks: [
      { id: "t-test", role: "test-agent", globs: ["tests/**"], weight: "light", deps: [], acs: ["AC-1"] },
      { id: "t-a", role: "code-agent", globs: ["src/a/**"], weight: "normal", deps: ["t-test"], acs: ["AC-1"] },
      { id: "t-b", role: "code-agent", globs: ["src/b/**"], weight: "normal", deps: ["t-test"], acs: ["AC-1"] }
    ]
  });
  return makeTestFirstRepo(t, {
    branch: "feat/parallel",
    defaultBranch: "main",
    plan,
    ...(config ? { config } : {})
  });
}

function startParallelWave(repoRoot, planRelDir, harness = "agy") {
  const startRes = runSwarmCli(["start", planRelDir, "--as", harness, "--json"], { cwd: repoRoot });
  assert.equal(startRes.status, 0, startRes.stderr || startRes.stdout);
  const tok = startRes.json.token;

  const testModel = harness === "claude" ? "claude:sonnet" : harness === "codex" ? "codex:gpt-5.4" : "agy:gemini-4-hydrogen";
  const codeModel = harness === "claude" ? "claude:sonnet" : harness === "codex" ? "codex:gpt-5.4" : "agy:gemini-4-neon";

  assert.equal(runSwarmCli(["task", "start", "t-test", "--model", testModel, "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
  fs.mkdirSync(path.join(repoRoot, "tests"), { recursive: true });
  fs.writeFileSync(path.join(repoRoot, "tests", "smoke.test.js"), "export const ok = true;\n", "utf8");
  assert.equal(runSwarmCli(["task", "done", "t-test", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);

  assert.equal(runSwarmCli(["task", "start", "t-a", "--model", codeModel, "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
  assert.equal(runSwarmCli(["task", "start", "t-b", "--model", codeModel, "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
  return { tok, codeModel };
}

function agyPostInvoke(repoRoot, { rootId = "root-1", childId, typeName, prompt }) {
  return JSON.stringify({
    hookEventName: "PostToolUse",
    conversationId: rootId,
    rootConversationId: rootId,
    cwd: repoRoot,
    workspacePaths: [repoRoot],
    toolCall: { name: "invoke_subagent", args: { TypeName: typeName, Prompt: prompt } },
    result: { conversationId: childId }
  });
}

function agyEdit(repoRoot, { rootId = "root-1", sessionId, relPath }) {
  return JSON.stringify({
    hookEventName: "PreToolUse",
    conversationId: sessionId,
    rootConversationId: rootId,
    cwd: repoRoot,
    workspacePaths: [repoRoot],
    toolCall: { name: "write_file", args: { Path: path.join(repoRoot, relPath), Content: "// x\n" } }
  });
}

function agyShell(repoRoot, { rootId = "root-1", sessionId, command }) {
  return JSON.stringify({
    hookEventName: "PreToolUse",
    conversationId: sessionId,
    rootConversationId: rootId,
    cwd: repoRoot,
    workspacePaths: [repoRoot],
    toolCall: { name: "run_command", args: { CommandLine: command } }
  });
}

describe("Tier 1: sessionId->taskId pinning, hybrid fail-closed, shell lane guard, and configurable retries", () => {
  test("1. Antigravity parallel code-agents pin taskId from Task Brief, isolate writes, and reject stale/spoofed sessions", (t) => {
    const { repoRoot, planRelDir } = makeParallelRepo(t);
    const { tok } = startParallelWave(repoRoot, planRelDir, "agy");
    const env = cleanEnv();

    const briefA = runSwarmCli(["task", "brief", "t-a"], { cwd: repoRoot }).stdout;
    const briefB = runSwarmCli(["task", "brief", "t-b"], { cwd: repoRoot }).stdout;
    assert.match(briefA, /^# Task Brief: t-a/m);
    assert.match(briefB, /^# Task Brief: t-b/m);

    // Record subagent sessions via PostToolUse
    assert.equal(
      decide("agy", agyPostInvoke(repoRoot, { childId: "conv-a", typeName: "code-agent", prompt: briefA }), { env, bundleRoot: REPO_ROOT }).verdict,
      "pass"
    );
    assert.equal(
      decide("agy", agyPostInvoke(repoRoot, { childId: "conv-b", typeName: "code-agent", prompt: briefB }), { env, bundleRoot: REPO_ROOT }).verdict,
      "pass"
    );
    // Spoof attempt: test-agent carrying code-agent's brief for t-a must NOT be pinned to t-a
    decide("agy", agyPostInvoke(repoRoot, { childId: "conv-spoof", typeName: "test-agent", prompt: briefA }), { env, bundleRoot: REPO_ROOT });

    const sessions = JSON.parse(fs.readFileSync(path.join(repoRoot, ".swarm", "current", "sessions.json"), "utf8")).sessions;
    assert.equal(sessions["conv-a"].taskId, "t-a");
    assert.equal(sessions["conv-b"].taskId, "t-b");
    assert.equal(sessions["conv-spoof"].taskId, undefined, "spoofed taskId for mismatched role must not be recorded");

    // Own lane passes, sibling lane denied
    assert.equal(decide("agy", agyEdit(repoRoot, { sessionId: "conv-a", relPath: "src/a/auth.js" }), { env, bundleRoot: REPO_ROOT }).verdict, "pass");
    const crossA = decide("agy", agyEdit(repoRoot, { sessionId: "conv-a", relPath: "src/b/bill.js" }), { env, bundleRoot: REPO_ROOT });
    assert.equal(crossA.verdict, "deny");
    assert.match(crossA.reason, /\[E_OUT_OF_SCOPE\]/);

    assert.equal(decide("agy", agyEdit(repoRoot, { sessionId: "conv-b", relPath: "src/b/bill.js" }), { env, bundleRoot: REPO_ROOT }).verdict, "pass");
    const crossB = decide("agy", agyEdit(repoRoot, { sessionId: "conv-b", relPath: "src/a/auth.js" }), { env, bundleRoot: REPO_ROOT });
    assert.equal(crossB.verdict, "deny");
    assert.match(crossB.reason, /\[E_OUT_OF_SCOPE\]/);

    // Spoofed test-agent cannot write to src/a
    assert.equal(decide("agy", agyEdit(repoRoot, { sessionId: "conv-spoof", relPath: "src/a/auth.js" }), { env, bundleRoot: REPO_ROOT }).verdict, "deny");

    // Complete t-a while t-b is still running -> stale conv-a must be denied on BOTH lanes
    fs.mkdirSync(path.join(repoRoot, "src", "a"), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, "src", "a", "auth.js"), "export const a = 1;\n", "utf8");
    assert.equal(runSwarmCli(["task", "done", "t-a", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);

    assert.equal(decide("agy", agyEdit(repoRoot, { sessionId: "conv-a", relPath: "src/a/auth.js" }), { env, bundleRoot: REPO_ROOT }).verdict, "deny");
    assert.equal(decide("agy", agyEdit(repoRoot, { sessionId: "conv-a", relPath: "src/b/bill.js" }), { env, bundleRoot: REPO_ROOT }).verdict, "deny");
  });

  test("2. Hybrid unpinned policy: fail-closed when >=2 same-role tasks run concurrently, fallback when only 1 runs", (t) => {
    const { repoRoot, planRelDir } = makeParallelRepo(t);
    const { tok } = startParallelWave(repoRoot, planRelDir, "agy");
    const env = cleanEnv();

    // Register an unpinned code-agent (no Task Brief header in prompt)
    decide("agy", agyPostInvoke(repoRoot, { childId: "conv-unpinned", typeName: "code-agent", prompt: "Do the work" }), { env, bundleRoot: REPO_ROOT });

    // Both t-a and t-b are running -> unpinned session MUST fail-closed on both lanes
    const denyA = decide("agy", agyEdit(repoRoot, { sessionId: "conv-unpinned", relPath: "src/a/x.js" }), { env, bundleRoot: REPO_ROOT });
    assert.equal(denyA.verdict, "deny");
    assert.match(denyA.reason, /taskId binding/i);
    const denyB = decide("agy", agyEdit(repoRoot, { sessionId: "conv-unpinned", relPath: "src/b/y.js" }), { env, bundleRoot: REPO_ROOT });
    assert.equal(denyB.verdict, "deny");
    assert.match(denyB.reason, /taskId binding/i);

    // Finish t-a so only 1 code-agent task (t-b) remains running -> unpinned fallback allows src/b/**, still denies src/a/**
    fs.mkdirSync(path.join(repoRoot, "src", "a"), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, "src", "a", "x.js"), "export const x = 1;\n", "utf8");
    assert.equal(runSwarmCli(["task", "done", "t-a", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);

    assert.equal(decide("agy", agyEdit(repoRoot, { sessionId: "conv-unpinned", relPath: "src/b/y.js" }), { env, bundleRoot: REPO_ROOT }).verdict, "pass");
    assert.equal(decide("agy", agyEdit(repoRoot, { sessionId: "conv-unpinned", relPath: "src/a/x.js" }), { env, bundleRoot: REPO_ROOT }).verdict, "deny");
  });

  test("3. Shell-write lane guard blocks cross-lane redirects/cd writes, allows mkdir on glob ancestor & /tmp, and blocks mutating git worktree", (t) => {
    const { repoRoot, planRelDir } = makeParallelRepo(t);
    startParallelWave(repoRoot, planRelDir, "agy");
    const env = cleanEnv();

    const briefA = runSwarmCli(["task", "brief", "t-a"], { cwd: repoRoot }).stdout;
    decide("agy", agyPostInvoke(repoRoot, { childId: "conv-a", typeName: "code-agent", prompt: briefA }), { env, bundleRoot: REPO_ROOT });

    // Cross-lane redirect and cd-then-touch are denied immediately
    const redir = decide("agy", agyShell(repoRoot, { sessionId: "conv-a", command: "echo hi > src/b/leak.js" }), { env, bundleRoot: REPO_ROOT });
    assert.equal(redir.verdict, "deny");
    assert.match(redir.reason, /\[E_OUT_OF_SCOPE\]/);

    const cdTouch = decide("agy", agyShell(repoRoot, { sessionId: "conv-a", command: "cd src/b && touch leak.js" }), { env, bundleRoot: REPO_ROOT });
    assert.equal(cdTouch.verdict, "deny");
    assert.match(cdTouch.reason, /\[E_OUT_OF_SCOPE\]/);

    // Own lane write, mkdir on glob parent, and /tmp log write pass
    assert.equal(decide("agy", agyShell(repoRoot, { sessionId: "conv-a", command: "mkdir -p src/a" }), { env, bundleRoot: REPO_ROOT }).verdict, "pass");
    assert.equal(decide("agy", agyShell(repoRoot, { sessionId: "conv-a", command: "echo ok > src/a/gen.js" }), { env, bundleRoot: REPO_ROOT }).verdict, "pass");
    assert.equal(decide("agy", agyShell(repoRoot, { sessionId: "conv-a", command: "echo debug > /tmp/swarm-debug.log" }), { env, bundleRoot: REPO_ROOT }).verdict, "pass");

    // Mutating git worktree blocked during active run; git worktree list allowed
    const wtAdd = decide("agy", agyShell(repoRoot, { sessionId: "conv-a", command: "git worktree add ../wt-x -b x" }), { env, bundleRoot: REPO_ROOT });
    assert.equal(wtAdd.verdict, "deny");
    assert.match(wtAdd.reason, /\[E_HEAD_MOVED\]/);

    const wtList = decide("agy", agyShell(repoRoot, { sessionId: "conv-a", command: "git worktree list" }), { env, bundleRoot: REPO_ROOT });
    assert.equal(wtList.verdict, "pass");
  });

  test("4. Claude Code PostToolUse (Agent) and Codex SWARM_TASK pin sessions cleanly; sync-adapters wires PostToolUse", (t) => {
    // 4a. Claude Code
    const claudeCtx = makeParallelRepo(t);
    startParallelWave(claudeCtx.repoRoot, claudeCtx.planRelDir, "claude");
    const claudeBriefA = runSwarmCli(["task", "brief", "t-a"], { cwd: claudeCtx.repoRoot }).stdout;
    const claudeEnv = cleanEnv({ CLAUDE_PROJECT_DIR: claudeCtx.repoRoot });

    const postAgent = JSON.stringify({
      hook_event_name: "PostToolUse",
      session_id: "root-claude",
      cwd: claudeCtx.repoRoot,
      tool_name: "Agent",
      tool_input: { subagent_type: "code-agent", prompt: claudeBriefA },
      tool_response: { agent_id: "agent-claude-a" }
    });
    assert.equal(decide("claude", postAgent, { env: claudeEnv, bundleRoot: REPO_ROOT }).verdict, "pass");

    const preWriteA = JSON.stringify({
      hook_event_name: "PreToolUse",
      session_id: "root-claude",
      agent_id: "agent-claude-a",
      agent_type: "code-agent",
      cwd: claudeCtx.repoRoot,
      tool_name: "Write",
      tool_input: { file_path: path.join(claudeCtx.repoRoot, "src/a/ok.js"), content: "1" }
    });
    const preWriteB = JSON.stringify({
      hook_event_name: "PreToolUse",
      session_id: "root-claude",
      agent_id: "agent-claude-a",
      agent_type: "code-agent",
      cwd: claudeCtx.repoRoot,
      tool_name: "Write",
      tool_input: { file_path: path.join(claudeCtx.repoRoot, "src/b/no.js"), content: "1" }
    });
    assert.equal(decide("claude", preWriteA, { env: claudeEnv, bundleRoot: REPO_ROOT }).verdict, "pass");
    assert.equal(decide("claude", preWriteB, { env: claudeEnv, bundleRoot: REPO_ROOT }).verdict, "deny");

    // 4b. Codex SWARM_TASK env pinning
    const codexCtx = makeParallelRepo(t);
    startParallelWave(codexCtx.repoRoot, codexCtx.planRelDir, "codex");
    const codexEnvA = cleanEnv({ SWARM_ROLE: "code-agent", SWARM_TASK: "t-a" });
    const codexPatch = (rel) =>
      JSON.stringify({
        hook_event_name: "PreToolUse",
        session_id: "codex-root",
        cwd: codexCtx.repoRoot,
        tool_name: "apply_patch",
        tool_input: { patch: `*** Begin Patch\n*** Add File: ${rel}\n+x\n*** End Patch\n` }
      });
    assert.equal(decide("codex", codexPatch("src/a/ok.js"), { env: codexEnvA, bundleRoot: REPO_ROOT }).verdict, "pass");
    assert.equal(decide("codex", codexPatch("src/b/no.js"), { env: codexEnvA, bundleRoot: REPO_ROOT }).verdict, "deny");

    // 4c. sync-adapters wires Claude PostToolUse (Agent|Task) idempotently
    const expOut = fs.mkdtempSync(path.join(claudeCtx.repoRoot, "..", "claude-export-"));
    t.after(() => fs.rmSync(expOut, { recursive: true, force: true }));
    exportAdapters({ target: "claude", outDir: expOut, bundleRoot: REPO_ROOT });
    const s1 = fs.readFileSync(path.join(expOut, ".claude", "settings.json"), "utf8");
    exportAdapters({ target: "claude", outDir: expOut, bundleRoot: REPO_ROOT });
    const s2 = fs.readFileSync(path.join(expOut, ".claude", "settings.json"), "utf8");
    assert.equal(s1, s2);
    const parsed = JSON.parse(s1);
    assert.equal(parsed.hooks.PostToolUse.length, 1);
    assert.equal(parsed.hooks.PostToolUse[0].matcher, "Agent|Task");
  });

  test("4d. Claude foreground workers are pinned from their own transcript before PostToolUse fires", (t) => {
    const { repoRoot, planRelDir } = makeParallelRepo(t);
    startParallelWave(repoRoot, planRelDir, "claude");
    const env = cleanEnv({ CLAUDE_PROJECT_DIR: repoRoot });
    const home = makeTempDir(t);
    const transcript = path.join(home, "sess.jsonl");
    fs.mkdirSync(path.join(home, "sess", "subagents"), { recursive: true });
    const transcriptOf = (id, lines) =>
      fs.writeFileSync(path.join(home, "sess", "subagents", `agent-${id}.jsonl`), lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
    const brief = (id) => runSwarmCli(["task", "brief", id], { cwd: repoRoot }).stdout;
    const user = (content) => ({ type: "user", isSidechain: true, message: { role: "user", content } });
    const verdict = (agent_id, rel, agent_type = "code-agent") =>
      decide("claude", JSON.stringify({
        hook_event_name: "PreToolUse", session_id: "sess", transcript_path: transcript, agent_id, agent_type, cwd: repoRoot,
        tool_name: "Write", tool_input: { file_path: path.join(repoRoot, rel), content: "1" }
      }), { env, bundleRoot: REPO_ROOT }).verdict;

    // Context injected by a SubagentStart hook may come before the prompt; the content may be text blocks.
    transcriptOf("a", [{ type: "attachment", attachment: { type: "hook_additional_context", content: ["# Task Brief: t-b"] } }, user(brief("t-a"))]);
    transcriptOf("b", [user([{ type: "text", text: brief("t-b") }]), user("# Task Brief: t-a")]);
    assert.equal(verdict("a", "src/a/ok.js"), "pass");
    assert.equal(verdict("a", "src/b/no.js"), "deny");
    assert.equal(verdict("b", "src/b/ok.js"), "pass");
    assert.equal(verdict("b", "src/a/no.js"), "deny");
    transcriptOf("long", [{ type: "attachment", attachment: { content: ["x".repeat(100_000)] } }, user(brief("t-a"))]);
    assert.equal(verdict("long", "src/a/ok.js"), "pass");
    assert.equal(verdict("a", "src/a/ok.js", "code_agent"), "pass", "Codex-style role name");

    // Still refused: no transcript, broken transcript, no brief, a brief for another role's task, an id that leaves the folder.
    fs.writeFileSync(path.join(home, "sess", "subagents", "agent-broken.jsonl"), '{"type":"user","message":{"content":"# Task Brief: t-a');
    transcriptOf("nobrief", [user("just do it"), user(brief("t-a"))]); // only the first prompt counts
    transcriptOf("two", [user(`Previous brief:\n# Task Brief: t-b\n\n${brief("t-a")}`)]);
    transcriptOf("wrongrole", [user(brief("t-a"))]);
    fs.writeFileSync(path.join(home, "evil.jsonl"), `${JSON.stringify(user(brief("t-a")))}\n`);
    for (const id of ["missing", "broken", "nobrief", "two", "x/../../../evil"]) assert.equal(verdict(id, "src/a/ok.js"), "deny", id);
    assert.equal(verdict("wrongrole", "src/a/ok.js", "test-agent"), "deny");
  });

  test("4e. reviewers may cd, but only into allowed read-only commands", (t) => {
    const { repoRoot, planRelDir } = makeParallelRepo(t);
    startParallelWave(repoRoot, planRelDir, "claude");
    const verdict = (command, agent_type) =>
      decide("claude", JSON.stringify({
        hook_event_name: "PreToolUse", session_id: "s", agent_id: "r", agent_type, cwd: repoRoot, tool_name: "Bash", tool_input: { command }
      }), { env: cleanEnv({ CLAUDE_PROJECT_DIR: repoRoot }), bundleRoot: REPO_ROOT }).verdict;
    for (const role of ["spec-reviewer", "quality-reviewer", "security-agent", "ui-agent"]) {
      assert.equal(verdict(`cd ${repoRoot} && git diff HEAD`, role), "pass", role);
      for (const bad of ["cd src && rm -rf a", "cd src && node --test", "cd src > src/x", "cd $(touch src/x) && git diff", "cd src; git push"]) {
        assert.equal(verdict(bad, role), "deny", `${role}: ${bad}`);
      }
    }
    for (const role of ["spec-reviewer", "quality-reviewer"]) {
      for (const good of [`git -C ${repoRoot} diff HEAD`, "git ls-files", "rtk git status --short && rtk git diff"]) assert.equal(verdict(good, role), "pass", `${role}: ${good}`);
      for (const bad of [`git -C ${repoRoot} commit -m x`, `git -C ${repoRoot} diff --output=x`, "git -c diff.external=x diff", "git -C . -c diff.external=x diff", "rtk git commit -m x", "rtk bypass node --test", "rtk rm x"]) assert.equal(verdict(bad, role), "deny", `${role}: ${bad}`);
    }
    assert.equal(verdict("cd src", "docs-agent"), "deny", "docs-agent has no shell");
  });

  test("5. Configurable retries caps: maxAttempts, maxQuotaRetries, maxReopens, maxReviewStarts — independent counters & amend", (t) => {
    const customConfig = {
      schema: "d3n-swarm/config@1",
      retries: {
        maxAttempts: 3,
        maxReopens: 1,
        maxReviewStarts: 2,
        maxQuotaRetries: 2
      }
    };
    const { repoRoot, planRelDir } = makeParallelRepo(t, { config: customConfig });
    const { tok, codeModel } = startParallelWave(repoRoot, planRelDir, "agy");

    // 5a. maxAttempts=3 on t-a (1st & 2nd error -> failed; 3rd -> blocked), t-b unaffected
    for (let i = 1; i <= 3; i++) {
      if (i > 1) {
        assert.equal(runSwarmCli(["task", "start", "t-a", "--model", codeModel, "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
      }
      const failRes = runSwarmCli(["task", "fail", "t-a", "--exit", "error", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(failRes.status, 0);
      assert.equal(failRes.json.attempts, i);
      assert.equal(failRes.json.state, i < 3 ? "failed" : "blocked");
    }
    const blockedStart = runSwarmCli(["task", "start", "t-a", "--model", codeModel, "--token", tok, "--json"], { cwd: repoRoot });
    assert.notEqual(blockedStart.status, 0);
    assert.equal(blockedStart.json.code, "E_ATTEMPTS_EXHAUSTED");

    // 5b. maxQuotaRetries=2 on t-b (independent from t-a)
    const q1 = runSwarmCli(["task", "fail", "t-b", "--exit", "quota", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(q1.json.state, "failed");
    assert.equal(q1.json.quotaRetries, 1);
    assert.equal(runSwarmCli(["task", "start", "t-b", "--model", codeModel, "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
    const q2 = runSwarmCli(["task", "fail", "t-b", "--exit", "quota", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(q2.json.state, "blocked");
    assert.equal(q2.json.quotaRetries, 2);

    // Reset both blocked tasks via safe plan amend --reset-task -> attempts & quotaRetries reset to 0
    const resetRes = runSwarmCli(
      ["plan", "amend", "--reason", "reset counters", "--reset-task", "t-a", "--reset-task", "t-b", "--token", tok, "--json"],
      { cwd: repoRoot }
    );
    assert.equal(resetRes.status, 0, resetRes.stderr || resetRes.stdout);

    // Complete t-a and t-b
    for (const [id, dir] of [["t-a", "a"], ["t-b", "b"]]) {
      assert.equal(runSwarmCli(["task", "start", id, "--model", codeModel, "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
      fs.mkdirSync(path.join(repoRoot, "src", dir), { recursive: true });
      fs.writeFileSync(path.join(repoRoot, "src", dir, "index.js"), `export const ${dir} = 1;\n`, "utf8");
      assert.equal(runSwarmCli(["task", "done", id, "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
    }

    // 5c. maxReopens=1 on t-a (1st reopen succeeds, 2nd fails with E_ATTEMPTS_EXHAUSTED; t-b still reopenable)
    const ro1 = runSwarmCli(["task", "reopen", "t-a", "--reason", "fix 1", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(ro1.status, 0, ro1.stderr || ro1.stdout);
    assert.equal(ro1.json.reopens, 1);
    assert.equal(runSwarmCli(["task", "start", "t-a", "--model", codeModel, "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
    assert.equal(runSwarmCli(["task", "done", "t-a", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);

    const ro2 = runSwarmCli(["task", "reopen", "t-a", "--reason", "fix 2", "--token", tok, "--json"], { cwd: repoRoot });
    assert.notEqual(ro2.status, 0);
    assert.equal(ro2.json.code, "E_ATTEMPTS_EXHAUSTED");

    // t-b has its own independent reopen counter -> succeeds
    const roB = runSwarmCli(["task", "reopen", "t-b", "--reason", "fix b", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(roB.status, 0);
    assert.equal(runSwarmCli(["task", "start", "t-b", "--model", codeModel, "--token", tok, "--json"], { cwd: repoRoot }).status, 0);
    assert.equal(runSwarmCli(["task", "done", "t-b", "--token", tok, "--json"], { cwd: repoRoot }).status, 0);

    // 5d. maxReviewStarts=2 per review kind (spec hits cap on 3rd start; quality still succeeds independently)
    const revModel = "agy:gemini-4-carbon";
    const r1 = runSwarmCli(["review", "start", "spec", "--model", revModel, "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(r1.status, 0, r1.stderr || r1.stdout);
    assert.equal(r1.json.attempts, 1);
    const r2 = runSwarmCli(["review", "start", "spec", "--model", revModel, "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(r2.status, 0, r2.stderr || r2.stdout);
    assert.equal(r2.json.attempts, 2);
    const r3 = runSwarmCli(["review", "start", "spec", "--model", revModel, "--token", tok, "--json"], { cwd: repoRoot });
    assert.notEqual(r3.status, 0);
    assert.equal(r3.json.code, "E_ATTEMPTS_EXHAUSTED");

    const rq1 = runSwarmCli(["review", "start", "quality", "--model", revModel, "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(rq1.status, 0, rq1.stderr || rq1.stdout);
    assert.equal(rq1.json.attempts, 1);

    // An amend that no human confirmed keeps the count.
    assert.equal(
      runSwarmCli(["plan", "amend", "--reason", "keep the count", "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );
    const rAfterAmend = runSwarmCli(["review", "start", "spec", "--model", revModel, "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(rAfterAmend.status, 2, rAfterAmend.stderr || rAfterAmend.stdout);
    assert.equal(rAfterAmend.json.code, "E_ATTEMPTS_EXHAUSTED");

    // Schema rejects out-of-range retries config (e.g. maxAttempts: 99)
    fs.writeFileSync(
      path.join(repoRoot, ".swarm", "config.json"),
      JSON.stringify({ schema: "d3n-swarm/config@1", retries: { maxAttempts: 99 } }, null, 2) + "\n",
      "utf8"
    );
    const badVerify = runSwarmCli(["verify", "--token", tok, "--json"], { cwd: repoRoot });
    assert.notEqual(badVerify.status, 0);
    assert.equal(badVerify.json.code, "E_PLAN_INVALID");
  });
});
