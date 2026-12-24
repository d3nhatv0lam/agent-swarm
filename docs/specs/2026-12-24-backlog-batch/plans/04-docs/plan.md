# Plan: Document the three changes

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-24-backlog-batch`
- Depends-On: `01-windows-eol`, `02-exit-record`, `03-review-cases`
- Parallel-Group: None
- Inherited-Invariants: `INV-04`, `INV-05`

## Objective

Bring the shared docs in line with plans 01 to 03 after their merge, and leave in the backlog only what is still open.

## Acceptance Criteria

- [ ] AC-1 [MODIFIED] THE Unreleased section of CHANGELOG.md SHALL describe the line-ending fix, with its symptom and the rule that the user's own setting wins, and the new exit record text.
- [ ] AC-2 [MODIFIED] spec/SWARM_SPEC.md SHALL state which two keys the CLI takes from the system config, for which git commands, that the user's own setting wins, that the other protections stay, and that the brief says how to create the exit record.
- [ ] AC-3 [MODIFIED] README.md SHALL tell Windows users that the CLI follows core.autocrlf of Git for Windows, and that the test suite is not yet green on Windows.
- [ ] AC-4 [MODIFIED] docs/BACKLOG.md SHALL mark the two solved items as done with what is still unproven, keep the item about the red test suite on Windows, and say that the harder review cases are built but not run.
- [ ] AC-5 [ADDED] THE docs SHALL not claim a check that has not happened: neither a run on real Windows, nor a comparison with live agents, nor a benchmark result.

## Scope / Lanes

- `README.md` — docs-agent (docs)
- `CHANGELOG.md` — docs-agent (docs)
- `spec/SWARM_SPEC.md` — docs-agent (docs)
- `docs/BACKLOG.md` — docs-agent (docs)

| Task | Role | Weight | Reason |
|---|---|---|---|
| `docs` | docs-agent | light | Four files, from code that is already merged. |

## Contracts

- Sources: the merged code, `../../contracts.md`, and the `handover.md` of plans 01 to 03.
- The review cases are not in the npm package, so `CHANGELOG.md` does not mention them.
- Solved backlog items follow the existing form: `**Status:** done in [`2026-12-24-backlog-batch`](specs/2026-12-24-backlog-batch/contracts.md), plan …`.
- The human edits `docs/BACKLOG.md` too: change only the affected items.
- Do not tie a test to `[Unreleased]`. No new test: `tests/doc-contracts.test.mjs` checks links, versions and home folders.

## Test Matrix

- TC-01: `npm test` is green on Linux, including `tests/doc-contracts.test.mjs`.
- TC-02: the `spec` review compares every sentence of AC-1 to AC-5 with the merged code.
- TC-03: a search for `autocrlf`, `exit.md` and `harder cases` in `README.md`, `CHANGELOG.md`, `spec/` and `docs/` finds no sentence that describes the old behavior as current.
- The six edge-case groups do not apply: only prose changes.

## Out of Scope

Version bump and release; `docs/LESSONS.md`, which the orchestrator updates after the group merge; `benchmarks/review/README.md` (plan 03).

Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
