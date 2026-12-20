Outcome: closed
Run: 04-test-first-20261220T132856Z
Base: 152b18597b0ae50612df6212255ad452cada4a15

# Handover: 2026-12-20-agent-swarm-v3.0 / 04-test-first (close)

## Summary

- Run on the installed P2 bundle (no self-update after P3, because P5 was ACTIVE). Started without a `[plan-audit]` (user decision).
- All 5 tasks `done`, 0 `task fail`. Builders and test authors: agy Neon / Hydrogen only. Reviews: Claude Opus. Round 1: spec PASS, quality FAIL, security FAIL. Round 2: all three PASS.
- `npm test`: 439 tests, 438 pass, 1 known red: `tests/guardrails-v22.test.mjs` TC-05, until the P5 work lands (see Next Exact Action).
- Red-first was checked by hand: every file in `tests/v3/p4` failed while `scripts/` was still at base (for `review-fixes.test.mjs`: before the round 1 fixes).

## Completed

- **AC-1 to AC-3:** `verify` and `verify --red` (`cmd/verify.mjs`, `proc.mjs`, `evidence.mjs`, `withRunLockAsync`).
- **AC-4, AC-5:** `E_NO_EVIDENCE` in `task done` and `close`, `E_RED_REQUIRED` in builder `task start`, `E_AC_UNTESTED` in `close`; the `ui` kind ignores spec-folder paths.
- **AC-6:** `task brief <id>`.
- **AC-7:** scenario and NFR suites; `task done` and `close` stay at 5 git spawns or fewer.
- **AC-8:** the three findings P3 deferred: handover tmp written before the archive, 1 MB cap on the final handover, deleted `docs/LESSONS.md` no longer satisfies R-009.

## Amendments during the run

Two safe amends (no human gate):
1. Contracts section 6 gained E6 (eleven existing tests that E2 could not adapt); the `STALE` fields and the skipped-only red result were pinned.
2. AC-4 "Evidence lifetime" after review round 1; `amend.mjs` and `owner.mjs` joined `t-gates`.

Supersedes: see `plan.md` Contracts section 1 (red-check scope, one entry per mode, failing `verify` exits 0, `./` prefix).

## Fixed after review round 1

Both were reproduced before the fix:
- A missing, corrupt or over-1 MB `plan.snapshot.json` emptied the AC list, and `verify --red` passed with no tests. Now `E_STATE_CORRUPT`.
- Green evidence survived a `plan amend` that changed `verifyCmd`. Now `plan amend` and a rebasing `resume` clear `run.verify`, and `verify` refuses its final write when plan, command or base changed.

## Deferred findings

All Minor. The target plans are proposals; none of these is in a plan yet.

| Finding | Location | Target |
|---|---|---|
| A runner that never starts (exit 127, for example a typo in `testFile`) counts as red, so `--red` passes with no test run | `scripts/lib/cmd/verify.mjs`, `scripts/lib/proc.mjs` | P6, needs a contract decision |
| `start` accepts contracts whose snapshot exceeds 1 MB; every later gate then refuses with `E_STATE_CORRUPT` | `scripts/lib/cmd/start.mjs:446-452` | P6 |
| `plan amend` writes `run.json` before the snapshot; a failure between the two leaves the old AC list. Fix: refuse when `snapshot.planFp !== run.planFp` | `scripts/lib/cmd/amend.mjs:360-368`, `scripts/lib/evidence.mjs:8` | P6 |
| No SIGINT/SIGTERM handling: a killed `verify` leaves the suite and the red worktree behind. Background processes also survive a normal test exit | `scripts/lib/proc.mjs` | P6 |
| Red evidence is bound to file names: a test weakened after `--red`, while its task still runs, is not caught (AC-5 as written) | `scripts/lib/evidence.mjs` `checkRed` | P6, needs a contract decision |
| After a rebase onto a commit holding the run's own tests, every AC is `E_AC_UNTESTED`; recovery needs an amend with a new test task | `scripts/lib/cmd/owner.mjs:166-185` | P6 (document) |
| A base test path that changes between file and directory is always skipped (fails closed) | `scripts/lib/cmd/verify.mjs:217-282` | P6 |
| An abort between two red files gives `E_INTERNAL` instead of `E_NO_RUN` | `scripts/lib/cmd/verify.mjs` | P6 |
| A symlinked `current/orchestrator` redirects the verify logs (needs a write R-021 forbids) | `scripts/lib/cmd/verify.mjs` | P6 |
| Test-file selection is repeated in `verify`, `task` and `close`; the config reader repeats `start` and `plancheck` | `scripts/lib/cmd/*.mjs` | P6 |
| Human output: `verify` omits `treeChanged`, `timedOut` and skipped names; `task brief` prints control characters; the `E_STATE_CORRUPT` hint does not mention `plan amend` | `scripts/swarm.mjs:203-210`, `cmd/brief.mjs:64`, `cmd/common.mjs:318` | P6 |
| Contract text: `cli.md` rows for `verify`, `resume` and `amend`, and the INV-02 reader list, miss the new behaviour | `contracts/cli.md:37,46,49`, `contracts.md:8` | P6-AC2 |
| Weak tests: `E_STALE_REV` retry never reached; "exactly the timeout" uses a longer sleep; no test of the 900 s default; leaked temp dir unchecked; 1 s timeout test may flake; `task done` and `close` untimed at 2,000 files | `tests/v3/p4/verify.test.mjs`, `tests/v3/p4/perf.test.mjs` | P6 |

## Pitfalls & Lessons

- **A missing value opened a gate.** An unreadable snapshot became an empty AC list, and "nothing to check" read as "all checked". Three commands had the same fallback.
- **Evidence must name what it proves.** `contentFp` excludes the spec folder, so a changed test command did not make the evidence stale.
- **Pinned test edits were too narrow.** The plan assumed two mechanical edits would adapt every old test; eleven needed more. Ask a test author to list the exceptions before the run starts.
- **Cheap builders guess helper signatures.** `t-brief` called three helpers wrongly on the first try. Put the real signatures in the brief.
- **A fixture can contain the thing it must not match:** a file meant to hold only `AC-10` also said "should not match AC-1".

## Next Exact Action

1. The human approves the commit on `v3`.
2. P5 was aborted while P4 ran (`d7c264e` on `v3-p5`, a wip commit, no handover), so there is nothing to merge yet. TC-05 stays red on `v3` until the replacement P5 work lands; the human decides how P5 continues. Self-update and install need no active run in either checkout.
3. Before P6 starts on the new bundle, the human creates `.swarm/config.json` with `verify.test` and `verify.testFile` (one `"{file}"` argument). Without it `verify --red` refuses with `E_USAGE` and no builder can start. Agents cannot write that file.
4. From P6 on, a builder cannot start while a test task is `running`, so test files are frozen before review; fixing them needs a `plan amend`, which also clears the evidence.
