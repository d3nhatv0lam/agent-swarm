import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { exportAdapters } from "../scripts/sync-adapters.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

const FORBIDDEN_PLAN02_TOKENS = ["Evidence:", "INCONCLUSIVE", "reviews/ui.md", "# Review: ui"];
const INV08_MODEL_NAME_RE = /gemini-|claude-|gpt-|opus|sonnet|haiku|carbon|neon|hydrogen/i;

const EDGE_CASE_GROUP_PATTERNS = [
  ["null/empty", /null\s*\/\s*empty/i],
  ["inclusive/exclusive boundaries", /inclusive\s*\/\s*exclusive boundaries/i],
  ["concurrency / duplicate submit", /concurrency\s*\/\s*duplicate submit/i],
  ["scale / large dataset", /scale\s*\/\s*large dataset/i],
  ["malformed / untrusted input", /malformed\s*\/\s*untrusted input/i],
  ["I/O / error recovery", /I\/O\s*\/\s*error recovery/i]
];

function countLines(raw) {
  return raw.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n").length;
}

function headerKeyRegex(key) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^[ \\t*-]*\\**${escaped}\\**\\s*:\\**\\s*(.*?)\\s*$`, "m");
}

function assertNoForbiddenPlan02Tokens(raw, label) {
  for (const token of FORBIDDEN_PLAN02_TOKENS) {
    assert.equal(raw.includes(token), false, `${label} must not contain Plan-02 token "${token}"`);
  }
}

test("TC-01: spec/{TASK,DESIGN,CONTRACTS,HANDOVER,CHECKPOINT,LESSONS}.template.md exist with required headings and keys verbatim", () => {
  const specs = [
    {
      file: "TASK.template.md",
      keys: ["Task-Id", "Lifecycle", "Design", "Contracts"],
      headings: ["## Plans", "## Checklist", "## Handovers"],
      literals: ["DRAFT", "READY", "IN_PROGRESS", "COMPLETED", "ARCHIVED", "CANCELLED"]
    },
    {
      file: "DESIGN.template.md",
      keys: [],
      headings: [
        "## Context",
        "## Goals & Non-Goals",
        "## Architecture",
        "## NFR & Data Scale",
        "## Edge-Case Review (6 Dimensions)",
        "## ADRs",
        "## Out of Scope"
      ],
      literals: []
    },
    {
      file: "CONTRACTS.template.md",
      keys: [],
      headings: ["## Invariants", "## Contracts"],
      literals: []
    },
    {
      file: "HANDOVER.template.md",
      keys: [],
      headings: [
        "## Summary",
        "## Completed (with proof)",
        "## Frozen Contracts & Invariants",
        "## Known Gaps & Deferred",
        "## Pitfalls & Lessons",
        "## Next Exact Action"
      ],
      literals: []
    },
    {
      file: "CHECKPOINT.template.md",
      keys: ["Run-State", "Current Phase", "Task-Id", "Plan-Id"],
      headings: [
        "# Checkpoint",
        "## Completed Lanes",
        "## Pending Lanes",
        "## Blockers / Decisions",
        "## Next Exact Action"
      ],
      literals: ["RUNNING", "IN_REVIEW", "PAUSED_HANDOFF", "BLOCKED_ESCALATED_TO_HUMAN"]
    },
    {
      file: "LESSONS.template.md",
      keys: [],
      headings: ["# Lessons Learned", "## [UI]", "## [NFR]", "## [Infra]", "## [Test]", "## [Plan]"],
      literals: []
    }
  ];

  for (const { file, keys, headings, literals } of specs) {
    const full = path.join(repoRoot, "spec", file);
    assert.equal(fs.existsSync(full), true, `spec/${file} must exist`);
    const raw = fs.readFileSync(full, "utf8").replace(/\r\n/g, "\n");
    assertNoForbiddenPlan02Tokens(raw, `spec/${file}`);

    for (const key of keys) {
      assert.match(raw, headerKeyRegex(key), `spec/${file} must declare header key "${key}"`);
    }
    for (const heading of headings) {
      const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      assert.match(raw, new RegExp(`^${escaped}$`, "m"), `spec/${file} must contain heading "${heading}"`);
    }
    for (const literal of literals) {
      assert.ok(raw.includes(literal), `spec/${file} must include "${literal}"`);
    }
  }
});

test("TC-02: spec/PLAN.template.md includes Plan Metadata (C-03), NFR & Performance Budget (C-04), 6 edge-case groups, and all 7 v2.1 headings", () => {
  const full = path.join(repoRoot, "spec", "PLAN.template.md");
  const raw = fs.readFileSync(full, "utf8").replace(/\r\n/g, "\n");
  assertNoForbiddenPlan02Tokens(raw, "spec/PLAN.template.md");

  for (const heading of [
    "## Plan Metadata",
    "## Objective",
    "## Acceptance Criteria",
    "## Scope / Lanes",
    "## Contracts",
    "## Test Matrix",
    "## NFR & Performance Budget",
    "## Out of Scope",
    "## Open Questions"
  ]) {
    const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    assert.match(raw, new RegExp(`^${escaped}$`, "m"), `spec/PLAN.template.md must contain heading "${heading}"`);
  }

  for (const key of ["Task-Folder", "Depends-On", "Parallel-Group", "Inherited-Invariants"]) {
    assert.match(raw, headerKeyRegex(key), `spec/PLAN.template.md must include C-03 key "${key}"`);
  }

  for (const key of ["Expected Data Scale", "Performance Budget", "Verification Layer"]) {
    assert.match(raw, headerKeyRegex(key), `spec/PLAN.template.md must include C-04 key "${key}"`);
  }

  for (const [label, re] of EDGE_CASE_GROUP_PATTERNS) {
    assert.match(raw, re, `spec/PLAN.template.md must list edge-case group "${label}"`);
  }
});

test("TC-03: spec/SWARM_SPEC.md section 3 defines Handover Brief, Exit Record, Decision-Change Entry, Checkpoint/Pause/Lessons, and C-08 Verdict block", () => {
  const full = path.join(repoRoot, "spec", "SWARM_SPEC.md");
  const raw = fs.readFileSync(full, "utf8").replace(/\r\n/g, "\n");

  assert.match(raw, /^### Input Handover Brief\b/m);
  assert.match(raw, /^### Output Exit Record\b/m);
  assert.match(raw, /^### Decision-Change Entry\b/m);
  assert.match(raw, /^### .*Checkpoint.*Pause.*Boundary/mi);
  assert.match(raw, /^### .*Lessons/mi);

  for (const label of [
    "READ FIRST:",
    "INVARIANTS (MUST NOT BREAK):",
    "GAPS:",
    "LESSONS:",
    "DOWNSTREAM:",
    "[pivot]"
  ]) {
    assert.ok(raw.includes(label), `spec/SWARM_SPEC.md must contain "${label}"`);
  }

  // C-08 Verdict File block
  assert.match(raw, /^### Verdict File\b/m);
  assert.ok(raw.includes("# Review: spec | quality"), "spec/SWARM_SPEC.md must keep Verdict File header");
  assert.ok(raw.includes("Verdict: PASS | FAIL | INCONCLUSIVE | SKIPPED"), "spec/SWARM_SPEC.md must list C-08 Verdict values");
  assert.ok(raw.includes("Evidence:"), "spec/SWARM_SPEC.md must include Evidence: block");
  assert.ok(raw.includes("Reviewed-Diff: sha256:"), "spec/SWARM_SPEC.md must keep Reviewed-Diff sha256 line");
});

test("TC-04: every agents/*.md is <= 90 lines, includes C-06 LESSONS:/DOWNSTREAM:, role-specific anchors, and C-08 review tokens", () => {
  const agentsDir = path.join(repoRoot, "agents");
  const files = fs.readdirSync(agentsDir).filter((f) => f.endsWith(".md")).sort();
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

  const contents = new Map();
  for (const file of files) {
    const raw = fs.readFileSync(path.join(agentsDir, file), "utf8");
    const lines = countLines(raw);
    assert.ok(lines <= 90, `agents/${file} has ${lines} lines (budget <= 90)`);
    assert.ok(raw.includes("LESSONS:"), `agents/${file} must include "LESSONS:"`);
    assert.ok(raw.includes("DOWNSTREAM:"), `agents/${file} must include "DOWNSTREAM:"`);
    contents.set(file, raw);
  }

  for (const reviewerFile of ["spec-reviewer.md", "quality-reviewer.md", "ui-agent.md"]) {
    const raw = contents.get(reviewerFile);
    assert.ok(raw.includes("Evidence:"), `agents/${reviewerFile} must include "Evidence:"`);
    assert.ok(raw.includes("INCONCLUSIVE"), `agents/${reviewerFile} must include "INCONCLUSIVE"`);
  }

  const codeAgent = contents.get("code-agent.md");
  assert.ok(codeAgent.includes("Root Cause"), "agents/code-agent.md must include Root Cause");
  assert.ok(codeAgent.includes("Receiving Code Review"), "agents/code-agent.md must include Receiving Code Review");

  const qualityReviewer = contents.get("quality-reviewer.md");
  assert.ok(
    qualityReviewer.includes("NFR & Scale Static Audit"),
    "agents/quality-reviewer.md must include NFR & Scale Static Audit"
  );

  const specReviewer = contents.get("spec-reviewer.md");
  for (const [label, re] of EDGE_CASE_GROUP_PATTERNS) {
    assert.match(specReviewer, re, `agents/spec-reviewer.md must include edge-case group "${label}"`);
  }
  assert.ok(specReviewer.includes("Anti-False-Green"), "agents/spec-reviewer.md must include Anti-False-Green");

  const uiAgent = contents.get("ui-agent.md");
  assert.ok(uiAgent.includes("ui-audit"), "agents/ui-agent.md must reference ui-audit");
  assert.ok(uiAgent.includes("BLOCKER"), "agents/ui-agent.md must include BLOCKER");

  const testAgent = contents.get("test-agent.md");
  assert.ok(testAgent.includes("Verification Layer"), "agents/test-agent.md must include Verification Layer");
});

test("TC-05: all 5 skills/*/SKILL.md have valid frontmatter, line budgets, zero model names (INV-08), and no /grill-me in plan-intake", () => {
  const expectedSkills = [
    { name: "agent-swarm", maxLines: null },
    { name: "plan-intake", maxLines: null },
    { name: "brainstorm", maxLines: 80 },
    { name: "nfr-audit", maxLines: 120 },
    { name: "ui-audit", maxLines: 120 }
  ];

  for (const { name, maxLines } of expectedSkills) {
    const skillPath = path.join(repoRoot, "skills", name, "SKILL.md");
    assert.equal(fs.existsSync(skillPath), true, `skills/${name}/SKILL.md must exist`);
    const raw = fs.readFileSync(skillPath, "utf8");
    const fm = raw.match(/^---\r?\n([\s\S]+?)\r?\n---\r?\n([\s\S]*)$/);
    assert.ok(fm, `skills/${name}/SKILL.md must start with valid YAML frontmatter`);
    assert.match(fm[1], new RegExp(`^name:\\s*${name}\\s*$`, "m"), `skills/${name}/SKILL.md name must match folder`);
    assert.match(fm[1], /^description:\s*\S+/m, `skills/${name}/SKILL.md must have non-empty description`);

    if (maxLines !== null) {
      const lines = countLines(raw);
      assert.ok(lines <= maxLines, `skills/${name}/SKILL.md has ${lines} lines (budget <= ${maxLines})`);
    }

    assert.doesNotMatch(
      raw,
      INV08_MODEL_NAME_RE,
      `skills/${name}/SKILL.md must contain zero model names (INV-08)`
    );
    if (name === "ui-audit" || name === "nfr-audit") {
      assert.ok(raw.includes("Evidence:"), `skills/${name}/SKILL.md must include "Evidence:"`);
      assert.ok(raw.includes("INCONCLUSIVE"), `skills/${name}/SKILL.md must include "INCONCLUSIVE"`);
    }
  }

  const planIntake = fs.readFileSync(path.join(repoRoot, "skills", "plan-intake", "SKILL.md"), "utf8");
  assert.doesNotMatch(planIntake, /\/grill-me/, "skills/plan-intake/SKILL.md must not delegate to /grill-me");
});

test("TC-15: prompt/doc anchors preserve C-08 Verdict fence, ui-agent frontmatter, generic AGENTS.md ui-agent line, and rules/AGENTS.md ui.md mention", (t) => {
  const expectedC08Fence = [
    "# Review: spec | quality | ui",
    "Verdict: PASS | FAIL | INCONCLUSIVE | SKIPPED",
    "Reason: <one line; required for FAIL, INCONCLUSIVE, SKIPPED>",
    "Findings:",
    "- [Critical|Important|Minor] <path:line> — <fact>",
    "Evidence:",
    "- <`cmd` -> exit N | artifact .swarm/artifacts/<file> | path:line>",
    "Reviewed-Diff: sha256:<hex from `check-close.mjs --fingerprint`>"
  ].join("\n");

  const specRaw = fs.readFileSync(path.join(repoRoot, "spec", "SWARM_SPEC.md"), "utf8").replace(/\r\n/g, "\n");
  const verdictBlock = specRaw.match(/^### Verdict File[^\n]*\n[\s\S]*?```[^\n]*\n([\s\S]*?)\n```/m);
  assert.ok(verdictBlock, "spec/SWARM_SPEC.md must contain a fenced block under ### Verdict File");
  assert.equal(verdictBlock[1].trim(), expectedC08Fence);

  for (const rel of [
    "agents/spec-reviewer.md",
    "agents/quality-reviewer.md",
    "agents/ui-agent.md",
    "skills/ui-audit/SKILL.md",
    "skills/nfr-audit/SKILL.md"
  ]) {
    const raw = fs.readFileSync(path.join(repoRoot, rel), "utf8");
    assert.ok(raw.includes("Evidence:"), `${rel} must contain "Evidence:"`);
    assert.ok(raw.includes("INCONCLUSIVE"), `${rel} must contain "INCONCLUSIVE"`);
  }

  const uiAgent = fs.readFileSync(path.join(repoRoot, "agents", "ui-agent.md"), "utf8").replace(/\r\n/g, "\n");
  const uiFm = uiAgent.match(/^---\n([\s\S]+?)\n---\n/);
  assert.ok(uiFm, "agents/ui-agent.md must have YAML frontmatter");
  assert.match(uiFm[1], /write_file/, "agents/ui-agent.md frontmatter must grant write_file");
  assert.match(uiFm[1], /\.swarm\/reviews\/ui\.md/, "agents/ui-agent.md frontmatter must own .swarm/reviews/ui.md");
  assert.ok(uiAgent.includes("BLOCKER"), "agents/ui-agent.md must keep BLOCKER");

  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-tc15-"));
  t.after(() => fs.rmSync(outDir, { recursive: true, force: true }));
  const genericRes = exportAdapters({ target: "generic", outDir, bundleRoot: repoRoot });
  const genericAgents = fs.readFileSync(genericRes.agentsMd, "utf8");
  assert.ok(genericAgents.includes("`ui-agent`"), "generic AGENTS.md block must contain `ui-agent`");
  assert.ok(genericAgents.includes(".swarm/reviews/ui.md"), "generic AGENTS.md block must contain .swarm/reviews/ui.md");

  const rulesRaw = fs.readFileSync(path.join(repoRoot, "rules", "AGENTS.md"), "utf8");
  assert.ok(rulesRaw.includes("ui.md"), "rules/AGENTS.md must mention ui.md");
});
