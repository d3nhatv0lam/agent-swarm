// Doc-sourced contract tests for Claude Code & Codex CLI (v2.1, E2/E12).
// Fixtures are explicitly labelled UNVERIFIED until live fixtures captured via
// `scripts/hook-selftest.mjs --harness claude|codex` land in tests/fixtures/<harness>/.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalize } from "../scripts/lib/normalize.mjs";
import { decide, render } from "../scripts/lib/run-hook.mjs";
import { relativeTo } from "../scripts/lib/glob.mjs";

const FIXTURES = [
  { harness: "claude", url: new URL("./fixtures/claude/doc-sourced-contracts.json", import.meta.url), expectedHost: "docs.anthropic.com" },
  { harness: "codex", url: new URL("./fixtures/codex/doc-sourced-contracts.json", import.meta.url), expectedHost: "developers.openai.com" }
];

function hydrateTokens(value, repoRoot) {
  if (typeof value === "string") {
    return value.replaceAll("<REPO>", repoRoot);
  }
  if (Array.isArray(value)) return value.map((v) => hydrateTokens(v, repoRoot));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, hydrateTokens(v, repoRoot)]));
  }
  return value;
}

function activeContractRepo(t, harness) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `swarm-doc-${harness}-`));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, ".swarm"), { recursive: true });
  fs.writeFileSync(path.join(root, ".swarm", "SHARED_MEMORY.md"), "- **Status:** `ACTIVE`\n", "utf8");
  const prefix = harness === "claude" ? "claude" : "codex";
  fs.writeFileSync(
    path.join(root, ".swarm", "roles.json"),
    JSON.stringify({
      sessions: {
        [`${prefix}-code-001`]: { role: "code-agent", owns: ["src/**"] },
        [`${prefix}-spec-001`]: { role: "spec-reviewer" }
      }
    }),
    "utf8"
  );
  return root;
}

