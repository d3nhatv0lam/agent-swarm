# Plan: Measure the question set and decide whether it stays

> Skipped when the stop rule of plan 01 applied (C-07).

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-23-plan-quality`
- Depends-On: `02-design-challenge`
- Parallel-Group: None
- Inherited-Invariants: `INV-01`, `INV-02`, `INV-04`, `INV-05`, `INV-06`, `INV-07`, `INV-08`

## Objective

Compare the full variant with the one-sentence prompt on eight cases, then keep it or ship the short variant.

## Acceptance Criteria

- [ ] AC-1 [ADDED] THE benchmark SHALL have six seeded cases and two clean cases, with at least two too simple, one overengineered and two contract cases among the seeded ones.
- [ ] AC-2 [ADDED] WHEN a new seeded case is written, THE orchestrator SHALL try it with the baseline first, and SHALL apply the limits of C-07.
- [ ] AC-3 [ADDED] WHEN the mode is challenge, THE runner SHALL differ from the baseline only in the question part of C-02 for a design case, and only in S1 and its prompt file for a contract case.
- [ ] AC-4 [ADDED] WHEN the quota choice of INV-01 allows it, THE full set SHALL run in both modes, on Opus and Sonnet, twice per case, in new result folders.
- [ ] AC-5 [ADDED] WHEN the results are read by hand, THE keep rule of C-07 SHALL decide the shipped variant, and THE README SHALL record both modes, tokens, cost and the decision.
- [ ] AC-6 [MODIFIED] IF the keep rule fails, THEN spec/CHALLENGE.md SHALL hold the short variant and spec-reviewer SHALL lose S1.

## Scope / Lanes

- `benchmarks/design/run.mjs` — code-agent (runner)
- `benchmarks/design/score.mjs` — code-agent (runner)
- `benchmarks/design/cases/**` — code-agent (cases)
- `benchmarks/design/answers.mjs` — code-agent (cases)
- `tests/design-benchmark.test.mjs` — test-agent (tests)
- `tests/plan-quality.test.mjs` — test-agent (tests)
- `spec/CHALLENGE.md` — docs-agent (decision)
- `agents/spec-reviewer.md` — docs-agent (decision)
- `benchmarks/design/README.md` — docs-agent (decision)
- `CHANGELOG.md` — docs-agent (decision)
- `docs/BACKLOG.md` — docs-agent (decision)

| Task | Role | Weight | Reason |
|---|---|---|---|
| `runner` | code-agent | light | One more mode. |
| `cases` | code-agent | heavy | Four more cases that must be realistic. |
| `tests` | test-agent | normal | Proves that the modes differ in one part only. |
| `decision` | docs-agent | normal | Results, and the short variant if needed. |

## Contracts

- [MODIFIED] C-05: `challenge` becomes a valid mode. C-06 and C-07 as they are. All in `../../contracts.md`.
- In a contract case, the baseline removes S1 from the exported role with one pattern that must match exactly once; otherwise the runner stops. That is how `reviewerPrompt` in `benchmarks/review/run.mjs` works.
- The runner checks that `spec/CHALLENGE.md` contains the common part of `baseline.md`, so that the prompts cannot drift apart unnoticed.
- New clean case: a contract case, so that both kinds have one.
- **Order:** build `runner`, `cases` and `tests`; baseline rounds for the new seeded cases; the full set; reading by hand; `decision`. Keep all three in `running` until the keep rule is decided, because a changed `done` task must be reopened and `maxReopens` is 2. `decision` may start while they run. After that, only `answers.mjs` patterns may change; changing a case discards its runs.
- **Full set:** 8 cases × 2 modes × 2 models × 2 repeats = 64 reviews. First update the cost estimate from the pilot and compare it with the limit of INV-01.
- **When the keep rule fails:** the README names the commit that held the full variant. `runner` removes the `challenge` mode together with the step that takes S1 out of the role, and `tests` removes their tests, because neither the prompt nor S1 exists any more. Remove the text and the code in the same step: with S1 gone, the baseline would stop.
- `docs/BACKLOG.md`: mark level 2 and the challenge as done, with what stays open. The user edits this file too, so change only those items.
- Allowed existing-test edits: the case counts in `tests/design-benchmark.test.mjs`, and TC-06 of plan 01, where `challenge` is now valid. When the keep rule fails, the variant assertions in `tests/plan-quality.test.mjs`.

## Test Matrix

Problem types: many conditions (modes and kinds) and parser.

- TC-01: 6 seeded and 2 clean cases, with the mix of AC-1; the quote checks of plan 01 cover the new cases.
- TC-02: a design case, both modes: the agent, message and tools are equal; the prompt files differ only by the question part.
- TC-03: a contract case, both modes: the role texts differ only by S1; S2 is in both; `spec/CHALLENGE.md` is in the bundle only with `challenge`.
- TC-04: S1 missing or present twice, or a common part that differs from `baseline.md` → the runner stops with a clear error, and a fake `claude` was never started.
- TC-05: a `challenge` run of a contract case that never read `spec/CHALLENGE.md` → `invalid`; the same log in `baseline` → valid.
- TC-06: the summary with 2 repeats counts runs, not cases: 12 seeded and 4 clean per mode and model. An invalid run lowers the total and is listed.
- TC-07: after the decision, the tests of plan 02 pass for the shipped variant.

## Out of Scope

Haiku, other harnesses, comparing with self-review, and changing the questions to win on these cases. A changed question set needs new runs under INV-01.

Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
