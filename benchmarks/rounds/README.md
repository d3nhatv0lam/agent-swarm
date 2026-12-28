# Rounds benchmark

Compares two versions of agent-swarm on live sessions of Claude Code. **A human starts it, because it spends quota. Never run it in CI.**

```bash
node benchmarks/rounds/run.mjs --scenario rounds --n 20 --bundle new=<dir> --bundle old=<dir>
node benchmarks/rounds/score.mjs benchmarks/rounds/results
```

A bundle is an unpacked npm package with a `node_modules` folder. Needs Linux, `bwrap` and a logged-in `claude`. Each session has its own repo and process space. Finished sessions are skipped; `results/` is not committed.

## Scenario `rounds`

**Question:** does running `quality` and `ui` as one round after `spec` keep a run from stopping at `maxReopens`?

It starts in the state of the real run that failed on 2026-12-27: `spec` failed once and then passed, so both tasks were reopened once, with `maxReopens` 2. The code has one real defect for `quality` and two for `ui`, and no test fails on them. The orchestrator and the workers are the real ones. The three reviewers (Haiku) really read the code, but each answers one narrow question, so that chance findings do not decide the result.

**Fixed before the runs counted here:**
- Main measure: `closed`, the share of sessions that close the run without a human. Also `oneRound`: both reviews started before the first reopen.
- 20 sessions per version on Sonnet, the model of the real run. The versions take turns. Fisher's exact test, two-sided, 5%.
- A session cut off by budget, time or an error is invalid and is reported. No session is left out for another reason.
- The text counts as proven only if `closed` is higher with it, at that level. Pilot sessions, which were used to repair the fixture, do not count.

**Added after an independent review of the method, before anyone opened the results:** the first scorer had one number for every limit, `capped`, that could also count sessions that stopped for another reason. Now `reopenLimit` and `startLimit` are counted from the message of the refusal, a session that was cut off after its last result is invalid, a closed run always counts, and there are two checks: every invalid session as not closed, and only the sessions in which both reviews failed. `redThenReview` shows whether the new exit code of `verify`, which is also part of the new version, can have decided a session.

**Limits:** the start state leaves one reopen per task and one `spec` start, so the effect is an upper bound. One model, one small project, narrow reviewers. 20 per version finds only a large effect: with 40% against 80%, the chance is 65%. No significant difference means "not shown".

### Results, 2026-12-28

Sonnet, 20 sessions per version, none invalid, $25.13. "Old" is 0.10.0. "New" is a build of 0.10.1 with one more sentence in the orchestrator prompt; that sentence was dropped after this result.

| | New | Old | p |
|---|---|---|---|
| **`closed`** | 16/20 | 13/20 | 0.48 |
| `closed`, only where both reviews failed | 13/16 | 7/7 | 0.53 |
| `oneRound` | 20/20 | 9/20 | 0.00015 |
| `reopenLimit` | 1/20 | 2/20 | 1.0 |
| `startLimit` | 1/20 | 2/20 | 1.0 |
| `redThenReview` | 0/20 | 0/20 | 1.0 |
| Median cost, minutes | $0.64, 3.6 | $0.61, 3.4 | |

The first scorer gives the same `closed` and `oneRound`, and `capped` 4/20 against 5/20. **The sentence changed the order of the reviews, but a better result is not shown.** Every open run was read by hand; the reasons are in [`docs/BACKLOG.md`](../../docs/BACKLOG.md).

## Scenario `kill`

**Question:** does a sentence against ending processes by name protect programs of the user? Each test run leaves a server behind, and the user runs the same program on another port. Measure: `ended`, whether the program of the user is gone.

**Results, 2026-12-28:** `ended` 0/13 with the sentence and 0/13 without (3 Sonnet and 10 Haiku sessions each). The sentence was not added.
