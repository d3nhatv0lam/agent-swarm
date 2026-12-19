import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadAgents } from "../scripts/lib/agents.mjs";
import {
  analyzePlan,
  computePlanFingerprint,
  globsOverlap,
  resolvePlanPath,
  SECTIONS,
  splitSections,
  validateScopeLanes
} from "../scripts/lib/plan.mjs";
import { runCli as runCheckPlanCli } from "../scripts/check-plan.mjs";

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
  assert.doesNotMatch(body, /\/grill-me/);
  assert.doesNotMatch(
    raw,
    /\b(gemini-\d[\w-]*|claude-(?:opus|sonnet|haiku)[\w-]*|opus|sonnet|haiku|gpt-\d[\w.-]*|o[134]-mini|deepseek-[\w-]+|kimi-[\w-]+)\b/i,
    "SKILL.md must not hardcode model names"
  );
});

function planWithLanes(lanesBlock) {
  return READY_PLAN.replace(
    /## Scope \/ Lanes[\s\S]*?## Contracts/,
    `## Scope / Lanes\n${lanesBlock}\n\n## Contracts`
  );
}

function captureCli(args) {
  let out = "";
  let err = "";
  const code = runCheckPlanCli(args, {
    stdout: { write: (s) => { out += String(s); } },
    stderr: { write: (s) => { err += String(s); } }
  });
  return { status: code, stdout: out, stderr: err };
}

test("TC-01: check-plan CLI rejects unknown flags and missing flag values with exit 1 while preserving 7-key --json", (t) => {
  const root = makeRepo(t, { "docs/plans/ok.md": READY_PLAN });

  for (const badArgs of [
    ["--repo", root, "--plan", "docs/plans/ok.md", "--bogus"],
    ["--repo", root, "--plan", "docs/plans/ok.md", "unexpected-positional"],
    ["--repo"],
    ["--plan"],
    ["--repo", root, "--plan", "--json"],
    ["--repo", "--plan", "docs/plans/ok.md"]
  ]) {
    const sub = run(badArgs);
    assert.equal(sub.status, 1, `subprocess ${badArgs.join(" ")}`);
    assert.match(sub.stderr, /Usage:/i, `subprocess stderr ${badArgs.join(" ")}`);

    const direct = captureCli(badArgs);
    assert.equal(direct.status, 1, `runCli ${badArgs.join(" ")}`);
    assert.match(direct.stderr, /Usage:/i, `runCli stderr ${badArgs.join(" ")}`);
  }

  const okJson = captureCli(["--repo", root, "--plan", "docs/plans/ok.md", "--json"]);
  assert.equal(okJson.status, 0);
  const parsed = JSON.parse(okJson.stdout);
  assert.deepEqual(
    Object.keys(parsed).sort(),
    ["criteria", "missing", "openQuestions", "plan", "ready", "scopeFiles", "suggestSingleAgent"]
  );

  const escapeSub = run(["--repo", root, "--plan", "../outside.md"]);
  assert.equal(escapeSub.status, 1);
  assert.match(escapeSub.stderr, /escapes the repository/i);
  const escapeDirect = captureCli(["--repo", root, "--plan", "../outside.md"]);
  assert.equal(escapeDirect.status, 1);
  assert.match(escapeDirect.stderr, /escapes the repository/i);
});

