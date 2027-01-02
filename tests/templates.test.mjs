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
    ["DESIGN.template.md", ["## Context", "## Business Context", "## Architecture", "## ADRs", "## Out of Scope"]],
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

test("TC-05: all 8 skills/*/SKILL.md have valid frontmatter, zero model names, and no /grill-me in d3n-plan-intake", () => {
  for (const { name, maxLines } of [
    { name: "agent-swarm", maxLines: 80 },
    { name: "d3n-plan-intake", maxLines: null },
    { name: "d3n-brainstorm", maxLines: 80 },
    { name: "d3n-nfr-audit", maxLines: 120 },
    { name: "d3n-ui-audit", maxLines: 120 },
    { name: "d3n-ui-design", maxLines: 120 },
    { name: "d3n-light", maxLines: 80 },
    { name: "d3n-test-audit", maxLines: 90 }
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

const readRepo = (...parts) => fs.readFileSync(path.join(repoRoot, ...parts), "utf8").replace(/\r\n/g, "\n");

test("d3n-light keeps the review independent, never claims a review that did not happen, and never publishes", () => {
  const raw = readRepo("skills", "d3n-light", "SKILL.md");
  assert.match(raw, /^description:.*agent-swarm/m, "loose-skill cleanup recognizes our skill by this word");
  const [, prompt] = raw.match(/```text\n([\s\S]*?)```/);
  assert.match(prompt, /git diff <base>[\s\S]*fix every problem[\s\S]*Never delete, weaken or skip a test[\s\S]*word for word/);
  assert.match(raw, /Do not add a summary, your doubts or your decisions/);
  assert.match(raw, /the work is \*\*not reviewed\*\*\. Say so in the first line of the report/);
  assert.match(raw, /Run the whole test command again\. A result from before the review does not count/);
  assert.match(raw, /With `autonomy` missing or `"manual"`, leave the changes uncommitted/);
  assert.match(raw, /Never merge, release, publish, deploy or push to a protected branch/);
});

test("d3n-test-audit has the 8 problem types, the strength check and the requirement questions", () => {
  const raw = readRepo("skills", "d3n-test-audit", "SKILL.md");
  assert.match(raw, /^description:.*agent-swarm/m, "loose-skill cleanup recognizes our skill by this word");
  const types = [...raw.matchAll(/^\| (?!Type\b|:?-)([^|]+?) \|/gm)].map((m) => m[1]);
  assert.deepEqual(types, [
    "Calculation, range",
    "Many conditions",
    "State, workflow",
    "Parser, serialization",
    "Concurrency",
    "File, network, database",
    "Permission, security",
    "Time"
  ]);
  for (const re of [
    /wrong constant/i,
    /wrong branch/i,
    /missing side effect/i,
    /empty return/i,
    /missing validation/i,
    /tautological/i,
    /injected exception does not prove/i,
    /measurable/i,
    /rollback/i,
    /`GAP`/
  ]) {
    assert.match(raw, re);
  }
});

test("d3n-nfr-audit and d3n-ui-audit write only to paths v3 reviewers may write", () => {
  const nfr = readRepo("skills", "d3n-nfr-audit", "SKILL.md");
  const ui = readRepo("skills", "d3n-ui-audit", "SKILL.md");
  for (const raw of [nfr, ui]) {
    assert.doesNotMatch(raw, /\.swarm\/(?:reviews|artifacts)\/|\.swarm\/inbox\.md|Reviewed-Diff/);
  }
  assert.ok(nfr.includes(".swarm/current/reviews/quality.md"));
  assert.ok(ui.includes(".swarm/current/reviews/ui.md"));
  assert.ok(ui.includes(".swarm/current/scratch/ui/"));
});

test("spec-reviewer labels findings as missing, partial, contradicts or unrequested", () => {
  const raw = readRepo("agents", "spec-reviewer.md");
  for (const label of ["missing", "partial", "contradicts", "unrequested"]) {
    assert.ok(raw.includes(`\`${label}\``), label);
  }
});

test("code-agent checks callers, runs related tests while editing, and leaves the full suite to verify", () => {
  const raw = readRepo("agents", "code-agent.md");
  for (const re of [
    /before changing an exported or shared function, search the repo for its callers and related tests/i,
    /hooks, config and child-process/i,
    /while editing, run the related tests with the repo's own runner/i,
    /unclear, say so and run the full suite/i,
    /never close evidence/i,
    /`d3n-swarm verify`[^.]*full command/i,
    /`PROOF:`.*callers checked/i
  ]) {
    assert.match(raw, re);
  }
});

test("docs-agent reads its brief from the prompt, stops without one, and never uses a shell", () => {
  const raw = readRepo("agents", "docs-agent.md");
  assert.equal(raw.includes("d3n-swarm task brief"), false);
  assert.match(raw, /brief is the prompt you receive/i);
  assert.ok(raw.includes("# Task Brief: <id>"));
  assert.match(raw, /brief is missing, stop and report/i);
  assert.match(raw, /never run a shell command/i);
});

test("ui-agent uses any browser its harness provides and is INCONCLUSIVE without one", () => {
  const raw = readRepo("agents", "ui-agent.md");
  const browserLines = raw.split("\n").filter((line) => line.includes("`browser`"));
  assert.ok(browserLines.length > 0);
  for (const line of browserLines) assert.match(line, /Antigravity/);
  assert.match(raw, /whatever browser tool or subagent your harness provides/i);
  assert.match(raw, /no browser[^\n]*`Verdict: INCONCLUSIVE`[^\n]*reason[^\n]*never `PASS`/i);
});

test("all four reviewers finish their scope, handle delta scope and carry findings forward", () => {
  for (const [file, kind] of [["spec-reviewer.md", "spec"], ["quality-reviewer.md", "quality"], ["security-agent.md", "security"], ["ui-agent.md", "ui"]]) {
    const raw = readRepo("agents", file);
    for (const re of [
      /finish the whole scope before writing `PASS` or `FAIL`/i,
      /cannot finish[^\n]*`INCONCLUSIVE`/i,
      /copy every unresolved `Critical` or `Important` finding/i,
      /every `Critical` or `Important` finding in it/i,
      /every path in `scope\.changed` and its direct callers/i,
      /complete new verdict/i,
      /git show HEAD:<path>/
    ]) {
      assert.match(raw, re, file);
    }
    assert.ok(raw.includes(`.swarm/current/reviews/${kind}.prev.md`), file);
  }
});

test("the orchestrator prompt and the agent-swarm skill pass scope on and say when to use --full", () => {
  for (const raw of [readRepo("agents", "orchestrator.md"), readRepo("skills", "agent-swarm", "SKILL.md")]) {
    assert.match(raw, /pass the returned `scope`/i);
    assert.match(raw, /On `INCONCLUSIVE`[^\n]*do not reopen[^\n]*ask the human/i);
    for (const line of raw.split("\n").filter((l) => l.includes("task reopen <id> --reason"))) assert.doesNotMatch(line, /INCONCLUSIVE/);
    assert.match(raw, /`--full`[^\n]*shared contract[^\n]*widely used helper/i);
  }
});

test("CHANGELOG, README and the spec document the review-quality changes", () => {
  const changelog = readRepo("CHANGELOG.md");
  for (const item of ["ac-untested", "MISSING_EVIDENCE", "`effort`", "`scope`", "`--full`", "d3n-test-audit"]) {
    assert.ok(changelog.includes(item), `CHANGELOG.md: ${item}`);
  }
  for (const file of [["README.md"], ["spec", "SWARM_SPEC.md"]]) {
    const raw = readRepo(...file);
    for (const item of ["--full", "MISSING_EVIDENCE", "ac-untested"]) assert.ok(raw.includes(item), `${file.join("/")}: ${item}`);
  }
});

test("tests come first: the prompts say who waits, when parallel is fine, and where a wrong test goes", () => {
  const intake = readRepo("skills", "d3n-plan-intake", "SKILL.md");
  assert.match(intake, /\*\*Tests first:\*\* a `code-agent` task lists in `deps` the `test-agent` task/);
  assert.match(intake, /in parallel only when `## Contracts` fixes every output[^\n]*write that reason in `## Scope \/ Lanes`/);
  assert.match(intake, /for `code-before-tests`, add the missing `deps` entry, or keep the order and write the reason/);
  assert.match(readRepo("spec", "PLAN.template.md"), /^- Order: tests first \(default\) \| parallel, because/m);
  for (const raw of [readRepo("agents", "orchestrator.md"), readRepo("skills", "agent-swarm", "SKILL.md")]) {
    assert.match(raw, /test contradicts the plan, compare the test `file:line` with the acceptance criterion, `## Contracts`, the Test Matrix and `design\.md`/);
    assert.match(raw, /all state the same result and it makes sense, the test is wrong: `task reopen` the test task with that evidence in `--reason`, without asking/);
    assert.match(raw, /contradict each other, leave the result open or look wrong themselves[^\n]*change neither test, code nor plan[^\n]*ask the human[^\n]*`plan amend` only after they decide/);
  }
  for (const file of [["README.md"], ["spec", "SWARM_SPEC.md"], ["CHANGELOG.md"]]) {
    assert.ok(readRepo(...file).includes("code-before-tests"), file.join("/"));
  }
});
