# Plan: Parallel groups with a stuck member

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-25-autonomy-full`
- Depends-On: `04-park-settle`
- Parallel-Group: None
- Inherited-Invariants: `INV-01`, `INV-02`, `INV-03`, `INV-06`, `INV-07`

## Objective

One stuck plan of a parallel group no longer stops the others: the group opens, runs and merges without it. A group that was cut off in the middle continues.

## Acceptance Criteria

- [ ] [MODIFIED] AC-1: WHILE autonomy is full, spec worktree open SHALL create worktrees for the READY members, skip and list those that are parked or blocked by a parked plan, and succeed when none is left.
- [ ] [ADDED] AC-2: WHEN spec worktree open runs with full and some members already have a worktree, THE SYSTEM SHALL create only the missing ones and change no existing one.
- [ ] [ADDED] AC-3: IF a member has a worktree or branch that is half made by the rule of C-08, THEN spec worktree open SHALL make it again; IF it may hold work, THEN it SHALL refuse and change nothing.
- [ ] [MODIFIED] AC-4: WHILE autonomy is full, verify-merge SHALL merge the closed members, skip the parked and blocked ones, and still refuse when any other member is not closed.
- [ ] [ADDED] AC-5: WHEN verify-merge --apply runs with full, THE SYSTEM SHALL commit the parked handovers and the collected lessons on the target branch before the tests run, also when no member could be merged, and add all its commits to the ledger.
- [ ] [ADDED] AC-6: WHEN verify-merge was cut off at any point, settle SHALL undo the unfinished step without a halt, and a new verify-merge SHALL merge the rest and run the tests.
- [ ] [MODIFIED] AC-7: WHILE autonomy is full, an explicit merge policy manual SHALL still need a human at a terminal.
- [ ] [MODIFIED] AC-8: WHEN a human confirms spec approve --retry for a member of a group, THE SYSTEM SHALL also remove its worktree and branch when they hold nothing but the parked handover, and otherwise refuse.

## Scope / Lanes

- `tests/v3/autonomy-full-groups.test.mjs` — test-agent (`tests`)
- `scripts/lib/cmd/worktree.mjs` — code-agent (`groups`)
- `scripts/lib/cmd/settle.mjs` — code-agent (`groups`)
- `scripts/lib/cmd/spec-control.mjs` — code-agent (`groups`)
- `scripts/lib/worktree.mjs` — code-agent (`groups`)
- `scripts/lib/group-lessons.mjs` — code-agent (`groups`)
- `scripts/swarm.mjs` — code-agent (`groups`)
- Order: tests first (default)

## Contracts

The shared contracts are in `docs/specs/2026-12-25-autonomy-full/contracts.md`; read the ones named here. They win over this section.

- [ADDED] C-08.
- [MODIFIED] `open()` refuses today unless every member is `READY` or `CLOSED`, and `addWorktree()` refuses an existing branch or folder. Both stay for `"manual"` and `"auto"`.
- A worktree that `git worktree add` left half made shows files as deleted and also some as untracked, and is locked with the reason `initializing` (tried); `remove --force` fails on it, `remove -f -f` works.
- [MODIFIED] `verifyMerge()` fails with `not-closed-on-branch`; a member that was parked before the group opened has no branch at all. Use the baseline and `blockedByParked()`.
- A parked handover is copied with `git show <branch>:<path>`, or is already in the primary checkout; the branch itself is not merged.
- The merges use the message `merge(swarm): <specId>/<planId> (group <group>)`, which `assertMergeVerified()` looks for; do not change it.
- A new session calls `settle` before anything else, so the repair of C-08 is one function in `scripts/lib/worktree.mjs` that `settle` and `verify-merge` both call.

## Test Matrix

Each oracle comes from `contracts.md`, not from the code. See every new test fail before the code exists.

- TC-01: members a (`READY`), b (parked), c (needs b) → worktree for a only, `skipped` lists b and c (AC-1)
- TC-02: a has a worktree with a run, d has none → d is made, a is byte-identical (AC-2)
- TC-03: state after a kill inside `git worktree add` and inside `bootstrap` → made again; `settle` before `open` → no halt; a member not in `opening`: branch without a worktree → refused, worktree with an untracked file → untouched (AC-2, AC-3)
- TC-04: a closed, b parked, c blocked → a merged; a closed, d still active → refused, nothing merged; b parked with `park <planDir>` before the group opened → same result (AC-4)
- TC-05: after the merge `spec status` in the primary checkout shows `CLOSED`, `PARKED`, `BLOCKED`; a group with parked and blocked members only → `open` and `verify-merge --apply` succeed and the handovers are committed (AC-1, AC-5)
- TC-06: lessons of two plans, one bullet in both, one with an indented second line, one already in the file; no `docs/LESSONS.md` at all → each line once (AC-5)
- TC-07: stop after the first of two merges, inside a merge with and without `MERGE_HEAD`, after writing the handovers, before the ledger entry and before the tests; then `settle` and `verify-merge` → no halt, same tree, complete ledger (AC-6)
- TC-08: `"merge": "manual"` without a terminal → `E_HUMAN_REQUIRED` (AC-7)
- TC-09: `spec approve --retry b` before and after the merge of the group → b is `READY`, and `open` makes its worktree; with another commit on its branch → refused (AC-8)
- TC-10: the same group with `"auto"` behaves as in 0.7.2 (INV-01)

## NFR & Performance Budget

- Expected Data Scale: specs of 1 to 10 plans, repos of up to some thousand files.
- Performance Budget: no extra git process in the hook; with `"manual"` and `"auto"`, no extra git process in any command.
- Verification Layer: integration tests with real git repos in temporary folders.

## Out of Scope

- Solving merge conflicts.
- Removing the worktrees of a finished group.
- Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
