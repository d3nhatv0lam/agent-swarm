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
  renderSkill,
  RETIRED_SKILLS
} from "../scripts/sync-adapters.mjs";
import { toPosix } from "../scripts/lib/glob.mjs";

const cli = fileURLToPath(new URL("../scripts/sync-adapters.mjs", import.meta.url));
const bundleRoot = fileURLToPath(new URL("..", import.meta.url));

function tempOut(t) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "swarm-sync-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("claude: exports all 8 agents without static model lines and maps invoke_subagent -> Agent", (t) => {
  const outDir = tempOut(t);
  const res = exportAdapters({ target: "claude", outDir });
  const files = fs.readdirSync(res.agentsDir).sort();
  assert.deepEqual(files, [
    "code-agent.md",
    "docs-agent.md",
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

  assert.match(orch, /^name: orchestrator\n^description: .+\n^tools: Read, Glob, Grep, Edit, Write, Bash, PowerShell, Agent$/m);
  assert.doesNotMatch(orch, /^model:/m);
  assert.doesNotMatch(orch, /\binvoke_subagent\b/);
  assert.match(ui, /^tools: Read, Glob, Grep, Write, Bash, PowerShell, Agent$/m);
  assert.doesNotMatch(sec, /\bEdit\b/);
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
  assert.equal(parsed.hooks.PreToolUse[1].matcher, "Bash|PowerShell|Edit|Write|MultiEdit|NotebookEdit");
  assert.equal(parsed.hooks.PreToolUse[1].hooks[0].command, hookCommandFor(outDir, "hook-claude.mjs"));
});

test("AC-1 / TC-01: an update from 0.5.1 writes one matcher with PowerShell and keeps the hooks of the user", (t) => {
  const outDir = tempOut(t);
  const settings = path.join(outDir, ".claude", "settings.json");
  const own = { matcher: "Bash", hooks: [{ type: "command", command: "node ./my-guard.mjs" }] };
  const ours = (matcher) => ({ matcher, hooks: [{ type: "command", command: hookCommandFor(outDir, "hook-claude.mjs", bundleRoot, { preferAbsolute: true }), timeout: 10 }] });
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  fs.writeFileSync(settings, JSON.stringify({ hooks: { PreToolUse: [own, ours("Bash|Edit|Write|MultiEdit|NotebookEdit")] } }));

  exportAdapters({ target: "claude", outDir });
  const first = fs.readFileSync(settings, "utf8");
  assert.deepEqual(JSON.parse(first).hooks.PreToolUse, [own, ours("Bash|PowerShell|Edit|Write|MultiEdit|NotebookEdit")]);
  exportAdapters({ target: "claude", outDir });
  assert.equal(fs.readFileSync(settings, "utf8"), first, "exporting twice changes nothing");
});

test("AC-1: every exported agent with Bash lists PowerShell right after it", (t) => {
  const { agentsDir } = exportAdapters({ target: "claude", outDir: tempOut(t) });
  let withBash = 0;
  for (const file of fs.readdirSync(agentsDir)) {
    const tools = /^tools: (.+)$/m.exec(fs.readFileSync(path.join(agentsDir, file), "utf8"))[1].split(", ");
    assert.equal(tools.filter((name) => name === "PowerShell").length, tools.includes("Bash") ? 1 : 0, file);
    if (!tools.includes("Bash")) continue;
    withBash++;
    assert.equal(tools[tools.indexOf("Bash") + 1], "PowerShell", file);
  }
  assert.ok(withBash > 0);
});

test("claude: CLI export succeeds and uses repo-relative hook path when nested", (t) => {
  const localOut = tempOut(t);
  const r = spawnSync(process.execPath, ["--throw-deprecation", cli, "--target", "claude", "--out", localOut], { encoding: "utf8" });
  assert.equal(r.status, 0);
  const codeMd = fs.readFileSync(path.join(localOut, ".claude", "agents", "code-agent.md"), "utf8");
  assert.doesNotMatch(codeMd, /^model:/m);
  assert.match(hookCommandFor(bundleRoot, "hook-claude.mjs"), /^node scripts\/hook-claude\.mjs$/);
});

