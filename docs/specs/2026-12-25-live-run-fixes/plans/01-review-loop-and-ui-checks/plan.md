# Plan: Fix with a test, and full UI checks

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-25-live-run-fixes`
- Depends-On: None
- Parallel-Group: None
- Inherited-Invariants: None

## Objective

A fix goes back to review only with a test that fails without it, and UI defects are avoided while building or found in the first review. In the live run both cost a review round each time.

## Acceptance Criteria

- [ ] [MODIFIED] AC-1: THE SYSTEM SHALL carry the C-01 text word for word in the `On FAIL` bullet of `agents/orchestrator.md` and `skills/agent-swarm/SKILL.md`, directly before the sentence that starts with `After the fix, run the same check again`.
- [ ] [MODIFIED] AC-2: THE SYSTEM SHALL keep `agents/orchestrator.md` at 90 lines or fewer and keep every other sentence of the `On FAIL` bullet.
- [ ] [MODIFIED] AC-3: THE SYSTEM SHALL list the 10 checks of C-02 in section 4 of `skills/d3n-ui-audit/SKILL.md`, with its sentences, the first-review sentence and the severities.
- [ ] [ADDED] AC-4: WHEN a task changes what the user sees THE SYSTEM SHALL tell `code-agent` to read these checks before writing, with the C-02 rule in `agents/code-agent.md`, and `agents/ui-agent.md` SHALL name the four new topics.
- [ ] [MODIFIED] AC-5: WHEN `npm test` runs on Linux THE SYSTEM SHALL pass with 0 failures; skipped Windows-only tests are allowed.

## Scope / Lanes

- `prompt-tests` (test-agent, heavy): `tests/v3/review-loop.test.mjs`
- `prompts` (code-agent, normal): `agents/orchestrator.md`, `agents/code-agent.md`, `agents/ui-agent.md`, `skills/agent-swarm/SKILL.md`, `skills/d3n-ui-audit/SKILL.md`
- `docs` (docs-agent, light): `README.md`, `CHANGELOG.md`
- Order: tests first. New tests fail until the code task is done.

## Contracts

C-01 and C-02 of `contracts.md`. No CLI change.

## Test Matrix

- TC-01: read both orchestrator files → C-01 occurs exactly once in each, inside `On FAIL` and before `After the fix`
- TC-02: move the C-01 text to another bullet in a copy → the test fails
- TC-03: count the lines of `agents/orchestrator.md` → 90 or fewer; `tests/templates.test.mjs` and `tests/v3/role-skills.test.mjs` stay green
- TC-04: read section 4 of the UI skill → numbers 1 to 10 without a gap, each C-02 sentence under its own number
- TC-05: delete one C-02 sentence at a time in a copy → the test fails each time
- TC-06: export the skills with the existing adapter tests → `<bundle>` is replaced in the new `code-agent` rule wherever agents are exported
- TC-07: null/empty, concurrency, scale, I/O → not applicable: the change is text only

## Out of Scope

- Higher retry caps. The reopen cap still counts per task, so the test task has its own.
- `d3n-swarm skill add`, and the other backlog items.
- Copying the external rule list of the trial skill into the bundle.
- Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
