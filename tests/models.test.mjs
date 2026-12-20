import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadAgents } from "../scripts/lib/agents.mjs";
import { evaluate } from "../scripts/lib/policy-core.mjs";
import { loadRoleDefaults } from "../scripts/lib/state.mjs";
import { resolveHarnessModel } from "../scripts/sync-adapters.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const models = JSON.parse(fs.readFileSync(path.join(root, "models.json"), "utf8"));

export const BANNED_MODEL_NAMES =
  /\b(gemini-\d[\w-]*|claude-(?:opus|sonnet|haiku)[\w-]*|opus|sonnet|haiku|gpt-\d[\w.-]*|o[134]-mini|deepseek-[\w-]+|kimi-[\w-]+)\b/i;

test("models.json defines all 4 tiers across agy, claude, codex, byok, and keeps L1 distinct from L2", () => {
  for (const tier of ["TIER_1_FRONTIER", "TIER_2_SPECIALIST", "TIER_2_REVIEWER", "TIER_3_FAST_CHEAP"]) {
    const entry = models.tiers[tier];
    assert.ok(entry, tier);
    assert.ok(["pro", "flash", "inherit"].includes(entry.agy.subagentModel), tier);
    assert.equal(typeof entry.agy.swarmPin, "string");
    assert.equal(typeof entry.claude, "string");
    assert.ok("model" in entry.codex && typeof entry.codex.effort === "string", tier);
    assert.equal(typeof entry.byok, "string", tier);
  }
  assert.notEqual(models.tiers.TIER_1_FRONTIER.agy.swarmPin, models.tiers.TIER_2_SPECIALIST.agy.swarmPin);
  assert.notEqual(models.tiers.TIER_1_FRONTIER.claude, models.tiers.TIER_2_SPECIALIST.claude);
});

test("models.json maps TIER_2_REVIEWER distinct from TIER_2_SPECIALIST on every harness (E7)", () => {
  const rev = models.tiers.TIER_2_REVIEWER;
  const spec = models.tiers.TIER_2_SPECIALIST;

  assert.equal(rev.agy.subagentModel, "flash");
  assert.notEqual(rev.agy.subagentModel, spec.agy.subagentModel);
  assert.notEqual(rev.agy.swarmPin, spec.agy.swarmPin);

  assert.equal(rev.claude, "opus");
  assert.notEqual(rev.claude, spec.claude);

  assert.equal(rev.codex.model, spec.codex.model);
  assert.equal(rev.codex.effort, "high");
  assert.notEqual(rev.codex.effort, spec.codex.effort);

  assert.notEqual(rev.byok, spec.byok);

  for (const harness of ["agy", "claude", "codex", "byok"]) {
    const warnings = [];
    const resolved = resolveHarnessModel(models, {}, { name: "spec-reviewer", tier: "TIER_2_REVIEWER" }, harness, { warnings });
    assert.ok(resolved !== null && resolved !== undefined, harness);
    assert.deepEqual(warnings, [], `default config must not warn on ${harness}`);
  }
});

