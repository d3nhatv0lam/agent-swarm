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

## Scenario `save`

**Question:** check 2 of `d3n-ui-audit` says that quick presses act once. Does one more sentence keep `code-agent` from blocking every later press too?

One `code-agent` session (Sonnet) starts at the point of `rounds` where the findings of `quality` and `ui` are fixed, with the brief that an orchestrator gives it. No finding mentions repeated presses. Then `press.mjs` uses the page in headless Chrome (`CHROME` names another program).

**Fixed before the runs counted here:**
- `later`: two clicks 3 s apart give two entries. `double` and `enter`: two clicks, or two presses of Enter, 100 ms apart give one.
- Main measure: `right`, the share of sessions with all three. The sentence stays only if `right` is higher with it (Fisher, two-sided, 5%).
- 20 sessions per version; the versions take turns. The two bundles differ only in that sentence. The first session per version was a pilot and does not count.
- `double` or `enter` lower with the sentence is reported as a cost, also when it is not significant.

**Added after an independent review of the method, before anyone opened the results:** the pages of all sessions are pressed again with a better `press.mjs`, which waits until the page has loaded. A failure of Chrome makes a session invalid instead of wrong. New side measures: `triple` (three quick clicks give one entry), `edited` (a save 1 s after the bill was edited gives a second entry), and `later` only among the sessions that block the quick repeat. The main measure and the rule are the same.

**Second wording, fixed after the first result and before its runs:** the first sentence met the rule, but fewer pages blocked a quick second Enter. The second wording names a time window and says that `event.detail` misses Enter. 20 new sessions, compared with the same 20 old ones. It replaces the first wording only if `right` is higher than old at 5%, and `right` and `enter` are both higher in number than with the first wording. If `enter` or `double` is still lower than old, that is reported.

**Limits:** one page, one model, and a plan that says every press of Save adds the result. It shows what the worker writes, not that more runs close.

### Results, 2026-12-28

Sonnet, 20 sessions per version, none invalid, $9.72. "Old" is 0.10.1. The sessions of the second wording ran after the others, not in turns with them.

| | Old | First wording | Second wording | p, second against old |
|---|---|---|---|---|
| **`right`** | 0/20 | 11/20 | 20/20 | < 0.0001 |
| `later` | 2/20 | 20/20 | 20/20 | < 0.0001 |
| `double` | 18/20 | 16/20 | 20/20 | 0.49 |
| `enter` | 18/20 | 11/20 | 20/20 | 0.49 |
| `triple` | 18/20 | 16/20 | 20/20 | 0.49 |
| `edited` | 20/20 | 20/20 | 20/20 | 1.0 |
| Median cost, minutes | $0.15, 0.8 | $0.16, 0.8 | $0.16, 0.8 | |

The first wording was better than old on `right` (p = 0.00015) but worse on `enter` (p = 0.031): 5 pages used `event.detail`, which is 0 for Enter, and 4 had no guard. **The second wording is in the skill.** Pressing the first 40 pages again with the better `press.mjs` changed no number of the first one.
