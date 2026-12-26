Outcome: closed
Run: 05-parallel-groups-20261226T050639Z
Base: b99c736969baba517d00a64ff228cccf2f507a24

# Handover: 05-parallel-groups

## What was built (only with `autonomy: "full"`)
- `spec worktree open` skips parked and blocked members and lists them in `skipped`, makes only the missing worktrees, and makes a half-made one again. A worktree where the plan ever had a run is never half made.
- `spec worktree verify-merge --apply` merges the closed members, brings the parked handovers and the lessons of the merged plans to the target branch in one commit, and writes all of it to the ledger before the tests. It refuses on a halted spec, and while the merge of another group is unfinished.
- After a cut-off, `settle` or a new `verify-merge` undoes the unfinished step; `verify-merge` does the rest.
- `spec approve --retry` also removes the branch and worktree of a group member when they hold nothing but the parked handover.

## Evidence
- `d3n-swarm verify`: 3886 tests, 0 failures, 1 skipped (Windows only). Spec review passed in the second round, quality review in the first.
- Tried with the CLI in temporary repos: a group with two closed plans and a parked one from `open` to `start` of the next plan; the same with a `SIGKILL` right after `merging` was stored, after the first and after the second merge. Same tree, complete ledger, each lesson once.
- The first spec review found lost work, reproduced with the CLI: `open` deleted a worktree with closed, uncommitted work. Fixed, and the same steps now keep and commit it.
- Not tried: a live session, Windows, macOS, a kill inside a git command (imitated in the tests).

Docs: none — README and SWARM_SPEC follow in plan 06.

## Known Gaps & Deferred
C-08 was corrected after the run: the undo restores only what the merge changes, because the old sentence could throw away an edit (INV-03). Both reviewers judged the narrower rule.

Decided by the orchestrator where the contract is silent: the two refusals above; `- None` is no lesson; lessons of a parked plan stay in its handover; a plan that needs another plan of its own group still refuses the group.

For plan 06: with "full", `open` returns only the worktrees that this call made, and a failure returns no list of the finished ones, so the prompts must read `spec worktree list` too.

Can lose an uncommitted edit, all unlikely:
- `merging` stays set after a failure that is no cut-off. A later `settle` or `verify-merge` then reverts an edit of `docs/LESSONS.md` or of a file that a closed member changes.
- `settle` does not check the branch before it undoes a merge.
- `--retry` removes ignored files of the worktree without naming them, also the archived run record. The parked work itself stays in its branch.

Can stop an unattended run or surprise, nothing is lost:
- `merging` does not hold the target branch: after a switch of the branch, `verify-merge` without `--into` finishes the group on the other one.
- A plan parked without a run in a half-made worktree is not committed, and `verify-merge` refuses.
- A merged member whose branch was deleted before the repeat stays out of the ledger. A cut-off merge that changes `.gitignore` can halt.
- Two `open` or `verify-merge` calls at the same time can undo each other's step. `open` works on a halted spec.
- An ignored `docs/LESSONS.md` is committed. After a switch from "full" to "auto" with `merging` set, `--retry` refuses.

Proof: a merge commit enters the ledger by its message and second parent; extra edits inside it are not seen.

Tests: no test for an unreadable archive and for about 12 conditions of low risk (list in the exit record of the test task). The test file takes about 45 s.

The suite became less stable on a busy machine: in 3 of 8 full runs with the new file, time limits of hook tests were missed (`powershell-tool.test.mjs:723` at 109 and 118 ms of 100, `perf-p2.test.mjs`). These files pass alone, the hook did not change, and one run without the new file was green and 20 s shorter. So the load of the new file probably adds to it. The last `verify` before `close` is green. Next: call the commands in-process where nothing is cut off.

## Pitfalls & Lessons
- A missing marker does not mean that nothing happened: check the archive too before deleting. Added to `docs/LESSONS.md`.