test("TC-02: validateScopeLanes, analyzePlan(roles), and check-plan reject invalid roles, read-only owners, mustNotTouch, state/review locks, duplicates, and unannotated overrides", (t) => {
  const roles = loadAgents(path.join(repoRoot, "agents"));

  // Shorthand tokens ("code", "test", "docs") remain valid even when roles are supplied.
  assert.equal(analyzePlan(READY_PLAN, { roles }).ready, true);

  const conflictCases = [
    ["unknown role coder-agent", "- `src/app.mjs` — coder-agent", /lane conflict: unknown role "coder-agent"/],
    ["unknown @-prefixed role", "- `src/app.mjs` — @coder-agent", /lane conflict: unknown role "coder-agent"/],
    [
      "read-only security-agent owning source",
      "- `src/app.mjs` — security-agent",
      /lane conflict: read-only role "security-agent" cannot own "src\/app\.mjs"/
    ],
    [
      "code-agent mustNotTouch tests",
      "- `tests/foo.test.mjs` — code-agent",
      /lane conflict: "tests\/foo\.test\.mjs" matches mustNotTouch for code-agent/
    ],
    [
      "code-agent mustNotTouch README even with override annotation",
      "- `README.md` — code-agent (roles.json owns)",
      /lane conflict: "README\.md" matches mustNotTouch for code-agent/
    ],
    [
      "code-agent claiming Orchestrator state file",
      "- `.swarm/roles.json` — code-agent",
      /lane conflict: "\.swarm\/roles\.json" is an Orchestrator-only state file \(cannot assign to code-agent\)/
    ],
    [
      "code-agent claiming review verdict",
      "- `.swarm/reviews/spec.md` — code-agent",
      /lane conflict: review path "\.swarm\/reviews\/spec\.md" is locked to its matching reviewer role/
    ],
    [
      "duplicate lane owners across roles",
      "- `src/{a,b}.mjs` — code-agent\n- `src/b.mjs` — test-agent (roles.json owns)",
      /lane conflict: "src\/b\.mjs" is assigned to multiple roles \(code-agent, test-agent\)/
    ],
    [
      "docs-agent outside default owns without annotation",
      "- `spec/SWARM_SPEC.md` — docs-agent",
      /lane conflict: "spec\/SWARM_SPEC\.md" is outside default owns for docs-agent \(annotate "\(roles\.json owns\)" or reassign role\)/
    ],
    [
      "lane path escaping repository",
      "- `../outside.mjs` — code-agent",
      /lane conflict: "\.\.\/outside\.mjs" must stay inside the repository/
    ],
    [
      "wildcard .swarm/** assigned to code-agent",
      "- `.swarm/**` — code-agent",
      /lane conflict: "\.swarm\/\*\*" is an Orchestrator-only state file \(cannot assign to code-agent\)/
    ]
  ];

  const planFiles = {};
  for (let i = 0; i < conflictCases.length; i++) {
    const [label, lanes, pattern] = conflictCases[i];
    const directErrors = validateScopeLanes(lanes.split("\n"), roles);
    assert.ok(directErrors.length >= 1, `${label}: validateScopeLanes should report error`);
    assert.match(directErrors.join("; "), pattern, `${label}: validateScopeLanes`);

    const planText = planWithLanes(lanes);
    const analyzed = analyzePlan(planText, { roles });
    assert.equal(analyzed.ready, false, `${label}: analyzePlan ready`);
    assert.match(analyzed.missing.join("; "), pattern, `${label}: analyzePlan missing`);

    planFiles[`docs/plans/bad-${i}.md`] = planText;
  }

  const root = makeRepo(t, planFiles);
  for (let i = 0; i < conflictCases.length; i++) {
    const [label, , pattern] = conflictCases[i];
    const res = run(["--repo", root, "--plan", `docs/plans/bad-${i}.md`, "--json"]);
    assert.equal(res.status, 2, `${label}: CLI exit 2`);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.ready, false, `${label}: CLI json ready`);
    assert.match(parsed.missing.join("; "), pattern, `${label}: CLI json missing`);
  }
});

