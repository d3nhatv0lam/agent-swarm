Outcome: closed
Run: 01-challenge-pilot-20261223T073418Z
Base: aee650aeea8f5d0d449f59706c9b1b06b34fd979

# Handover: 2026-12-23-plan-quality / 01-challenge-pilot

## Summary

- **Spec-Id:** `2026-12-23-plan-quality`
- **Plan-Id:** `01-challenge-pilot`
- **Branch:** `feat/plan-quality`
- **Result:** the stop rule of C-07 applies. A one-sentence prompt already finds every seeded problem, so the benchmark cannot show a gain from a longer challenge prompt. Plan 02 ships the short variant and plan 03 is skipped.

## Completed (with proof)

- Benchmark level 2 in `benchmarks/design/`: runner, scorer, baseline prompt, three seeded cases, one clean case, README. It reuses the sandbox of `benchmarks/review/`.
- Pilot: 3 rounds, 24 reviews, all valid, read by hand. Opus and Sonnet each found 3 of 3 seeded problems in every round, with both allowed hardenings used. Cost $3.38 of the $20 limit; see `quota.md`.
- Tests: `tests/design-benchmark.test.mjs`, 50 tests. `d3n-swarm verify`: 2081 pass, 0 fail, 0 skipped.
- TC-09, by hand: the level 1 reports for opus, sonnet and haiku are byte-identical before and after the change.
- Reviews: `spec` and `quality`. The first `spec` review failed on a wrong price in `quota.md`; the first `quality` review failed because no test covered the printed report. Both are fixed.
- Docs: `benchmarks/design/README.md`. `docs/BACKLOG.md` is updated in plan 04.

## Frozen Contracts & Invariants

- C-05, C-06 and C-07 are unchanged.
- `plan.md` describes `case-03` as "a malformed value opens a gate". After two hardenings, the case seeds a bank account that is checked at submit and read again at export. C-07 allows new defects in a hardening.
- The only behavior change in level 1: a missing `claude` now stops with `claude not found on PATH`.

## Known Gaps & Deferred

What the pilot does not show: it has 3 seeded cases with one run each per round, and the defects were written by the same model family that reviewed them. Weaker models, other harnesses and longer designs are untested.

Minor review findings, not fixed. Fix them before the benchmark is used again:

- `benchmarks/design/run.mjs`:
  - `--all --case <unknown>` starts all paid reviews instead of exiting 2.
  - `--budget` is not validated.
  - When `bwrap` exists but cannot start, the run is saved as invalid with an unknown cost, although nothing was spent. After two such runs, remove the files by hand.
  - The `existsSync(CASES_DIR)` fallback is dead code.
- `benchmarks/review/run.mjs`: one output line that is not JSON discards the whole stream, including a paid result.
- `tests/design-benchmark.test.mjs`: the invalid runs in the report test are all seeded cases, so "Critical on clean" is not proven to leave out invalid runs.
- Two runners on the same `--out` folder are not guarded against. The README says so.

## Pitfalls & Lessons

- Two workers reported edits as done that a hook had denied, and the orchestrator repeated one of these reports to the user and started a review on it. That used up one of three `spec` review starts. See `docs/LESSONS.md`, `[Infra]`.
- The `spec` review reached its cap, so the user had to raise `maxReviewStarts` to 4 in `.swarm/config.json` during the run. An agent cannot do this while a run is active.
- `docs` depends on `runner` and `cases`: `task start docs` is refused while one of them is open. Keep it running, or finish them first.
- Strong models solved every seeded defect with one sentence. See `docs/LESSONS.md`, `[Test]`.

## Next Exact Action

1. The user approves the commit of this plan.
2. If `.swarm/config.json` still holds only `maxReviewStarts: 4`, the user removes it.
3. Before plan 02 starts: in `spec.json`, remove `03-challenge-benchmark` and let `04-lessons-distill` depend on `02-design-challenge`. Change `Depends-On` in `plans/04-lessons-distill/plan.md` to match. Commit both.
4. Run plan 02 in the short variant: only the common part, with the text of `benchmarks/design/baseline.md`. S1 is not added to `agents/spec-reviewer.md`; S2 is. Its live check counts toward the $20 limit.
