# Plan: Park a stuck plan and commit finished ones

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-25-autonomy-full`
- Depends-On: `03-reviewed-amend`
- Parallel-Group: None
- Inherited-Invariants: `INV-01`, `INV-02`, `INV-03`, `INV-06`, `INV-07`

## Objective

A plan that cannot go on is put aside without losing its files, so that the next plan can start. One command commits closed and parked plans with proof that the files are the reviewed ones, also after a session died in between.

## Acceptance Criteria

- [ ] [ADDED] AC-1: WHEN park runs, THE SYSTEM SHALL save every changed file outside .swarm in one commit on swarm-parked/<specId>/<runId>, without moving HEAD, before it touches the index or the working tree.
- [ ] [ADDED] AC-2: WHEN a second look at the files gives the same tree, THE SYSTEM SHALL restore exactly those paths to HEAD, also in the index; IF it differs, a path cannot be saved, or a nested repository is new, THEN THE SYSTEM SHALL stop and leave every file as it was.
- [ ] [ADDED] AC-3: WHEN park ends, THE SYSTEM SHALL have written the handover with Outcome: parked, the reason, failed attempts, open findings and the branch, archived the run as parked, and stored the plan in the baseline.
- [ ] [ADDED] AC-4: IF a task is running, or the run was not escalated and --needs-human is missing, THEN park SHALL refuse and change nothing.
- [ ] [ADDED] AC-5: WHEN park runs again after it was cut off at any point, THE SYSTEM SHALL finish the remaining steps without overwriting the saved commit, and until then resume SHALL say that parking has begun and every command except status, resume, abort and park SHALL refuse.
- [ ] [MODIFIED] AC-6: spec status SHALL show a parked plan as PARKED and the plans that depend on it as BLOCKED, start SHALL refuse a parked plan with E_PLAN_PARKED, and spec check SHALL not report errors of a parked plan.
- [ ] [ADDED] AC-7: WHEN settle finds a closed plan whose HEAD, plan and content fingerprints match the archived run, THE SYSTEM SHALL commit it with the git hooks of the repo and add the commit to the ledger, also when an earlier call died between the two.
- [ ] [ADDED] AC-8: WHEN close was cut off between the archive and the last rename, settle SHALL finish the handover before it commits.
- [ ] [ADDED] AC-9: IF the proof or the commit fails, THEN settle SHALL commit nothing, store a halt and return E_SPEC_HALTED; IF a run is active in this checkout or the tree is clean, THEN it SHALL succeed and commit nothing.
- [ ] [ADDED] AC-10: WHEN a human confirms spec approve --retry, THE SYSTEM SHALL make the parked plan READY again and commit that.

## Scope / Lanes

- `tests/v3/autonomy-full-park.test.mjs` — test-agent (`tests-park`)
- `tests/v3/autonomy-full-settle.test.mjs` — test-agent (`tests-settle`)
- `scripts/lib/git.mjs` — code-agent (`park`)
- `scripts/lib/cmd/park.mjs` — code-agent (`park`)
- `scripts/lib/cmd/spec-control.mjs` — code-agent (`park`)
- `scripts/lib/cmd/guards.mjs` — code-agent (`park`)
- `scripts/lib/cmd/close.mjs` — code-agent (`park`)
- `scripts/lib/cmd/amend.mjs` — code-agent (`park`)
- `scripts/lib/cmd/owner.mjs` — code-agent (`park`)
- `scripts/lib/cmd/status.mjs` — code-agent (`park`)
- `scripts/lib/cmd/check.mjs` — code-agent (`park`)
- `scripts/lib/plancheck.mjs` — code-agent (`park`)
- `scripts/schemas/run.schema.json` — code-agent (`park`)
- `scripts/schemas/spec.schema.json` — code-agent (`park`)
- `scripts/lib/cmd/settle.mjs` — code-agent (`settle`)
- `scripts/swarm.mjs` — code-agent (`settle`)
- Order: tests first (default)

## Contracts

The shared contracts are in `docs/specs/2026-12-25-autonomy-full/contracts.md`; read the ones named here. They win over this section.

- [ADDED] C-07.
- [MODIFIED] `git()` removes `GIT_INDEX_FILE` and sets `core.hooksPath` to nothing, on purpose. The two new options are the only way around that; every other caller stays as it is.
- Saved commit: temporary index, `write-tree`, `commit-tree -p HEAD`, `update-ref` with an empty old value so that an existing branch is never overwritten. `.swarm` goes back to `HEAD` in that index and is not removed from it: a repo may track `.swarm/config.json`.
- The list of paths comes from the diff between `HEAD` and that commit, not from `git status`. Deleting is allowed only for a path that is in the commit and not in `HEAD`. Tried in git 2.56: restoring only the files leaves staged entries behind and the next `start` refuses the tree, so the index entries are reset too.
- The task `settle` owns `scripts/swarm.mjs` and adds both commands there. Tests of `park` therefore call the command function with `makeCmdCtx`; the settle tests also run both through the CLI.
- The order of the seven steps in C-07 is part of the contract. Each step first looks whether it is done.
- `loadActive()` in `cmd/guards.mjs` checks `run.parking`. `close` and plain `plan amend` do not call it and use the same check.
- `settle` compares with `run.json` in `.swarm/archive/<specId>/<runId>/`: `base` equals `HEAD`, `planFp()`, and `contentFp()` with the same `excludeDirs` as `close.mjs`. The temporary handover of `close` is `.handover.md.tmp-<pid>-<hex>` in the plan folder.
- In a linked worktree `.git` is a file; ask git for the path of the index lock.
- `specStatus()` in `cmd/check.mjs` passes the parked plans of the baseline to `plancheck.mjs`, which reads no baseline itself.

## Test Matrix

Each oracle comes from `contracts.md`, not from the code. See every new test fail before the code exists.

- TC-01: new, changed, deleted, renamed, executable, symlinked, binary and staged files, a name with spaces and one with `ü`; ignored file → all in the commit or untouched, `git status` empty, `HEAD` unchanged (AC-1, AC-2)
- TC-02: the saved commit differs from the files (a file changes in between) → stops, nothing restored, and the next `park` works (AC-2)
- TC-03: a nested repository without a commit, and one with a commit → halt that names the path, every file still there (AC-2)
- TC-04: a tracked `.swarm/config.json` with a change → untouched and not in the commit (AC-1)
- TC-05: `core.autocrlf=true` in the system config only → `settle` commits a file with one changed line as one changed line (AC-7)
- TC-06: handover text and archive after a parked run; open findings come from the review files (AC-3)
- TC-07: running task; no escalation; with `--needs-human`; with `"auto"` → refused, refused, works, refused (AC-4)
- TC-08: stop after each of the seven steps, `resume`, run again → same result as without a stop, saved commit unchanged; `task start` in between → refused; a file edited in between → halt, file kept (AC-5)
- TC-09: plan a parked, b depends on a, c does not → `PARKED`, `BLOCKED`, `READY`; `start` of a → `E_PLAN_PARKED`, also when its handover was deleted; d needs b → `blockedByParked` holds b and d (AC-6)
- TC-10: `park <planDir>` for a plan that `plan check` refuses → handover only, no branch; `spec check` of the whole spec is green afterwards (AC-3, AC-6)
- TC-11: closed run, `settle` → one commit, tree clean, ledger entry; twice → second does nothing; stop between commit and ledger, run again → entry is there (AC-7, AC-9)
- TC-12: active run with half-written files, then `settle` → returns `active`, no halt, nothing changed (AC-9)
- TC-13: a pre-commit hook in the repo runs; one that fails → no commit, halt (AC-7, AC-9)
- TC-14: one file changed after `close`; `HEAD` moved after `close`; no archived run → halt, no commit (AC-9)
- TC-15: `close` cut off after the archive → `settle` renames the file and commits, `spec status` shows `CLOSED`; with an older temporary file of an earlier try → the right one wins, the other is gone (AC-8)
- TC-16: parked run, `settle` → commit with the handover only; another changed file → halt (AC-9)
- TC-17: `spec approve --retry a` → `READY`, and `start` works (AC-10)
- TC-18: accept an amendment of the plan and of a contract, park, start the next plan that names this contract → no halt (AC-3)
- TC-19: a draft handover exists before `park`; stop during `bootstrap`, run again → finishes; stop in the middle of the restore, run again → branch still there (AC-5)

## NFR & Performance Budget

- Expected Data Scale: specs of 1 to 10 plans, repos of up to some thousand files.
- Performance Budget: no extra git process in the hook; with `"manual"` and `"auto"`, no extra git process in any command.
- Verification Layer: integration tests with real git repos in temporary folders.

## Out of Scope

- Continuing a parked plan from its branch.
- Deleting parked branches.
- Groups (plan 05).
- Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
