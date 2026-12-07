import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadAgents } from "../scripts/lib/agents.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const models = JSON.parse(fs.readFileSync(path.join(root, "models.json"), "utf8"));

export const BANNED_MODEL_NAMES =
  /\b(gemini-\d[\w-]*|claude-(?:opus|sonnet|haiku)[\w-]*|opus|sonnet|haiku|gpt-\d[\w.-]*|o[134]-mini|deepseek-[\w-]+|kimi-[\w-]+)\b/i;

test("models.json defines all 3 tiers across agy, claude, codex, and keeps L1 distinct from L2", () => {
  for (const tier of ["TIER_1_FRONTIER", "TIER_2_SPECIALIST", "TIER_3_FAST_CHEAP"]) {
    const entry = models.tiers[tier];
    assert.ok(entry, tier);
    assert.ok(["pro", "flash", "inherit"].includes(entry.agy.subagentModel), tier);
    assert.equal(typeof entry.agy.swarmPin, "string");
    assert.equal(typeof entry.claude, "string");
    assert.ok("model" in entry.codex && typeof entry.codex.effort === "string", tier);
  }
  assert.notEqual(models.tiers.TIER_1_FRONTIER.agy.swarmPin, models.tiers.TIER_2_SPECIALIST.agy.swarmPin);
  assert.notEqual(models.tiers.TIER_1_FRONTIER.claude, models.tiers.TIER_2_SPECIALIST.claude);
});

test("agents/*.md declare tier only, drop unsupported model: frontmatter, and contain zero model names", () => {
  const agentsDir = path.join(root, "agents");
  const agents = loadAgents(agentsDir);
  assert.equal(agents.size, 7);
  for (const [name, agent] of agents.entries()) {
    assert.ok(models.tiers[agent.tier], `${name} invalid tier ${agent.tier}`);
    assert.doesNotMatch(agent.frontmatter, /^model\s*:/m, `${name} still has model: frontmatter`);
    const raw = fs.readFileSync(path.join(agentsDir, `${name}.md`), "utf8");
    assert.doesNotMatch(raw, /CAPABILITY_TIER:/, `${name} still has legacy HTML tier comment`);
    assert.doesNotMatch(raw, BANNED_MODEL_NAMES, `${name} contains hardcoded model name`);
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
