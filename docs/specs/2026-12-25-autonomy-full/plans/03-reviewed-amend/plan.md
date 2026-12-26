# Plan: Amendments that an independent reviewer approves

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-25-autonomy-full`
- Depends-On: `02-retries`
- Parallel-Group: None
- Inherited-Invariants: `INV-01`, `INV-02`, `INV-03`, `INV-06`, `INV-07`

## Objective

With `"full"`, a plan can be corrected in the middle of a run without a human, but only after a fresh reviewer confirmed that nothing required was lowered. Some changes are refused by code before any reviewer sees them.

## Acceptance Criteria

- [ ] [ADDED] AC-1: IF a proposed amendment holds a change that C-06 lists as forbidden, THEN THE SYSTEM SHALL refuse it with E_AMEND_NEEDS_HUMAN, name each forbidden change, and store no proposal.
- [ ] [ADDED] AC-2: WHEN plan amend --propose runs with full and holds no forbidden change, THE SYSTEM SHALL store the proposal, write the old and new text of each changed file, clear an older verdict and return the dispatch for a spec-reviewer.
- [ ] [ADDED] AC-3: WHEN plan amend --reviewed runs and the verdict is PASS with evidence for exactly these fingerprints, THE SYSTEM SHALL apply the amendment, keep all retry counts, clear verify and require all reviews again; after a crash inside it, the same command SHALL finish.
- [ ] [ADDED] AC-4: IF the verdict is missing, not PASS, without evidence, or older than the last change of the plan files, THEN plan amend --reviewed SHALL refuse with E_REVIEW_INVALID and change nothing.
- [ ] [ADDED] AC-5: WHEN plan amend --discard runs, THE SYSTEM SHALL save the dropped text in a new file, restore the plan files and contracts from the stored copy and remove the proposal.
- [ ] [ADDED] AC-6: THE SYSTEM SHALL accept at most maxReviewStarts proposals per run and then refuse with E_ATTEMPTS_EXHAUSTED; a proposal whose reviewer died with its session SHALL not count, at most 6 times.
- [ ] [MODIFIED] AC-7: WHILE autonomy is full, plan amend with a token and any changed text of the plan or a contract SHALL be refused with E_AMEND_NEEDS_HUMAN; a human at a terminal SHALL still be able to confirm it.
- [ ] [ADDED] AC-8: The hook SHALL let only a spec-reviewer write reviews/amend.md, and only while a proposal exists.
- [ ] [ADDED] AC-9: WHEN an amendment is accepted with full, THE SYSTEM SHALL update the baseline, so that a later start of another plan does not halt.
- [ ] [MODIFIED] AC-10: WHEN resume succeeds, THE SYSTEM SHALL return and print the open proposal with its verdict, and whether the plan files changed.

## Scope / Lanes

- `tests/v3/autonomy-full-amend.test.mjs` — test-agent (`tests`)
- `tests/v3/seams.test.mjs` — test-agent (`tests`)
- `scripts/lib/cmd/amend.mjs` — code-agent (`amend`)
- `scripts/lib/cmd/amend-review.mjs` — code-agent (`amend`)
- `scripts/lib/cmd/review.mjs` — code-agent (`amend`)
- `scripts/lib/cmd/owner.mjs` — code-agent (`amend`)
- `scripts/lib/baseline.mjs` — code-agent (`amend`)
- `scripts/lib/perm.mjs` — code-agent (`amend`)
- `scripts/lib/guard-v3.mjs` — code-agent (`amend`)
- `scripts/schemas/run.schema.json` — code-agent (`amend`)
- `scripts/schemas/constitution.json` — code-agent (`amend`)
- `scripts/swarm.mjs` — code-agent (`amend`)
- Order: tests first (default)

## Contracts

The shared contracts are in `docs/specs/2026-12-25-autonomy-full/contracts.md`; read the ones named here. They win over this section.

- [ADDED] C-06.
- [MODIFIED] `riskyChanges()` in `cmd/amend.mjs` already lists the changes; let it also return the forbidden ones, so that one comparison serves both. Tests pin its present text for a human.
- Move the model checks of `review start` (allowlist, diversity) into a function that both commands call; do not copy them.
- [MODIFIED] `allowedWrite()` in `perm.mjs` gives a reviewer exactly `reviews/<kind>.md`; add `amend.md` for `spec-reviewer` while `run.proposal` exists. `mayRead` in `guard-v3.mjs` refuses `cat` of `amend.diff.md` for that role; allow this one file.
- Contracts used elsewhere: read `contracts` of the other plans of the spec from the baseline side (the files of this checkout), their group from `spec.json`, and whether they are closed with `isClosed()` and, for group members, `isPlanClosedOnBranch()`.
- `--discard` writes files that an agent changed. It restores only `plan.json`, `plan.md` and the listed contracts, and only when the stored copy fits `run.planFp`. `amend.diff.md` is overwritten by the next proposal, so the dropped text goes to `amend.dropped-<n>.md`.
- [MODIFIED] R-006 in `constitution.json` describes the new rule for `"full"`.

## Test Matrix

Each oracle comes from `contracts.md`, not from the code. See every new test fail before the code exists.

- TC-01: one case for every property of `plan.json` in the schema: changed, added, removed → free, reviewable or forbidden as in C-06; a property that the test does not know makes it fail (AC-1)
- TC-02: criterion text changed by one letter, order swapped, duplicate invariant ids; a new criterion → only the last one passes (AC-1)
- TC-03: a contract used by a closed plan, by another group member, by a later plan only → forbidden, forbidden, allowed (AC-1)
- TC-04: scope of a task widened in `plan.json` and `plan.md` → proposal, both texts in `amend.diff.md` (AC-2)
- TC-05: PASS with evidence → applied, counts kept, `verify` null, `human: false`, `reviewed: true` (AC-3)
- TC-06: FAIL, INCONCLUSIVE, empty file, PASS without evidence, file edited after PASS → refused, `run.json` byte-identical (AC-4)
- TC-07: discard after a change of `plan.md` and a contract → bytes equal the stored copy, also with `\r\n`; with a stored copy that does not fit → refused (AC-5)
- TC-08: fourth proposal → refused; after `escalate` one more is allowed; same text after `resume` without a verdict → does not count, the 7th time it does; nothing changed → `E_USAGE` (AC-6)
- TC-09: stop after each of the three writes of `--reviewed`, run it again → same state as without a stop, and the next plan starts without a halt (AC-3, AC-9)
- TC-10: two discards → two files with the dropped text (AC-5)
- TC-11: plain `plan amend --token` with a changed scope → refused with full, accepted with `"auto"` as today; human at a terminal → accepted (AC-7)
- TC-12: `amend.md` written by code-agent, quality-reviewer, the orchestrator → denied; by spec-reviewer with and without a proposal → allowed, denied (AC-8)
- TC-13: accepted amendment, close, next plan starts → no halt (AC-9)
- TC-14: `resume` with a proposal without verdict, with PASS, and with changed files only (AC-10)

## NFR & Performance Budget

- Expected Data Scale: specs of 1 to 10 plans, repos of up to some thousand files.
- Performance Budget: no extra git process in the hook; with `"manual"` and `"auto"`, no extra git process in any command.
- Verification Layer: integration tests with real git repos in temporary folders.

## Out of Scope

- Loosening the forbidden list, for example for typos or new packages (ADR-07).
- The text that tells the reviewer what to judge (plan 06).
- Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
