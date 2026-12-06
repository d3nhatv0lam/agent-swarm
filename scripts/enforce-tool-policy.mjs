#!/usr/bin/env node
/**
 * Portable PreToolUse & PostToolUse Policy Gate for `agent-swarm`.
 * Enforces:
 *  - Law #5: Blocks git push, PR merge, package publish, and cloud deploy commands.
 *  - Law #2 & #3: Blocks destructive git flags, test-skipping flags, and edits to `agent-swarm/`.
 *  - Hardware Safety: Single-Flight `.swarm/.runner.lock` (180s stale TTL) preventing concurrent heavy builds/tests.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const LOCK_TTL_MS = 180_000;

const BLOCKED_COMMAND_RULES = [
  {
    pattern: /\bgit\s+push\b/i,
    reason: "[Law #5] Auto `git push` is forbidden. Orchestrator must summarize for Human Owner approval."
  },
  {
    pattern: /\bgh\s+(pr\s+merge|release\s+create)\b/i,
    reason: "[Law #5] Auto PR merge or release creation is forbidden without explicit user execution."
  },
  {
    pattern: /\b(npm|pnpm|yarn|bun)\s+publish\b|\bdotnet\s+nuget\s+push\b|\bcargo\s+publish\b|\btwine\s+upload\b|\bdocker\s+push\b/i,
    reason: "[Law #5] Auto package/image publishing is forbidden."
  },
  {
    pattern: /\b(kubectl\s+(apply|delete)|helm\s+(install|upgrade)|terraform\s+(apply|destroy)|vercel(\s+--prod|\s+deploy)?|netlify\s+deploy|firebase\s+deploy|gcloud\s+(run|app)\s+deploy|fly\s+deploy)\b/i,
    reason: "[Law #5] Auto infrastructure deployment is strictly forbidden. Human Owner deploys only."
  },
  {
    pattern: /\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f)\b|--no-verify\b/i,
    reason: "[Law #2] Destructive git history reset/clean or `--no-verify` hook bypass is blocked."
  },
  {
    pattern: /--passWithNoTests\b|-DskipTests\b|maven\.test\.skip\s*=\s*true/i,
    reason: "[Law #3] Test-bypassing flags are forbidden."
  }
];

const HEAVY_BUILD_TEST_PATTERN =
  /\b((rtk\s+)?dotnet\s+(build|test|publish)|(npm|pnpm|yarn|bun)\s+(run\s+)?(build|test)|npx\s+(jest|vitest|playwright)|jest|vitest|pytest|cargo\s+(build|test|check)|go\s+test|mvn\s+(test|package|verify)|gradle\w*\s+(build|test|check)|node\s+--test)\b/i;

const PROTECTED_BUNDLE_REGEX = /(^|[\\/])agent-swarm([\\/]|$)/i;

function resolveLockPath(cwd) {
  if (!cwd || typeof cwd !== "string") {
    return null;
  }
  return path.join(cwd, ".swarm", ".runner.lock");
}

function releaseLockIfOwned(cwd, toolCallId) {
  const lockPath = resolveLockPath(cwd);
  if (!lockPath || !fs.existsSync(lockPath)) {
    return;
  }
  try {
    const data = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    const expired = Date.now() - Number(data?.timestampMs ?? 0) >= LOCK_TTL_MS;
    if (!toolCallId || data?.toolCallId === toolCallId || expired) {
      fs.unlinkSync(lockPath);
    }
  } catch {
    try {
      fs.unlinkSync(lockPath);
    } catch {
      // Ignore concurrent unlink
    }
  }
}

export function evaluatePayload(payload, nowMs = Date.now()) {
  const eventName = String(payload?.hookEventName ?? "PreToolUse");
  const toolCallId = String(payload?.toolCall?.id ?? "unknown");
  const toolName = String(payload?.toolCall?.name ?? "");
  const args = payload?.toolCall?.args ?? {};
  const cwd = payload?.cwd;

  if (eventName === "PostToolUse") {
    releaseLockIfOwned(cwd, toolCallId);
    return {};
  }

  // 1. Inspect shell commands
  const commandsToInspect = [];
  if (typeof args.CommandLine === "string") {
    commandsToInspect.push(args.CommandLine);
  }
  if (Array.isArray(args.commands)) {
    for (const item of args.commands) {
      if (typeof item?.command === "string") {
        commandsToInspect.push(item.command);
      }
    }
  }
  if (typeof args.verify === "string") {
    commandsToInspect.push(args.verify);
  }

  for (const cmd of commandsToInspect) {
    for (const rule of BLOCKED_COMMAND_RULES) {
      if (rule.pattern.test(cmd)) {
        return { decision: "deny", reason: rule.reason };
      }
    }
  }

  // 2. Inspect file writes against `agent-swarm/` self-modification
  const pathsToInspect = [];
  if (typeof args.Path === "string") {
    pathsToInspect.push(args.Path);
  }
  if (Array.isArray(args.edits)) {
    for (const edit of args.edits) {
      if (typeof edit?.path === "string") {
        pathsToInspect.push(edit.path);
      }
    }
  }

  if (
    toolName === "edit_file" ||
    toolName === "write_file" ||
    toolName.endsWith("apply_edits")
  ) {
    for (const targetPath of pathsToInspect) {
      if (PROTECTED_BUNDLE_REGEX.test(targetPath)) {
        return {
          decision: "deny",
          reason: `[Law #2 & #4] Modifying governance files inside agent-swarm is forbidden (${targetPath}).`
        };
      }
    }
  }

  // 3. Single-Flight Build/Test Gate (`.swarm/.runner.lock`)
  const heavyCmd = commandsToInspect.find((c) => HEAVY_BUILD_TEST_PATTERN.test(c));
  if (heavyCmd && cwd && fs.existsSync(cwd)) {
    const lockPath = resolveLockPath(cwd);
    try {
      if (fs.existsSync(lockPath)) {
        const currentLock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
        const ageMs = nowMs - Number(currentLock?.timestampMs ?? 0);
        if (ageMs < LOCK_TTL_MS && currentLock?.toolCallId !== toolCallId) {
          return {
            decision: "deny",
            reason: `[Single-Flight Gate] Another build/test is currently running ("${currentLock.command}"). Wait for completion to protect RAM and avoid bin/obj file locks.`
          };
        }
      }
      fs.mkdirSync(path.dirname(lockPath), { recursive: true });
      fs.writeFileSync(
        lockPath,
        JSON.stringify({ toolCallId, command: heavyCmd, timestampMs: nowMs }),
        "utf8"
      );
    } catch {
      // Fail-open if filesystem prevents lock creation in read-only sandbox
    }
  }

  return { decision: "allow" };
}

function runSelfTest() {
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-hook-test-"));
  try {
    // 1. Block git push
    assert.equal(
      evaluatePayload({
        toolCall: { id: "t1", name: "run_command", args: { CommandLine: "git push origin feat/a" } }
      }).decision,
      "deny"
    );
    // 2. Block deploy
    assert.equal(
      evaluatePayload({
        toolCall: { id: "t2", name: "run_command", args: { CommandLine: "vercel --prod" } }
      }).decision,
      "deny"
    );
    // 3. Block test skipping flag
    assert.equal(
      evaluatePayload({
        toolCall: { id: "t3", name: "run_command", args: { CommandLine: "jest --passWithNoTests" } }
      }).decision,
      "deny"
    );
    // 4. Block editing inside agent-swarm/
    assert.equal(
      evaluatePayload({
        toolCall: {
          id: "t4",
          name: "edit_file",
          args: { Path: ".agents/plugins/agent-swarm/spec/SWARM_SPEC.md" }
        }
      }).decision,
      "deny"
    );
    // 5. Allow editing .swarm/SHARED_MEMORY.md
    assert.equal(
      evaluatePayload({
        toolCall: { id: "t5", name: "edit_file", args: { Path: ".swarm/SHARED_MEMORY.md" } }
      }).decision,
      "allow"
    );
    // 6. Single-Flight: First heavy test acquires lock
    assert.equal(
      evaluatePayload(
        {
          cwd: tmpRepo,
          hookEventName: "PreToolUse",
          toolCall: { id: "build-1", name: "run_command", args: { CommandLine: "dotnet test --no-build" } }
        },
        1_000_000
      ).decision,
      "allow"
    );
    // 7. Single-Flight: Second concurrent heavy test is denied
    assert.equal(
      evaluatePayload(
        {
          cwd: tmpRepo,
          hookEventName: "PreToolUse",
          toolCall: { id: "build-2", name: "run_command", args: { CommandLine: "npm test" } }
        },
        1_005_000
      ).decision,
      "deny"
    );
    // 8. Stale lock (>180s) expires automatically
    assert.equal(
      evaluatePayload(
        {
          cwd: tmpRepo,
          hookEventName: "PreToolUse",
          toolCall: { id: "build-3", name: "run_command", args: { CommandLine: "node --test" } }
        },
        1_200_000
      ).decision,
      "allow"
    );
    // 9. PostToolUse releases lock cleanly
    evaluatePayload({
      cwd: tmpRepo,
      hookEventName: "PostToolUse",
      toolCall: { id: "build-3", name: "run_command", args: { CommandLine: "node --test" } }
    });
    assert.equal(
      evaluatePayload(
        {
          cwd: tmpRepo,
          hookEventName: "PreToolUse",
          toolCall: { id: "build-4", name: "run_command", args: { CommandLine: "dotnet build --no-restore" } }
        },
        1_201_000
      ).decision,
      "allow"
    );
    process.stdout.write("HOOK_SELF_TEST_OK: 9/9 assertions passed.\n");
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
}

if (process.argv.includes("--self-test")) {
  runSelfTest();
} else {
  let raw = "";
  try {
    raw = fs.readFileSync(0, "utf8").trim();
  } catch {
    raw = "";
  }
  if (!raw) {
    process.stdout.write(JSON.stringify({ decision: "allow" }));
  } else {
    try {
      const payload = JSON.parse(raw);
      process.stdout.write(JSON.stringify(evaluatePayload(payload)));
    } catch {
      process.stdout.write(JSON.stringify({ decision: "allow" }));
    }
  }
}