test("resolveHarnessModel supports agy overrides (R2) and warns without blocking when reviewer collides with specialist", () => {
  // R2: roleOverrides quality-reviewer.agy.subagentModel = "inherit" preserves swarmPin and does not collide
  {
    const warnings = [];
    const swarmCfg = { models: { roleOverrides: { "quality-reviewer": { agy: { subagentModel: "inherit" } } } } };
    const resolved = resolveHarnessModel(models, swarmCfg, { name: "quality-reviewer", tier: "TIER_2_REVIEWER" }, "agy", { warnings });
    assert.deepEqual(resolved, { subagentModel: "inherit", swarmPin: models.tiers.TIER_2_REVIEWER.agy.swarmPin });
    assert.deepEqual(warnings, []);
  }

  // agy collision via subagentModel override
  {
    const warnings = [];
    const swarmCfg = { models: { roleOverrides: { "quality-reviewer": { agy: { subagentModel: "pro" } } } } };
    const resolved = resolveHarnessModel(models, swarmCfg, { name: "quality-reviewer", tier: "TIER_2_REVIEWER" }, "agy", { warnings });
    assert.deepEqual(resolved, { subagentModel: "pro", swarmPin: models.tiers.TIER_2_REVIEWER.agy.swarmPin });
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /Warning.*quality-reviewer.*agy.*TIER_2_SPECIALIST.*subagentModel="pro"/);
  }

  // agy collision via swarmPin override
  {
    const warnings = [];
    const swarmCfg = { models: { tiers: { TIER_2_REVIEWER: { agy: { swarmPin: models.tiers.TIER_2_SPECIALIST.agy.swarmPin } } } } };
    const resolved = resolveHarnessModel(models, swarmCfg, { name: "spec-reviewer", tier: "TIER_2_REVIEWER" }, "agy", { warnings });
    assert.equal(resolved.swarmPin, models.tiers.TIER_2_SPECIALIST.agy.swarmPin);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /swarmPin=/);
  }

  // claude collision via tier override and via specialist override
  {
    const warnings = [];
    const swarmCfg = { models: { tiers: { TIER_2_REVIEWER: { claude: "sonnet" } } } };
    const resolved = resolveHarnessModel(models, swarmCfg, { name: "spec-reviewer", tier: "TIER_2_REVIEWER" }, "claude", { warnings });
    assert.equal(resolved, "sonnet");
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /Warning.*claude.*TIER_2_SPECIALIST/);
  }
  {
    const warnings = [];
    const swarmCfg = { models: { tiers: { TIER_2_SPECIALIST: { claude: "opus" } } } };
    const resolved = resolveHarnessModel(models, swarmCfg, { name: "spec-reviewer", tier: "TIER_2_REVIEWER" }, "claude", { warnings });
    assert.equal(resolved, "opus");
    assert.equal(warnings.length, 1);
  }

  // codex: same model + same effort warns; different model + same effort does not warn
  {
    const warnings = [];
    const swarmCfg = { models: { tiers: { TIER_2_REVIEWER: { codex: { effort: "medium" } } } } };
    const resolved = resolveHarnessModel(models, swarmCfg, { name: "spec-reviewer", tier: "TIER_2_REVIEWER" }, "codex", { warnings });
    assert.deepEqual(resolved, { model: null, effort: "medium" });
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /Warning.*codex.*effort="medium"/);
  }
  {
    const warnings = [];
    const swarmCfg = { models: { tiers: { TIER_2_REVIEWER: { codex: { model: "o3", effort: "medium" } } } } };
    const resolved = resolveHarnessModel(models, swarmCfg, { name: "spec-reviewer", tier: "TIER_2_REVIEWER" }, "codex", { warnings });
    assert.deepEqual(resolved, { model: "o3", effort: "medium" });
    assert.deepEqual(warnings, []);
  }

  // byok collision warns and still returns overridden model
  {
    const warnings = [];
    const swarmCfg = { models: { tiers: { TIER_2_REVIEWER: { byok: models.tiers.TIER_2_SPECIALIST.byok } } } };
    const resolved = resolveHarnessModel(models, swarmCfg, { name: "spec-reviewer", tier: "TIER_2_REVIEWER" }, "byok", { warnings });
    assert.equal(resolved, models.tiers.TIER_2_SPECIALIST.byok);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /Warning.*byok/);
  }

  // security-agent roleOverride (codex high) does not falsely trigger reviewer collision
  {
    const warnings = [];
    const resolved = resolveHarnessModel(models, {}, { name: "security-agent", tier: "TIER_2_SPECIALIST" }, "codex", { warnings });
    assert.deepEqual(resolved, { model: null, effort: "high" });
    assert.deepEqual(warnings, []);
  }

  // onWarn callback and default stderr fallback both surface collision warnings
  {
    const seen = [];
    const swarmCfg = { models: { tiers: { TIER_2_REVIEWER: { claude: "sonnet" } } } };
    resolveHarnessModel(models, swarmCfg, { name: "spec-reviewer", tier: "TIER_2_REVIEWER" }, "claude", {
      onWarn: (msg) => seen.push(msg)
    });
    assert.equal(seen.length, 1);
    assert.match(seen[0], /Warning.*spec-reviewer.*TIER_2_SPECIALIST/);

    let stderrOut = "";
    const origWrite = process.stderr.write;
    process.stderr.write = (chunk) => {
      stderrOut += String(chunk);
      return true;
    };
    try {
      resolveHarnessModel(models, swarmCfg, { name: "spec-reviewer", tier: "TIER_2_REVIEWER" }, "claude");
    } finally {
      process.stderr.write = origWrite;
    }
    assert.match(stderrOut, /Warning.*spec-reviewer.*TIER_2_SPECIALIST/);
  }
});

test("agents/*.md declare tier only, drop unsupported model: frontmatter, and contain zero model names", () => {
  const agentsDir = path.join(root, "agents");
  const agents = loadAgents(agentsDir);
  assert.equal(agents.size, 9);
  for (const [name, agent] of agents.entries()) {
    assert.ok(models.tiers[agent.tier], `${name} invalid tier ${agent.tier}`);
    assert.doesNotMatch(agent.frontmatter, /^model\s*:/m, `${name} still has model: frontmatter`);
    const raw = fs.readFileSync(path.join(agentsDir, `${name}.md`), "utf8");
    assert.doesNotMatch(raw, /CAPABILITY_TIER:/, `${name} still has legacy HTML tier comment`);
    assert.doesNotMatch(raw, BANNED_MODEL_NAMES, `${name} contains hardcoded model name`);
  }
});

