import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadAgents, loadRoleDefaults } from "../scripts/lib/agents.mjs";
import { guardV3 } from "../scripts/lib/guard-v3.mjs";
import { loadModels } from "../scripts/lib/models.mjs";
import { resolveRun } from "../scripts/lib/run.mjs";
import { makeTempRepo, makeTestFirstRepo, makePlanObject, runSwarmCli, seedRed } from "./v3/helpers.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const models = loadModels(root);

export const BANNED_MODEL_NAMES =
  /\b(gemini-\d[\w-]*|claude-(?:opus|sonnet|haiku)[\w-]*|opus|sonnet|haiku|gpt-\d[\w.-]*|o[134]-mini|deepseek-[\w-]+|kimi-[\w-]+)\b/i;

test("models.json defines v3 weights, reviewer, and orchestrator lists with no legacy tiers", () => {
  const rawModels = JSON.parse(fs.readFileSync(path.join(root, "models.json"), "utf8"));
  assert.equal(rawModels.schema, "d3n-swarm/models@1");
  assert.equal("tiers" in rawModels, false);
  assert.equal("roleOverrides" in rawModels, false);
  for (const w of ["heavy", "normal", "light"]) {
    assert.ok(Array.isArray(models.weights[w]) && models.weights[w].length >= 1, w);
  }
  assert.ok(Array.isArray(models.reviewer) && models.reviewer.length >= 1);
  assert.ok(Array.isArray(models.orchestrator) && models.orchestrator.length >= 1);
});

test("agents/*.md contain the 8 v3 roles, no tier/model frontmatter, and zero model names", () => {
  const agentsDir = path.join(root, "agents");
  const agents = loadAgents(agentsDir);
  assert.deepEqual(
    [...agents.keys()].sort(),
    [
      "code-agent",
      "docs-agent",
      "orchestrator",
      "quality-reviewer",
      "security-agent",
      "spec-reviewer",
      "test-agent",
      "ui-agent"
    ]
  );
  for (const [name, agent] of agents.entries()) {
    assert.equal(agent.tier, null, `${name} must not declare legacy tier`);
    assert.doesNotMatch(agent.frontmatter, /^model\s*:/m, `${name} must not have model: frontmatter`);
    const raw = fs.readFileSync(path.join(agentsDir, `${name}.md`), "utf8");
    assert.doesNotMatch(raw, /TIER_/, `${name} must not reference TIER_`);
    assert.doesNotMatch(raw, BANNED_MODEL_NAMES, `${name} contains hardcoded model name`);
  }
});

test("spec-reviewer and quality-reviewer declare readOnly, v3 verdict paths, and safe commandAllowlist under guardV3", (t) => {
  const agents = loadAgents(path.join(root, "agents"));
  const roleDefaults = loadRoleDefaults(root);
  assert.ok(roleDefaults["spec-reviewer"]?.readOnly === true);
  assert.ok(roleDefaults["quality-reviewer"]?.readOnly === true);

  const plan = makePlanObject({
    id: "01-demo",
    tasks: [{ id: "t-code", role: "code-agent", globs: ["src/**"], weight: "normal", deps: [], acs: ["AC-1"] }]
  });
  const ctx = makeTestFirstRepo(t, { plan });
  const started = runSwarmCli(["start", ctx.planRelDir, "--as", "claude", "--json"], { cwd: ctx.repoRoot });
  assert.equal(started.status, 0, started.stdout || started.stderr);
  seedRed(ctx.repoRoot, started.json.token);
  const paths = resolveRun(ctx.repoRoot);

  for (const [name, expectedVerdictFile, heading] of [
    ["spec-reviewer", ".swarm/current/reviews/spec.md", "# Review: spec"],
    ["quality-reviewer", ".swarm/current/reviews/quality.md", "# Review: quality"]
  ]) {
    const agent = agents.get(name);
    assert.ok(agent, `${name} must exist`);
    assert.equal(agent.readOnly, true);
    assert.deepEqual(agent.tools, ["read_file", "write_file", "run_command"]);
    assert.deepEqual(agent.owns, [expectedVerdictFile]);
    assert.ok(agent.body.includes(heading));

    const run = (cmd) =>
      guardV3(
        { harness: "claude", agentType: name, isSubagent: true, repoRoot: ctx.repoRoot, commands: [cmd], editPaths: [] },
        { paths, bundleRoot: root, env: {} }
      );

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
      "git diff --output=.swarm/current/reviews/spec.md",
      'git diff "--output=.swarm/current/reviews/spec.md"',
      "git diff > out.txt",
      "git show $(whoami)",
      'node -e "console.log(1)"',
      "rm -rf src"
    ]) {
      assert.equal(run(badCmd).verdict, "deny", `${name} should deny "${badCmd}"`);
    }

    const editSrc = guardV3(
      {
        harness: "claude",
        agentType: name,
        isSubagent: true,
        repoRoot: ctx.repoRoot,
        commands: [],
        editPaths: [path.join(ctx.repoRoot, "src", "app.js")]
      },
      { paths, bundleRoot: root, env: {} }
    );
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
