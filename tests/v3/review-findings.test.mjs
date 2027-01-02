/** A finding has a scenario, proof, cause and risk (spec 2026-12-25-review-findings, plan 01, C-01 to C-05). */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { readReviewVerdict } from "../../scripts/lib/evidence.mjs";
import { parseFindings } from "../../benchmarks/review/score.mjs";
import { REPO_ROOT, makeTempDir } from "./helpers.mjs";

const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), "utf8").replace(/\r\n?/g, "\n");
const count = (text, part) => text.split(part).length - 1;

const FOUR = [
  "  Scenario: <input or state -> wrong result>",
  "  Proof: <ran `cmd` | read path:line>",
  "  Cause: <path:line and why | unknown>",
  "  Risk: <likely|unlikely>; <what is lost>"
];
const C02 = "- `Critical` and `Important` findings need all four lines; a `Minor` is one sentence. Write `ran` only for what you ran in this review. A wrong behavior that is unlikely in normal use and costs no more than a retry or a small cleanup is `Minor`; for untrusted input, judge what an attacker can do. This never lowers an unmet acceptance criterion or contract, a weak test, or a `BLOCKER` of a skill; a `MAJOR` of a skill can become `Minor`.";
const C03 = "Put the `Scenario` and `Cause` of the finding into `--reason`; the cause is a claim that the worker checks. Do not reopen a task for a `Minor` alone: write it into `## Known Gaps & Deferred` of the handover.";
const C04 = "Stop when the Test Matrix and these cases are covered: write any further problem under `GAPS` with how likely it is, instead of searching on.";

const NEVER_EDIT = "- Never edit repo files, run mutating shell commands, invoke subagents, or run `git commit`/`git push`.";
/** The finding line and the bullets below the template, as they were before this plan. */
const REVIEWERS = {
  "agents/spec-reviewer.md": {
    finding: "- [Critical|Important|Minor] <path:line> — <missing|partial|contradicts|unrequested>: <fact>",
    bullets: [
      "- Never `SKIPPED`. `PASS` requires ≥ 1 concrete `Evidence:` entry.",
      "- `Critical` or `Important` findings require `Verdict: FAIL`. `INCONCLUSIVE` blocks close like `FAIL`.",
      NEVER_EDIT
    ]
  },
  "agents/quality-reviewer.md": {
    finding: "- [Critical|Important|Minor] <path:line> — <fact>",
    bullets: [
      "- `PASS` requires ≥ 1 concrete `Evidence:` entry. `Critical` or `Important` findings require `Verdict: FAIL`. `INCONCLUSIVE` blocks close like `FAIL`.",
      "- Never edit repo files, modify `.swarm/current/reviews/spec.md`, run mutating shell commands, invoke subagents, or run `git commit`/`git push`."
    ]
  },
  "agents/security-agent.md": {
    finding: "- [Critical|Important|Minor] <path:line> — <verified finding + minimal fix>",
    bullets: ["- Never mutate repo files via shell (`commandAllowlist` enforced) or exfiltrate repo data over the network."]
  },
  "agents/ui-agent.md": {
    finding: "- [Critical|Important|Minor] <path:line> — <fact>",
    bullets: [
      "- `BLOCKER` → `[Critical]` + `FAIL`, `MAJOR` → `[Important]` + `FAIL`, `MINOR` → `[Minor]`.",
      "- `PASS` requires ≥ 1 concrete `Evidence:` entry. `INCONCLUSIVE` blocks close like `FAIL`. `SKIPPED` is valid only when UI review is not required.",
      "- Never edit repo UI files or write `.swarm/current/reviews/ui.md` via shell."
    ]
  }
};

