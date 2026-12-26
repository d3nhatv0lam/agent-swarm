# Plan: One escalation round and limits for retries

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-25-autonomy-full`
- Depends-On: `01-baseline`
- Parallel-Group: None
- Inherited-Invariants: `INV-01`, `INV-02`, `INV-06`, `INV-07`

## Objective

With `"full"`, a run that reaches a retry cap gets exactly one more round with stronger models. Agents can no longer reset a blocked task without limit, and a session that dies during a review does not use up the review cap.

## Acceptance Criteria

- [ ] [ADDED] AC-1: WHEN escalate runs with full for the first time in a run, THE SYSTEM SHALL raise all four caps of that run by one and turn blocked tasks into failed ones.
- [ ] [ADDED] AC-2: IF the run was already escalated, THEN escalate SHALL refuse with E_ATTEMPTS_EXHAUSTED; IF autonomy is not full, THEN it SHALL refuse with E_HUMAN_REQUIRED.
- [ ] [ADDED] AC-3: WHEN a task that failed with an error, or was reopened after the escalation, starts in an escalated run, THE SYSTEM SHALL use the heavy model list; for every other task it SHALL keep the list of its weight.
- [ ] [ADDED] AC-4: WHEN an escalated task starts with a model that already worked on it while the list has another entry of the owner harness, THE SYSTEM SHALL return the warning model-reused and still start the task.
- [ ] [MODIFIED] AC-5: WHEN plan amend resets the same task a second time in a run without a human, THE SYSTEM SHALL refuse with E_ATTEMPTS_EXHAUSTED and change nothing, in every autonomy mode.
- [ ] [MODIFIED] AC-6: WHEN a human confirms the reset at a terminal, THE SYSTEM SHALL always reset and SHALL not count it.
- [ ] [ADDED] AC-7: WHEN a review starts with full after a resume and the earlier start of that kind has no verdict, THE SYSTEM SHALL count it as interrupted and not as an attempt, at most 6 times per kind.
- [ ] [MODIFIED] AC-8: WHEN resume succeeds, THE SYSTEM SHALL return and print the running tasks and the reviews without a verdict.

## Scope / Lanes

- `tests/v3/autonomy-full-retries.test.mjs` — test-agent (`tests`)
- `tests/v3/tasks-reviews-amend.test.mjs` — test-agent (`tests`)
- `scripts/lib/cmd/escalate.mjs` — code-agent (`retries`)
- `scripts/lib/cmd/common.mjs` — code-agent (`retries`)
- `scripts/lib/cmd/task.mjs` — code-agent (`retries`)
- `scripts/lib/cmd/review.mjs` — code-agent (`retries`)
- `scripts/lib/cmd/amend.mjs` — code-agent (`retries`)
- `scripts/lib/cmd/owner.mjs` — code-agent (`retries`)
- `scripts/schemas/run.schema.json` — code-agent (`retries`)
- `scripts/swarm.mjs` — code-agent (`retries`)
- Order: tests first (default)

## Contracts

The shared contracts are in `docs/specs/2026-12-25-autonomy-full/contracts.md`; read the ones named here. They win over this section.

- [ADDED] C-05.
- [MODIFIED] `readRetryCaps(paths, { bundleRoot, fs })` in `cmd/common.mjs` is called in `task.mjs` (`fail`, `reopen`) and `review.mjs` (`start`); pass `run` at every call.
- [MODIFIED] `amend()` sets `byHuman`; `history` gets `{ at, event: "reset" }`. Add the optional `human: true` to the history entry in `run.schema.json`.
- An archived or active run of 0.7.2 has none of the new fields and must still load.
- The plain output prints `FIX_HINTS`, not the message, so the next step with `"full"` goes into `details.hint` (C-02, C-05). `E_ATTEMPTS_EXHAUSTED` is thrown in `task start`, `task reopen` and `review start`; `task fail` only returns `state: "blocked"`.

## Test Matrix

Each oracle comes from `contracts.md`, not from the code. See every new test fail before the code exists.

- TC-01: caps 2/2/3/6 become 3/3/4/7 after `escalate`; the attempt after that is refused (AC-1)
- TC-02: two blocked tasks and one done → both `failed`, the done one untouched (AC-1)
- TC-03: `escalate` twice, with `"auto"`, with a wrong token, on a paused run (AC-2)
- TC-04: a light task that failed → heavy list; a light task that never failed → light list; reopened before the escalation → own list (AC-3)
- TC-05: the first model again → warning with the unused entries; a list with one entry → no warning (AC-4)
- TC-06: agent resets task a once, then again → refused, `run.json` byte-identical; task b can still be reset (AC-5)
- TC-07: human resets three times; an agent reset after a human one still counts from zero (AC-6)
- TC-08: review start, no verdict, `resume`, start again → `attempts` unchanged, `interrupted` 1; the 7th counts as an attempt; without `resume` between → counts as an attempt; with `"auto"` → as today (AC-7)
- TC-09: a verdict that exists before `resume` → the next start is an attempt (AC-7)
- TC-10: plain and JSON output of `resume` with none and with two reviews (AC-8)
- TC-11: plain output of each reached cap names `escalate`, after `escalate` it names `park`, and with `"auto"` it is unchanged (AC-1, AC-2)
- TC-12: a `run.json` written by 0.7.2 loads (INV-01)

## NFR & Performance Budget

- Expected Data Scale: specs of 1 to 10 plans, repos of up to some thousand files.
- Performance Budget: no extra git process in the hook; with `"manual"` and `"auto"`, no extra git process in any command.
- Verification Layer: integration tests with real git repos in temporary folders.

## Out of Scope

- The prompts that use `escalate` (plan 06).
- Knowing which models an account really has.
- Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
