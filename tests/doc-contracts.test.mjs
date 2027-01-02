// Doc-sourced contract tests for Claude Code & Codex CLI (v2.1, E2/E12).
// Fixtures are explicitly labelled UNVERIFIED until live fixtures captured via
// `scripts/hook-selftest.mjs --harness claude|codex` land in tests/fixtures/<harness>/.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { normalize } from "../scripts/lib/normalize.mjs";
import { decide, render } from "../scripts/lib/run-hook.mjs";
import { relativeTo } from "../scripts/lib/glob.mjs";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));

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
  spawnSync("git", ["init", "-q", root]);
  const currentDir = path.join(root, ".swarm", "current");
  fs.mkdirSync(path.join(currentDir, "reviews"), { recursive: true });
  const run = JSON.parse(
    fs.readFileSync(new URL("./v3/fixtures/run.valid.json", import.meta.url), "utf8")
  );
  run.status = "ACTIVE";
  run.owner.harness = harness;
  run.tasks = [
    {
      id: "t-code",
      role: "code-agent",
      globs: ["src/**"],
      weight: "normal",
      deps: [],
      state: "running",
      attempts: 0,
      quotaRetries: 0,
      history: []
    }
  ];
  fs.writeFileSync(path.join(currentDir, "run.json"), `${JSON.stringify(run, null, 2)}\n`, "utf8");
  const prefix = harness === "claude" ? "claude" : "codex";
  fs.writeFileSync(
    path.join(currentDir, "sessions.json"),
    JSON.stringify({
      sessions: {
        [`${prefix}-code-001`]: { role: "code-agent" },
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

test("TC-10: README.md documents v3 CLI, config.json, models.json, skills, and names no deleted scripts", () => {
  const readme = fs.readFileSync(new URL("../README.md", import.meta.url), "utf8");

  for (const [label, re] of [
    ["d3n-swarm", /d3n-swarm/],
    ["run.json", /run\.json/],
    ["config.json", /\.swarm\/config\.json/],
    ["models.json", /models\.json/],
    ["LESSONS.md", /LESSONS\.md/],
    ["claude", /claude/i],
    ["codex", /codex/i],
    ["agy", /agy|antigravity/i],
    ["d3n-brainstorm", /d3n-brainstorm/],
    ["d3n-nfr-audit", /d3n-nfr-audit/],
    ["d3n-ui-audit", /d3n-ui-audit/],
    ["d3n-ui-design", /d3n-ui-design/],
    ["d3n-light", /d3n-light/],
    ["d3n-test-audit", /d3n-test-audit/]
  ]) {
    assert.match(readme, re, `README.md must document ${label}`);
  }

  for (const removed of ["check-plan.mjs", "check-task.mjs", "check-close.mjs", "run-locked.mjs", "detect-presets.mjs", "resume.mjs", "archive-run.mjs", "worktree.mjs", "fast-executor"]) {
    assert.equal(readme.includes(removed), false, `README.md must not reference deleted "${removed}"`);
  }
});

test("tracked files name no real home folder", () => {
  // Invented names used by fixtures and tests.
  const allowed = new Set(["me", "dev", "bob", "carol", "dave"]);
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: REPO_ROOT, encoding: "utf8" }).split("\0").filter(Boolean);
  assert.ok(files.length > 0);
  const found = [];
  for (const file of files) {
    const abs = path.join(REPO_ROOT, file);
    if (!fs.statSync(abs, { throwIfNoEntry: false })?.isFile()) continue;
    for (const [match, name] of fs.readFileSync(abs, "utf8").matchAll(/(?:\/home|\/Users|\b[a-z]:[\\/]+Users)[\\/]+([a-z0-9][\w.-]*)/gi)) {
      if (!allowed.has(name.toLowerCase())) found.push(`${file}: ${match}`);
    }
  }
  assert.deepEqual(found, []);
});
