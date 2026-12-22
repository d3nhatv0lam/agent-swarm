# Plan: Require review evidence and record review effort

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-22-review-quality`
- Depends-On: None
- Parallel-Group: `foundation`
- Inherited-Invariants: `INV-01`, `INV-02`, `INV-03`, `INV-04`, `INV-05`

## Objective

Stop empty approvals from closing a run, and make the effort of each review visible.

## Acceptance Criteria

- [ ] AC-1 [ADDED] IF a required review says PASS without an evidence bullet, THEN close SHALL refuse with E_REVIEW_INVALID and reason MISSING_EVIDENCE.
- [ ] AC-2 [MODIFIED] WHEN a required review is fresh, says PASS and has an evidence bullet, close SHALL accept that review.
- [ ] AC-3 [MODIFIED] WHEN a review is missing, not PASS or stale, close SHALL report the existing reason instead of MISSING_EVIDENCE.
- [ ] AC-4 [ADDED] WHEN review start succeeds, THE SYSTEM SHALL return effort and dispatch and store effort in run.json.
- [ ] AC-5 [ADDED] WHILE run.json has a review without effort, THE SYSTEM SHALL keep reading it as valid.

## Scope / Lanes

- `scripts/lib/cmd/close.mjs` — code-agent (gate)
- `scripts/lib/cmd/review.mjs` — code-agent (gate)
- `scripts/schemas/run.schema.json` — code-agent (gate)
- `agents/orchestrator.md` — docs-agent (prompt)
- `skills/agent-swarm/SKILL.md` — docs-agent (prompt)
- `tests/v3/review-gate.test.mjs` — test-agent (tests)
- `tests/v3/helpers.mjs` — test-agent (tests)
- `tests/v3/v31-architecture.test.mjs` — test-agent (tests)
- `tests/v3/spec-worktree.test.mjs` — test-agent (tests)
- `tests/v3/tasks-reviews-amend.test.mjs` — test-agent (tests)
- `tests/v3/p4/gates.test.mjs` — test-agent (tests)
- `tests/v3/p4/review-fixes.test.mjs` — test-agent (tests)
- `tests/v3/p4/scenarios.test.mjs` — test-agent (tests)
- `scripts/lib/evidence.mjs` — code-agent (gate)
- `scripts/schemas/constitution.json` — code-agent (gate)

## Contracts

- [ADDED] C-02 and C-03 in `../../contracts.md`.
- Reuse `pickEntry` and `dispatchFor(entry, { agySubagent })` from `scripts/lib/models.mjs`, as `task start` does.
- Allowed existing-test edits: in the listed files, any fixture whose PASS is meant to be valid may gain an `Evidence:` list, even when `close` is expected to refuse for another reason (`p4/gates` lines 180, 216 and 261; the `ui` fixture at `tasks-reviews-amend` line 705). Convert the inline evidence at `spec-worktree` line 112 and `v31-architecture` line 553 to a list. Keep every existing assertion. In a trial run, fixture edits in these seven existing files were enough for the whole suite to pass.
- Add `MISSING_EVIDENCE` to the reasons listed in rule R-005 of `constitution.json`.
- `skills/agent-swarm/SKILL.md` repeats the orchestrator's review loop, so both must say to use the returned `dispatch`.
- `scripts/lib/evidence.mjs` already exports `checkGreen`, used by `close` and `verify`; leave it unchanged.
- `CHANGELOG.md`, README and `spec/SWARM_SPEC.md` are deferred to plan 04 (INV-06).
- Hook fixtures that write a bare PASS (`p5/legacy-port`, `p5/corpus-extra`) do not call `close` and stay unchanged.

## Test Matrix

- TC-01: `Verdict: PASS` only → refused, `MISSING_EVIDENCE`.
- TC-02: Empty `Evidence:`, inline `Evidence: text`, or an unfilled `- <...>` bullet → refused.
- TC-03: One real bullet, with LF or CRLF → accepted.
- TC-04: A leftover template bullet followed by a real bullet → accepted. A bullet under `Findings:` with an empty `Evidence:` → refused.
- TC-05: FAIL without evidence → `NOT_PASS`; stale PASS without evidence → `STALE`.
- TC-06: `ui` required through `uiGlobs` → same evidence rule.
- TC-07: `review start` with `--effort`, without it, and with a `generic` model → chosen, first-listed and `null` effort.
- TC-08: A `run.json` without review effort → still loads and closes.

## Out of Scope

Judging evidence quality; changing `models.json`; new error codes.

Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
