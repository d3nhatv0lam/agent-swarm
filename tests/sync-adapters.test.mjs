import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  bundlePathFor,
  EXPORTED_SKILLS,
  exportAdapters,
  formatTomlMultiline,
  GENERIC_MARKER_END,
  GENERIC_MARKER_START,
  hookCommandFor,
  mergeMarkedBlock,
  renderGenericAgentsBlock,
  renderPlanIntakeSkill,
  renderSkill
} from "../scripts/sync-adapters.mjs";
import { toPosix } from "../scripts/lib/glob.mjs";

const cli = fileURLToPath(new URL("../scripts/sync-adapters.mjs", import.meta.url));
const bundleRoot = fileURLToPath(new URL("..", import.meta.url));

function tempOut(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-sync-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("claude: exports all 9 agents from models.json and maps invoke_subagent -> Agent", (t) => {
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

  assert.match(orch, /^name: orchestrator\n^description: .+\n^model: opus\n^tools: Read, Glob, Grep, Edit, Write, Bash, Agent$/m);
  assert.doesNotMatch(orch, /\binvoke_subagent\b/);
  assert.match(ui, /^tools: Read, Glob, Grep, Write, Bash, Agent$/m);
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

test("claude: snapshot of exported spec-reviewer, quality-reviewer, and plan-intake skill with nested bundle paths", (t) => {
  const outDir = tempOut(t);
  const nestedBundle = path.join(outDir, ".agents", "plugins", "agent-swarm");
  for (const rel of [
    "models.json",
    "agents",
    path.join("skills", "plan-intake", "SKILL.md"),
    path.join("spec", "PLAN.template.md"),
    path.join("scripts", "swarm.mjs")
  ]) {
    const src = path.join(bundleRoot, rel);
    const dst = path.join(nestedBundle, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.cpSync(src, dst, { recursive: true });
  }

  // Pre-existing sibling user skill must be preserved untouched
  const userSkillPath = path.join(outDir, ".claude", "skills", "custom-team", "SKILL.md");
  fs.mkdirSync(path.dirname(userSkillPath), { recursive: true });
  fs.writeFileSync(userSkillPath, "---\nname: custom-team\n---\nKeep me.\n", "utf8");

  const res = exportAdapters({ target: "claude", outDir, bundleRoot: nestedBundle });
  assert.equal(res.skillFile, path.join(outDir, ".claude", "skills", "plan-intake", "SKILL.md"));
  assert.equal(fs.readFileSync(userSkillPath, "utf8"), "---\nname: custom-team\n---\nKeep me.\n");

  const specMd = fs.readFileSync(path.join(res.agentsDir, "spec-reviewer.md"), "utf8");
  const qualMd = fs.readFileSync(path.join(res.agentsDir, "quality-reviewer.md"), "utf8");
  const codeMd = fs.readFileSync(path.join(res.agentsDir, "code-agent.md"), "utf8");

  const expectedSpecHeader = [
    "---",
    "name: spec-reviewer",
    'description: "Layer-2 Spec Compliance Reviewer (TIER_2_REVIEWER, Read-Only on repo). Independently audits diffs and [done] claims against plan acceptance criteria and writes .swarm/reviews/spec.md."',
    "model: opus",
    "tools: Read, Glob, Grep, Write, Bash",
    "---",
    "",
    "# Layer 2.6 — Spec Compliance Reviewer (`TIER_2_REVIEWER` · Read-Only)"
  ].join("\n");
  assert.ok(specMd.startsWith(expectedSpecHeader), `spec-reviewer.md snapshot mismatch:\n${specMd.slice(0, 400)}`);
  assert.doesNotMatch(specMd, /^tools:.*\b(?:Edit|Agent|Task)\b/m);
  assert.match(specMd, /check-close\.mjs --fingerprint/);

  const expectedQualHeader = [
    "---",
    "name: quality-reviewer",
    'description: "Layer-2 Code Quality Reviewer (TIER_2_REVIEWER, Read-Only on repo). Reviews diff maintainability, edge cases, and clarity after spec PASS and writes .swarm/reviews/quality.md."',
    "model: opus",
    "tools: Read, Glob, Grep, Write, Bash",
    "---",
    "",
    "# Layer 2.7 — Code Quality Reviewer (`TIER_2_REVIEWER` · Read-Only)"
  ].join("\n");
  assert.ok(qualMd.startsWith(expectedQualHeader), `quality-reviewer.md snapshot mismatch:\n${qualMd.slice(0, 400)}`);
  assert.doesNotMatch(qualMd, /^tools:.*\b(?:Edit|Agent|Task)\b/m);
  assert.match(qualMd, /check-close\.mjs --fingerprint/);
  assert.match(codeMd, /^model: sonnet$/m);

  const skillMd = fs.readFileSync(res.skillFile, "utf8");
  const expectedTpl = ".agents/plugins/agent-swarm/spec/PLAN.template.md";
  const expectedSwarm = ".agents/plugins/agent-swarm/scripts/swarm.mjs";

  assert.doesNotMatch(skillMd, /<bundle>/);
  assert.doesNotMatch(skillMd, /(?<![\w/\\.-])spec\/PLAN\.template\.md\b/);
  assert.doesNotMatch(skillMd, /(?<![\w/\\.-])(?:scripts\/)?swarm\.mjs\b/);
  assert.ok(skillMd.includes(`using \`${expectedTpl}\``));
  assert.ok(skillMd.includes(`node ${expectedSwarm} plan check <planDir> --json`));
  assert.ok(fs.existsSync(path.resolve(outDir, expectedTpl)), "rewritten template path must resolve to an existing file");
  assert.ok(fs.existsSync(path.resolve(outDir, expectedSwarm)), "rewritten swarm.mjs path must resolve to an existing file");

  // Full snapshot check against canonical source + exact idempotency on re-run
  const bundlePrefix = ".agents/plugins/agent-swarm";
  const rawSkill = fs.readFileSync(path.join(nestedBundle, "skills", "plan-intake", "SKILL.md"), "utf8").replace(/\r\n?/g, "\n").trimEnd();
  const expectedSkillSnapshot = `${rawSkill
    .replace(/<bundle>\/spec\/([\w.-]+)\b/g, `${bundlePrefix}/spec/$1`)
    .replace(/<bundle>\/skills\/([\w.-]+\/SKILL\.md)\b/g, `${bundlePrefix}/skills/$1`)
    .replaceAll("node <bundle>/scripts/swarm.mjs", `node ${expectedSwarm}`)}\n`;
  assert.equal(skillMd, expectedSkillSnapshot);

  exportAdapters({ target: "claude", outDir, bundleRoot: nestedBundle });
  assert.equal(fs.readFileSync(res.skillFile, "utf8"), skillMd, "re-running export must keep SKILL.md byte-identical");
  assert.equal(fs.readFileSync(path.join(res.agentsDir, "spec-reviewer.md"), "utf8"), specMd);
  assert.equal(fs.readFileSync(path.join(res.agentsDir, "quality-reviewer.md"), "utf8"), qualMd);
});

test("claude: plan-intake rewrites external bundle paths with spaces, in-repo paths, and CLI end-to-end", (t) => {
  const scratch = tempOut(t);
  const spacedBundle = path.join(scratch, "my plugins", "agent-swarm");
  const targetRepo = path.join(scratch, "target-repo");
  fs.mkdirSync(targetRepo, { recursive: true });
  for (const rel of ["models.json", "agents", path.join("skills", "plan-intake", "SKILL.md")]) {
    const src = path.join(bundleRoot, rel);
    const dst = path.join(spacedBundle, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.cpSync(src, dst, { recursive: true });
  }

  const res = exportAdapters({ target: "claude", outDir: targetRepo, bundleRoot: spacedBundle });
  const skillMd = fs.readFileSync(res.skillFile, "utf8");
  const posixBundle = toPosix(spacedBundle);
  assert.doesNotMatch(skillMd, /<bundle>/);
  assert.ok(skillMd.includes(`${posixBundle}/spec/PLAN.template.md`));
  assert.ok(skillMd.includes(`node "${posixBundle}/scripts/swarm.mjs" plan check <planDir> --json`));
  assert.equal(renderPlanIntakeSkill(skillMd, targetRepo, spacedBundle), skillMd, "renderPlanIntakeSkill must be idempotent");

  // In-repo export (outDir === bundleRoot) keeps repo-relative paths
  const rawSkill = fs.readFileSync(path.join(bundleRoot, "skills", "plan-intake", "SKILL.md"), "utf8");
  const inRepoSkill = renderPlanIntakeSkill(rawSkill, bundleRoot, bundleRoot);
  assert.equal(bundlePathFor(bundleRoot, "spec/PLAN.template.md", bundleRoot), "spec/PLAN.template.md");
  assert.ok(inRepoSkill.includes("node scripts/swarm.mjs plan check <planDir> --json"));
  assert.doesNotMatch(inRepoSkill, /<bundle>/);
  assert.equal(renderPlanIntakeSkill(inRepoSkill, bundleRoot, bundleRoot), inRepoSkill);

  // Real CLI invocation writes .claude/skills/plan-intake/SKILL.md pointing to real bundle files
  const cliOut = tempOut(t);
  const r = spawnSync(process.execPath, ["--throw-deprecation", cli, "--target", "claude", "--out", cliOut], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const cliSkill = fs.readFileSync(path.join(cliOut, ".claude", "skills", "plan-intake", "SKILL.md"), "utf8");
  const tplMatch = cliSkill.match(/using `([^`]+)` for `plan\.md`/);
  const chkMatch = cliSkill.match(/node (?:"([^"]+)"|(\S+)) plan check/);
  assert.ok(tplMatch && fs.existsSync(path.resolve(cliOut, tplMatch[1])), "CLI rewritten PLAN.template.md must exist");
  const chkPath = chkMatch?.[1] ?? chkMatch?.[2];
  assert.ok(chkPath && fs.existsSync(path.resolve(cliOut, chkPath)), "CLI rewritten swarm.mjs must exist");

  // Missing skills/plan-intake/SKILL.md in a partial bundle warns instead of aborting hook export
  const partialBundle = path.join(scratch, "partial-bundle");
  const partialOut = tempOut(t);
  for (const rel of ["models.json", "agents"]) {
    fs.cpSync(path.join(bundleRoot, rel), path.join(partialBundle, rel), { recursive: true });
  }
  const partialRes = exportAdapters({ target: "claude", outDir: partialOut, bundleRoot: partialBundle });
  assert.equal(partialRes.skillFile, null);
  assert.ok(fs.existsSync(partialRes.hookConfig));
  assert.ok(partialRes.warnings.some((w) => /plan-intake skill not found/i.test(w)));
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

test("codex: snapshot of exported reviewer TOMLs (read-only sandbox) and .agents/skills/plan-intake/SKILL.md", (t) => {
  const outDir = tempOut(t);
  const nestedBundle = path.join(outDir, ".agents", "plugins", "agent-swarm");
  for (const rel of [
    "models.json",
    "agents",
    path.join("skills", "plan-intake", "SKILL.md"),
    path.join("spec", "PLAN.template.md"),
    path.join("scripts", "swarm.mjs")
  ]) {
    const src = path.join(bundleRoot, rel);
    const dst = path.join(nestedBundle, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.cpSync(src, dst, { recursive: true });
  }

  // Pre-existing sibling skill in .agents/skills must be preserved untouched
  const userSkillPath = path.join(outDir, ".agents", "skills", "custom-codex", "SKILL.md");
  fs.mkdirSync(path.dirname(userSkillPath), { recursive: true });
  fs.writeFileSync(userSkillPath, "---\nname: custom-codex\n---\nKeep me.\n", "utf8");

  const res = exportAdapters({ target: "codex", outDir, bundleRoot: nestedBundle });
  assert.equal(res.skillFile, path.join(outDir, ".agents", "skills", "plan-intake", "SKILL.md"));
  assert.equal(fs.readFileSync(userSkillPath, "utf8"), "---\nname: custom-codex\n---\nKeep me.\n");

  const tomlFiles = fs.readdirSync(res.agentsDir).sort();
  assert.deepEqual(tomlFiles, [
    "code_agent.toml",
    "docs_agent.toml",
    "fast_executor.toml",
    "orchestrator.toml",
    "quality_reviewer.toml",
    "security_agent.toml",
    "spec_reviewer.toml",
    "test_agent.toml",
    "ui_agent.toml"
  ]);

  const specToml = fs.readFileSync(path.join(res.agentsDir, "spec_reviewer.toml"), "utf8");
  const qualToml = fs.readFileSync(path.join(res.agentsDir, "quality_reviewer.toml"), "utf8");
  const codeToml = fs.readFileSync(path.join(res.agentsDir, "code_agent.toml"), "utf8");

  const expectedSpecPrefix = [
    'name = "spec_reviewer"',
    'description = "Layer-2 Spec Compliance Reviewer (TIER_2_REVIEWER, Read-Only on repo). Independently audits diffs and [done] claims against plan acceptance criteria and writes .swarm/reviews/spec.md."',
    'model_reasoning_effort = "high"',
    'sandbox_mode = "read-only"',
    "developer_instructions = '''",
    "# Layer 2.6 — Spec Compliance Reviewer (`TIER_2_REVIEWER` · Read-Only)"
  ].join("\n");
  assert.ok(specToml.startsWith(expectedSpecPrefix), `spec_reviewer.toml snapshot mismatch:\n${specToml.slice(0, 450)}`);
  assert.doesNotMatch(specToml, /^model = /m);
  assert.match(specToml, /check-close\.mjs --fingerprint/);
  assert.ok(specToml.endsWith("'''\n"));

  const expectedQualPrefix = [
    'name = "quality_reviewer"',
    'description = "Layer-2 Code Quality Reviewer (TIER_2_REVIEWER, Read-Only on repo). Reviews diff maintainability, edge cases, and clarity after spec PASS and writes .swarm/reviews/quality.md."',
    'model_reasoning_effort = "high"',
    'sandbox_mode = "read-only"',
    "developer_instructions = '''",
    "# Layer 2.7 — Code Quality Reviewer (`TIER_2_REVIEWER` · Read-Only)"
  ].join("\n");
  assert.ok(qualToml.startsWith(expectedQualPrefix), `quality_reviewer.toml snapshot mismatch:\n${qualToml.slice(0, 450)}`);
  assert.doesNotMatch(qualToml, /^model = /m);
  assert.match(qualToml, /check-close\.mjs --fingerprint/);
  assert.ok(qualToml.endsWith("'''\n"));

  assert.match(codeToml, /^model_reasoning_effort = "medium"$/m);
  assert.doesNotMatch(codeToml, /^sandbox_mode = /m);

  const skillMd = fs.readFileSync(res.skillFile, "utf8");
  const expectedTpl = ".agents/plugins/agent-swarm/spec/PLAN.template.md";
  const expectedSwarm = ".agents/plugins/agent-swarm/scripts/swarm.mjs";

  assert.doesNotMatch(skillMd, /<bundle>/);
  assert.doesNotMatch(skillMd, /(?<![\w/\\.-])spec\/PLAN\.template\.md\b/);
  assert.doesNotMatch(skillMd, /(?<![\w/\\.-])(?:scripts\/)?swarm\.mjs\b/);
  assert.ok(skillMd.includes(`using \`${expectedTpl}\``));
  assert.ok(skillMd.includes(`node ${expectedSwarm} plan check <planDir> --json`));
  assert.ok(fs.existsSync(path.resolve(outDir, expectedTpl)), "rewritten template path must exist");
  assert.ok(fs.existsSync(path.resolve(outDir, expectedSwarm)), "rewritten swarm.mjs path must exist");

  const bundlePrefix = ".agents/plugins/agent-swarm";
  const rawSkill = fs.readFileSync(path.join(nestedBundle, "skills", "plan-intake", "SKILL.md"), "utf8").replace(/\r\n?/g, "\n").trimEnd();
  const expectedSkillSnapshot = `${rawSkill
    .replace(/<bundle>\/spec\/([\w.-]+)\b/g, `${bundlePrefix}/spec/$1`)
    .replace(/<bundle>\/skills\/([\w.-]+\/SKILL\.md)\b/g, `${bundlePrefix}/skills/$1`)
    .replaceAll("node <bundle>/scripts/swarm.mjs", `node ${expectedSwarm}`)}\n`;
  assert.equal(skillMd, expectedSkillSnapshot);

  // Re-run must be byte-identical across TOMLs, skill, and hooks.json
  const hooksBefore = fs.readFileSync(res.hookConfig, "utf8");
  exportAdapters({ target: "codex", outDir, bundleRoot: nestedBundle });
  assert.equal(fs.readFileSync(res.skillFile, "utf8"), skillMd);
  assert.equal(fs.readFileSync(path.join(res.agentsDir, "spec_reviewer.toml"), "utf8"), specToml);
  assert.equal(fs.readFileSync(path.join(res.agentsDir, "quality_reviewer.toml"), "utf8"), qualToml);
  assert.equal(fs.readFileSync(res.hookConfig, "utf8"), hooksBefore);
});

test("codex: plan-intake rewrites external bundle paths with spaces, CLI end-to-end, and warns on missing skill", (t) => {
  const scratch = tempOut(t);
  const spacedBundle = path.join(scratch, "my plugins", "agent-swarm");
  const targetRepo = path.join(scratch, "target-repo");
  fs.mkdirSync(targetRepo, { recursive: true });
  for (const rel of ["models.json", "agents", path.join("skills", "plan-intake", "SKILL.md")]) {
    const src = path.join(bundleRoot, rel);
    const dst = path.join(spacedBundle, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.cpSync(src, dst, { recursive: true });
  }

  const res = exportAdapters({ target: "codex", outDir: targetRepo, bundleRoot: spacedBundle });
  const skillMd = fs.readFileSync(res.skillFile, "utf8");
  const posixBundle = toPosix(spacedBundle);
  assert.doesNotMatch(skillMd, /<bundle>/);
  assert.ok(skillMd.includes(`${posixBundle}/spec/PLAN.template.md`));
  assert.ok(skillMd.includes(`node "${posixBundle}/scripts/swarm.mjs" plan check <planDir> --json`));
  assert.equal(renderPlanIntakeSkill(skillMd, targetRepo, spacedBundle), skillMd);

  const cliOut = tempOut(t);
  const r = spawnSync(process.execPath, ["--throw-deprecation", cli, "--target", "codex", "--out", cliOut], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const cliSkill = fs.readFileSync(path.join(cliOut, ".agents", "skills", "plan-intake", "SKILL.md"), "utf8");
  const tplMatch = cliSkill.match(/using `([^`]+)` for `plan\.md`/);
  const chkMatch = cliSkill.match(/node (?:"([^"]+)"|(\S+)) plan check/);
  assert.ok(tplMatch && fs.existsSync(path.resolve(cliOut, tplMatch[1])), "CLI rewritten PLAN.template.md must exist");
  const chkPath = chkMatch?.[1] ?? chkMatch?.[2];
  assert.ok(chkPath && fs.existsSync(path.resolve(cliOut, chkPath)), "CLI rewritten swarm.mjs must exist");

  const partialBundle = path.join(scratch, "partial-bundle");
  const partialOut = tempOut(t);
  for (const rel of ["models.json", "agents"]) {
    fs.cpSync(path.join(bundleRoot, rel), path.join(partialBundle, rel), { recursive: true });
  }
  const partialRes = exportAdapters({ target: "codex", outDir: partialOut, bundleRoot: partialBundle });
  assert.equal(partialRes.skillFile, null);
  assert.ok(fs.existsSync(partialRes.hookConfig));
  assert.ok(partialRes.warnings.some((w) => /plan-intake skill not found/i.test(w)));
});

test("generic: creates fresh AGENTS.md marker block, exports 9 roles + plan-intake.md with bundle paths, and stays idempotent", (t) => {
  const outDir = tempOut(t);
  const nestedBundle = path.join(outDir, ".agents", "plugins", "agent-swarm");
  for (const rel of [
    "models.json",
    "agents",
    path.join("skills", "plan-intake", "SKILL.md"),
    path.join("spec", "PLAN.template.md"),
    path.join("scripts", "swarm.mjs"),
    path.join("scripts", "detect-presets.mjs"),
    path.join("scripts", "run-locked.mjs")
  ]) {
    const src = path.join(bundleRoot, rel);
    const dst = path.join(nestedBundle, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.cpSync(src, dst, { recursive: true });
  }

  const res = exportAdapters({ target: "generic", outDir, bundleRoot: nestedBundle });
  assert.equal(res.agentsMd, path.join(outDir, "AGENTS.md"));
  assert.equal(res.rolesDir, path.join(outDir, ".agent-swarm", "roles"));
  assert.equal(res.planIntakeFile, path.join(outDir, ".agent-swarm", "plan-intake.md"));
  assert.equal(fs.existsSync(path.join(outDir, ".claude")), false, "generic target must not create .claude hooks");
  assert.equal(fs.existsSync(path.join(outDir, ".codex")), false, "generic target must not create .codex hooks");

  const agentsMd = fs.readFileSync(res.agentsMd, "utf8");
  assert.ok(agentsMd.startsWith(`${GENERIC_MARKER_START}\n`));
  assert.ok(agentsMd.endsWith(`\n${GENERIC_MARKER_END}\n`));
  assert.doesNotMatch(agentsMd, /<bundle>/);
  assert.ok(agentsMd.includes(".agent-swarm/plan-intake.md"));
  assert.ok(agentsMd.includes(".agent-swarm/roles/*.md"));
  assert.ok(agentsMd.includes(".agents/plugins/agent-swarm/spec/PLAN.template.md"));
  assert.ok(agentsMd.includes("node .agents/plugins/agent-swarm/scripts/detect-presets.mjs --repo . --write"));
  assert.ok(agentsMd.includes("node .agents/plugins/agent-swarm/scripts/swarm.mjs plan check <planDir> --json"));
  assert.ok(agentsMd.includes("node .agents/plugins/agent-swarm/scripts/swarm.mjs start <planDir> --as <harness>"));
  assert.ok(agentsMd.includes("node .agents/plugins/agent-swarm/scripts/run-locked.mjs --wait 120 -- <cmd>"));
  assert.ok(agentsMd.includes("node .agents/plugins/agent-swarm/scripts/swarm.mjs review start <kind> --model <m> --token <t>"));
  assert.ok(agentsMd.includes("node .agents/plugins/agent-swarm/scripts/swarm.mjs close --token <t>"));
  assert.doesNotMatch(
    agentsMd,
    /\b(gemini-\d[\w-]*|claude-(?:opus|sonnet|haiku)[\w-]*|opus|sonnet|haiku|gpt-\d[\w.-]*|o[134]-mini|deepseek-[\w-]+|kimi-[\w-]+)\b/i
  );

  const roleFiles = fs.readdirSync(res.rolesDir).sort();
  assert.deepEqual(roleFiles, [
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
  const specRole = fs.readFileSync(path.join(res.rolesDir, "spec-reviewer.md"), "utf8");
  const qualRole = fs.readFileSync(path.join(res.rolesDir, "quality-reviewer.md"), "utf8");
  assert.doesNotMatch(specRole, /<bundle>/);
  assert.doesNotMatch(qualRole, /<bundle>/);
  assert.ok(specRole.includes("node .agents/plugins/agent-swarm/scripts/check-close.mjs --fingerprint"));
  assert.ok(qualRole.includes("node .agents/plugins/agent-swarm/scripts/check-close.mjs --fingerprint"));

  const planIntake = fs.readFileSync(res.planIntakeFile, "utf8");
  assert.doesNotMatch(planIntake, /<bundle>/);
  assert.ok(planIntake.includes("node .agents/plugins/agent-swarm/scripts/swarm.mjs plan check <planDir> --json"));
  assert.ok(planIntake.includes("using `.agents/plugins/agent-swarm/spec/PLAN.template.md`"));

  // Re-run must produce zero diff across AGENTS.md, roles, and plan-intake.md
  exportAdapters({ target: "generic", outDir, bundleRoot: nestedBundle });
  assert.equal(fs.readFileSync(res.agentsMd, "utf8"), agentsMd, "fresh AGENTS.md re-run must be byte-identical");
  assert.equal(fs.readFileSync(path.join(res.rolesDir, "spec-reviewer.md"), "utf8"), specRole);
  assert.equal(fs.readFileSync(res.planIntakeFile, "utf8"), planIntake);
});

test("generic: merges into existing AGENTS.md preserving user text before/after markers and re-runs idempotently", (t) => {
  // 1. Existing AGENTS.md without markers -> appends marker block and preserves original user text
  const outNoMarkers = tempOut(t);
  const agentsNoMarkers = path.join(outNoMarkers, "AGENTS.md");
  const userHeader = "# My Team Guidelines\n\nAlways run `npm run lint` before PRs.\n";
  fs.writeFileSync(agentsNoMarkers, userHeader, "utf8");

  exportAdapters({ target: "generic", outDir: outNoMarkers });
  const firstAppend = fs.readFileSync(agentsNoMarkers, "utf8");
  assert.ok(firstAppend.startsWith("# My Team Guidelines\n\nAlways run `npm run lint` before PRs.\n\n<!-- agent-swarm:start -->\n"));
  assert.ok(firstAppend.endsWith(`\n${GENERIC_MARKER_END}\n`));

  exportAdapters({ target: "generic", outDir: outNoMarkers });
  assert.equal(fs.readFileSync(agentsNoMarkers, "utf8"), firstAppend, "re-run after append must have zero diff");

  // 2. Existing AGENTS.md with markers and user content both before AND after markers
  const outWrapped = tempOut(t);
  const agentsWrapped = path.join(outWrapped, "AGENTS.md");
  const beforeText = "# Project Rules\n\nKeep modules small.\n\n";
  const afterText = "\n\n## Local Notes\n\nNever commit `.env`.\n";
  fs.writeFileSync(
    agentsWrapped,
    `${beforeText}${GENERIC_MARKER_START}\nstale generated content from v2.0\n${GENERIC_MARKER_END}${afterText}`,
    "utf8"
  );

  exportAdapters({ target: "generic", outDir: outWrapped });
  const merged1 = fs.readFileSync(agentsWrapped, "utf8");
  assert.ok(merged1.startsWith(`${beforeText}${GENERIC_MARKER_START}\n`), "user text before markers must be preserved verbatim");
  assert.ok(merged1.endsWith(`${GENERIC_MARKER_END}${afterText}`), "user text after markers must be preserved verbatim");
  assert.doesNotMatch(merged1, /stale generated content from v2\.0/);
  assert.match(merged1, /Agent Swarm \(Generic \/ Tier-2 Best-Effort\)/);

  exportAdapters({ target: "generic", outDir: outWrapped });
  assert.equal(fs.readFileSync(agentsWrapped, "utf8"), merged1, "re-run with surrounding text must have zero diff");
});

test("generic: refuses to clobber AGENTS.md with malformed, unmatched, reversed, or duplicate markers", (t) => {
  const malformedCases = [
    ["unmatched start", `# Rules\n${GENERIC_MARKER_START}\ncontent without end\n`],
    ["unmatched end", `# Rules\ncontent without start\n${GENERIC_MARKER_END}\n`],
    ["reversed markers", `# Rules\n${GENERIC_MARKER_END}\nmiddle\n${GENERIC_MARKER_START}\n`],
    [
      "duplicate start",
      `${GENERIC_MARKER_START}\na\n${GENERIC_MARKER_START}\nb\n${GENERIC_MARKER_END}\n`
    ],
    [
      "duplicate end",
      `${GENERIC_MARKER_START}\na\n${GENERIC_MARKER_END}\nb\n${GENERIC_MARKER_END}\n`
    ]
  ];

  for (const [label, broken] of malformedCases) {
    assert.throws(() => mergeMarkedBlock(broken, "new"), /Malformed agent-swarm markers/, label);
    const outDir = tempOut(t);
    const agentsPath = path.join(outDir, "AGENTS.md");
    fs.writeFileSync(agentsPath, broken, "utf8");
    assert.throws(() => exportAdapters({ target: "generic", outDir }), /Malformed agent-swarm markers/, label);
    assert.equal(fs.readFileSync(agentsPath, "utf8"), broken, `${label}: AGENTS.md must remain untouched`);
    assert.equal(fs.existsSync(path.join(outDir, ".agent-swarm")), false, `${label}: must not partially write .agent-swarm`);
  }
});

test("generic: CLI --target generic end-to-end, external paths with spaces, and partial bundle warning", (t) => {
  const scratch = tempOut(t);
  const spacedBundle = path.join(scratch, "my plugins", "agent-swarm");
  const targetRepo = path.join(scratch, "target-repo");
  fs.mkdirSync(targetRepo, { recursive: true });
  for (const rel of ["models.json", "agents", path.join("skills", "plan-intake", "SKILL.md")]) {
    const src = path.join(bundleRoot, rel);
    const dst = path.join(spacedBundle, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.cpSync(src, dst, { recursive: true });
  }

  const res = exportAdapters({ target: "generic", outDir: targetRepo, bundleRoot: spacedBundle });
  const posixBundle = toPosix(spacedBundle);
  const agentsMd = fs.readFileSync(res.agentsMd, "utf8");
  assert.ok(agentsMd.includes(`node "${posixBundle}/scripts/swarm.mjs" plan check`));
  assert.ok(agentsMd.includes(`node "${posixBundle}/scripts/swarm.mjs" close --token <t>`));
  const specRole = fs.readFileSync(path.join(res.rolesDir, "spec-reviewer.md"), "utf8");
  assert.ok(specRole.includes(`node "${posixBundle}/scripts/check-close.mjs" --fingerprint`));

  const cliOut = tempOut(t);
  const r = spawnSync(process.execPath, ["--throw-deprecation", cli, "--target", "generic", "--out", cliOut], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /AGENTS\.md/);
  assert.match(r.stdout, /no hooks/i);
  const cliIntake = fs.readFileSync(path.join(cliOut, ".agent-swarm", "plan-intake.md"), "utf8");
  const tplMatch = cliIntake.match(/using `([^`]+)` for `plan\.md`/);
  const chkMatch = cliIntake.match(/node (?:"([^"]+)"|(\S+)) plan check/);
  assert.ok(tplMatch && fs.existsSync(path.resolve(cliOut, tplMatch[1])), "CLI rewritten PLAN.template.md must exist");
  const chkPath = chkMatch?.[1] ?? chkMatch?.[2];
  assert.ok(chkPath && fs.existsSync(path.resolve(cliOut, chkPath)), "CLI rewritten swarm.mjs must exist");

  const partialBundle = path.join(scratch, "partial-bundle");
  const partialOut = tempOut(t);
  for (const rel of ["models.json", "agents"]) {
    fs.cpSync(path.join(bundleRoot, rel), path.join(partialBundle, rel), { recursive: true });
  }
  const partialRes = exportAdapters({ target: "generic", outDir: partialOut, bundleRoot: partialBundle });
  assert.equal(partialRes.planIntakeFile, null);
  assert.ok(fs.existsSync(partialRes.agentsMd));
  assert.equal(fs.readdirSync(partialRes.rolesDir).length, 9);
  assert.ok(partialRes.warnings.some((w) => /plan-intake skill not found/i.test(w)));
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

test("TC-03: preferAbsolute emits absolute POSIX bundle paths for global exports while preserving byte-identical relative defaults", (t) => {
  const scratch = tempOut(t);
  const outDir = path.join(scratch, "home-root");
  const nestedBundle = path.join(outDir, ".agents", "plugins", "agent-swarm");
  for (const rel of [
    "models.json",
    "agents",
    path.join("skills", "plan-intake", "SKILL.md"),
    path.join("spec", "PLAN.template.md"),
    path.join("scripts", "swarm.mjs"),
    path.join("scripts", "detect-presets.mjs"),
    path.join("scripts", "run-locked.mjs")
  ]) {
    const src = path.join(bundleRoot, rel);
    const dst = path.join(nestedBundle, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.cpSync(src, dst, { recursive: true });
  }

  const nestedPosix = toPosix(nestedBundle);
  const relPath = bundlePathFor(outDir, "scripts/hook-claude.mjs", nestedBundle);
  assert.equal(relPath, ".agents/plugins/agent-swarm/scripts/hook-claude.mjs");
  assert.equal(bundlePathFor(outDir, "scripts/hook-claude.mjs", nestedBundle, { preferAbsolute: false }), relPath);
  assert.equal(
    bundlePathFor(outDir, "scripts/hook-claude.mjs", nestedBundle, { preferAbsolute: true }),
    `${nestedPosix}/scripts/hook-claude.mjs`
  );

  assert.equal(hookCommandFor(outDir, "hook-claude.mjs", nestedBundle), "node .agents/plugins/agent-swarm/scripts/hook-claude.mjs");
  assert.equal(
    hookCommandFor(outDir, "hook-claude.mjs", nestedBundle, { preferAbsolute: false }),
    "node .agents/plugins/agent-swarm/scripts/hook-claude.mjs"
  );
  assert.equal(
    hookCommandFor(outDir, "hook-claude.mjs", nestedBundle, { preferAbsolute: true }),
    `node ${nestedPosix}/scripts/hook-claude.mjs`
  );

  const rawSkill = fs.readFileSync(path.join(nestedBundle, "skills", "plan-intake", "SKILL.md"), "utf8");
  const defaultSkill = renderPlanIntakeSkill(rawSkill, outDir, nestedBundle);
  assert.equal(renderPlanIntakeSkill(rawSkill, outDir, nestedBundle, { preferAbsolute: false }), defaultSkill);
  const absSkill = renderPlanIntakeSkill(rawSkill, outDir, nestedBundle, { preferAbsolute: true });
  assert.ok(absSkill.includes(`${nestedPosix}/spec/PLAN.template.md`));
  assert.ok(absSkill.includes(`node ${nestedPosix}/scripts/swarm.mjs`));
  assert.doesNotMatch(absSkill, /(?<![/\w.-])\.agents\/plugins\/agent-swarm\//);

  const defaultGenericBlock = renderGenericAgentsBlock(outDir, nestedBundle);
  assert.equal(renderGenericAgentsBlock(outDir, nestedBundle, [], { preferAbsolute: false }), defaultGenericBlock);
  const absGenericBlock = renderGenericAgentsBlock(outDir, nestedBundle, [], { preferAbsolute: true });
  assert.ok(absGenericBlock.includes(`${nestedPosix}/spec/PLAN.template.md`));
  assert.ok(absGenericBlock.includes(`node ${nestedPosix}/scripts/swarm.mjs`));

  // exportAdapters with preferAbsolute: true vs default { preferAbsolute: false }
  const claudeRelOut = tempOut(t);
  const claudeAbsOut = tempOut(t);
  const claudeDefault = exportAdapters({ target: "claude", outDir: claudeRelOut, bundleRoot: nestedBundle });
  const claudeExplicitFalse = exportAdapters({ target: "claude", outDir: claudeRelOut, bundleRoot: nestedBundle, preferAbsolute: false });
  assert.equal(
    fs.readFileSync(claudeExplicitFalse.hookConfig, "utf8"),
    fs.readFileSync(claudeDefault.hookConfig, "utf8")
  );
  const claudeAbs = exportAdapters({ target: "claude", outDir: claudeAbsOut, bundleRoot: nestedBundle, preferAbsolute: true });
  const claudeSettings = JSON.parse(fs.readFileSync(claudeAbs.hookConfig, "utf8"));
  assert.equal(claudeSettings.hooks.PreToolUse[0].hooks[0].command, `node ${nestedPosix}/scripts/hook-claude.mjs`);
  assert.ok(fs.readFileSync(claudeAbs.skillFile, "utf8").includes(`${nestedPosix}/spec/PLAN.template.md`));

  const codexAbs = exportAdapters({ target: "codex", outDir, bundleRoot: nestedBundle, preferAbsolute: true });
  const codexHooks = JSON.parse(fs.readFileSync(codexAbs.hookConfig, "utf8"));
  assert.equal(codexHooks.hooks.PreToolUse[0].hooks[0].command, `node ${nestedPosix}/scripts/hook-codex.mjs`);
  const codexSkill = fs.readFileSync(codexAbs.skillFile, "utf8");
  assert.ok(codexSkill.includes(`${nestedPosix}/spec/PLAN.template.md`));
  assert.ok(codexSkill.includes(`node ${nestedPosix}/scripts/swarm.mjs`));

  // Spaced bundle path with preferAbsolute: true quotes command safely
  const spacedBundle = path.join(scratch, "my plugins", "agent-swarm");
  for (const rel of ["models.json", "agents", path.join("skills", "plan-intake", "SKILL.md")]) {
    fs.cpSync(path.join(bundleRoot, rel), path.join(spacedBundle, rel), { recursive: true });
  }
  const spacedPosix = toPosix(spacedBundle);
  assert.equal(
    hookCommandFor(outDir, "hook-codex.mjs", spacedBundle, { preferAbsolute: true }),
    `node "${spacedPosix}/scripts/hook-codex.mjs"`
  );
  const spacedGenericOut = tempOut(t);
  const spacedGeneric = exportAdapters({ target: "generic", outDir: spacedGenericOut, bundleRoot: spacedBundle, preferAbsolute: true });
  assert.ok(fs.readFileSync(spacedGeneric.agentsMd, "utf8").includes(`node "${spacedPosix}/scripts/swarm.mjs"`));
  assert.ok(fs.readFileSync(spacedGeneric.planIntakeFile, "utf8").includes(`node "${spacedPosix}/scripts/swarm.mjs"`));
});

test("TC-06 (v2.2): EXPORTED_SKILLS is frozen 4-skill list, exportAdapters writes all 4 across claude/codex/generic, lists them in AGENTS.md, and completes single-call smoke per target", (t) => {
  assert.deepEqual(EXPORTED_SKILLS, ["plan-intake", "brainstorm", "nfr-audit", "ui-audit"]);
  assert.equal(Object.isFrozen(EXPORTED_SKILLS), true);

  const targets = [
    {
      target: "claude",
      expectedPaths: (outDir) => EXPORTED_SKILLS.map((s) => path.join(outDir, ".claude", "skills", s, "SKILL.md")),
      checkPrimary: (res) => assert.ok(toPosix(res.skillFile).endsWith("plan-intake/SKILL.md"), `claude skillFile: ${res.skillFile}`)
    },
    {
      target: "codex",
      expectedPaths: (outDir) => EXPORTED_SKILLS.map((s) => path.join(outDir, ".agents", "skills", s, "SKILL.md")),
      checkPrimary: (res) => assert.ok(toPosix(res.skillFile).endsWith("plan-intake/SKILL.md"), `codex skillFile: ${res.skillFile}`)
    },
    {
      target: "generic",
      expectedPaths: (outDir) => EXPORTED_SKILLS.map((s) => path.join(outDir, ".agent-swarm", `${s}.md`)),
      checkPrimary: (res) =>
        assert.ok(toPosix(res.planIntakeFile).endsWith(".agent-swarm/plan-intake.md"), `generic planIntakeFile: ${res.planIntakeFile}`)
    }
  ];

  for (const { target, expectedPaths, checkPrimary } of targets) {
    const outDir = tempOut(t);
    const res = exportAdapters({ target, outDir, bundleRoot });

    assert.equal(Array.isArray(res.skillFiles), true, `${target} must return skillFiles array`);
    assert.equal(res.skillFiles.length, 4, `${target} skillFiles.length`);
    checkPrimary(res);

    const expected = expectedPaths(outDir);
    assert.deepEqual(res.skillFiles, expected, `${target} skillFiles paths`);
    for (const filePath of expected) {
      assert.equal(fs.existsSync(filePath), true, `${target} missing exported skill ${filePath}`);
      assert.ok(fs.readFileSync(filePath, "utf8").length > 0, `${target} empty exported skill ${filePath}`);
    }

    if (target === "generic") {
      const agentsMd = fs.readFileSync(res.agentsMd, "utf8");
      for (const skill of EXPORTED_SKILLS) {
        assert.ok(agentsMd.includes(`.agent-swarm/${skill}.md`), `AGENTS.md must list .agent-swarm/${skill}.md`);
      }
    }
  }
});

test("TC-07 (v2.2): INV-09 regression — plan-intake exported bytes equal renderSkill and renderPlanIntakeSkill for claude, codex, and generic", (t) => {
  assert.equal(renderPlanIntakeSkill, renderSkill, "renderPlanIntakeSkill must alias renderSkill");

  const scratch = tempOut(t);
  const nestedOut = path.join(scratch, "project");
  const nestedBundle = path.join(nestedOut, ".agents", "plugins", "agent-swarm");
  for (const rel of ["models.json", "agents", "skills"]) {
    const src = path.join(bundleRoot, rel);
    const dst = path.join(nestedBundle, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.cpSync(src, dst, { recursive: true });
  }
  const source = fs.readFileSync(path.join(nestedBundle, "skills", "plan-intake", "SKILL.md"), "utf8");

  for (const target of ["claude", "codex", "generic"]) {
    for (const preferAbsolute of [false, true]) {
      const outDir = preferAbsolute ? tempOut(t) : nestedOut;
      const res = exportAdapters({ target, outDir, bundleRoot: nestedBundle, preferAbsolute });
      const writtenPath = target === "generic" ? res.planIntakeFile : res.skillFile;
      const actual = fs.readFileSync(writtenPath, "utf8");
      const expected = renderSkill(source, outDir, nestedBundle, { preferAbsolute });
      const expectedAlias = renderPlanIntakeSkill(source, outDir, nestedBundle, { preferAbsolute });
      assert.equal(actual, expected, `${target} (preferAbsolute=${preferAbsolute}) must match renderSkill`);
      assert.equal(actual, expectedAlias, `${target} (preferAbsolute=${preferAbsolute}) must match renderPlanIntakeSkill`);
    }
  }

  const goldenPath = path.join(bundleRoot, "tests", "fixtures", "skills", "plan-intake.expected.md");
  assert.equal(
    fs.existsSync(goldenPath),
    true,
    `Missing golden fixture: ${goldenPath} (Orchestrator must generate it after T-EXPORT lands)`
  );
  const goldenOut = tempOut(t);
  const goldenBundle = path.join(goldenOut, ".agents", "plugins", "agent-swarm");
  for (const item of ["plugin.json", "hooks.json", "models.json", "agents", "presets", "rules", "scripts", "spec", "skills"]) {
    fs.cpSync(path.join(bundleRoot, item), path.join(goldenBundle, item), { recursive: true });
  }
  exportAdapters({ target: "claude", outDir: goldenOut, bundleRoot: goldenBundle, preferAbsolute: false });
  const goldenActual = fs.readFileSync(path.join(goldenOut, ".claude", "skills", "plan-intake", "SKILL.md"), "utf8").replace(/\r\n?/g, "\n");
  const goldenExpected = fs.readFileSync(goldenPath, "utf8").replace(/\r\n?/g, "\n");
  assert.equal(goldenActual, goldenExpected, "exported claude plan-intake/SKILL.md must match tests/fixtures/skills/plan-intake.expected.md");
});

test("TC-08 (v2.2): missing skill source (skills/ui-audit absent) exports other 3 skills, emits 1 warning naming ui-audit, and does not throw", (t) => {
  const scratch = tempOut(t);
  const partialBundle = path.join(scratch, "partial-bundle");
  for (const rel of [
    "models.json",
    "agents",
    path.join("skills", "plan-intake", "SKILL.md"),
    path.join("skills", "brainstorm", "SKILL.md"),
    path.join("skills", "nfr-audit", "SKILL.md")
  ]) {
    const src = path.join(bundleRoot, rel);
    const dst = path.join(partialBundle, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.cpSync(src, dst, { recursive: true });
  }

  for (const target of ["claude", "codex", "generic"]) {
    const outDir = tempOut(t);
    const res = exportAdapters({ target, outDir, bundleRoot: partialBundle });
    assert.equal(res.skillFiles.length, 3, `${target} should export 3 remaining skills`);
    const uiWarnings = res.warnings.filter((w) => /ui-audit/i.test(w));
    assert.equal(uiWarnings.length, 1, `${target} should emit exactly 1 warning naming ui-audit: ${res.warnings.join("; ")}`);
    assert.equal(res.warnings.length, 1, `${target} should emit no unexpected extra warnings: ${res.warnings.join("; ")}`);

    if (target === "claude") {
      assert.equal(fs.existsSync(path.join(outDir, ".claude", "skills", "ui-audit", "SKILL.md")), false);
      assert.ok(toPosix(res.skillFile).endsWith("plan-intake/SKILL.md"));
    } else if (target === "codex") {
      assert.equal(fs.existsSync(path.join(outDir, ".agents", "skills", "ui-audit", "SKILL.md")), false);
      assert.ok(toPosix(res.skillFile).endsWith("plan-intake/SKILL.md"));
    } else {
      assert.equal(fs.existsSync(path.join(outDir, ".agent-swarm", "ui-audit.md")), false);
      assert.ok(toPosix(res.planIntakeFile).endsWith(".agent-swarm/plan-intake.md"));
    }
  }
});

test("AC-5: renderGenericAgentsBlock with empty agents roster lists no role name on the Role definitions line", (t) => {
  const outDir = tempOut(t);
  const block = renderGenericAgentsBlock(outDir, bundleRoot, []);
  const roleLine = block.split("\n").find((line) => line.includes("Role definitions"));
  assert.ok(roleLine, "expected Role definitions line in generic AGENTS block");

  const agentNames = fs
    .readdirSync(path.join(bundleRoot, "agents"))
    .filter((f) => f.endsWith(".md"))
    .map((f) => path.basename(f, ".md"));
  assert.ok(agentNames.length > 0, "expected bundle agents/*.md to contain at least one role");

  for (const name of agentNames) {
    assert.equal(
      roleLine.includes(name),
      false,
      `empty roster Role definitions line must not include "${name}": ${roleLine}`
    );
  }
});
