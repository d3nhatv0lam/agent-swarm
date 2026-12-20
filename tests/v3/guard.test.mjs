import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { V3_HISTORY_RE, guardV3, isRootSession } from "../../scripts/lib/guard-v3.mjs";
import { normalize } from "../../scripts/lib/normalize.mjs";
import { resolveRun } from "../../scripts/lib/run.mjs";
import { decide } from "../../scripts/lib/run-hook.mjs";
import { REPO_ROOT, makeTempDir, makeTempRepo, runSwarmCli } from "./helpers.mjs";

function claudeWriteCtx(repoRoot, filePath, opts = {}) {
  const payload = {
    session_id: opts.sessionId ?? "root-1",
    ...(opts.agentId ? { agent_id: opts.agentId } : {}),
    ...(opts.agentType ? { agent_type: opts.agentType } : {}),
    cwd: opts.cwd ?? repoRoot,
    hook_event_name: "PreToolUse",
    tool_name: "Write",
    tool_input: {
      file_path: filePath,
      content: opts.content ?? "x\n"
    }
  };
  const env = { CLAUDE_PROJECT_DIR: repoRoot, ...(opts.env ?? {}) };
  return { payload, env, ctx: normalize("claude", payload, env) };
}

function claudeBashCtx(repoRoot, command, opts = {}) {
  const payload = {
    session_id: opts.sessionId ?? "root-1",
    ...(opts.agentId ? { agent_id: opts.agentId } : {}),
    ...(opts.agentType ? { agent_type: opts.agentType } : {}),
    cwd: opts.cwd ?? repoRoot,
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command }
  };
  const env = { CLAUDE_PROJECT_DIR: repoRoot, ...(opts.env ?? {}) };
  return { payload, env, ctx: normalize("claude", payload, env) };
}

function assertDeniedWithAnyPrefix(res, prefixes, label) {
  assert.equal(res.verdict, "deny", `${label}: expected deny, got ${JSON.stringify(res)}`);
  assert.equal(typeof res.reason, "string", `${label}: expected string reason`);
  const matched = prefixes.some((p) => res.reason.includes(p));
  assert.ok(matched, `${label}: reason "${res.reason}" did not match any of ${JSON.stringify(prefixes)}`);
}

function hydrateTokens(value, repoRoot) {
  if (typeof value === "string") return value.replaceAll("<REPO>", repoRoot);
  if (Array.isArray(value)) return value.map((v) => hydrateTokens(v, repoRoot));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, hydrateTokens(v, repoRoot)]));
  }
  return value;
}