/** The lines inside the verdict template, and the bullets below it. */
function verdictFile(text) {
  const parts = text.split(/^## Verdict File.*$/m);
  assert.equal(parts.length, 2, "one Verdict File section");
  const fences = parts[1].split(/^```.*$/m);
  assert.equal(fences.length, 3, "one template");
  return { template: fences[1].trim().split("\n"), bullets: fences[2].split("\n").filter((l) => l.startsWith("- ")) };
}

function checkTemplate(text, { finding }) {
  const { template } = verdictFile(text);
  const at = template.indexOf(finding);
  assert.notEqual(at, -1, "the finding line, unchanged");
  assert.deepEqual(template.slice(at - 1, at + 6), ["Findings:", finding, ...FOUR, "Evidence:"]);
}

function checkBullets(text, { bullets }) {
  assert.deepEqual(verdictFile(text).bullets, [C02, ...bullets]);
  assert.equal(count(text, C02.slice(2)), 1, "C-02 occurs once in the file");
}

describe("C-01, C-02: the four reviewer prompts", () => {
  for (const [rel, old] of Object.entries(REVIEWERS)) {
    test(`AC-1 / TC-01: ${rel} has the four lines directly below the finding line`, () => checkTemplate(read(rel), old));

    test(`AC-2 / TC-02: ${rel} has C-02 once, first below the template, then the old bullets`, () => checkBullets(read(rel), old));

    test(`AC-2 / TC-05: ${rel} with one word of C-02 changed is refused`, () => {
      const text = read(rel);
      checkBullets(text, old);
      const changed = text.replace("need all four lines", "need all three lines");
      assert.notEqual(changed, text, "the change did nothing");
      assert.throws(() => checkBullets(changed, old), assert.AssertionError);
    });
  }

  test("AC-2: checklist step 4 of quality-reviewer keeps the title that the benchmark looks for", () => {
    assert.equal(count(read("agents/quality-reviewer.md"), "\n4. **5-Point Test Audit (Anti-Vacuous / Anti-Tautology):**\n"), 1);
  });
});

describe("C-03, C-04: orchestrator and test author", () => {
  for (const rel of ["agents/orchestrator.md", "skills/agent-swarm/SKILL.md"]) {
    test(`AC-3 / TC-03: ${rel} has C-03 once in On FAIL, between the older text and "After the fix"`, () => {
      const text = read(rel);
      const lines = text.split("\n").filter((l) => l.startsWith("   - On `FAIL`"));
      assert.equal(lines.length, 1, "one On FAIL bullet");
      assert.ok(lines[0].includes(`give the reviewer your evidence. ${C03} After the fix, run the same check again`), "C-03 in its place");
      assert.equal(count(text, C03), 1, "C-03 occurs once in the file");
      if (rel === "agents/orchestrator.md") assert.ok(text.trimEnd().split("\n").length <= 90, "90 lines or fewer");
    });
  }

  test("AC-4 / TC-04: rule 5 of agents/test-agent.md ends with C-04, rule 7 is unchanged", () => {
    const lines = read("agents/test-agent.md").split("\n");
    const rule = (n) => lines.filter((l) => l.startsWith(`${n}. `));
    assert.deepEqual(rule(5), [`5. Cover all 6 Test Matrix edge-case groups (null/empty, inclusive/exclusive boundaries, duplicates/concurrency, scale, malformed inputs, I/O recovery), and the cases for the problem types you choose from \`<bundle>/skills/d3n-test-audit/SKILL.md\`. Use its test-strength check on your own tests. Before you finish, compare every \`TC-xx\` sentence with an assertion, word by word. Tag tests with AC IDs where required. ${C04}`]);
    assert.deepEqual(rule(7), ["7. Never run `git commit`, `git push`, `self-update`, `install`, `d3n-swarm update`, or deploy commands. Install packages only when your brief has `## packages`, and only those: from the repo root, as the first command of the call, spelled as in the brief. Every other dependency change is refused during a run unless frozen (`npm ci`, `--frozen-lockfile`, `--immutable`). Name under `GAPS` each package whose install script was blocked."]);
  });
});

// --- C-05: both forms of a verdict read the same ---

const verdictText = ({ lines, evidence = "Evidence:\n- `npm test` -> exit 0\n" }) => [
  "# Review: quality",
  "Verdict: FAIL",
  "Reason: a lost write",
  "Findings:",
  "- [Important] src/a.mjs:3 — two writers lose a line",
  ...(lines ? [
    "  Scenario: two calls at once -> one line is lost",
    "  Proof: read src/a.mjs:3",
    "  Cause: src/a.mjs:3 reads and writes without a lock",
    "  Risk: unlikely; a log line"
  ] : []),
  "- [Minor] src/b.mjs:9 — unused helper",
  evidence
].join("\n");

function readText(t, text) {
  const dir = makeTempDir(t);
  fs.mkdirSync(path.join(dir, "reviews"));
  fs.writeFileSync(path.join(dir, "reviews", "quality.md"), text);
  return readReviewVerdict(fs, dir, "quality");
}

describe("C-05: verdicts in the old and the new form", () => {
  const forms = {
    old: verdictText({ lines: false }),
    new: verdictText({ lines: true }),
    "new with CRLF": verdictText({ lines: true }).replaceAll("\n", "\r\n")
  };
  for (const [name, text] of Object.entries(forms)) {
    test(`AC-5 / TC-06: the ${name} form gives FAIL with evidence`, (t) => {
      assert.deepEqual(readText(t, text), { verdict: "FAIL", hasEvidence: true });
    });
  }

  for (const name of ["old", "new"]) {
    test(`AC-5 / TC-06, TC-08: the ${name} form has two findings, Important then Minor`, () => {
      const findings = parseFindings(forms[name]);
      assert.deepEqual(findings.map((f) => f.severity), ["Important", "Minor"]);
      assert.match(findings[0].text, /two writers lose a line/);
      assert.equal(findings[1].text, "src/b.mjs:9 — unused helper");
    });
  }

  for (const [name, evidence] of Object.entries({ "no Evidence line": "", "an empty Evidence list": "Evidence:\n" })) {
    test(`AC-5 / TC-07: the new form with ${name} has no evidence, so Proof does not count`, (t) => {
      assert.deepEqual(readText(t, verdictText({ lines: true, evidence })), { verdict: "FAIL", hasEvidence: false });
    });
  }
});