for (const { harness, url, expectedHost } of FIXTURES) {
  test(`${harness}: doc-sourced fixture carries UNVERIFIED label, official source URL, and date header`, () => {
    const doc = JSON.parse(fs.readFileSync(url, "utf8"));
    assert.equal(doc.harness, harness);
    assert.equal(doc.status, "UNVERIFIED", `${harness} fixture must stay UNVERIFIED until live probe lands`);
    assert.match(doc.source, new RegExp(`^https://${expectedHost.replace(/\./g, "\\.")}/`));
    assert.match(doc.docDate, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(doc.note, /UNVERIFIED/);
    assert.match(doc.note, /hook-selftest\.mjs/);
    assert.ok(Array.isArray(doc.samples) && doc.samples.length >= 6);
  });

  test(`${harness}: doc-sourced contract samples pass normalize, decide, and harness render`, (t) => {
    const doc = JSON.parse(fs.readFileSync(url, "utf8"));
    const repoRoot = activeContractRepo(t, harness);

    for (const sample of doc.samples) {
      const payload = hydrateTokens(sample.payload, repoRoot);
      const env = { CLAUDE_PROJECT_DIR: "", ...hydrateTokens(sample.env ?? {}, repoRoot) };

      const ctx = normalize(harness, payload, env);
      assert.equal(ctx.harness, harness, sample.id);
      if (sample.expectNormalize.event !== undefined) {
        assert.equal(ctx.event, sample.expectNormalize.event, sample.id);
      }
      if (sample.expectNormalize.sessionId !== undefined) {
        assert.equal(ctx.sessionId, sample.expectNormalize.sessionId, sample.id);
      }
      if (sample.expectNormalize.rootSessionId !== undefined) {
        assert.equal(ctx.rootSessionId, sample.expectNormalize.rootSessionId, sample.id);
      }
      if (sample.expectNormalize.agentId !== undefined) {
        assert.equal(ctx.agentId, sample.expectNormalize.agentId, sample.id);
      }
      if (sample.expectNormalize.agentType !== undefined) {
        assert.equal(ctx.agentType, sample.expectNormalize.agentType, sample.id);
      }
      if (sample.expectNormalize.isSubagent !== undefined) {
        assert.equal(ctx.isSubagent, sample.expectNormalize.isSubagent, sample.id);
      }
      if (sample.expectNormalize.toolName !== undefined) {
        assert.equal(ctx.toolName, sample.expectNormalize.toolName, sample.id);
      }
      if (sample.expectNormalize.commands !== undefined) {
        assert.deepEqual(ctx.commands, sample.expectNormalize.commands, sample.id);
      }
      if (sample.expectNormalize.editPaths !== undefined) {
        assert.deepEqual(ctx.editPaths, sample.expectNormalize.editPaths, sample.id);
      }
      if (sample.expectNormalize.editRelPaths !== undefined) {
        const rels = ctx.editPaths.map((p) => relativeTo(p, repoRoot));
        assert.deepEqual(rels, sample.expectNormalize.editRelPaths, sample.id);
      }

      const decision = decide(harness, JSON.stringify(payload), { env });
      assert.equal(decision.verdict, sample.expectVerdict, `${harness}/${sample.id}: ${decision.reason}`);
      if (sample.expectReasonMatch) {
        assert.match(decision.reason, new RegExp(sample.expectReasonMatch, "i"), `${harness}/${sample.id}`);
      }

      const wire = render(harness, decision);
      if (sample.expectVerdict === "pass") {
        assert.equal(wire.exitCode, 0, sample.id);
        assert.equal(wire.stdout, "", sample.id);
        assert.equal(wire.stderr, "", sample.id);
      } else if (harness === "claude") {
        assert.equal(wire.exitCode, 0, sample.id);
        assert.equal(wire.stderr, "", sample.id);
        const out = JSON.parse(wire.stdout);
        assert.equal(out.hookSpecificOutput.hookEventName, "PreToolUse", sample.id);
        assert.equal(out.hookSpecificOutput.permissionDecision, "deny", sample.id);
        assert.match(out.hookSpecificOutput.permissionDecisionReason, /\[agent-swarm\]/, sample.id);
      } else {
        assert.equal(wire.exitCode, 2, sample.id);
        assert.equal(wire.stdout, "", sample.id);
        assert.match(wire.stderr, /\[agent-swarm\]/, sample.id);
      }
    }
  });
}

test("TC-10: README.md documents Spine-First / worktree lanes, Two-Stage Plan Gate, and models.json per-harness routing", () => {
  const readmePath = new URL("../README.md", import.meta.url);
  const readme = fs.readFileSync(readmePath, "utf8");

  // Shared-file Spine-First workflow & optional (worktree) escape hatch
  assert.match(readme, /spine-first/i, "README.md should document Spine-First shared-file workflow");
  assert.match(readme, /worktree/i, "README.md should document optional worktree escape hatch");

  // Two-Stage Plan Gate (check-plan.mjs + Phase-0 spec-reviewer plan-audit + requireAudit)
  assert.match(readme, /two-stage|plan-audit/i, "README.md should document Two-Stage Plan Gate / plan-audit");
  assert.match(readme, /check-plan\.mjs/, "README.md should reference check-plan.mjs");
  assert.match(readme, /spec-reviewer/i, "README.md should reference spec-reviewer plan audit");
  assert.match(readme, /requireAudit/, "README.md should document optional plan.requireAudit");

  // Multi-harness models.json routing & .swarm/swarm.config.json overrides
  assert.match(readme, /models\.json/, "README.md should document models.json");
  assert.match(readme, /swarm\.config\.json/, "README.md should document .swarm/swarm.config.json overrides");
  assert.match(readme, /claude/i, "README.md should mention Claude harness mapping");
  assert.match(readme, /codex/i, "README.md should mention Codex harness mapping");
  assert.match(readme, /agy|antigravity/i, "README.md should mention Antigravity harness mapping");
});

test("TC-10 (v2.2): README.md documents task folders, composable skills, Companion Skills, Exit Record, LESSONS.md, and check-plan is READY for legacy + v2.2 plans", () => {
  const repoRoot = fileURLToPath(new URL("..", import.meta.url));
  const readme = fs.readFileSync(path.join(repoRoot, "README.md"), "utf8");

  for (const [label, re] of [
    ["docs/tasks/", /docs\/tasks\//],
    ["brainstorm", /brainstorm/],
    ["nfr-audit", /nfr-audit/],
    ["ui-audit", /ui-audit/],
    ["Companion Skills", /Companion Skills/i],
    ["Exit Record", /Exit Record/],
    ["LESSONS.md", /LESSONS\.md/]
  ]) {
    assert.match(readme, re, `README.md must document ${label}`);
  }

  const checkPlanCli = path.join(repoRoot, "scripts", "check-plan.mjs");
  const plansToVerify = [
    "docs/plans/2026-12-12-agent-swarm-v2.1.md",
    "docs/plans/2026-12-13-self-host-evolve.md",
    "docs/plans/2026-12-14-feedback-hardening-and-docs.md",
    "docs/plans/2026-12-14-npx-installer-skills-bridge.md",
    "docs/tasks/2026-12-18-agent-swarm-v2.2/plans/01-prompts-docs-skills.md",
    "docs/tasks/2026-12-18-agent-swarm-v2.2/plans/02-code-gates.md",
    "docs/tasks/2026-12-18-agent-swarm-v2.2/plans/03-runtime-continuity.md"
  ];

  for (const rel of plansToVerify) {
    const res = spawnSync(process.execPath, ["--throw-deprecation", checkPlanCli, "--repo", repoRoot, "--plan", rel, "--json"], {
      encoding: "utf8"
    });
    assert.equal(res.status, 0, `${rel} check-plan exit ${res.status}: ${res.stdout} ${res.stderr}`);
    const js = JSON.parse(res.stdout);
    assert.deepEqual(
      Object.keys(js).sort(),
      ["criteria", "missing", "openQuestions", "plan", "ready", "scopeFiles", "suggestSingleAgent"],
      `${rel} must preserve 7-key JSON shape (INV-02)`
    );
    assert.equal(js.ready, true, `${rel} must be READY`);
    assert.deepEqual(js.missing, [], `${rel} must have no missing items`);
    assert.equal(js.openQuestions, 0, `${rel} must have 0 open questions`);
  }
});