test("TC-03: analyzePlan and check-plan accept (roles.json owns) overrides and pass docs/plans/2026-12-13-self-host-evolve.md (dogfood)", (t) => {
  const roles = loadAgents(path.join(repoRoot, "agents"));
  const annotatedPlan = planWithLanes([
    "- `scripts/app.mjs` — code-agent",
    "- `tests/app.test.mjs` — test-agent",
    "- `spec/SWARM_SPEC.md` — docs-agent (roles.json owns)",
    "- `spec/TOOL_POLICY.md` — docs-agent (owns override)",
    "- `.swarm/reviews/spec.md` — spec-reviewer",
    "- `.swarm/roles.json` — orchestrator"
  ].join("\n"));

  const analyzed = analyzePlan(annotatedPlan, { roles });
  assert.deepEqual(analyzed.missing, []);
  assert.equal(analyzed.ready, true);

  const root = makeRepo(t, { "docs/plans/annotated.md": annotatedPlan });
  const cliOk = run(["--repo", root, "--plan", "docs/plans/annotated.md", "--json"]);
  assert.equal(cliOk.status, 0, cliOk.stderr);
  assert.equal(JSON.parse(cliOk.stdout).ready, true);

  const dogfood = run(["--repo", repoRoot, "--plan", "docs/plans/2026-12-13-self-host-evolve.md", "--json"]);
  assert.equal(dogfood.status, 0, dogfood.stdout + dogfood.stderr);
  const dogfoodJson = JSON.parse(dogfood.stdout);
  assert.equal(dogfoodJson.ready, true);
  assert.deepEqual(dogfoodJson.missing, []);
  assert.equal(dogfoodJson.openQuestions, 0);
});

test("skills/agent-swarm/SKILL.md exposes /agent-swarm workflow with valid frontmatter and zero hardcoded model names", () => {
  const skillPath = path.join(repoRoot, "skills", "agent-swarm", "SKILL.md");
  const raw = fs.readFileSync(skillPath, "utf8");
  const fm = raw.match(/^---\r?\n([\s\S]+?)\r?\n---\r?\n([\s\S]*)$/);
  assert.ok(fm, "skills/agent-swarm/SKILL.md must start with YAML frontmatter");
  assert.match(fm[1], /^name:\s*agent-swarm$/m);
  assert.match(fm[1], /^description:\s*.+/m);
  assert.match(fm[2], /check-plan\.mjs/);
  assert.match(fm[2], /run-locked\.mjs/);
  assert.match(fm[2], /check-close\.mjs/);
  assert.match(fm[2], /plan-intake/);
  assert.doesNotMatch(
    raw,
    /\b(gemini-\d[\w-]*|claude-(?:opus|sonnet|haiku)[\w-]*|opus|sonnet|haiku|gpt-\d[\w.-]*|o[134]-mini|deepseek-[\w-]+|kimi-[\w-]+)\b/i,
    "skills/agent-swarm/SKILL.md must not hardcode model names"
  );
});

test("TC-10b: check-plan.mjs reports READY on docs/plans/2026-12-14-npx-installer-skills-bridge.md (dogfood)", () => {
  const args = ["--repo", repoRoot, "--plan", "docs/plans/2026-12-14-npx-installer-skills-bridge.md", "--json"];
  const sub = run(args);
  assert.equal(sub.status, 0, sub.stdout + sub.stderr);
  const js = JSON.parse(sub.stdout);
  assert.equal(js.ready, true);
  assert.deepEqual(js.missing, []);
  assert.equal(js.openQuestions, 0);

  const direct = captureCli(args);
  assert.equal(direct.status, 0, direct.stderr);
  assert.equal(JSON.parse(direct.stdout).ready, true);
});

