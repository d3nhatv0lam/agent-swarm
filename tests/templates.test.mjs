import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { exportAdapters } from "../scripts/sync-adapters.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const INV08_MODEL_NAME_RE = /gemini-|claude-|gpt-|opus|sonnet|haiku|carbon|neon|hydrogen/i;

function countLines(raw) {
  return raw.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n").length;
}

test("TC-01: core spec templates exist with expected headings", () => {
  for (const [file, headings] of [
    ["DESIGN.template.md", ["## Context", "## Architecture", "## ADRs", "## Out of Scope"]],
    ["CONTRACTS.template.md", ["## Invariants", "## Contracts"]],
    ["HANDOVER.template.md", ["## Summary", "## Pitfalls & Lessons", "## Next Exact Action"]],
    ["LESSONS.template.md", ["# Lessons Learned", "## [UI]", "## [NFR]", "## [Infra]", "## [Test]", "## [Plan]"]],
    ["PLAN.template.md", ["## Objective", "## Acceptance Criteria", "## Scope / Lanes", "## Contracts", "## Test Matrix", "## Out of Scope"]]
  ]) {
    const raw = fs.readFileSync(path.join(repoRoot, "spec", file), "utf8").replace(/\r\n/g, "\n");
    for (const h of headings) {
      assert.ok(raw.includes(h), `spec/${file} missing "${h}"`);
    }
  }
});

test("TC-04: all 8 v3 agents/*.md are concise (<= 90 lines) and review prompts document Evidence and INCONCLUSIVE", () => {
  const agentsDir = path.join(repoRoot, "agents");
  const files = fs.readdirSync(agentsDir).filter((f) => f.endsWith(".md")).sort();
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

  for (const file of files) {
    const raw = fs.readFileSync(path.join(agentsDir, file), "utf8");
    assert.ok(countLines(raw) <= 90, `agents/${file} exceeds 90 lines`);
    assert.doesNotMatch(raw, /TIER_|fast-executor|SHARED_MEMORY|run-locked|check-(?:plan|task|close)/);
  }

  for (const reviewerFile of ["spec-reviewer.md", "quality-reviewer.md", "security-agent.md", "ui-agent.md"]) {
    const raw = fs.readFileSync(path.join(agentsDir, reviewerFile), "utf8");
    assert.ok(raw.includes("Evidence:"), `agents/${reviewerFile} missing Evidence:`);
    assert.ok(raw.includes("INCONCLUSIVE"), `agents/${reviewerFile} missing INCONCLUSIVE`);
    assert.ok(raw.includes(".swarm/current/reviews/"), `agents/${reviewerFile} missing v3 review path`);
  }
});

test("TC-05: all 5 skills/*/SKILL.md have valid frontmatter, zero model names, and no /grill-me in d3n-plan-intake", () => {
  for (const { name, maxLines } of [
    { name: "agent-swarm", maxLines: 80 },
    { name: "d3n-plan-intake", maxLines: null },
    { name: "d3n-brainstorm", maxLines: 80 },
    { name: "d3n-nfr-audit", maxLines: 120 },
    { name: "d3n-ui-audit", maxLines: 120 }
  ]) {
    const raw = fs.readFileSync(path.join(repoRoot, "skills", name, "SKILL.md"), "utf8");
    const fm = raw.match(/^---\r?\n([\s\S]+?)\r?\n---\r?\n([\s\S]*)$/);
    assert.ok(fm, `skills/${name}/SKILL.md missing frontmatter`);
    assert.match(fm[1], new RegExp(`^name:\\s*${name}\\s*$`, "m"));
    assert.match(fm[1], /^description:\s*\S+/m);
    if (maxLines !== null) {
      assert.ok(countLines(raw) <= maxLines, `skills/${name}/SKILL.md exceeds ${maxLines} lines`);
    }
    assert.doesNotMatch(raw, INV08_MODEL_NAME_RE, `skills/${name}/SKILL.md contains model name`);
  }
  const planIntake = fs.readFileSync(path.join(repoRoot, "skills", "d3n-plan-intake", "SKILL.md"), "utf8");
  assert.doesNotMatch(planIntake, /\/grill-me/);
});

test("TC-15: generic AGENTS.md export references v3 review paths and ui-agent", (t) => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-tc15-"));
  t.after(() => fs.rmSync(outDir, { recursive: true, force: true }));
  const genericRes = exportAdapters({ target: "generic", outDir, bundleRoot: repoRoot });
  const genericAgents = fs.readFileSync(genericRes.agentsMd, "utf8");
  assert.ok(genericAgents.includes("`ui-agent`"));
  assert.ok(genericAgents.includes(".swarm/current/reviews/<kind>.md"));
  assert.doesNotMatch(genericAgents, /run-locked|detect-presets|fast-executor/);
});
