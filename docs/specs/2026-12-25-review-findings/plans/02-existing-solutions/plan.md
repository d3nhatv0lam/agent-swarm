# Plan: Look for an existing solution first

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-25-review-findings`
- Depends-On: `01-findings-with-proof` (both change `agents/quality-reviewer.md`)
- Parallel-Group: None
- Inherited-Invariants: C-01, C-02 and C-05

## Objective

Agents use what already exists (the repo, the standard library, an installed dependency) before they write their own code, and do not add a package for a few lines. The design offers it, the plan names it, the worker looks for it, and the reviewer reports what was rewritten.

## Acceptance Criteria

- [ ] [MODIFIED] AC-1: THE SYSTEM SHALL carry the C-06 text once, word for word, at the end of rule 3 of `agents/code-agent.md`.
- [ ] [MODIFIED] AC-2: THE SYSTEM SHALL carry the C-07 text once, word for word, at the end of checklist item 3 of `agents/quality-reviewer.md`.
- [ ] [MODIFIED] AC-3: THE SYSTEM SHALL carry the C-08 text once, word for word, at the end of item 4 of section 2 of `skills/d3n-plan-intake/SKILL.md`.
- [ ] [MODIFIED] AC-4: THE SYSTEM SHALL carry the C-09 text once, word for word, at the end of the third bullet of section 3 of `skills/d3n-brainstorm/SKILL.md`.
- [ ] [ADDED] AC-5: THE SYSTEM SHALL show the C-06 and C-07 texts in the claude, codex and generic exports of the two roles, and keep the old text of the changed lines in front of the new one.
- [ ] [MODIFIED] AC-6: THE SYSTEM SHALL describe the change in `CHANGELOG.md` under Unreleased, with a link to ponytail and its licence, and show the state of both plans in `docs/BACKLOG.md`.
- [ ] [MODIFIED] AC-7: WHEN `npm test` runs on Linux THE SYSTEM SHALL pass with 0 failures; skipped Windows-only tests are allowed.

## Scope / Lanes

- `solution-tests` (test-agent, normal): `tests/v3/existing-solutions.test.mjs` (new), `tests/fixtures/skills/d3n-plan-intake.expected.md` (only C-08, at the end of its item 4)
- `prompts` (code-agent, light): `agents/code-agent.md`, `agents/quality-reviewer.md`, `skills/d3n-plan-intake/SKILL.md`, `skills/d3n-brainstorm/SKILL.md`
- `docs` (docs-agent, light): `CHANGELOG.md` (Unreleased), `docs/BACKLOG.md` (a status line in each of the two items)
- Order: tests first.

## Contracts

C-06 to C-10 of `contracts.md`. No CLI change, no new skill.

## Test Matrix

- TC-01: rule 3 of `code-agent` → old text, then C-06, once in the file; the rules keep their numbers
- TC-02: item 3 of the `quality-reviewer` checklist → old text, then C-07, once
- TC-03: item 4 of `d3n-plan-intake` → old text, then C-08, once; item 3 still ends with **New packages**
- TC-04: third bullet of section 3 of `d3n-brainstorm` → old text, then C-09, once
- TC-05: change one word of each text in a copy → the check fails
- TC-06: exports of both roles for claude, codex and generic → the texts are there
- TC-07: null, concurrency, scale, malformed input, I/O → not applicable: text only
- The search for cases ends with this list. AC-6 is checked by the reviewers, because a release moves the entries.

## Trial After the Build

Not part of `close`, because it spends quota. Together with the check of plan 01 at most about $10. The ponytail plugin is off in every session.

1. **`code-agent`, with and without C-06**, in a sandbox as in `benchmarks/review/run.mjs`: four small tasks, two runs each. The brief does not mention the existing solution.
   - a helper with an unexpected name in the repo;
   - a function of the standard library or the platform;
   - an installed dependency;
   - control: a rule specific to the product, where own code is right.
2. **`quality-reviewer`, with and without C-07:** one change that rewrites a helper of the repo.
3. **One live session** in a throwaway project with this bundle: from a request through `d3n-plan-intake` and the swarm to `close`. It also tries plan 01. A short `d3n-brainstorm` session shows the options.

Count per run: rewritten code, needless packages, hidden tests passed, cost.

**Rule, set before the first run:** with the text, no more needless packages, no more failed hidden tests and no more rewritten code than without it. Otherwise change or remove the sentence. If both find everything, the trial shows no gain: say so in the PR, and the human decides whether the sentences stay.

## Out of Scope

- A new skill, the levels and the session mode of ponytail, the `shortcut:` comment.
- Changes to `spec-reviewer`, `test-agent` and the CLI.
- Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
