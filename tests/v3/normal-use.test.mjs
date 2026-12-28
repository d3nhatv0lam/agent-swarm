/** Plans and reviews are checked for normal use (spec 2026-12-27-normal-use). */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "./helpers.mjs";

const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), "utf8").replace(/\r\n?/g, "\n");
const linesOf = (rel, start) => read(rel).split("\n").filter((l) => l.startsWith(start));

const RULE = "**Normal use:** A likely case in which somebody who uses the change as intended stores a wrong value, changes the wrong item or loses data without a clear sign is at least `[Important]`, also when the plan or a contract asks for it. Only when the plan names this very effect as accepted by the user, it is `[Minor]`. Try the same action twice in a row, each way in which people write an input, and leaving or cancelling while something runs. When the plan is the cause, cite its line and say that the plan must change: before `start` by an edit, during a run with `plan amend`.";

test("both reviewers have the same normal-use rule, before the verdict file section", () => {
  const rules = ["spec", "quality"].map((kind) => {
    const rel = `agents/${kind}-reviewer.md`;
    const found = linesOf(rel, "**Normal use:** ");
    assert.equal(found.length, 1, rel);
    assert.ok(read(rel).indexOf(found[0]) < read(rel).indexOf("## Verdict File"), rel);
    return found[0];
  });
  assert.equal(rules[0], rules[1]);
  assert.equal(rules[0], RULE);
});

test("the question is in section 3 of d3n-test-audit, and its readers point there", () => {
  const section = read("skills/d3n-test-audit/SKILL.md").split(/^## /m).find((s) => s.startsWith("3."));
  const [question] = section.split("\n").filter((l) => l.startsWith("- Does normal use hold? Play one week of it on paper"));
  assert.match(question, /If a likely step stores a wrong value, .* the answer is "no", also when a criterion asks for exactly that\.$/);
  assert.match(linesOf("skills/d3n-brainstorm/SKILL.md", "1. **Functional/Failure**")[0], /settle each surprise with the user\.$/);
  assert.match(read("skills/d3n-plan-intake/SKILL.md"), /and does one week of normal use hold\? Fix or ask about each "no"\./);
  for (const [rel, start] of [["agents/spec-reviewer.md", "7. When auditing a plan"], ["skills/d3n-brainstorm/SKILL.md", "1. **Functional/Failure**"]]) {
    const [line] = linesOf(rel, start);
    assert.match(line, /section 3 of `<bundle>\/skills\/d3n-test-audit\/SKILL\.md`/, rel);
  }
});

test("the approval of a plan names the result of the audit, or that it did not run", () => {
  const [line] = linesOf("skills/d3n-plan-intake/SKILL.md", "2. **Phase-0 `[plan-audit]`:**");
  assert.match(line, /When you ask the user to approve the plan, give the result of the audit/);
  assert.match(line, /If it did not run, also when the user asked to skip it, say so/);
});

test("a finding caused by the plan goes to the human, or with full to an amendment or park", () => {
  for (const rel of ["agents/orchestrator.md", "skills/agent-swarm/SKILL.md"]) {
    assert.match(read(rel), /its cause is the plan or a contract, do not reopen a task yet, .*ask whether to change the plan or to keep the behavior\./, rel);
  }
  const [row] = linesOf("spec/AUTONOMY_FULL.md", "| A test and the plan contradict each other");
  assert.match(row, /or a review finding holds, and its cause is the plan or a contract \| .*park --reason <text> --needs-human .*Never write that the user accepts the behavior\./);
});

test("docs tasks get the weight normal, and only small docs edits stay light", () => {
  const [table] = linesOf("skills/d3n-plan-intake/SKILL.md", "- **Single Weight Table:**");
  assert.match(table, /core logic and docs `normal`, mechanical work and docs edits of a few lines `light`\.$/);
});