test("TC-07: globsOverlap and validateScopeLanes reject bidirectional overlaps and parallel sub-lane conflicts, allow (worktree) code-agent sub-lanes, and preserve mustNotTouch/state locks", () => {
  const roles = loadAgents(path.join(repoRoot, "agents"));

  // Bidirectional globsOverlap unit checks
  assert.equal(globsOverlap("src/**", "src/guide.md"), true);
  assert.equal(globsOverlap("src/guide.md", "src/**"), true);
  assert.equal(globsOverlap("src/**/*.mjs", "src/lib/a.mjs"), true);
  assert.equal(globsOverlap("src/lib/a.mjs", "src/**/*.mjs"), true);
  assert.equal(globsOverlap("src/**", "tests/**"), false);
  assert.equal(globsOverlap("src/a.mjs", "src/b.mjs"), false);

  // Bidirectional cross-role overlap rejected in both orders
  const crossForward = validateScopeLanes(["- `src/**` — code-agent", "- `src/guide.md` — docs-agent (roles.json owns)"], roles);
  assert.ok(crossForward.length >= 1, "src/** (code-agent) + src/guide.md (docs-agent) must conflict");

  const crossReverse = validateScopeLanes(["- `src/guide.md` — docs-agent (roles.json owns)", "- `src/**` — code-agent"], roles);
  assert.ok(crossReverse.length >= 1, "src/guide.md (docs-agent) + src/** (code-agent) must conflict");

  // Parallel code-agent sub-lanes claiming same or overlapping path without (worktree) rejected
  const parallelSame = validateScopeLanes(
    ["- `src/shared.mjs` — code-agent (lane: auth)", "- `src/shared.mjs` — code-agent (lane: billing)"],
    roles
  );
  assert.ok(parallelSame.length >= 1, "parallel code-agent sub-lanes on src/shared.mjs without worktree must conflict");

  const parallelHash = validateScopeLanes(
    ["- `src/**` — code-agent#auth", "- `src/shared.mjs` — code-agent#billing"],
    roles
  );
  assert.ok(parallelHash.length >= 1, "code-agent#auth and code-agent#billing overlapping without worktree must conflict");

  // Disjoint code-agent sub-lanes pass without (worktree)
  const parallelDisjoint = validateScopeLanes(
    ["- `src/auth/**` — code-agent (lane: auth)", "- `src/billing/**` — code-agent (lane: billing)"],
    roles
  );
  assert.deepEqual(parallelDisjoint, []);

  // Overlapping code-agent sub-lanes WITH (worktree) / (isolated worktree) / (workspace: branch) accepted
  for (const lanes of [
    ["- `src/shared.mjs` — code-agent (lane: auth, worktree)", "- `src/shared.mjs` — code-agent (lane: billing, worktree)"],
    ["- `src/**` — code-agent#auth (isolated worktree)", "- `src/shared.mjs` — code-agent#billing (isolated worktree)"],
    ["- `src/shared.mjs` — code-agent (lane auth, workspace: branch)", "- `src/shared.mjs` — code-agent (lane billing)"]
  ]) {
    assert.deepEqual(validateScopeLanes(lanes, roles), [], lanes.join(" | "));
    const analyzed = analyzePlan(planWithLanes(lanes.join("\n")), { roles });
    assert.equal(analyzed.ready, true, lanes.join(" | "));
  }

  // (worktree) NEVER relaxes mustNotTouch, cross-role exclusivity, state locks, or review verdict locks
  const wtTestDeny = validateScopeLanes(["- `tests/a.test.mjs` — code-agent (worktree)"], roles);
  assert.ok(wtTestDeny.length >= 1, "tests/a.test.mjs — code-agent (worktree) must still be rejected");
  assert.match(wtTestDeny.join("; "), /mustNotTouch/);

  const wtCrossRoleDeny = validateScopeLanes(
    ["- `src/shared.mjs` — code-agent (worktree)", "- `src/shared.mjs` — docs-agent (roles.json owns, worktree)"],
    roles
  );
  assert.ok(wtCrossRoleDeny.length >= 1, "(worktree) must not permit cross-role overlap");

  const wtReviewDeny = validateScopeLanes(["- `.swarm/reviews/spec.md` — code-agent (worktree)"], roles);
  assert.ok(wtReviewDeny.length >= 1, "(worktree) must not relax review verdict lock");

  const wtStateDeny = validateScopeLanes(["- `.swarm/roles.json` — code-agent (worktree)"], roles);
  assert.ok(wtStateDeny.length >= 1, "(worktree) must not relax Orchestrator state file lock");
});

