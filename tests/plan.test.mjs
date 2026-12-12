import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyzePlan, resolvePlanPath, SECTIONS, splitSections } from "../scripts/lib/plan.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const cli = path.join(repoRoot, "scripts", "check-plan.mjs");

const READY_PLAN = `# Plan: demo

## Objective
Add day filter.

## Acceptance Criteria
- [ ] \`npm test\` green
- [ ] TC-01 covers empty input
- [x] contract frozen
- [ ] docs updated

## Scope / Lanes
- \`src/engine.mjs\` — code
- \`tests/engine.test.mjs\` — test
- \`README.md\` — docs

## Contracts
- \`filterByDay(list, day)\` returns new array.

## Test Matrix
- TC-01: empty list -> []

## Out of Scope
UI changes.

## Open Questions
None.
`;

function makeRepo(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-plan-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return root;
}

function run(args) {
  return spawnSync(process.execPath, ["--throw-deprecation", cli, ...args], { encoding: "utf8" });
}

test("ready plan: all sections, counts criteria and scope files", () => {
  const r = analyzePlan(READY_PLAN);
  assert.deepEqual(r.missing, []);
  assert.equal(r.ready, true);
  assert.equal(r.criteria, 4);
  assert.equal(r.scopeFiles, 3);
  assert.equal(r.openQuestions, 0);
  assert.equal(r.suggestSingleAgent, false);
});

