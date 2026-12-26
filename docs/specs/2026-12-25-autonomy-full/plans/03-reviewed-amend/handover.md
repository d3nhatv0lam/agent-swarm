Outcome: closed
Run: 03-reviewed-amend-20261226T021640Z
Base: a3e7e0288c7e7e95137572102770fe5d2ce7f5d2

# Handover: 03-reviewed-amend

## What was built
- With `"full"`, `plan amend --propose` stores a changed plan as a proposal and writes the old and new text to `reviews/amend.diff.md`. `--reviewed` applies it after a spec-reviewer's PASS for exactly that text, and `--discard` restores the approved text and saves the dropped one.
- Changed or removed criteria, invariants, reviews and contract entries, any change of `verify`, `models` or `packages`, and changed contracts that a closed plan or a group member uses always need a human.
- A contract name must be the real path of its file. Who uses a contract is read from the commit `run.base`, not from files that an agent can edit.
- `resume` returns `proposal` and `planChanged`. The model rules for reviewers exist once, in `pickReviewer()`.

## Evidence
- `d3n-swarm verify`: 3640 tests, 0 failures, 1 skipped (Windows only).
- Tried in temporary repos with the CLI of this branch: refused weaker criterion, new criterion with no verdict, FAIL, PASS, text changed after the PASS, `--discard`, `resume`. The ways around that the reviewer found were reproduced first and are refused now.
- Not tried: a live reviewer session for a proposal, Windows, macOS.

Docs: none — README and SWARM_SPEC follow in plan 06.

## Known Gaps & Deferred
- The three "Accepted limits" in C-06 of `contracts.md`, confirmed by the user in a terminal. A committed edit of a closed plan's `handover.md` works like limit 1 while the plan is not in `settled`.
- A deleted or moved branch hides a plan that is closed only on that branch.
- A contract file with an integer name (`1`) is not checked for other users: `compare()` in `amend-review.mjs` skips the first two entries by position.
- `amend.diff.md` shows no old text for a contract that the plan names for the first time.
- `approveTexts()` can drop the `amendments` entry of an earlier run from the baseline.
- `--discard` does not mention an edited file that only the proposal named.
- With a token, a forbidden change gets a hint to use `--propose`, which then refuses it.
- From the security review, read in the code and not tried: another plan's contract named with `../` or through a link is not seen as used by it (`contractsOf()`); a multi-line `--reason` stands unfenced in `amend.diff.md`; `--discard` copies the target of a linked plan file into `amend.dropped-<n>.md`.

## Pitfalls & Lessons
- The first fix compared contract names as text and trusted working files; the reviewer walked around it. The lesson is in `docs/LESSONS.md`.
- Limits that a user accepts must be in the contract before the review: a reviewer cannot treat a relayed answer as approval.