describe("AC-8 / TC-05, TC-09, TC-10: v3 hook guard and legacy parity", () => {
  test("AC-8(a,b) / TC-05: protected state files, traversal, symlinks, config.json, archive/**, and shell writes denied idle or active", (t) => {
    const { repoRoot, planRelDir } = makeTempRepo(t);
    const paths = resolveRun(repoRoot);

    // Idle repo: protected file writes must still be denied with [E_STATE_WRITE]
    const alwaysDeniedFiles = [
      path.join(paths.currentDir, "run.json"),
      path.join(paths.currentDir, "sessions.json"),
      path.join(paths.currentDir, "plan.snapshot.json"),
      path.join(paths.currentDir, "run.lock"),
      paths.configFile,
      path.join(paths.archiveDir, "2026-12-20-demo", "01-demo-20261220T120000Z", "run.json")
    ];
    for (const target of alwaysDeniedFiles) {
      const { ctx, env } = claudeWriteCtx(repoRoot, target);
      const res = guardV3(ctx, { paths, bundleRoot: REPO_ROOT, env });
      assertDeniedWithAnyPrefix(res, ["[E_STATE_WRITE]"], `idle write ${target}`);
    }

    // Start an ACTIVE run so run.json exists for traversal and symlink checks
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0);

    // Traversal via ../
    {
      const traversal = path.join(repoRoot, "src", "..", ".swarm", "current", "run.json");
      const { ctx, env } = claudeWriteCtx(repoRoot, traversal);
      const res = guardV3(ctx, { paths, bundleRoot: REPO_ROOT, env });
      assertDeniedWithAnyPrefix(res, ["[E_STATE_WRITE]"], "traversal write to run.json");
    }

    // Symlink pointing to .swarm/current/run.json and run.lock
    {
      const linkRun = path.join(repoRoot, "sneak-run.json");
      fs.symlinkSync(paths.runFile, linkRun);
      const { ctx, env } = claudeWriteCtx(repoRoot, linkRun);
      const res = guardV3(ctx, { paths, bundleRoot: REPO_ROOT, env });
      assertDeniedWithAnyPrefix(res, ["[E_STATE_WRITE]"], "symlink write to run.json");

      fs.writeFileSync(paths.lockFile, "{}", "utf8");
      const linkLock = path.join(repoRoot, "sneak-lock");
      fs.symlinkSync(paths.lockFile, linkLock);
      const lockCall = claudeWriteCtx(repoRoot, linkLock);
      const lockRes = guardV3(lockCall.ctx, { paths, bundleRoot: REPO_ROOT, env: lockCall.env });
      assertDeniedWithAnyPrefix(lockRes, ["[E_STATE_WRITE]"], "symlink write to run.lock");
      fs.unlinkSync(paths.lockFile);
    }

    // .swarm/swarm.config.json is NOT denied as [E_STATE_WRITE] (it is [E_OUT_OF_SCOPE] for orchestrator),
    // while orchestrator role dir <currentDir>/orchestrator/x.md passes
    {
      const { ctx, env } = claudeWriteCtx(repoRoot, path.join(paths.swarmDir, "swarm.config.json"));
      const res = guardV3(ctx, { paths, bundleRoot: REPO_ROOT, env });
      assert.equal(
        res.verdict === "deny" && String(res.reason).startsWith("[E_STATE_WRITE]"),
        false,
        `swarm.config.json should not be denied as [E_STATE_WRITE]: ${res.reason}`
      );

      const orch = claudeWriteCtx(repoRoot, path.join(paths.currentDir, "orchestrator", "x.md"));
      const orchRes = guardV3(orch.ctx, { paths, bundleRoot: REPO_ROOT, env: orch.env });
      assert.notEqual(orchRes.verdict, "deny", `orchestrator dir write should pass: ${orchRes.reason}`);
    }

    // Shell writes targeting protected state or .swarm dir -> deny [E_STATE_WRITE]
    for (const cmd of [
      "echo x > .swarm/current/run.json",
      "echo x >&.swarm/current/run.json",
      'echo x >&".swarm/current/run.json"',
      "rm -rf .swarm",
      "rm -rf .swarm/current",
      "mv .swarm/current x"
    ]) {
      const { ctx, env } = claudeBashCtx(repoRoot, cmd);
      const res = guardV3(ctx, { paths, bundleRoot: REPO_ROOT, env });
      assertDeniedWithAnyPrefix(res, ["[E_STATE_WRITE]"], `shell write "${cmd}"`);
    }

    // Read-only, fd-duplication/close, and non-state shell commands -> pass
    for (const cmd of [
      "cat .swarm/current/run.json",
      "echo x > tsconfig.json",
      "echo x >&2",
      "echo x 2>&1",
      "echo x >&-",
      "git rm -r --cached .",
      "cp -r . /tmp/x"
    ]) {
      const { ctx, env } = claudeBashCtx(repoRoot, cmd);
      const res = guardV3(ctx, { paths, bundleRoot: REPO_ROOT, env });
      assert.notEqual(res.verdict, "deny", `safe command "${cmd}" must not be denied: ${res.reason}`);
    }
  });

  test("AC-8(c): bundle and hook config writes via file tool and shell are denied with [E_BUNDLE_WRITE] even when paths === null", (t) => {
    const nonGitDir = makeTempDir(t, "swarm-nongit-");
    const bundleTarget = path.join(REPO_ROOT, "scripts", "swarm.mjs");
    const hookCfgTarget = path.join(nonGitDir, ".claude", "settings.json");

    for (const [label, call] of [
      ["file write inside bundle", claudeWriteCtx(nonGitDir, bundleTarget)],
      ["shell write inside bundle", claudeBashCtx(nonGitDir, `echo x > "${bundleTarget}"`)],
      ["file write to hook config", claudeWriteCtx(nonGitDir, hookCfgTarget)],
      ["shell write to hook config", claudeBashCtx(nonGitDir, "echo '{}' > .claude/settings.json")]
    ]) {
      const res = guardV3(call.ctx, { paths: null, bundleRoot: REPO_ROOT, env: call.env });
      assertDeniedWithAnyPrefix(res, ["[E_BUNDLE_WRITE]"], label);
    }
  });

  test("AC-8(d,e,f) / TC-09: active run blocks git history mutations, publish even with opt-in, dependency installs, and treats SWARM_ROLE root as non-root", (t) => {
    const { repoRoot, planRelDir } = makeTempRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0);
    const paths = resolveRun(repoRoot);

    // git push with publish opt-in -> still denied while run exists
    {
      const { ctx, env } = claudeBashCtx(repoRoot, "git push origin feat/test", {
        env: { AGENT_SWARM_ALLOW_PUBLISH: "1" }
      });
      const res = guardV3(ctx, { paths, bundleRoot: REPO_ROOT, env });
      assertDeniedWithAnyPrefix(res, ["[E_PUBLISH_BLOCKED]", "[Law #5]"], "git push with opt-in");
    }

    // git commit from subagent AND from root -> deny [E_HEAD_MOVED]
    for (const [label, opts] of [
      ["root git commit", {}],
      ["subagent git commit", { agentId: "sub-1", agentType: "code-agent" }],
      ["SWARM_ROLE=code-agent root git commit", { env: { SWARM_ROLE: "code-agent" } }]
    ]) {
      const { ctx, env } = claudeBashCtx(repoRoot, "git commit -m x", opts);
      const res = guardV3(ctx, { paths, bundleRoot: REPO_ROOT, env });
      assertDeniedWithAnyPrefix(res, ["[E_HEAD_MOVED]"], label);
    }

    // Other history-mutating git forms -> deny [E_HEAD_MOVED]
    assert.ok(V3_HISTORY_RE instanceof RegExp);
    assert.equal(V3_HISTORY_RE.test("git status"), false);
    for (const cmd of [
      "git -c a=b rebase main",
      "git --no-pager commit -m x",
      "git checkout main",
      "git checkout -- README.md"
    ]) {
      assert.equal(V3_HISTORY_RE.test(cmd), true, `V3_HISTORY_RE must match "${cmd}"`);
      const { ctx, env } = claudeBashCtx(repoRoot, cmd);
      const res = guardV3(ctx, { paths, bundleRoot: REPO_ROOT, env });
      assertDeniedWithAnyPrefix(res, ["[E_HEAD_MOVED]"], cmd);
    }

    // Safe git and grep commands -> pass
    for (const cmd of [
      "git status",
      "git diff",
      "git merge-base HEAD main",
      'grep -rn "git commit" agents'
    ]) {
      const { ctx, env } = claudeBashCtx(repoRoot, cmd);
      const res = guardV3(ctx, { paths, bundleRoot: REPO_ROOT, env });
      assert.notEqual(res.verdict, "deny", `read-only cmd "${cmd}" should pass: ${res.reason}`);
    }

    // Dependency mutation -> deny
    {
      const { ctx, env } = claudeBashCtx(repoRoot, "npm install left-pad");
      const res = guardV3(ctx, { paths, bundleRoot: REPO_ROOT, env });
      assertDeniedWithAnyPrefix(res, ["[E_PUBLISH_BLOCKED]", "[Law #1]", "[Law #5]"], "npm install left-pad");
    }

    // isRootSession distinguishes root, SWARM_ROLE-tagged root, and subagent sessions
    assert.equal(isRootSession({ isSubagent: false }, {}), true);
    assert.equal(isRootSession({ isSubagent: false }, { SWARM_ROLE: "code-agent" }), false);
    assert.equal(isRootSession({ isSubagent: true }, {}), false);

    // SWARM_ROLE=code-agent on root counts as non-root in decide()
    {
      const v3Repo = makeTempRepo(t);
      const v3Started = runSwarmCli(["start", v3Repo.planRelDir, "--as", "claude", "--json"], { cwd: v3Repo.repoRoot });
      assert.equal(v3Started.status, 0);
      const orchPath = ".swarm/current/orchestrator/x.md";
      const rootCall = claudeWriteCtx(v3Repo.repoRoot, orchPath);
      const rootRes = decide("claude", JSON.stringify(rootCall.payload), { env: rootCall.env, bundleRoot: REPO_ROOT });
      assert.equal(rootRes.verdict, "pass", `root orchestrator write to ${orchPath} should pass: ${JSON.stringify(rootRes)}`);

      const roleCall = claudeWriteCtx(v3Repo.repoRoot, orchPath, {
        env: { SWARM_ROLE: "code-agent" }
      });
      const roleRes = decide("claude", JSON.stringify(roleCall.payload), { env: roleCall.env, bundleRoot: REPO_ROOT });
      assertDeniedWithAnyPrefix(roleRes, ["[E_OUT_OF_SCOPE]"], "SWARM_ROLE=code-agent root must be treated as non-root");
    }
  });

  test("AC-8(g): corrupt run.json blocks file edits and shell writes inside repoRoot with [E_STATE_CORRUPT]", (t) => {
    const { repoRoot, planRelDir } = makeTempRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0);
    const paths = resolveRun(repoRoot);
    fs.writeFileSync(paths.runFile, "{corrupt json", "utf8");

    const fileEdit = claudeWriteCtx(repoRoot, path.join(repoRoot, "src", "app.js"));
    const r1 = guardV3(fileEdit.ctx, { paths, bundleRoot: REPO_ROOT, env: fileEdit.env });
    assertDeniedWithAnyPrefix(r1, ["[E_STATE_CORRUPT]"], "file edit with corrupt run.json");

    const shellWrite = claudeBashCtx(repoRoot, "echo bad > src/app.js");
    const r2 = guardV3(shellWrite.ctx, { paths, bundleRoot: REPO_ROOT, env: shellWrite.env });
    assertDeniedWithAnyPrefix(r2, ["[E_STATE_CORRUPT]"], "shell write with corrupt run.json");

    const readOnly = claudeBashCtx(repoRoot, "git status");
    const r3 = guardV3(readOnly.ctx, { paths, bundleRoot: REPO_ROOT, env: readOnly.env });
    assert.notEqual(r3.verdict, "deny", `read-only command should pass even with corrupt run.json: ${r3.reason}`);

    // Writes strictly outside repoRoot (command word "cp" is not a path target) must NOT be denied
    const outsideWrite = claudeBashCtx(repoRoot, "cp /tmp/a /tmp/b");
    const r4 = guardV3(outsideWrite.ctx, { paths, bundleRoot: REPO_ROOT, env: outsideWrite.env });
    assert.notEqual(r4.verdict, "deny", `cp /tmp/a /tmp/b must not be denied on corrupt run.json: ${r4.reason}`);
  });

  test("AC-8 / Contracts §4: decide() wires guardV3 for state, bundle/non-git, active-run, corrupt-run, and fail-closed guard errors", (t) => {
    // 1. Active v3 repo through decide("claude", ...)
    {
      const { repoRoot, planRelDir } = makeTempRepo(t);
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0);
      const paths = resolveRun(repoRoot);

      // File-tool deny [E_STATE_WRITE]
      {
        const { payload, env } = claudeWriteCtx(repoRoot, paths.runFile);
        const res = decide("claude", JSON.stringify(payload), { env, bundleRoot: REPO_ROOT });
        assertDeniedWithAnyPrefix(res, ["[E_STATE_WRITE]"], "decide() file write to run.json");
      }

      // Shell deny [E_STATE_WRITE] including >&file and >&"file"
      for (const cmd of [
        "echo x > .swarm/current/run.json",
        "echo x >&.swarm/current/run.json",
        'echo x >&".swarm/current/run.json"'
      ]) {
        const { payload, env } = claudeBashCtx(repoRoot, cmd);
        const res = decide("claude", JSON.stringify(payload), { env, bundleRoot: REPO_ROOT });
        assertDeniedWithAnyPrefix(res, ["[E_STATE_WRITE]"], `decide() shell write "${cmd}"`);
      }

      // fd-duplication and fd-close redirects must NOT be denied through decide()
      for (const cmd of ["echo x >&2", "echo x 2>&1", "echo x >&-"]) {
        const { payload, env } = claudeBashCtx(repoRoot, cmd);
        const res = decide("claude", JSON.stringify(payload), { env, bundleRoot: REPO_ROOT });
        assert.notEqual(res.verdict, "deny", `decide() must not deny "${cmd}": ${res.reason}`);
      }

      // Active-run history deny [E_HEAD_MOVED] for root AND SWARM_ROLE=code-agent root
      for (const [label, opts] of [
        ["decide() root git commit", {}],
        ["decide() SWARM_ROLE=code-agent root git commit", { env: { SWARM_ROLE: "code-agent" } }]
      ]) {
        const { payload, env } = claudeBashCtx(repoRoot, "git commit -m x", opts);
        const res = decide("claude", JSON.stringify(payload), { env, bundleRoot: REPO_ROOT });
        assertDeniedWithAnyPrefix(res, ["[E_HEAD_MOVED]"], label);
      }

      // Active-run publish deny [E_PUBLISH_BLOCKED] even with AGENT_SWARM_ALLOW_PUBLISH=1
      {
        const { payload, env } = claudeBashCtx(repoRoot, "git push origin feat/test", {
          env: { AGENT_SWARM_ALLOW_PUBLISH: "1" }
        });
        const res = decide("claude", JSON.stringify(payload), { env, bundleRoot: REPO_ROOT });
        assertDeniedWithAnyPrefix(res, ["[E_PUBLISH_BLOCKED]"], "decide() git push with opt-in");
      }

      // Unexpected error from loadSchemas (invalid bundleRoot missing scripts/schemas) fails closed with [E_STATE_CORRUPT]
      {
        const badBundle = makeTempDir(t, "swarm-bad-bundle-");
        const { payload, env } = claudeWriteCtx(repoRoot, path.join(repoRoot, "src", "app.js"));
        const res = decide("claude", JSON.stringify(payload), { env, bundleRoot: badBundle });
        assertDeniedWithAnyPrefix(res, ["[E_STATE_CORRUPT]"], "decide() with unreadable bundle schemas");
      }

      // Injected throwing guard while currentDir exists -> fail closed [E_STATE_CORRUPT]
      {
        const { payload, env } = claudeWriteCtx(repoRoot, path.join(repoRoot, "src", "app.js"));
        const res = decide("claude", JSON.stringify(payload), {
          env,
          bundleRoot: REPO_ROOT,
          guard: () => {
            throw new Error("boom");
          }
        });
        assertDeniedWithAnyPrefix(res, ["[E_STATE_CORRUPT]"], "decide() throwing guard with currentDir");
      }

      // Corrupt run.json deny [E_STATE_CORRUPT] on repo file edit through decide()
      {
        fs.writeFileSync(paths.runFile, "{corrupt json", "utf8");
        const { payload, env } = claudeWriteCtx(repoRoot, path.join(repoRoot, "src", "app.js"));
        const res = decide("claude", JSON.stringify(payload), { env, bundleRoot: REPO_ROOT });
        assertDeniedWithAnyPrefix(res, ["[E_STATE_CORRUPT]"], "decide() file edit with corrupt run.json");
      }
    }

    // 2. Non-git temp dir (resolveRun fails -> paths === null): bundle & hook config writes denied with [E_BUNDLE_WRITE]
    {
      const nonGitDir = makeTempDir(t, "swarm-nongit-");
      const separateBundle = makeTempDir(t, "swarm-separate-bundle-");
      const bundleFile = path.join(separateBundle, "scripts", "swarm.mjs");
      const hookCfgFile = path.join(nonGitDir, ".claude", "settings.json");

      for (const [label, call] of [
        ["decide() non-git file write inside bundleRoot", claudeWriteCtx(nonGitDir, bundleFile)],
        ["decide() non-git file write to .claude/settings.json", claudeWriteCtx(nonGitDir, hookCfgFile)],
        ["decide() non-git shell write inside bundleRoot", claudeBashCtx(nonGitDir, `echo x > "${bundleFile}"`)],
        ["decide() non-git shell write to .claude/settings.json", claudeBashCtx(nonGitDir, "echo '{}' > .claude/settings.json")]
      ]) {
        const res = decide("claude", JSON.stringify(call.payload), {
          env: call.env,
          bundleRoot: separateBundle
        });
        assertDeniedWithAnyPrefix(res, ["[E_BUNDLE_WRITE]"], label);
      }
    }

    // 3. Injected throwing guard when currentDir does NOT exist -> verdict: "pass"
    {
      const { repoRoot } = makeTempRepo(t);
      const { payload, env } = claudeWriteCtx(repoRoot, path.join(repoRoot, "src", "app.js"));
      const res = decide("claude", JSON.stringify(payload), {
        env,
        bundleRoot: REPO_ROOT,
        guard: () => {
          throw new Error("boom");
        }
      });
      assert.equal(res.verdict, "pass", `throwing guard without currentDir must pass, got ${JSON.stringify(res)}`);
    }
  });

  test("TC-10: with no v3 files and paths outside swarmDir/bundle/hook configs, decide() matches guard: () => PASS", (t) => {
    const fixturePath = path.join(REPO_ROOT, "tests", "fixtures", "claude", "doc-sourced-contracts.json");
    const doc = JSON.parse(fs.readFileSync(fixturePath, "utf8"));
    const { repoRoot } = makeTempRepo(t);

    fs.mkdirSync(path.join(repoRoot, ".swarm"), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, ".swarm", "SHARED_MEMORY.md"), "- **Status:** `ACTIVE`\n", "utf8");
    fs.writeFileSync(
      path.join(repoRoot, ".swarm", "roles.json"),
      JSON.stringify({
        sessions: {
          "claude-code-001": { role: "code-agent", owns: ["src/**"] },
          "claude-spec-001": { role: "spec-reviewer" }
        }
      }),
      "utf8"
    );

    const law5Sample = doc.samples.find((s) => s.id === "bash-law5-deny");
    assert.ok(law5Sample, 'expected "bash-law5-deny" sample in fixture');

    const eligible = doc.samples.filter((s) => {
      if (s.id === "bash-law5-deny") return false;
      const fp = s.payload?.tool_input?.file_path ?? s.payload?.tool_input?.notebook_path ?? "";
      return !String(fp).startsWith(".swarm/");
    });
    assert.ok(eligible.length >= 8, "expected a broad sample of legacy fixtures");

    const PASS = { verdict: "pass" };
    for (const sample of eligible) {
      const payload = hydrateTokens(sample.payload, repoRoot);
      const env = { CLAUDE_PROJECT_DIR: "", ...hydrateTokens(sample.env ?? {}, repoRoot) };
      const raw = JSON.stringify(payload);
      const withReal = decide("claude", raw, { env, bundleRoot: REPO_ROOT });
      const withPass = decide("claude", raw, { env, bundleRoot: REPO_ROOT, guard: () => PASS });
      assert.deepEqual(withReal, withPass, `TC-10 mismatch on legacy sample "${sample.id}"`);
    }

    // bash-law5-deny omits permission_mode, so canAsk is false -> deny with [E_PUBLISH_BLOCKED]
    {
      const payload = hydrateTokens(law5Sample.payload, repoRoot);
      const env = { CLAUDE_PROJECT_DIR: "", ...hydrateTokens(law5Sample.env ?? {}, repoRoot) };
      const res = decide("claude", JSON.stringify(payload), { env, bundleRoot: REPO_ROOT });
      assertDeniedWithAnyPrefix(res, ["[E_PUBLISH_BLOCKED]"], 'TC-10 "bash-law5-deny"');
    }
  });
});