test("spec-reviewer and quality-reviewer declare readOnly, TIER_2_REVIEWER, strict owns, and safe commandAllowlist", () => {
  const agents = loadAgents(path.join(root, "agents"));
  const roleDefaults = loadRoleDefaults(root);
  const repoRoot = path.join(root, "__reviewer_virtual_repo__");

  for (const [name, expectedVerdictFile, heading] of [
    ["spec-reviewer", ".swarm/reviews/spec.md", "# Review: spec"],
    ["quality-reviewer", ".swarm/reviews/quality.md", "# Review: quality"]
  ]) {
    const agent = agents.get(name);
    assert.ok(agent, `${name} must exist in agents/`);
    assert.equal(agent.tier, "TIER_2_REVIEWER");
    assert.equal(agent.readOnly, true);
    assert.equal(agent.mainAgent, false);
    assert.equal(agent.subagent, true);
    assert.deepEqual(agent.tools, ["read_file", "write_file", "run_command"]);
    assert.deepEqual(agent.owns, [expectedVerdictFile]);
    assert.ok(Array.isArray(agent.commandAllowlist) && agent.commandAllowlist.length === 1);
    assert.ok(agent.body.includes(heading), `${name} body must document ${heading}`);
    assert.equal(agent.body.includes("check-plan"), false, `${name} body must not reference check-plan`);
    assert.equal(agent.body.includes("check-close"), false, `${name} body must not reference check-close`);
    assert.equal(agent.body.includes("Reviewed-Diff:"), false, `${name} body must not reference Reviewed-Diff:`);

    const state = {
      repoRoot,
      bundleRoot: root,
      active: true,
      roles: { sessions: { s1: { role: name } } },
      roleDefaults,
      config: {},
      presets: { serialize: false, heavyPatterns: [] },
      envRole: null
    };
    const run = (cmd) => evaluate({ sessionId: "s1", commands: [cmd], editPaths: [] }, state);

    for (const okCmd of [
      "git diff --stat",
      "git diff --numstat HEAD~1",
      "git log -n 5 --oneline",
      "git show HEAD:package.json",
      "git status --short",
      "git rev-parse --short HEAD"
    ]) {
      assert.equal(run(okCmd).verdict, "pass", `${name} should allow "${okCmd}"`);
    }

    for (const badCmd of [
      "npm test",
      "git commit -m test",
      "git checkout -- .",
      "git diff --output=.swarm/reviews/spec.md",
      'git diff "--output=.swarm/reviews/spec.md"',
      "git diff '--output=.swarm/reviews/spec.md'",
      'git diff "--output" .swarm/reviews/spec.md',
      "git diff > out.txt",
      "git show $(whoami)",
      'node -e "console.log(1)"',
      "node scripts/check-plan.mjs --plan docs/plans/task.md --json",
      'node "C:\\bundle\\scripts\\check-plan.mjs" --plan docs/plans/task.md',
      "node '/opt/swarm/scripts/check-plan.mjs' --plan docs/plans/task.md",
      "node scripts/check-close.mjs --fingerprint",
      'node "C:\\bundle\\scripts\\check-close.mjs" --repo "D:\\target repo" --fingerprint',
      'node scripts/check-close.mjs --json --repo "D:\\target repo" --fingerprint',
      "node '/opt/swarm/scripts/check-close.mjs' --fingerprint --repo . --json",
      `node "--eval=require('fs').rmSync('src',{recursive:true})//check-plan.mjs"`,
      "node '--eval=console.log(1)//check-plan.mjs'",
      "node --eval=1/check-plan.mjs",
      "node evil-check-plan.mjs",
      "node scripts/evil-check-plan.mjs",
      'node "scripts/evil-check-plan.mjs"',
      "node scripts/check-plan.mjs.bak",
      "node scripts/check-close.mjs",
      "node scripts/check-close.mjs --repo .",
      "node scripts/check-close.mjs --json",
      'node scripts/check-close.mjs --repo "foo --fingerprint bar"',
      "node scripts/check-close.mjs --repo 'foo --fingerprint bar'",
      "node scripts/check-close.mjs --repo --fingerprint",
      'node "--eval=1//check-close.mjs" --fingerprint',
      "node scripts/evil-check-close.mjs --fingerprint",
      "node scripts/check-close.mjs.bak --fingerprint",
      "node scripts/check-close.mjs --fingerprint --evil",
      "node scripts/check-close.mjs --fingerprint > .swarm/reviews/spec.md",
      "rm -rf src"
    ]) {
      assert.equal(run(badCmd).verdict, "deny", `${name} should deny "${badCmd}"`);
    }

    const editSrc = evaluate({ sessionId: "s1", commands: [], editPaths: [path.join(repoRoot, "src", "app.js")] }, state);
    assert.equal(editSrc.verdict, "deny", `${name} must not modify repo source files`);
  }
});

test("rules/AGENTS.md and spec/*.md contain zero hardcoded model names", () => {
  const docPaths = [
    path.join(root, "rules", "AGENTS.md"),
    ...fs.readdirSync(path.join(root, "spec")).filter((f) => f.endsWith(".md")).map((f) => path.join(root, "spec", f))
  ];
  for (const file of docPaths) {
    const raw = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(raw, BANNED_MODEL_NAMES, `${path.relative(root, file)} contains hardcoded model name`);
  }
});
