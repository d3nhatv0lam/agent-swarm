Outcome: closed
Run: 02-retries-20261225T161501Z
Base: 080b895f5c91dcdb455deb59e570ba87d3d7b983

# Handover: 02-retries

## What was built
- `d3n-swarm escalate --reason <text> --token <t>`: once per run, only with `"full"`. Every retry cap of the run rises by one, blocked tasks can start again, and tasks that failed use the `heavy` list. Warning `model-reused` when another model of the owner harness is still unused.
- `plan amend --reset-task` without a human works once per task and run, in every autonomy mode. A reset that a human confirms does not count.
- With `"full"`, a review whose session died does not use up `maxReviewStarts`, at most 6 times per kind.
- `resume` returns and prints `reviews`, the kinds without a verdict. With `"full"`, a reached cap names the next command.

## Evidence
- `d3n-swarm verify`: 3412 tests, 0 failures, 1 skipped (Windows only). The test author put 22 single defects into a copy; each was caught.
- Tried in temporary repos with the CLI of this branch, with `"full"` and `"auto"`: two failures, blocked, `escalate`, a refused light model, a heavy one, a third failure, a refused second `escalate`, `--reset-task`, `resume`.
- Not tried: a real session that dies during a review, Windows, macOS.

Docs: none — README and SWARM_SPEC follow in plan 06; three places there still say that `--reset-task` has no limit (added to plan 06).

## Known Gaps & Deferred
- An agent can amend a pending task out of the plan and back in, and gets a second reset. With `"full"`, plan 03 needs a reviewer for that; with `"auto"` it stays possible.
- The hint after an escalation names `park`, which comes in plan 04.
- With `"full"`, the JSON warning `leftover-not-recorded` of `task fail` still says that a human must reset the task, and a refused second reset has no hint of its own.
- `E_ATTEMPTS_EXHAUSTED` now also comes from `escalate` and `plan amend`; the `enforce` list of R-040 does not name them.

## Pitfalls & Lessons
Lessons: none — no defect was found after the tests; the plan audit had already named the three places that throw the error.