test("claude: refuses to clobber malformed .claude/settings.json", (t) => {
  const outDir = tempOut(t);
  fs.mkdirSync(path.join(outDir, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(outDir, ".claude", "settings.json"), "{broken");
  assert.throws(() => exportAdapters({ target: "claude", outDir }), /Invalid JSON/);
});

test("claude: snapshot of exported spec-reviewer, quality-reviewer, and d3n-plan-intake skill with nested bundle paths", (t) => {
  const outDir = tempOut(t);
  const nestedBundle = path.join(outDir, ".agents", "plugins", "agent-swarm");
  for (const rel of [
    "models.json",
    "agents",
    path.join("skills", "d3n-plan-intake", "SKILL.md"),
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
  assert.equal(res.skillFile, path.join(outDir, ".claude", "skills", "d3n-plan-intake", "SKILL.md"));
  assert.equal(fs.readFileSync(userSkillPath, "utf8"), "---\nname: custom-team\n---\nKeep me.\n");

  const specMd = fs.readFileSync(path.join(res.agentsDir, "spec-reviewer.md"), "utf8");
  const qualMd = fs.readFileSync(path.join(res.agentsDir, "quality-reviewer.md"), "utf8");
  const codeMd = fs.readFileSync(path.join(res.agentsDir, "code-agent.md"), "utf8");

  assert.match(specMd, /^---\nname: spec-reviewer\ndescription: .+\ntools: Read, Glob, Grep, Write, Bash, PowerShell\n---/);
  assert.doesNotMatch(specMd, /^model:/m);
  assert.doesNotMatch(specMd, /^tools:.*\b(?:Edit|Agent|Task)\b/m);
  assert.doesNotMatch(specMd, /check-(?:plan|close)/);

  assert.match(qualMd, /^---\nname: quality-reviewer\ndescription: .+\ntools: Read, Glob, Grep, Write, Bash, PowerShell\n---/);
  assert.doesNotMatch(qualMd, /^model:/m);
  assert.doesNotMatch(qualMd, /^tools:.*\b(?:Edit|Agent|Task)\b/m);
  assert.doesNotMatch(qualMd, /check-(?:plan|close)/);
  assert.doesNotMatch(codeMd, /^model:/m);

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
  const rawSkill = fs.readFileSync(path.join(nestedBundle, "skills", "d3n-plan-intake", "SKILL.md"), "utf8").replace(/\r\n?/g, "\n").trimEnd();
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

test("claude: d3n-plan-intake rewrites external bundle paths with spaces, in-repo paths, and CLI end-to-end", (t) => {
  const scratch = tempOut(t);
  const spacedBundle = path.join(scratch, "my plugins", "agent-swarm");
  const targetRepo = path.join(scratch, "target-repo");
  fs.mkdirSync(targetRepo, { recursive: true });
  for (const rel of ["models.json", "agents", path.join("skills", "d3n-plan-intake", "SKILL.md")]) {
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
  const rawSkill = fs.readFileSync(path.join(bundleRoot, "skills", "d3n-plan-intake", "SKILL.md"), "utf8");
  const inRepoSkill = renderPlanIntakeSkill(rawSkill, bundleRoot, bundleRoot);
  assert.equal(bundlePathFor(bundleRoot, "spec/PLAN.template.md", bundleRoot), "spec/PLAN.template.md");
  assert.ok(inRepoSkill.includes("node scripts/swarm.mjs plan check <planDir> --json"));
  assert.doesNotMatch(inRepoSkill, /<bundle>/);
  assert.equal(renderPlanIntakeSkill(inRepoSkill, bundleRoot, bundleRoot), inRepoSkill);

  // Real CLI invocation writes .claude/skills/d3n-plan-intake/SKILL.md pointing to real bundle files
  const cliOut = tempOut(t);
  const r = spawnSync(process.execPath, ["--throw-deprecation", cli, "--target", "claude", "--out", cliOut], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const cliSkill = fs.readFileSync(path.join(cliOut, ".claude", "skills", "d3n-plan-intake", "SKILL.md"), "utf8");
  const tplMatch = cliSkill.match(/using `([^`]+)` for `plan\.md`/);
  const chkMatch = cliSkill.match(/node (?:"([^"]+)"|(\S+)) plan check/);
  assert.ok(tplMatch && fs.existsSync(path.resolve(cliOut, tplMatch[1])), "CLI rewritten PLAN.template.md must exist");
  const chkPath = chkMatch?.[1] ?? chkMatch?.[2];
  assert.ok(chkPath && fs.existsSync(path.resolve(cliOut, chkPath)), "CLI rewritten swarm.mjs must exist");

  // Missing skills/d3n-plan-intake/SKILL.md in a partial bundle warns instead of aborting hook export
  const partialBundle = path.join(scratch, "partial-bundle");
  const partialOut = tempOut(t);
  for (const rel of ["models.json", "agents"]) {
    fs.cpSync(path.join(bundleRoot, rel), path.join(partialBundle, rel), { recursive: true });
  }
  const partialRes = exportAdapters({ target: "claude", outDir: partialOut, bundleRoot: partialBundle });
  assert.equal(partialRes.skillFile, null);
  assert.ok(fs.existsSync(partialRes.hookConfig));
  assert.ok(partialRes.warnings.some((w) => /d3n-plan-intake skill not found/i.test(w)));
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
  const code = fs.readFileSync(path.join(outDir, ".codex", "agents", "code_agent.toml"), "utf8");

  assert.doesNotMatch(sec, /^model(?:_reasoning_effort)?\s*=/m);
  assert.match(sec, /^sandbox_mode = "read-only"$/m);
  assert.match(ui, /^sandbox_mode = "read-only"$/m);
  assert.doesNotMatch(code, /sandbox_mode/);
});

test("codex: safely escapes triple single quotes in TOML multiline strings", () => {
  assert.equal(formatTomlMultiline("plain body"), "'''\nplain body\n'''");
  const escaped = formatTomlMultiline("has ''' triple quotes\nand \"double\"");
  assert.equal(JSON.parse(escaped), "has ''' triple quotes\nand \"double\"");
});

test("codex: snapshot of exported reviewer TOMLs (read-only sandbox) and .agents/skills/d3n-plan-intake/SKILL.md", (t) => {
  const outDir = tempOut(t);
  const nestedBundle = path.join(outDir, ".agents", "plugins", "agent-swarm");
  for (const rel of [
    "models.json",
    "agents",
    path.join("skills", "d3n-plan-intake", "SKILL.md"),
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
  assert.equal(res.skillFile, path.join(outDir, ".agents", "skills", "d3n-plan-intake", "SKILL.md"));
  assert.equal(fs.readFileSync(userSkillPath, "utf8"), "---\nname: custom-codex\n---\nKeep me.\n");

  const tomlFiles = fs.readdirSync(res.agentsDir).sort();
  assert.deepEqual(tomlFiles, [
    "code_agent.toml",
    "docs_agent.toml",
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

  assert.match(specToml, /^name = "spec_reviewer"\ndescription = .+\nsandbox_mode = "read-only"\ndeveloper_instructions = '''/);
  assert.doesNotMatch(specToml, /^model(?:_reasoning_effort)? = /m);
  assert.doesNotMatch(specToml, /check-(?:plan|close)/);
  assert.ok(specToml.endsWith("'''\n"));

  assert.match(qualToml, /^name = "quality_reviewer"\ndescription = .+\nsandbox_mode = "read-only"\ndeveloper_instructions = '''/);
  assert.doesNotMatch(qualToml, /^model(?:_reasoning_effort)? = /m);
  assert.doesNotMatch(qualToml, /check-(?:plan|close)/);
  assert.ok(qualToml.endsWith("'''\n"));

  assert.doesNotMatch(codeToml, /^model(?:_reasoning_effort)? = /m);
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
  const rawSkill = fs.readFileSync(path.join(nestedBundle, "skills", "d3n-plan-intake", "SKILL.md"), "utf8").replace(/\r\n?/g, "\n").trimEnd();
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

test("codex: d3n-plan-intake rewrites external bundle paths with spaces, CLI end-to-end, and warns on missing skill", (t) => {
  const scratch = tempOut(t);
  const spacedBundle = path.join(scratch, "my plugins", "agent-swarm");
  const targetRepo = path.join(scratch, "target-repo");
  fs.mkdirSync(targetRepo, { recursive: true });
  for (const rel of ["models.json", "agents", path.join("skills", "d3n-plan-intake", "SKILL.md")]) {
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
  const cliSkill = fs.readFileSync(path.join(cliOut, ".agents", "skills", "d3n-plan-intake", "SKILL.md"), "utf8");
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
  assert.ok(partialRes.warnings.some((w) => /d3n-plan-intake skill not found/i.test(w)));
});

test("generic: creates fresh AGENTS.md marker block, exports 8 roles + d3n-plan-intake.md with bundle paths, and stays idempotent", (t) => {
  const outDir = tempOut(t);
  const nestedBundle = path.join(outDir, ".agents", "plugins", "agent-swarm");
  for (const rel of [
    "models.json",
    "agents",
    path.join("skills", "d3n-plan-intake", "SKILL.md"),
    path.join("spec", "PLAN.template.md"),
    path.join("scripts", "swarm.mjs")
  ]) {
    const src = path.join(bundleRoot, rel);
    const dst = path.join(nestedBundle, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.cpSync(src, dst, { recursive: true });
  }

  const res = exportAdapters({ target: "generic", outDir, bundleRoot: nestedBundle });
  assert.equal(res.agentsMd, path.join(outDir, "AGENTS.md"));
  assert.equal(res.rolesDir, path.join(outDir, ".agent-swarm", "roles"));
  assert.equal(res.planIntakeFile, path.join(outDir, ".agent-swarm", "d3n-plan-intake.md"));
  assert.equal(fs.existsSync(path.join(outDir, ".claude")), false, "generic target must not create .claude hooks");
  assert.equal(fs.existsSync(path.join(outDir, ".codex")), false, "generic target must not create .codex hooks");

  const agentsMd = fs.readFileSync(res.agentsMd, "utf8");
  assert.ok(agentsMd.startsWith(`${GENERIC_MARKER_START}\n`));
  assert.ok(agentsMd.endsWith(`\n${GENERIC_MARKER_END}\n`));
  assert.doesNotMatch(agentsMd, /<bundle>/);
  assert.ok(agentsMd.includes(".agent-swarm/d3n-plan-intake.md"));
  assert.ok(agentsMd.includes(".agent-swarm/roles/*.md"));
  assert.ok(agentsMd.includes(".agents/plugins/agent-swarm/spec/PLAN.template.md"));
  assert.ok(agentsMd.includes("node .agents/plugins/agent-swarm/scripts/swarm.mjs plan check <planDir> --json"));
  assert.ok(agentsMd.includes("node .agents/plugins/agent-swarm/scripts/swarm.mjs start <planDir> --as <harness>"));
  assert.ok(agentsMd.includes("node .agents/plugins/agent-swarm/scripts/swarm.mjs review start <kind> --model <m> --token <t>"));
  assert.ok(agentsMd.includes("node .agents/plugins/agent-swarm/scripts/swarm.mjs close --token <t>"));
  assert.doesNotMatch(agentsMd, /detect-presets|run-locked|fast-executor/);
  assert.doesNotMatch(
    agentsMd,
    /\b(gemini-\d[\w-]*|claude-(?:opus|sonnet|haiku)[\w-]*|opus|sonnet|haiku|gpt-\d[\w.-]*|o[134]-mini|deepseek-[\w-]+|kimi-[\w-]+)\b/i
  );

  const roleFiles = fs.readdirSync(res.rolesDir).sort();
  assert.deepEqual(roleFiles, [
    "code-agent.md",
    "docs-agent.md",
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
  assert.doesNotMatch(specRole, /check-(?:plan|close)/);
  assert.doesNotMatch(qualRole, /check-(?:plan|close)/);

  const planIntake = fs.readFileSync(res.planIntakeFile, "utf8");
  assert.doesNotMatch(planIntake, /<bundle>/);
  assert.ok(planIntake.includes("node .agents/plugins/agent-swarm/scripts/swarm.mjs plan check <planDir> --json"));
  assert.ok(planIntake.includes("using `.agents/plugins/agent-swarm/spec/PLAN.template.md`"));

  // Re-run must produce zero diff across AGENTS.md, roles, and d3n-plan-intake.md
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
  assert.match(merged1, /Agent Swarm \(Generic \/ Best-Effort\)/);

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
  for (const rel of ["models.json", "agents", path.join("skills", "d3n-plan-intake", "SKILL.md")]) {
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
  assert.doesNotMatch(specRole, /check-(?:plan|close)/);

  const cliOut = tempOut(t);
  const r = spawnSync(process.execPath, ["--throw-deprecation", cli, "--target", "generic", "--out", cliOut], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /AGENTS\.md/);
  assert.match(r.stdout, /no hooks/i);
  const cliIntake = fs.readFileSync(path.join(cliOut, ".agent-swarm", "d3n-plan-intake.md"), "utf8");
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
  assert.equal(fs.readdirSync(partialRes.rolesDir).length, 8);
  assert.ok(partialRes.warnings.some((w) => /d3n-plan-intake skill not found/i.test(w)));
});

test("unsupported target (including removed byok) throws", (t) => {
  const outDir = tempOut(t);
  assert.throws(() => exportAdapters({ target: "byok", outDir }), /Unsupported --target "byok"/);
});

test("TC-03: preferAbsolute emits absolute POSIX bundle paths for global exports while preserving byte-identical relative defaults", (t) => {
  const scratch = tempOut(t);
  const outDir = path.join(scratch, "home-root");
  const nestedBundle = path.join(outDir, ".agents", "plugins", "agent-swarm");
  for (const rel of [
    "models.json",
    "agents",
    path.join("skills", "d3n-plan-intake", "SKILL.md"),
    path.join("spec", "PLAN.template.md"),
    path.join("scripts", "swarm.mjs")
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

  const rawSkill = fs.readFileSync(path.join(nestedBundle, "skills", "d3n-plan-intake", "SKILL.md"), "utf8");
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
  for (const rel of ["models.json", "agents", path.join("skills", "d3n-plan-intake", "SKILL.md")]) {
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

test("TC-06 (v2.2): EXPORTED_SKILLS is a frozen 8-skill list, exportAdapters writes all 8 across claude/codex/generic, lists them in AGENTS.md, and completes single-call smoke per target", (t) => {
  assert.deepEqual(EXPORTED_SKILLS, ["agent-swarm", "d3n-plan-intake", "d3n-brainstorm", "d3n-nfr-audit", "d3n-ui-audit", "d3n-ui-design", "d3n-test-audit", "d3n-light"]);
  assert.equal(Object.isFrozen(EXPORTED_SKILLS), true);

  const targets = [
    {
      target: "claude",
      expectedPaths: (outDir) => EXPORTED_SKILLS.map((s) => path.join(outDir, ".claude", "skills", s, "SKILL.md")),
      checkPrimary: (res) => assert.ok(toPosix(res.skillFile).endsWith("d3n-plan-intake/SKILL.md"), `claude skillFile: ${res.skillFile}`)
    },
    {
      target: "codex",
      expectedPaths: (outDir) => EXPORTED_SKILLS.map((s) => path.join(outDir, ".agents", "skills", s, "SKILL.md")),
      checkPrimary: (res) => assert.ok(toPosix(res.skillFile).endsWith("d3n-plan-intake/SKILL.md"), `codex skillFile: ${res.skillFile}`)
    },
    {
      target: "generic",
      expectedPaths: (outDir) => EXPORTED_SKILLS.map((s) => path.join(outDir, ".agent-swarm", `${s}.md`)),
      checkPrimary: (res) =>
        assert.ok(toPosix(res.planIntakeFile).endsWith(".agent-swarm/d3n-plan-intake.md"), `generic planIntakeFile: ${res.planIntakeFile}`)
    }
  ];

  for (const { target, expectedPaths, checkPrimary } of targets) {
    const outDir = tempOut(t);
    const res = exportAdapters({ target, outDir, bundleRoot });

    assert.equal(Array.isArray(res.skillFiles), true, `${target} must return skillFiles array`);
    assert.equal(res.skillFiles.length, 8, `${target} skillFiles.length`);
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

test("TC-07 (v2.2): INV-09 regression — d3n-plan-intake exported bytes equal renderSkill and renderPlanIntakeSkill for claude, codex, and generic", (t) => {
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
  const source = fs.readFileSync(path.join(nestedBundle, "skills", "d3n-plan-intake", "SKILL.md"), "utf8");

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

  const goldenPath = path.join(bundleRoot, "tests", "fixtures", "skills", "d3n-plan-intake.expected.md");
  assert.equal(
    fs.existsSync(goldenPath),
    true,
    `Missing golden fixture: ${goldenPath} (Orchestrator must generate it after T-EXPORT lands)`
  );
  const goldenOut = tempOut(t);
  const goldenBundle = path.join(goldenOut, ".agents", "plugins", "agent-swarm");
  for (const item of ["plugin.json", "hooks.json", "models.json", "agents", "rules", "scripts", "spec", "skills"]) {
    fs.cpSync(path.join(bundleRoot, item), path.join(goldenBundle, item), { recursive: true });
  }
  exportAdapters({ target: "claude", outDir: goldenOut, bundleRoot: goldenBundle, preferAbsolute: false });
  const goldenActual = fs.readFileSync(path.join(goldenOut, ".claude", "skills", "d3n-plan-intake", "SKILL.md"), "utf8").replace(/\r\n?/g, "\n");
  const goldenExpected = fs.readFileSync(goldenPath, "utf8").replace(/\r\n?/g, "\n");
  assert.equal(goldenActual, goldenExpected, "exported claude d3n-plan-intake/SKILL.md must match tests/fixtures/skills/d3n-plan-intake.expected.md");
});

test("TC-08 (v2.2): missing skill source (skills/d3n-ui-audit absent) exports other 7 skills, emits 1 warning naming d3n-ui-audit, and does not throw", (t) => {
  const scratch = tempOut(t);
  const partialBundle = path.join(scratch, "partial-bundle");
  for (const rel of [
    "models.json",
    "agents",
    path.join("skills", "agent-swarm", "SKILL.md"),
    path.join("skills", "d3n-plan-intake", "SKILL.md"),
    path.join("skills", "d3n-brainstorm", "SKILL.md"),
    path.join("skills", "d3n-nfr-audit", "SKILL.md"),
    path.join("skills", "d3n-ui-design", "SKILL.md"),
    path.join("skills", "d3n-test-audit", "SKILL.md"),
    path.join("skills", "d3n-light", "SKILL.md")
  ]) {
    const src = path.join(bundleRoot, rel);
    const dst = path.join(partialBundle, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.cpSync(src, dst, { recursive: true });
  }

  for (const target of ["claude", "codex", "generic"]) {
    const outDir = tempOut(t);
    const res = exportAdapters({ target, outDir, bundleRoot: partialBundle });
    assert.equal(res.skillFiles.length, 7, `${target} should export 7 remaining skills`);
    const uiWarnings = res.warnings.filter((w) => /d3n-ui-audit/i.test(w));
    assert.equal(uiWarnings.length, 1, `${target} should emit exactly 1 warning naming d3n-ui-audit: ${res.warnings.join("; ")}`);
    assert.equal(res.warnings.length, 1, `${target} should emit no unexpected extra warnings: ${res.warnings.join("; ")}`);

    if (target === "claude") {
      assert.equal(fs.existsSync(path.join(outDir, ".claude", "skills", "d3n-ui-audit", "SKILL.md")), false);
      assert.ok(toPosix(res.skillFile).endsWith("d3n-plan-intake/SKILL.md"));
    } else if (target === "codex") {
      assert.equal(fs.existsSync(path.join(outDir, ".agents", "skills", "d3n-ui-audit", "SKILL.md")), false);
      assert.ok(toPosix(res.skillFile).endsWith("d3n-plan-intake/SKILL.md"));
    } else {
      assert.equal(fs.existsSync(path.join(outDir, ".agent-swarm", "d3n-ui-audit.md")), false);
      assert.ok(toPosix(res.planIntakeFile).endsWith(".agent-swarm/d3n-plan-intake.md"));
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

test("export keeps a user's same-named skills and agents, warns once per file, and still updates our own", (t) => {
  const mine = "---\nname: d3n-brainstorm\ndescription: My own notes\n---\nmine\n";
  const cases = [
    { target: "claude", skill: (n) => `.claude/skills/${n}/SKILL.md`, agent: ".claude/agents/test-agent.md", ourAgent: ".claude/agents/code-agent.md" },
    { target: "codex", skill: (n) => `.agents/skills/${n}/SKILL.md`, agent: ".codex/agents/test_agent.toml", ourAgent: ".codex/agents/code_agent.toml" },
    { target: "generic", skill: (n) => `.agent-swarm/${n}.md` }
  ];
  for (const { target, skill, agent, ourAgent } of cases) {
    const fresh = tempOut(t);
    exportAdapters({ target, outDir: fresh, bundleRoot, preferAbsolute: true });

    const outDir = tempOut(t);
    const put = (rel, text) => {
      fs.mkdirSync(path.dirname(path.join(outDir, rel)), { recursive: true });
      fs.writeFileSync(path.join(outDir, rel), text, "utf8");
    };
    const get = (rel, dir = outDir) => fs.readFileSync(path.join(dir, rel), "utf8");
    put(skill("d3n-brainstorm"), mine);
    put(skill("d3n-nfr-audit"), "---\r\nname: d3n-nfr-audit\r\ndescription: Old agent-swarm skill\r\n---\r\nstale\r\n");
    put(skill("d3n-ui-audit"), "");
    if (agent) {
      put(agent, "my own test agent\n");
      put(ourAgent, "old export that writes .swarm/current/tasks\n");
    }

    const res = exportAdapters({ target, outDir, bundleRoot, preferAbsolute: true });

    assert.equal(get(skill("d3n-brainstorm")), mine, `${target}: user skill must be kept`);
    for (const name of ["d3n-plan-intake", "d3n-nfr-audit", "d3n-ui-audit"]) {
      assert.equal(get(skill(name)), get(skill(name), fresh), `${target}: ${name} must be written or updated`);
    }
    const kept = [skill("d3n-brainstorm")];
    if (agent) {
      kept.unshift(agent);
      assert.equal(get(agent), "my own test agent\n", `${target}: user agent must be kept`);
      assert.equal(get(ourAgent), get(ourAgent, fresh), `${target}: our old agent must be updated`);
    } else {
      assert.ok(!get("AGENTS.md").includes(skill("d3n-brainstorm")), "AGENTS.md must not list the user's file as ours");
    }
    assert.equal(res.warnings.length, kept.length, res.warnings.join("; "));
    kept.forEach((rel, i) => assert.ok(res.warnings[i].includes(toPosix(path.join(outDir, rel))), res.warnings[i]));
    assert.equal(res.skillFiles.length, EXPORTED_SKILLS.length - 1);
  }
});

test("export removes our skills under retired names but keeps user skills, extra files, and symlink targets", (t) => {
  const ours = (name) => `---\nname: ${name}\ndescription: Old agent-swarm skill\n---\nold\n`;
  const mine = "---\nname: brainstorm\ndescription: My own notes\n---\nmine\n";
  for (const [target, rel, flat] of [["claude", ".claude/skills", false], ["codex", ".agents/skills", false], ["generic", ".agent-swarm", true]]) {
    const outDir = tempOut(t);
    const root = path.join(outDir, rel);
    const at = (name) => path.join(root, flat ? `${name}.md` : `${name}/SKILL.md`);
    const put = (file, text) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text, "utf8");
    };
    put(at("plan-intake"), ours("plan-intake"));
    put(at("brainstorm"), mine);
    put(at("nfr-audit"), ours("nfr-audit"));
    if (!flat) put(path.join(root, "nfr-audit", "notes.md"), "keep me\n");
    const linked = path.join(tempOut(t), "SKILL.md");
    put(linked, ours("ui-audit"));
    let hasLink = true;
    try {
      fs.symlinkSync(flat ? linked : path.dirname(linked), path.join(root, flat ? "ui-audit.md" : "ui-audit"), flat ? "file" : "junction");
    } catch {
      hasLink = false;
    }

    exportAdapters({ target, outDir, bundleRoot });

    assert.equal(fs.existsSync(flat ? at("plan-intake") : path.dirname(at("plan-intake"))), false, `${target}: old copy must be removed`);
    assert.equal(fs.readFileSync(at("brainstorm"), "utf8"), mine, `${target}: user skill must be kept`);
    assert.equal(fs.existsSync(at("nfr-audit")), false);
    if (!flat) assert.equal(fs.readFileSync(path.join(root, "nfr-audit", "notes.md"), "utf8"), "keep me\n");
    if (hasLink) assert.equal(fs.readFileSync(linked, "utf8"), ours("ui-audit"), `${target}: symlink target must be untouched`);
    for (const name of EXPORTED_SKILLS) assert.equal(fs.existsSync(at(name)), true, `${target}: ${name}`);
  }
  assert.ok(RETIRED_SKILLS.every((name) => !EXPORTED_SKILLS.includes(name)));
});

test("exported agent-swarm skill has resolvable paths and names each harness's subagent call", (t) => {
  for (const [target, rel] of [["claude", ".claude/skills/agent-swarm/SKILL.md"], ["codex", ".agents/skills/agent-swarm/SKILL.md"], ["generic", ".agent-swarm/agent-swarm.md"]]) {
    const outDir = tempOut(t);
    exportAdapters({ target, outDir, bundleRoot, preferAbsolute: true });
    const skill = fs.readFileSync(path.join(outDir, rel), "utf8");
    assert.doesNotMatch(skill, /<bundle>/, target);
    for (const file of ["scripts/swarm.mjs", "skills/d3n-brainstorm/SKILL.md", "skills/d3n-plan-intake/SKILL.md"]) {
      assert.ok(skill.includes(toPosix(path.join(bundleRoot, file))), `${target}: ${file}`);
    }
    assert.ok(skill.includes('Agent(subagent_type="<role>")') && skill.includes("SWARM_TASK=<id>"), target);
  }
});

test("export removes our retired fast-executor agent but keeps a user's agent with that name", (t) => {
  const ours = "# Layer 3 — Fast & Cheap Executor\nWrites .swarm/current/x\n";
  const mine = "my own fast-executor, reads .swarm/ too\n";
  for (const [target, rel] of [["claude", ".claude/agents/fast-executor.md"], ["codex", ".codex/agents/fast_executor.toml"], ["generic", ".agent-swarm/roles/fast-executor.md"]]) {
    for (const [text, kept] of [[ours, false], [mine, true]]) {
      const outDir = tempOut(t);
      const file = path.join(outDir, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text, "utf8");
      exportAdapters({ target, outDir, bundleRoot });
      assert.equal(fs.existsSync(file), kept, `${target}: kept=${kept}`);
    }
  }
});

test("d3n-plan-intake and test-agent point to an existing d3n-test-audit after export", (t) => {
  for (const [target, files] of [
    ["claude", [".claude/skills/d3n-plan-intake/SKILL.md", ".claude/agents/test-agent.md"]],
    ["codex", [".agents/skills/d3n-plan-intake/SKILL.md", ".codex/agents/test_agent.toml"]],
    ["generic", [".agent-swarm/d3n-plan-intake.md", ".agent-swarm/roles/test-agent.md"]]
  ]) {
    const outDir = tempOut(t);
    exportAdapters({ target, outDir, bundleRoot, preferAbsolute: true });
    for (const rel of files) {
      const refs = fs.readFileSync(path.join(outDir, rel), "utf8").match(/[^\s`"(]*skills\/d3n-test-audit\/SKILL\.md/g) ?? [];
      assert.ok(refs.length > 0, `${target}: ${rel} must name d3n-test-audit`);
      for (const ref of refs) assert.ok(path.isAbsolute(ref) && fs.existsSync(ref), `${target}: ${rel} -> ${ref}`);
    }
  }
});

test("the orchestrator and the agent-swarm skill point to an existing spec/AUTONOMY_FULL.md after export", (t) => {
  for (const [target, files] of [
    ["claude", [".claude/skills/agent-swarm/SKILL.md", ".claude/agents/orchestrator.md"]],
    ["codex", [".agents/skills/agent-swarm/SKILL.md", ".codex/agents/orchestrator.toml"]],
    ["generic", [".agent-swarm/agent-swarm.md", ".agent-swarm/roles/orchestrator.md"]]
  ]) {
    const outDir = tempOut(t);
    exportAdapters({ target, outDir, bundleRoot, preferAbsolute: true });
    for (const rel of files) {
      const refs = fs.readFileSync(path.join(outDir, rel), "utf8").match(/[^\s`"(]*spec\/AUTONOMY_FULL\.md/g) ?? [];
      assert.ok(refs.length > 0, `${target}: ${rel} must name spec/AUTONOMY_FULL.md`);
      for (const ref of refs) assert.ok(path.isAbsolute(ref) && fs.existsSync(ref), `${target}: ${rel} -> ${ref}`);
    }
  }
});

test("claude agent bodies use Claude tool names; codex, generic and the agent-swarm skill keep the shared names", (t) => {
  const readAll = (dir) => fs.readdirSync(dir).map((f) => [f, fs.readFileSync(path.join(dir, f), "utf8")]);

  const claudeOut = tempOut(t);
  const claude = exportAdapters({ target: "claude", outDir: claudeOut, bundleRoot });
  const claudeAgents = new Map(readAll(claude.agentsDir));
  assert.equal(claudeAgents.size, 8);
  for (const [file, text] of claudeAgents) {
    assert.doesNotMatch(text, /read_file|edit_file|write_file|invoke_subagent|TypeName/, file);
  }
  assert.ok(claudeAgents.get("orchestrator.md").includes('`Agent(subagent_type="<role>")`'));
  assert.ok(claudeAgents.get("quality-reviewer.md").includes("callers via `Read`"));
  assert.ok(claudeAgents.get("quality-reviewer.md").includes("verdict via `Write`"));
  const claudeSkill = fs.readFileSync(path.join(claudeOut, ".claude", "skills", "agent-swarm", "SKILL.md"), "utf8");
  assert.ok(claudeSkill.includes("invoke_subagent(TypeName="));

  const codex = new Map(readAll(exportAdapters({ target: "codex", outDir: tempOut(t), bundleRoot }).agentsDir));
  const generic = new Map(readAll(exportAdapters({ target: "generic", outDir: tempOut(t), bundleRoot }).rolesDir));
  for (const [reviewer, orchestrator] of [
    [codex.get("quality_reviewer.toml"), codex.get("orchestrator.toml")],
    [generic.get("quality-reviewer.md"), generic.get("orchestrator.md")]
  ]) {
    assert.ok(reviewer.includes("callers via `read_file`") && reviewer.includes("verdict via `write_file`"));
    assert.ok(orchestrator.includes("invoke_subagent(TypeName="));
  }
});
