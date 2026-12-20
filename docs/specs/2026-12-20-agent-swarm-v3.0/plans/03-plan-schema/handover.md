Outcome: closed
Run: 03-plan-schema-20261220T105319Z
Base: f275e3738bc53803a088575517191fcbdce4b819

# Handover: 2026-12-20-agent-swarm-v3.0 / 03-plan-schema (close)

## Summary

- First plan run on the v3 core (`d3n-swarm`, P2 bundle). Branch `v3`. Started without a `[plan-audit]` (user decision).
- All 6 tasks `done`, 0 `task fail`. Builders and test authors: agy Neon / Hydrogen only. Reviews: Claude Opus, spec PASS (pass 3), quality PASS (pass 2).
- `node --test "tests/**/*.test.mjs"`: 370 tests, 369 pass, **1 known red** (next section).

## Known red test (user decision, pivot option A)

`tests/guardrails-v22.test.mjs` TC-05 is red on `v3` until `v3-p5` is merged. It requires every bundle script named in the exported reviewer prompts to exist, and `agents/{spec,quality}-reviewer.md` still name the deleted `check-close.mjs` / `check-plan.mjs`. Test and prompts belong to P5, whose `tests-legacy` task must exempt the three deleted scripts. After the merge `npm test` must be 100% green.

## Completed

- **AC-1, AC-4:** `scripts/lib/plancheck.mjs` (`checkPlan`, `checkSpec`, `specStatus`, SCC cycles, waves), `globsIntersect` in `glob.mjs`, `cmd/check.mjs`, and `plan check` / `spec check` / `spec status` in `swarm.mjs`.
- **AC-2:** test-shaped builder globs are refused; `attribute` gives test paths only to test-agent tasks.
- **AC-3:** `start` runs the full plan check, validates `spec.json` against its schema, and refuses open deps.
- **AC-5, AC-7:** `check-{plan,task,close}.mjs` deleted; `sync-adapters.mjs` renders `swarm.mjs` commands and takes roles only from the bundle roster.
- **AC-6:** `skills/plan-intake/SKILL.md` rewritten for `plan.json` + `plan.md`.
- **AC-8:** `close` enforces R-009 and prepends the outcome to the draft handover; `docs/LESSONS.md` is orchestrator-owned.
- **AC-9:** cross-file `$ref` scan, empty `--token`, shared contract resolver, full check in `plan amend`.
- **AC-10:** on the live spec, 01 and 02 are CLOSED, `plan check` and `spec check` exit 0.

## Amendments during the run

Three safe amends (no human gate), all recorded in `plan.md` Contracts section 6: the known-red exception and pinned-edit clarifications; `plancheck.mjs` ownership moved from `spine` to `cli`; `start` validates `spec.json`.

## Deferred findings

The target plans are proposals; none of these is in a plan yet.

| Finding | Location | Target |
|---|---|---|
| Handover write failure after the archive cannot be retried (`E_NO_RUN`). Manual recovery: prepend the `Outcome: closed`, `Run:` and `Base:` lines to the draft. Better: write the tmp file before archiving | `scripts/lib/cmd/close.mjs:230-269` | P4 |
| A draft within about 130 bytes of 1 MB closes but is never recognised as CLOSED | `scripts/lib/cmd/close.mjs:187,246` | P4 |
| Deleting `docs/LESSONS.md` satisfies R-009 | `scripts/lib/plancheck.mjs:317-322` | P4 |
| `plan amend` and `spec status` failures without `--json` do not print `details.errors` | `scripts/swarm.mjs:248-253` | P6 |
| Intersection of hostile glob pairs is costly (estimated, not on the hook path) | `scripts/lib/glob.mjs:193-258` | P6 (B.9) |
| `DEFAULT_TEST_GLOBS` loads at import; a missing schema default turns R-004 off | `scripts/lib/plancheck.mjs:36-47` | P6 |
| plan-intake: names `PLAN_NOT_READY` (never emitted; pinned by `tests/plan.test.mjs`), no `spec.json` example or `spec check` step, wrong exit-code note for a missing directory | `skills/plan-intake/SKILL.md:27,67-68` | P6-AC2 |
| Timing tests are load-sensitive: the hook p95 test failed in 2 of 20 full-suite runs, none in 16 later runs; interleaved benchmark p95 49.0 ms vs 53.6 ms at base. The live-spec test also goes red if a later draft plan is invalid | `tests/v3/perf.test.mjs:43`, `tests/v3/p3/perf-dogfood.test.mjs:101-130,185-213` | P6 |
| The P2 hook matcher reads heredoc text as shell write targets (two false denials this run: a state-file name and a bare `/`) | `scripts/lib/guard-v3.mjs`, `scripts/lib/policy-core.mjs` | P5-AC2 |
| `claude:sonnet` is not in the `heavy` model list, so the kickoff's Sonnet fallback would be refused for heavy tasks | `models.json` | user decision |

## Pitfalls & Lessons

- **Deleting a file breaks its readers in other plans.** The plan pinned its own test edits but missed a test and two prompts owned by the parallel plan P5. Search the whole repo for the file name before pinning edits.
- **Fail-open on malformed JSON, twice.** `plan check` accepted a `plan.json` holding `null`, and `start` skipped the deps gate when `deps` was not an array. Validate against the schema first; never default a malformed field to `[]`.
- **A `done` task cannot be fixed.** Review findings in `spine` files needed a `plan amend` to move ownership. Keep tasks `running` until both reviews pass.
- **`plan amend` clears reviews.** Settle pivots and amendments before starting a review.
- **"Redundant" code may be a test seam.** Removing an `existsSync` call in `close.mjs` broke a race test that injects through it.
- **agy prompt flag:** use `agy --model … --effort … -p="<brief>"`; with `-p --model …` agy takes `--model` as the prompt.

## Next Exact Action

The human approves the commit on `v3`. Self-update and install only when no run is active in either checkout (P5 was ACTIVE during this run). Then merge `v3-p5` after P5 closes.