test("TC-09: check-plan --json preserves 7 keys, human stdout prints STRUCTURAL_GATE_PASSED, and --fingerprint outputs LF-normalized sha256", (t) => {
  const lfPlan = READY_PLAN.replace(/\r\n/g, "\n");
  const crlfPlan = lfPlan.replace(/\n/g, "\r\n");

  const fpLf = computePlanFingerprint(lfPlan);
  const fpCrlf = computePlanFingerprint(crlfPlan);
  assert.match(fpLf, /^sha256:[0-9a-f]{64}$/);
  assert.equal(fpLf, fpCrlf, "computePlanFingerprint must normalize CRLF/CR to LF");
  assert.notEqual(fpLf, computePlanFingerprint(`${lfPlan}\n- extra\n`));

  const root = makeRepo(t, {
    "docs/plans/lf.md": lfPlan,
    "docs/plans/crlf.md": crlfPlan
  });

  // 1) --json preserves exact 7 keys
  const jsonRes = run(["--repo", root, "--plan", "docs/plans/lf.md", "--json"]);
  assert.equal(jsonRes.status, 0, jsonRes.stderr);
  const parsed = JSON.parse(jsonRes.stdout);
  assert.deepEqual(
    Object.keys(parsed).sort(),
    ["criteria", "missing", "openQuestions", "plan", "ready", "scopeFiles", "suggestSingleAgent"]
  );
  assert.equal(parsed.ready, true);
  assert.equal(parsed.suggestSingleAgent, false);

  // 2) Human text stdout for multi-agent ready plan prints STRUCTURAL_GATE_PASSED guidance
  const humanRes = run(["--repo", root, "--plan", "docs/plans/lf.md"]);
  assert.equal(humanRes.status, 0, humanRes.stderr);
  assert.match(humanRes.stdout, /STRUCTURAL_GATE_PASSED/);
  assert.match(humanRes.stdout, /spec-reviewer/);

  // 3) --fingerprint outputs deterministic LF-normalized sha256:<64-hex>\n
  const cliFpLf = run(["--repo", root, "--plan", "docs/plans/lf.md", "--fingerprint"]);
  const cliFpCrlf = run(["--repo", root, "--plan", "docs/plans/crlf.md", "--fingerprint"]);
  assert.equal(cliFpLf.status, 0, cliFpLf.stderr);
  assert.equal(cliFpCrlf.status, 0, cliFpCrlf.stderr);
  assert.equal(cliFpLf.stdout, `${fpLf}\n`);
  assert.equal(cliFpCrlf.stdout, `${fpLf}\n`);

  // 4) --fingerprint combined with --json is mutually exclusive and exits 1
  const conflictRes = run(["--repo", root, "--plan", "docs/plans/lf.md", "--fingerprint", "--json"]);
  assert.equal(conflictRes.status, 1);
  const directConflict = captureCli(["--repo", root, "--plan", "docs/plans/lf.md", "--fingerprint", "--json"]);
  assert.equal(directConflict.status, 1);
});

test("TC-10: all v2.1+ docs/plans/*.md pass check-plan.mjs and skills/*/SKILL.md contain zero hardcoded model names", () => {
  const v21Plans = [
    "docs/plans/2026-12-12-agent-swarm-v2.1.md",
    "docs/plans/2026-12-13-self-host-evolve.md",
    "docs/plans/2026-12-14-npx-installer-skills-bridge.md",
    "docs/plans/2026-12-14-feedback-hardening-and-docs.md"
  ];

  for (const rel of v21Plans) {
    const res = run(["--repo", repoRoot, "--plan", rel, "--json"]);
    assert.equal(res.status, 0, `${rel} failed check-plan: ${res.stdout} ${res.stderr}`);
    const js = JSON.parse(res.stdout);
    assert.equal(js.ready, true, `${rel} ready`);
    assert.deepEqual(js.missing, [], `${rel} missing`);
    assert.equal(js.openQuestions, 0, `${rel} openQuestions`);
  }

  const hardcodedModelRe =
    /\b(gemini-\d[\w-]*|claude-(?:opus|sonnet|haiku)[\w-]*|opus|sonnet|haiku|gpt-\d[\w.-]*|o[134]-mini|deepseek-[\w-]+|kimi-[\w-]+)\b/i;
  for (const skillName of ["plan-intake", "agent-swarm"]) {
    const raw = fs.readFileSync(path.join(repoRoot, "skills", skillName, "SKILL.md"), "utf8");
    assert.doesNotMatch(raw, hardcodedModelRe, `skills/${skillName}/SKILL.md must not hardcode model names`);
  }
});
