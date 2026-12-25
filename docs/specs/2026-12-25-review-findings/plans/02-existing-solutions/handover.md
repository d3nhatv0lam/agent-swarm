Outcome: closed
Run: 02-existing-solutions-20261225T095748Z
Base: 0bb7f943e7087202ddf1da2e24ffdbbb2d6433f3

# Handover: Look for an existing solution first

## Summary

- `code-agent`, `quality-reviewer`, `d3n-plan-intake` and `d3n-brainstorm` each got one or two sentences (C-06 to C-09). No new skill, nothing changed under `scripts/`.
- The human removed the severity sentence of C-07 during the run (D-6), because the trial showed that it made the reviewer weaker.
- `npm test`: 3250 tests, 3249 passed, 0 failed, 1 skipped (Windows only). Reviews: `spec` PASS, `quality` PASS, first round each.

Docs: `CHANGELOG.md`, `docs/BACKLOG.md`

## Trial, 2026-12-25 (Claude, ponytail plugin off)

| What | Result |
|---|---|
| Review benchmark, final prompt, one run each | `case-06` found, `case-02` clean. All four lines are there, and `Proof` says `read`. |
| `code-agent`, Sonnet, 4 tasks, 2 runs each way | No difference: it reused what exists with and without C-06. |
| `code-agent`, Haiku, the same | CSV task: the installed library 2 of 2 times with C-06 (11-12 lines), 0 of 2 without (63-68 lines). No gain in the other three tasks. |
| `code-agent`, all 32 runs | Every hidden test passed, no package was added. |
| `quality-reviewer`, Opus, a rewritten helper | Without C-07 blocked 4 of 4. With the first C-07 (severity sentence) 0 of 4. With the final C-07 4 of 4. |
| `d3n-brainstorm`, Opus, one question | Offered a library that it had looked up and tried, next to own code and entering dates by hand. |
| Live session 1, Sonnet as orchestrator, from the request to `close` | The plan named the helper and the installed CSV library with its options, the workers used both, both reviews passed, and a `Minor` cost no extra round. All 20 tests passed, 5 of them hidden from the session. |
| Live session 2, a real defect behind green tests, from the reviews to `close` | `spec` failed with all four lines and `Proof: read`. The orchestrator reproduced the defect, reopened the tests first and then the code with scenario and cause, and the next review passed. A `Minor` went into Known Gaps. |

All of it cost about $6.

So C-07 shows no gain on this case, only that it does no harm.

## Known Gaps & Deferred

- Minor (quality review): `section()`, `read` and `count` in `tests/v3/existing-solutions.test.mjs` are copies of those in other prompt tests; they could move to `tests/v3/helpers.mjs`.
- Small tasks and few runs: a signal, no proof. Codex, Antigravity and Windows were not tried.

## Pitfalls & Lessons

- A sentence that sets a severity can weaken a reviewer who already judged well. Only the comparison with the old prompt showed it.
- `tests/fixtures/skills/d3n-plan-intake.expected.md` is a golden copy of the skill. A plan that changes the skill needs it in the globs of its test task.

Lessons: see `docs/LESSONS.md`, `[Test]` and `[Plan]`.
