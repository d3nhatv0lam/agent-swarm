/** A fix goes back to review only with a test, and UI checks are complete in the first round (spec 2026-12-25-live-run-fixes, plan 01, C-01 and C-02). */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { exportAdapters } from "../../scripts/sync-adapters.mjs";
import { REPO_ROOT, makeTempDir } from "./helpers.mjs";

const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), "utf8").replace(/\r\n?/g, "\n");
const count = (text, part) => text.split(part).length - 1;

/** Lines of the `## ` section whose heading starts with `heading`. */
function section(text, heading) {
  const parts = text.split(/^## /m).filter((p) => p.startsWith(heading));
  assert.equal(parts.length, 1, `sections "${heading}"`);
  return parts[0].split("\n").slice(1);
}

/** The only line that starts with `start`. */
function lineOf(lines, start) {
  const hits = lines.filter((l) => l.startsWith(start));
  assert.equal(hits.length, 1, `lines that start with "${start}"`);
  return hits[0];
}

/** `check` accepts the text and refuses the changed copy. */
function refusesChange(check, text, change) {
  check(text);
  const changed = change(text);
  assert.notEqual(changed, text, "the change did nothing");
  assert.throws(() => check(changed), assert.AssertionError);
}

// --- C-01 ---

const C01 = "Collect all findings of a round into one reopen per task. If a finding is a wrong behavior and no test fails on it, reopen the task that owns the tests first and finish it with a failing test, and only then reopen the code task; if no task owns the tests, add a test task with `plan amend`. Do not start a review again until a test fails without the fix and passes with it. If no automated test can show the finding, say so in the handover and give the reviewer your evidence.";
const BEFORE = "first check the finding on the current version: reproduce a wrong behavior, or read the cited lines when it is about text or structure. If it does not hold, do not reopen a task: run `review start` again and give the reviewer your evidence, or ask the human when the cap is reached. If it holds, run `d3n-swarm task reopen <id> --reason \"<finding>\" --token <t>`, re-dispatch the owning worker to fix the root cause, mark `task done`, re-run `d3n-swarm verify --token <t>`, and re-run affected reviews.";
const AFTER = "After the fix, run the same check again, break the change once in a temporary copy to see a test fail, and list who uses the changed output. Tell the human what stays unproven.";
const C03 = "Put the `Scenario` and `Cause` of the finding into `--reason`; the cause is a claim that the worker checks. Do not reopen a task for a `Minor` alone: write it into `## Known Gaps & Deferred` of the handover.";
const ON_FAIL = {
  "agents/orchestrator.md": "   - On `FAIL` (`Critical`/`Important`): ",
  "skills/agent-swarm/SKILL.md": "   - On `FAIL`: "
};

describe("C-01: a finding goes back with a failing test first", () => {
  for (const [rel, start] of Object.entries(ON_FAIL)) {
    const check = (text) => {
      assert.equal(lineOf(text.split("\n"), "   - On `FAIL`"), `${start}${BEFORE} ${C01} ${C03} ${AFTER}`);
      assert.equal(count(text, C01), 1, "C-01 occurs once in the file");
    };

    test(`AC-1, AC-2 / TC-01, TC-03: ${rel} has C-01 directly before "After the fix" and keeps the other sentences`, () => {
      const text = read(rel);
      check(text);
      if (rel === "agents/orchestrator.md") assert.ok(text.trimEnd().split("\n").length <= 90, "90 lines or fewer");
    });

    test(`AC-1 / TC-02: ${rel} with C-01 in another place is refused`, () => {
      const text = read(rel);
      const without = (t) => t.replace(`${C01} `, "");
      refusesChange(check, text, (t) => without(t).replace("   - On `INCONCLUSIVE`: ", (m) => m + `${C01} `));
      refusesChange(check, text, (t) => without(t).replace(AFTER, () => `${AFTER} ${C01}`));
      refusesChange(check, text, (t) => `${t}\n${C01}\n`); // a second copy
    });
  }
});

// --- C-02: the UI skill ---

const UNCHANGED = {
  1: "1. **Long text:** Test extreme unbroken strings (100+ chars, URLs, long titles) and multi-line content — verify clean wrapping or ellipsis with no container overflow or obscured buttons.",
  3: "3. **Modal focus trap + Esc/Enter:** Open modals/dialogs via keyboard and mouse — verify focus moves inside, Tab cycles within the modal (focus trap), `Esc` closes cleanly, `Enter` activates the intended action, and focus returns to the trigger element.",
  6: "6. **Empty / loading / error / success states:** Verify each state renders cleanly with actionable messaging (no blank screens, stuck spinners, or raw stack traces).",
  7: "7. **`0 console errors`:** Enforce **`0 console errors`**, zero uncaught page exceptions, and zero failed network/static-asset requests (including `/favicon.ico` 404s)."
};
/** [the text that stays, the sentence that C-02 adds] */
const EXTENDED = {
  2: ["2. **Rapid double-click / duplicate submit:** Trigger rapid double-clicks on submit/create/delete controls — verify button disabling, debouncing, or idempotency prevents duplicate records or corrupt state.",
    "Two or three quick clicks, taps or Enter presses act once, and never on the item that moves into the place of the first. Block only this quick repeat, for example each press within 500 ms of the last one (`event.detail` misses Enter), and presses while the action still runs. A later, deliberate press is a new action, unless the plan says otherwise. A control that people press quickly on purpose, such as `Undo` or a quantity stepper, takes every press."],
  4: ["4. **Form preservation on error:** Trigger client validation and failed save/network errors — verify user-entered fields remain preserved (not wiped) and inline error guidance is visible and accessible.",
    "After a failed action the message is inside the viewport, next to the control that was pressed; try the last item of a long list at 360x640."],
  5: ["5. **Responsive desktop / tablet / mobile:** Inspect desktop (`>= 1280px`), tablet (`~768px`), and mobile (`~375px`) viewports — verify zero horizontal page overflow, readable typography, usable tap targets, and non-overlapping controls.",
    "Repeat the main flow with text at 200%."],
  8: ["8. **Focus in view:**", "Go through the screen with Tab and Shift+Tab: no focused control is hidden, even partly, by a fixed or sticky bar."],
  9: ["9. **Little room:**", "Forms and dialogs stay usable at 360x330, the space left above an on-screen keyboard."],
  10: ["10. **While saving:**", "A control that is saving shows it, and a blocked control shows why."]
};
const FIRST_REVIEW = "In the first full review, list every check with its result under Evidence, so that nothing is left for a later round.";
const UI_SKILL = "skills/d3n-ui-audit/SKILL.md";

function checkList(text) {
  const lines = section(text, "4. ");
  const checks = lines.filter((l) => /^\d+\. /.test(l));
  assert.deepEqual(checks.map((l) => parseInt(l, 10)), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  for (const [n, line] of Object.entries(UNCHANGED)) assert.equal(checks[n - 1], line);
  for (const [n, [kept, added]] of Object.entries(EXTENDED)) assert.equal(checks[n - 1], `${kept} ${added}`);
  const intro = lines.slice(0, lines.indexOf(checks[0])).join("\n");
  assert.match(intro, /\ball 10 checks\b/);
  assert.doesNotMatch(text, /\b7 checks\b/);
  assert.equal(count(text, FIRST_REVIEW), 1, "the first-review sentence");
  assert.ok(lines.slice(lines.indexOf(checks[9]) + 1).join("\n").includes(FIRST_REVIEW), "the first-review sentence stands after the list");
}

/** [check, severity, how the severity bullet may name it: by its topic or as "check N", what that bullet must also say] */
const SEVERITY = [
  [2, "BLOCKER", /moves? into|moved into|quick clicks|repeated input|\bchecks?\b[^.;]*\b2\b/i, /(?:into the place|quick clicks|repeated input|\bcheck 2\b)[^.;]*creates, changes or deletes data/i],
  [4, "MAJOR", /outside the viewport|\bchecks?\b[^.;]*\b4\b/i],
  [5, "MAJOR", /200%|\bchecks?\b[^.;]*\b5\b/i],
  [8, "MAJOR", /focus[^,;]*(?:hidden|covered)|(?:hidden|covered)[^,;]*focus|\bchecks?\b[^.;]*\b8\b/i],
  [9, "MAJOR", /360x330|little room|\bchecks?\b[^.;]*\b9\b/i],
  [10, "MINOR", /\bsaving\b|\bchecks?\b[^.;]*\b10\b/i, /\bsaving\b[^.;]*\bblocked\b[^.;]*\bwhy\b/i]
];

function checkSeverity(text, n, severity, names, also) {
  const lines = section(text, "5. ");
  const found = ["BLOCKER", "MAJOR", "MINOR"].filter((s) => names.test(lineOf(lines, `- **\`${s}\`:**`)));
  assert.deepEqual(found, [severity], `severity of check ${n}`);
  if (also) assert.match(lineOf(lines, `- **\`${severity}\`:**`), also);
}

describe("C-02: the UI skill has 10 checks", () => {
  test("AC-3 / TC-04: numbers 1 to 10, each sentence under its own number, the intro and the first-review sentence", () => checkList(read(UI_SKILL)));

  for (const sentence of [...Object.values(EXTENDED).map(([, added]) => added), FIRST_REVIEW]) {
    test(`AC-3 / TC-05: refused without "${sentence.slice(0, 45)}..."`, () => refusesChange(checkList, read(UI_SKILL), (t) => t.replace(sentence, "")));
  }

  for (const [n, severity, names, also] of SEVERITY) {
    test(`AC-3: a failure of check ${n} is a ${severity}, and only that`, () => checkSeverity(read(UI_SKILL), n, severity, names, also));
  }
});

// --- C-02: the agents ---

const SCREENS = "**Screens:** When your task changes what the user sees, read section 4 of `<bundle>/skills/d3n-ui-audit/SKILL.md` before you write, and meet its checks. Name under GAPS the ones you could not try. Read `<bundle>/skills/d3n-ui-design/SKILL.md` too, and follow its sections 1 to 7; a screen map in your brief is binding, except for elements marked with another plan. Save screenshots only next to your exit record, in `.swarm/current/tasks/<id>/`.";

describe("C-02: code-agent and ui-agent know the checks", () => {
  test("AC-4: agents/code-agent.md has the Screens rule, and its rules are numbered without a gap", () => {
    const rules = section(read("agents/code-agent.md"), "Rules").filter((l) => /^\d+\. /.test(l));
    assert.equal(rules.filter((l) => l.replace(/^\d+\. /, "") === SCREENS).length, 1, "the Screens rule, word for word");
    assert.deepEqual(rules.map((l) => parseInt(l, 10)), rules.map((_, i) => i + 1));
  });

  test("the approved screen map goes from the design through the plan to the worker and the reviewer", () => {
    const skill = "<bundle>/skills/d3n-ui-design/SKILL.md";
    const design = lineOf(section(read("skills/d3n-brainstorm/SKILL.md"), "4. Mandatory 6-Dimension Engineering Review"), "5. ");
    assert.ok(design.includes(skill) && /screen map/.test(design) && /mockup/.test(design), design);
    assert.match(lineOf(section(read("skills/d3n-brainstorm/SKILL.md"), "8. Ask for Approval"), "1. "), /screen map and the mockup/);
    assert.match(read("spec/DESIGN.template.md"), /^## Screens$/m);
    const intake = read("skills/d3n-plan-intake/SKILL.md").split("\n").find((l) => l.startsWith("     **Screens:**"));
    for (const part of [skill, "screen map", "word for word", "add `ui` to `reviews`", "under `### Screens`", "No copied line may start with `## `", "with the id of that plan"]) assert.ok(intake.includes(part), part);
    const review = lineOf(section(read("agents/ui-agent.md"), "Checklist"), "2. ");
    assert.ok(review.includes("d3n-ui-audit") && review.includes("section 8 of `" + skill + "`") && review.includes("`## Contracts`"), review);
    assert.ok(review.includes("In every ui review"), review);
    // The places that the prompts send a reader to, and the severities that decide a verdict.
    const ui = read("skills/d3n-ui-design/SKILL.md");
    assert.match(ui, /^Screen: <name> — answers: <question>; main action: <action>$/m);
    for (const re of [/approved screen map\. A missing, moved or added element is `\[Important\]`/, /needs scrolling or guessing is `\[Important\]`/, /follows the approved map there, it is `\[Minor\]`/, /Without an approved map, report the same as `\[Minor\]`/, /Taste is not a finding/]) {
      assert.match(section(ui, "8. ").join("\n"), re);
    }
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) assert.match(ui, new RegExp(`^## ${n}\\. `, "m"));
  });

  test("AC-4: checklist item 3 of agents/ui-agent.md names the four new topics and keeps the old ones", () => {
    const item = lineOf(section(read("agents/ui-agent.md"), "Checklist"), "3. ");
    for (const topic of [/focus[^,]*hidden[^,]*fixed/i, /messages? outside the viewport/i, /little room/i, /text at 200%/i]) assert.match(item, topic);
    for (const old of ["large-list UX", "long text", "duplicate submit protection", "modal focus/Esc/Enter", "form preservation on error", "desktop/tablet/mobile layouts", "empty/loading/error/success states", "**0 console errors**"]) {
      assert.ok(item.includes(old), old);
    }
  });

  for (const [target, rel] of Object.entries({ claude: ".claude/agents/code-agent.md", codex: ".codex/agents/code_agent.toml", generic: ".agent-swarm/roles/code-agent.md" })) {
    test(`AC-4 / TC-06: the ${target} export of the Screens rule points to the UI skill`, (t) => {
      const outDir = makeTempDir(t);
      exportAdapters({ target, outDir, bundleRoot: REPO_ROOT });
      const role = fs.readFileSync(path.join(outDir, rel), "utf8");
      assert.doesNotMatch(role, /<bundle>/);
      const refs = [...role.matchAll(/read section 4 of `([^`\n]+)` before you write/g)].map((m) => m[1]);
      assert.equal(refs.length, 1, "one Screens rule");
      assert.equal(fs.realpathSync(path.resolve(outDir, refs[0])), fs.realpathSync(path.join(REPO_ROOT, UI_SKILL)));
    });
  }
});
