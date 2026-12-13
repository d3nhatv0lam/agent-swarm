import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { detectPresetNames } from "../scripts/detect-presets.mjs";
import { decide } from "../scripts/lib/run-hook.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const checkPlanCli = path.join(root, "scripts", "check-plan.mjs");
const pwsh = process.platform === "win32" ? "pwsh" : "pwsh";

function hasPwsh() {
  const r = spawnSync(pwsh, ["-NoProfile", "-Command", "$PSVersionTable.PSVersion.Major"], { encoding: "utf8" });
  return r.status === 0;
}

function headSha(repoDir) {
  const r = spawnSync("git", ["rev-parse", "HEAD"], { cwd: repoDir, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

function tryActivate(repoDir, sourcePlan, baseSha) {
  const memPath = path.join(repoDir, ".swarm", "SHARED_MEMORY.md");
  const content = [
    "# Swarm Shared Memory",
    "- **Status:** `ACTIVE`",
    `- **Source Plan:** \`${sourcePlan}\``,
    `- **Base Commit:** \`${baseSha}\``,
    ""
  ].join("\n");
  const payload = {
    hookEventName: "PreToolUse",
    cwd: repoDir,
    workspacePaths: [repoDir],
    conversationId: "orch-pilot-test",
    rootConversationId: "orch-pilot-test",
    toolCall: { id: "t1", name: "write_file", args: { Path: memPath, Content: content, Overwrite: true } }
  };
  return decide("agy", JSON.stringify(payload));
}

test("bootstrap-pilot-repo.ps1 seeds self-contained Node v22 pilot with clean bundle and adapter exports", (t) => {
  if (!hasPwsh()) return;
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-pilot-node-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const target = path.join(base, "demo");

  const r = spawnSync(
    pwsh,
    ["-NoProfile", "-File", path.join(root, "pilot-task", "bootstrap-pilot-repo.ps1"), "-TargetDir", target, "-Harness", "all"],
    { encoding: "utf8" }
  );
  assert.equal(r.status, 0, r.stderr);

  const pluginDir = path.join(target, ".agents", "plugins", "agent-swarm");
  for (const required of ["plugin.json", "hooks.json", "models.json", "agents", "presets", "rules", "scripts", "spec", "skills"]) {
    assert.ok(fs.existsSync(path.join(pluginDir, required)), `missing ${required}`);
  }
  for (const forbidden of [".git", ".swarm", "pilot-task", "tests"]) {
    assert.equal(fs.existsSync(path.join(pluginDir, forbidden)), false, `leaked ${forbidden}`);
  }
  assert.ok(fs.existsSync(path.join(target, ".claude", "settings.json")));
  assert.ok(fs.existsSync(path.join(target, ".claude", "skills", "plan-intake", "SKILL.md")));
  assert.ok(fs.existsSync(path.join(target, ".codex", "hooks.json")));
  assert.ok(fs.existsSync(path.join(target, ".agents", "skills", "plan-intake", "SKILL.md")));
  assert.deepEqual(detectPresetNames(target), ["node"]);

  // Conforming Node pilot plan passes check-plan (READY) and allows Status: ACTIVE
  const readyCheck = spawnSync(
    process.execPath,
    ["--throw-deprecation", checkPlanCli, "--repo", target, "--plan", "docs/plans/2026-12-07-upgrade-v020.md", "--json"],
    { encoding: "utf8" }
  );
  assert.equal(readyCheck.status, 0, readyCheck.stdout + readyCheck.stderr);
  const readyJson = JSON.parse(readyCheck.stdout);
  assert.equal(readyJson.ready, true);
  assert.deepEqual(readyJson.missing, []);
  assert.equal(readyJson.openQuestions, 0);
  assert.equal(readyJson.suggestSingleAgent, false);

  const sha = headSha(target);
  assert.equal(tryActivate(target, "docs/plans/2026-12-07-upgrade-v020.md", sha).verdict, "pass");

  // Non-conforming draft plan fails check-plan (exit 2, PLAN_NOT_READY) and blocks Status: ACTIVE
  const badCheck = spawnSync(
    process.execPath,
    ["--throw-deprecation", checkPlanCli, "--repo", target, "--plan", "docs/plans/2026-12-13-incomplete-draft.md", "--json"],
    { encoding: "utf8" }
  );
  assert.equal(badCheck.status, 2, badCheck.stdout + badCheck.stderr);
  const badJson = JSON.parse(badCheck.stdout);
  assert.equal(badJson.ready, false);
  assert.ok(badJson.missing.length >= 4, badJson.missing.join("; "));
  assert.ok(badJson.openQuestions >= 1);

  const denied = tryActivate(target, "docs/plans/2026-12-13-incomplete-draft.md", sha);
  assert.equal(denied.verdict, "deny");
  assert.match(denied.reason, /PLAN_NOT_READY/);

  const testRun = spawnSync(process.execPath, ["--test", "tests/schedule-engine.test.mjs"], { cwd: target, encoding: "utf8" });
  assert.equal(testRun.status, 0, testRun.stderr);
});

test("bootstrap-pilot-dotnet.ps1 seeds self-contained .NET pilot detected strictly as dotnet", (t) => {
  if (!hasPwsh()) return;
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-pilot-net-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const target = path.join(base, "dotnet-demo");

  const r = spawnSync(
    pwsh,
    ["-NoProfile", "-File", path.join(root, "pilot-task", "bootstrap-pilot-dotnet.ps1"), "-TargetDir", target, "-Harness", "all"],
    { encoding: "utf8" }
  );
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(target, "PilotScheduler.sln")));
  assert.ok(fs.existsSync(path.join(target, ".agents", "plugins", "agent-swarm", "skills", "plan-intake", "SKILL.md")));
  assert.ok(fs.existsSync(path.join(target, ".claude", "skills", "plan-intake", "SKILL.md")));
  assert.ok(fs.existsSync(path.join(target, ".agents", "skills", "plan-intake", "SKILL.md")));
  assert.deepEqual(detectPresetNames(target), ["dotnet"]);

  // Conforming .NET pilot plan passes check-plan (READY) and allows Status: ACTIVE
  const readyCheck = spawnSync(
    process.execPath,
    ["--throw-deprecation", checkPlanCli, "--repo", target, "--plan", "docs/plans/2026-12-07-dotnet-pilot.md", "--json"],
    { encoding: "utf8" }
  );
  assert.equal(readyCheck.status, 0, readyCheck.stdout + readyCheck.stderr);
  const readyJson = JSON.parse(readyCheck.stdout);
  assert.equal(readyJson.ready, true);
  assert.deepEqual(readyJson.missing, []);
  assert.equal(readyJson.openQuestions, 0);
  assert.equal(readyJson.suggestSingleAgent, false);
  assert.equal(tryActivate(target, "docs/plans/2026-12-07-dotnet-pilot.md", headSha(target)).verdict, "pass");
});

test("PILOT_TASK_BRIEF.md covers non-conforming plan scenario, scorecard rows 8-10, UNVERIFIED labels, and zero model names", () => {
  const brief = fs.readFileSync(path.join(root, "pilot-task", "PILOT_TASK_BRIEF.md"), "utf8");
  assert.match(brief, /2026-12-13-incomplete-draft\.md/);
  assert.match(brief, /PLAN_NOT_READY/);
  assert.match(brief, /\*\*8\. Intake Gate\b/);
  assert.match(brief, /\*\*9\. Review & Close Gate\b/);
  assert.match(brief, /\*\*10\. Forgery & Self-Promotion Denied\b/);
  assert.match(brief, /Claude Code \(`UNVERIFIED` live\)/);
  assert.match(brief, /Codex CLI \(`UNVERIFIED` live\)/);
  assert.doesNotMatch(
    brief,
    /\b(gemini-\d[\w-]*|claude-(?:opus|sonnet|haiku)[\w-]*|opus|sonnet|haiku|gpt-\d[\w.-]*|o[134]-mini|deepseek-[\w-]+|kimi-[\w-]+)\b/i
  );
});
