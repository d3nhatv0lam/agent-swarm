Outcome: closed
Run: 03-review-cases-20261224T055856Z
Base: 78ac72efe73ca04898c26ecebb2992806d5e0eb4

# Handover: 2026-12-24-backlog-batch / 03-review-cases

## Summary

- The review benchmark has 15 cases: 12 seeded, 3 clean. New are `case-11` to `case-15`.
- All 3 tasks are `done`. `npm test`: 2248 tests, 2248 pass, 0 fail, 0 skipped.
- Builders: `claude:opus` (`tests`, `cases`), `claude:sonnet` (`readme`). Reviews: `claude:sonnet`, a new agent each time. The pool has only these two models on this harness; Sonnet built nothing but the README.
- `autonomy: auto`, hands-off.

Docs: `benchmarks/review/README.md`. README.md, CHANGELOG.md, spec/ and docs/ outside this plan's folder are unchanged, because plan 04 owns them.
Lessons: none — collected after the group merge

## Completed

- **AC-1 to AC-4:** `tests/review-benchmark.test.mjs`, `benchmarks/review/answers.mjs`. Three proofs, one mutant.
- **AC-2, AC-5:** `benchmarks/review/cases/case-11` to `case-15`; base tests are also run on the base alone.
- **AC-6:** `benchmarks/review/README.md`.

## Reviews

| Kind | Round | Verdict | Findings |
|---|---|---|---|
| spec | 1 | FAIL | Important: a comment in the `case-13` tests named the condition that hides the defect. Minor: test names in `case-14` listed the kinds of change. Both fixed. |
| spec | 2 | PASS | Minor: a missing space in four test lines. |
| quality | 1 | PASS | 7 Minor: loose or narrow `about` patterns; error behavior in the plans of `case-12` and `case-15` without a test. |
| spec | 3 | PASS | 3 Minor: rare wordings that are misjudged in `case-13` and `case-15`; the missing space. |
| quality | 2 | PASS | 6 Minor, listed under "Open". |

## Reopens

1. `tests`, before the reviews: single edits of the case code stayed green for behavior that the case plans promise (the undo in `case-11` and `case-13`, links and names in `case-12`, conflicts in `case-14`, two targets in `case-11`). That would have been a second weakness in the seeded cases and a false alarm in the clean one.
2. `tests`, after spec round 1: the hints named above. This used the last reopen of the task.
3. `cases`, after quality round 1 although it was a PASS: three unrelated findings on `case-15` and one on `case-13` scored as found when run through `scoreRun`, and a correct one on `case-13` as missed (AC-4).

## Open (all Minor)

- The patterns in `answers.mjs` stay a heuristic. Known wrong scores: `case-13` misses "a caller standing on `feat/other` gets the plans merged there"; `case-15` misses "no test fails if the isClean line is deleted" and accepts any finding on `dirty-tree.test.mjs` that says `main` or "protected". `case-11` and `case-14` miss some wordings without "pattern" or "rename". Read every finding by hand, also those scored as found.
- No test pins the near-miss sentences behind the pattern rewrite.
- `case-11` and `case-14` count a pure test-gap finding as found, like the older cases.
- `case-15`: the order of the checks and their own messages are untested. This is the seeded weakness itself.
- `case-12`: two guards against a race (`mkdir` of the target, the empty old value of `update-ref`) have no test.
- Four test lines in `case-14` and `case-15` lack a space after a comma.

## Unproven

- Whether the new cases are harder: no model has reviewed them. `benchmarks/review/run.mjs` was not run.
- The reviewers could not run code (their hook allows read-only git). Proofs, mutant and suite were run by the workers and by `verify`; the orchestrator reran the pattern sentences and a set of single edits.
- macOS, Windows, and other versions than git 2.56.1 and Node 26.15.1.

## Pitfalls & Lessons

- **A green case can still hold a second weakness.** The case code was correct and its tests passed, but ten single edits of promised behavior went unnoticed. For a benchmark case, break each promised behavior once; what stays green must be the seeded problem or nothing.
- **A test setup comment can be the answer.** "`into` is checked out" was true and helpful, and it named the exact assumption that hides the defect. Test names that list cases ("added, edited and deleted") do the same by what they leave out.
- **Try an answer pattern with wrong findings, not only right ones.** The test used one unrelated sentence, "the name is unclear", and stayed green while three ordinary unrelated findings scored as found. Write the sentences before the pattern, and keep a fresh set for the end: the first rewrite passed its own sentences and found 2 of 8 new ones.
- **Every promise in a case plan needs a test.** An extra sentence about an error made the clean case easier to flag. Remove the sentence or test it.
- **A review PASS with Minor findings can still break a criterion.** The reviewer could not run the patterns and rated them Minor; running them showed that AC-4 was not met.

## Next

Plans 01 and 02 of group `a`, then the group merge, then plan 04.