test("missing and empty sections are reported; Out of Scope never satisfies Scope", () => {
  const text = READY_PLAN.replace(/## Scope \/ Lanes[\s\S]*?## Contracts/, "## Contracts").replace("## Test Matrix\n- TC-01: empty list -> []", "## Test Matrix\n");
  const r = analyzePlan(text);
  assert.equal(r.ready, false);
  assert.ok(r.missing.includes("missing section: Scope / Lanes"), r.missing.join("; "));
  assert.ok(r.missing.includes("empty section: Test Matrix"));
});

test("acceptance criteria without checkboxes is not ready", () => {
  const r = analyzePlan(READY_PLAN.replace(/- \[[ x]\] /g, "- "));
  assert.equal(r.criteria, 0);
  assert.ok(r.missing.some((m) => m.startsWith("Acceptance Criteria has no checkbox")));
});

test("open questions: list items block, None / inline 'Open questions: None' pass", () => {
  const blocked = analyzePlan(READY_PLAN.replace("## Open Questions\nNone.", "## Open Questions\n- Which DB?\n- [x] Resolved one\n- Auth scope?"));
  assert.equal(blocked.openQuestions, 2);
  assert.equal(blocked.ready, false);

  const inline = READY_PLAN.replace("## Open Questions\nNone.", "## Risks & Open Questions\n| R1 | risk | fix |\n\nOpen questions: None.");
  assert.equal(analyzePlan(inline).ready, true);

  const inlineOpen = READY_PLAN.replace("## Open Questions\nNone.", "## Open Questions\nOpen questions: pick a queue library");
  assert.equal(analyzePlan(inlineOpen).openQuestions, 1);
});

test("headings inside fenced code blocks are ignored", () => {
  const text = READY_PLAN.replace("## Contracts\n", "## Contracts\n```text\n# Out of Scope\n## Open Questions\n- fake?\n```\n");
  assert.equal(splitSections(text).filter((b) => /open questions/i.test(b.heading)).length, 1);
  assert.equal(analyzePlan(text).ready, true);
});

test("single-agent hint for small plans; thresholds configurable", () => {
  const smallText = READY_PLAN.replace("- `README.md` — docs\n", "").replace("- [ ] docs updated\n", "");
  const r = analyzePlan(smallText);
  assert.equal(r.scopeFiles, 2);
  assert.equal(r.criteria, 3);
  assert.equal(r.suggestSingleAgent, true);
  assert.equal(analyzePlan(smallText, { singleAgent: { maxCriteria: 2 } }).suggestSingleAgent, false);
});

test("PLAN.template.md as shipped is NOT ready (placeholders do not count)", () => {
  const tpl = fs.readFileSync(path.join(repoRoot, "spec", "PLAN.template.md"), "utf8");
  const r = analyzePlan(tpl);
  assert.equal(r.ready, false);
  assert.ok(r.missing.includes("empty section: Objective"), r.missing.join("; "));
  assert.equal(r.criteria, 0);
});

test("resolvePlanPath rejects paths escaping the repo", () => {
  const root = path.resolve("/repo");
  assert.equal(resolvePlanPath(root, "docs/plans/a.md"), path.join(root, "docs", "plans", "a.md"));
  assert.equal(resolvePlanPath(root, "`docs/plans/a.md`"), path.join(root, "docs", "plans", "a.md"));
  assert.equal(resolvePlanPath(root, "../outside.md"), null);
  assert.equal(resolvePlanPath(root, path.resolve("/elsewhere/plan.md")), null);
  assert.equal(resolvePlanPath(root, ""), null);
  assert.equal(resolvePlanPath(root, "."), null);
});

test("CLI exit codes: 0 READY, 2 NOT_READY, 1 usage/unreadable; --json shape", (t) => {
  const root = makeRepo(t, {
    "docs/plans/ok.md": READY_PLAN,
    "docs/plans/bad.md": "# Plan\n## Objective\nx\n"
  });
  const ok = run(["--repo", root, "--plan", "docs/plans/ok.md"]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /^READY /);

  const bad = run(["--repo", root, "--plan", "docs/plans/bad.md"]);
  assert.equal(bad.status, 2);
  assert.match(bad.stdout, /PLAN_NOT_READY/);
  assert.match(bad.stdout, /missing section: Contracts/);

  const js = JSON.parse(run(["--repo", root, "--plan", "docs/plans/ok.md", "--json"]).stdout);
  assert.deepEqual(Object.keys(js).sort(), ["criteria", "missing", "openQuestions", "plan", "ready", "scopeFiles", "suggestSingleAgent"]);

  assert.equal(run(["--repo", root]).status, 1);
  assert.equal(run(["--repo", root, "--plan", "docs/plans/nope.md"]).status, 1);
});

test("CLI reads single-agent thresholds from .swarm/swarm.config.json", (t) => {
  const root = makeRepo(t, {
    "plan.md": READY_PLAN,
    ".swarm/swarm.config.json": JSON.stringify({ plan: { singleAgent: { maxScopeFiles: 5, maxCriteria: 5 } } })
  });
  const r = run(["--repo", root, "--plan", "plan.md"]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /SUGGEST_SINGLE_AGENT/);
});

test("the v2.1 plan itself passes check-plan (dogfood)", () => {
  const r = run(["--repo", repoRoot, "--plan", "docs/plans/2026-12-12-agent-swarm-v2.1.md", "--json"]);
  const js = JSON.parse(r.stdout);
  assert.deepEqual(js.missing, []);
  assert.equal(r.status, 0);
});

test("skills/plan-intake/SKILL.md is portable, has valid frontmatter, and covers template + check-plan loop", () => {
  const skillPath = path.join(repoRoot, "skills", "plan-intake", "SKILL.md");
  const raw = fs.readFileSync(skillPath, "utf8");
  const fm = raw.match(/^---\r?\n([\s\S]+?)\r?\n---\r?\n([\s\S]*)$/);
  assert.ok(fm, "SKILL.md must start with YAML frontmatter");
  assert.match(fm[1], /^name:\s*plan-intake$/m);
  assert.match(fm[1], /^description:\s*.+/m);

  const body = fm[2];
  for (const s of SECTIONS) {
    assert.ok(body.includes(s.label), `SKILL.md must reference required section "${s.label}"`);
  }
  assert.match(body, /one question at a time/i);
  assert.match(body, /recommended answer/i);
  assert.match(body, /spec\/PLAN\.template\.md/);
  assert.match(body, /check-plan\.mjs/);
  assert.match(body, /PLAN_NOT_READY/);
  assert.match(body, /SUGGEST_SINGLE_AGENT/);
  assert.match(body, /\/grill-me/);
  assert.doesNotMatch(
    raw,
    /\b(gemini-\d[\w-]*|claude-(?:opus|sonnet|haiku)[\w-]*|opus|sonnet|haiku|gpt-\d[\w.-]*|o[134]-mini|deepseek-[\w-]+|kimi-[\w-]+)\b/i,
    "SKILL.md must not hardcode model names"
  );
});
