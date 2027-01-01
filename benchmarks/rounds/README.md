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

### Measured again with 0.10.2

**Question:** do more runs close now that check 2 of `d3n-ui-audit` no longer makes workers block a later save?

**Fixed before the runs:**
- 20 Sonnet sessions of 0.10.2 from npm, compared with the 20 "Old" sessions above (0.10.0, 13/20 closed). Main measure: `closed`, Fisher, two-sided, 5%. That needs 19/20 or more, so a smaller gain is "not shown".
- Every open run is read by hand. Side measure: open runs whose last `spec` finding is the guard against saving again (6 of the 11 open runs of both versions before).
- The first session is a pilot and does not count.

**Limits:** the old sessions ran on another day, not in turns with these.

**Results, 2026-12-29:** 20 sessions, none invalid, $11.41 (and $0.61 for the pilot), 5 at a time. `closed` 10/20 against 13/20, p = 0.52: **no gain is shown.** `oneRound` 9/20, `reopenLimit` 8/20, `startLimit` 0/20.

The 10 open runs, read by hand:
- 7: `ui` started only after the fix for `quality`. Its findings then needed a third reopen of `tests`.
- 2: `spec` failed on its last start because the new 500 ms guard also drops a press after an edit. In one of them it also named a save with empty fields.
- 1: `spec` failed on its last start on a wrong finding (the page opened from disk, although the README says to serve it).
- 0: the old guard that blocks every later save.

Seen afterwards, so not proof: 7 of 9 runs closed with `quality` and `ui` in one round, 3 of 11 without (p = 0.07).

### `task reopen` waits for all reviews

**Question:** do more runs close when the CLI refuses `task reopen` after `spec` has passed, until `quality` and `ui` have a verdict on the same files?

**Fixed before the runs:**
- "New" is 0.10.2 with that refusal and one more sentence in check 2 of `d3n-ui-audit`: a press after an edit is not a quick repeat. "Old" is 0.10.2 from npm. The result is that of both changes together.
- 20 new Sonnet sessions per version, in turns. Main measure: `closed`, Fisher, two-sided, 5%. Only then the changelog may say that more runs close. The 20 sessions of 0.10.2 above do not count here.
- Every open run is read by hand. Side measures: `oneRound`, `reopenLimit`, cost, and open runs whose last `spec` finding is a dropped press after an edit.
- One pilot session of the new version does not count.

**Limits:** the start state leaves one reopen per task, so the effect is an upper bound. 20 per version finds only a large effect.

**Results, 2026-12-29:** 20 sessions per version, none invalid, $24.20 (and $0.55 for the pilot), 8 at a time.

| | New | Old | p |
|---|---|---|---|
| **`closed`** | 15/20 | 10/20 | 0.19 |
| `oneRound` | 20/20 | 7/20 | 0.00001 |
| `reopenLimit` | 0/20 | 6/20 | 0.020 |
| `startLimit` | 0/20 | 2/20 | 0.49 |
| Median cost, minutes | $0.64, 3.7 | $0.55, 3.4 | |

**That more runs close is not shown.** The refusal does what it is for: no run stopped at the reopen limit. The CLI refused an early reopen in 11 of the 20 new sessions, and all of them went on.

The open runs, read by hand:
- New, 5: 3 where `spec` failed on its last start because a quick second press without an edit is ignored, which `d3n-ui-audit` asks for and the plan does not mention; 1 where it found a save with empty fields; 1 where the `quality` reviewers did not write their file.
- Old, 10: 6 at the reopen limit; 2 where `spec` failed on its last start on a wrong finding (the page opened from disk); 1 where the reviewers did not write their file; 1 where the orchestrator did not accept a `ui` verdict without a browser.
- Checked on 2027-01-01: those 3 come from the narrow `spec` reviewer of this benchmark, which does not use `agents/spec-reviewer.md`. The real prompt (Sonnet, 2 sessions, $0.23) called the same guard `Minor` both times. So `closed` is no measure of the real `spec-reviewer`.
- A dropped press after an edit: 0 in both, so the sentence in `d3n-ui-audit` is not shown to help. It was dropped after this result; the refusal stays.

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
