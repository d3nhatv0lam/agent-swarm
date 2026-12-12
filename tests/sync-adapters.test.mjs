import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { exportAdapters, formatTomlMultiline, hookCommandFor } from "../scripts/sync-adapters.mjs";

const cli = fileURLToPath(new URL("../scripts/sync-adapters.mjs", import.meta.url));
const bundleRoot = fileURLToPath(new URL("..", import.meta.url));

function tempOut(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-sync-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("claude: exports all 9 agents from models.json and maps invoke_subagent -> Task", (t) => {
  const outDir = tempOut(t);
  const res = exportAdapters({ target: "claude", outDir });
  const files = fs.readdirSync(res.agentsDir).sort();
  assert.deepEqual(files, [
    "code-agent.md",
    "docs-agent.md",
    "fast-executor.md",
    "orchestrator.md",
    "quality-reviewer.md",
    "security-agent.md",
    "spec-reviewer.md",
    "test-agent.md",
    "ui-agent.md"
  ]);

  const orch = fs.readFileSync(path.join(res.agentsDir, "orchestrator.md"), "utf8");
  const ui = fs.readFileSync(path.join(res.agentsDir, "ui-agent.md"), "utf8");
  const sec = fs.readFileSync(path.join(res.agentsDir, "security-agent.md"), "utf8");
  const exec = fs.readFileSync(path.join(res.agentsDir, "fast-executor.md"), "utf8");

  assert.match(orch, /^name: orchestrator\n^description: .+\n^model: opus\n^tools: Read, Glob, Grep, Edit, Write, Bash, Task$/m);
  assert.doesNotMatch(orch, /\binvoke_subagent\b/);
  assert.match(ui, /^tools: Read, Glob, Grep, Bash, Task$/m);
  assert.doesNotMatch(sec, /\bEdit\b|\bWrite\b/);
  assert.match(exec, /^model: haiku$/m);
});

test("claude: merges PreToolUse hook into existing .claude/settings.json without overwriting and stays idempotent", (t) => {
  const outDir = tempOut(t);
  const claudeDir = path.join(outDir, ".claude");
  fs.mkdirSync(claudeDir, { recursive: true });
  fs.writeFileSync(
    path.join(claudeDir, "settings.json"),
    JSON.stringify(
      {
        permissions: { allow: ["Read"] },
        env: { FOO: "1" },
        hooks: {
          Stop: [{ type: "command", command: "echo done" }],
          PreToolUse: [
            { matcher: "Bash", hooks: [{ type: "command", command: "node ./custom-user-guard.mjs" }] },
            { matcher: "Old", hooks: [{ type: "command", command: "node /stale/path/hook-claude.mjs" }] }
          ]
        }
      },
      null,
      2
    )
  );

  exportAdapters({ target: "claude", outDir });
  const firstRaw = fs.readFileSync(path.join(claudeDir, "settings.json"), "utf8");
  exportAdapters({ target: "claude", outDir });
  const secondRaw = fs.readFileSync(path.join(claudeDir, "settings.json"), "utf8");
  assert.equal(secondRaw, firstRaw, "re-running export must be byte-identical");

  const parsed = JSON.parse(secondRaw);
  assert.deepEqual(parsed.permissions, { allow: ["Read"] });
  assert.deepEqual(parsed.env, { FOO: "1" });
  assert.equal(parsed.hooks.Stop.length, 1);
  assert.equal(parsed.hooks.PreToolUse.length, 2);
  assert.equal(parsed.hooks.PreToolUse[0].hooks[0].command, "node ./custom-user-guard.mjs");
  assert.equal(parsed.hooks.PreToolUse[1].matcher, "Bash|Edit|Write|MultiEdit|NotebookEdit");
  assert.equal(parsed.hooks.PreToolUse[1].hooks[0].command, hookCommandFor(outDir, "hook-claude.mjs"));
});

test("claude: respects swarm.config.json model overrides and uses repo-relative hook path when nested", (t) => {
  const outDir = path.dirname(path.dirname(bundleRoot));
  const localOut = tempOut(t);
  fs.mkdirSync(path.join(localOut, ".swarm"), { recursive: true });
  fs.writeFileSync(
    path.join(localOut, ".swarm", "swarm.config.json"),
    JSON.stringify({ models: { tiers: { TIER_3_FAST_CHEAP: { claude: "sonnet" } } } })
  );
  const r = spawnSync(process.execPath, ["--throw-deprecation", cli, "--target", "claude", "--out", localOut], { encoding: "utf8" });
  assert.equal(r.status, 0);
  const execMd = fs.readFileSync(path.join(localOut, ".claude", "agents", "fast-executor.md"), "utf8");
  assert.match(execMd, /^model: sonnet$/m);
  assert.match(hookCommandFor(bundleRoot, "hook-claude.mjs"), /^node scripts\/hook-claude\.mjs$/);
  assert.ok(outDir);
});

test("claude: refuses to clobber malformed .claude/settings.json", (t) => {
  const outDir = tempOut(t);
  fs.mkdirSync(path.join(outDir, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(outDir, ".claude", "settings.json"), "{broken");
  assert.throws(() => exportAdapters({ target: "claude", outDir }), /Invalid JSON/);
});

test("codex: exports TOML agents with sandbox_mode, role overrides, idempotent .codex/hooks.json, and trust note", (t) => {
  const outDir = tempOut(t);
  const first = spawnSync(process.execPath, ["--throw-deprecation", cli, "--target", "codex", "--out", outDir], { encoding: "utf8" });
  assert.equal(first.status, 0);
  assert.match(first.stdout, /\/hooks/);

  const hooksPath = path.join(outDir, ".codex", "hooks.json");
  const hooksSnap1 = fs.readFileSync(hooksPath, "utf8");
  exportAdapters({ target: "codex", outDir });
  assert.equal(fs.readFileSync(hooksPath, "utf8"), hooksSnap1);

  const hooksObj = JSON.parse(hooksSnap1);
  assert.equal(hooksObj.hooks.PreToolUse.length, 1);
  assert.equal(hooksObj.hooks.PreToolUse[0].hooks[0].command, hookCommandFor(outDir, "hook-codex.mjs"));

  const sec = fs.readFileSync(path.join(outDir, ".codex", "agents", "security_agent.toml"), "utf8");
  const ui = fs.readFileSync(path.join(outDir, ".codex", "agents", "ui_agent.toml"), "utf8");
  const exec = fs.readFileSync(path.join(outDir, ".codex", "agents", "fast_executor.toml"), "utf8");
  const code = fs.readFileSync(path.join(outDir, ".codex", "agents", "code_agent.toml"), "utf8");

  assert.match(sec, /^model_reasoning_effort = "high"$/m);
  assert.match(sec, /^sandbox_mode = "read-only"$/m);
  assert.match(ui, /^sandbox_mode = "read-only"$/m);
  assert.match(exec, /^model_reasoning_effort = "low"\n^sandbox_mode = "read-only"$/m);
  assert.doesNotMatch(code, /sandbox_mode/);
});

test("codex: safely escapes triple single quotes in TOML multiline strings and supports model override", (t) => {
  assert.equal(formatTomlMultiline("plain body"), "'''\nplain body\n'''");
  const escaped = formatTomlMultiline("has ''' triple quotes\nand \"double\"");
  assert.equal(JSON.parse(escaped), "has ''' triple quotes\nand \"double\"");

  const outDir = tempOut(t);
  fs.mkdirSync(path.join(outDir, ".swarm"), { recursive: true });
  fs.writeFileSync(
    path.join(outDir, ".swarm", "swarm.config.json"),
    JSON.stringify({ models: { tiers: { TIER_1_FRONTIER: { codex: { model: "custom-codex-flagship", effort: "high" } } } } })
  );
  exportAdapters({ target: "codex", outDir });
  const orch = fs.readFileSync(path.join(outDir, ".codex", "agents", "orchestrator.toml"), "utf8");
  assert.match(orch, /^model = "custom-codex-flagship"$/m);
});

test("byok: gated behind --experimental and rejects slow reasoning models", (t) => {
  const outDir = tempOut(t);
  assert.throws(() => exportAdapters({ target: "byok", outDir }), /--experimental/);
  assert.throws(
    () => exportAdapters({ target: "byok", outDir, experimental: true, cheapModel: "deepseek/deepseek-reasoner" }),
    /slow reasoning model/
  );
  const ok = exportAdapters({ target: "byok", outDir, experimental: true, cheapModel: "moonshotai/kimi-k2-turbo" });
  const data = JSON.parse(fs.readFileSync(ok.routingFile, "utf8"));
  assert.equal(data.roles["fast-executor"].model, "moonshotai/kimi-k2-turbo");
  assert.equal(data.dataPolicy.requireZeroDataRetention, true);
});

test("reviewer/specialist override collision warns on stderr without blocking export", (t) => {
  for (const [target, override, extraArgs] of [
    ["claude", { TIER_2_REVIEWER: { claude: "sonnet" } }, []],
    ["codex", { TIER_2_REVIEWER: { codex: { effort: "medium" } } }, []],
    ["byok", { TIER_2_REVIEWER: { byok: "google/gemini-4-neon" } }, ["--experimental"]]
  ]) {
    const outDir = tempOut(t);
    fs.mkdirSync(path.join(outDir, ".swarm"), { recursive: true });
    fs.writeFileSync(path.join(outDir, ".swarm", "swarm.config.json"), JSON.stringify({ models: { tiers: override } }));

    const res = exportAdapters({ target, outDir, experimental: extraArgs.includes("--experimental") });
    assert.ok(res.warnings.length >= 1, `${target} should emit collision warning`);
    assert.ok(
      res.warnings.some((w) => /Warning.*TIER_2_REVIEWER.*TIER_2_SPECIALIST/.test(w)),
      `${target} warning should cite reviewer/specialist collision`
    );

    const r = spawnSync(process.execPath, ["--throw-deprecation", cli, "--target", target, "--out", outDir, ...extraArgs], {
      encoding: "utf8"
    });
    assert.equal(r.status, 0, `${target} collision must warn, not block: ${r.stderr}`);
    assert.match(r.stderr, /Warning.*TIER_2_REVIEWER.*TIER_2_SPECIALIST/);
  }
});
