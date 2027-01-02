# Plan: the swarm against a single agent

- **Date:** 2027-01-01
- **Status:** Approved by the user on 2027-01-01 up to step 0 (pilot, ceiling $15). Step 0 is done ([result](../../benchmarks/tasks/README.md)): T1 is too easy. T2 was approved and ran once per way: 54/54 hidden tests for all three, so it is too easy as well. T3 ran once per way with the judges: equal quality, and the swarm cost 4.3 times a single session with a review. Step 2 needs its own approval.
- **Backlog:** "Level 3" of the benchmark for prompt changes.

## Question

For the same request, does agent-swarm deliver software with fewer defects than one Claude Code session, and what does that cost in money, time and human attention? From what size of task on?

Earlier benchmarks compared versions of agent-swarm with each other. None answers this.

## The three ways of working

| | What runs |
|---|---|
| **A. Single** | One Claude Code session without agent-swarm |
| **B. Single + review** | As A. Then a new session reviews the result against the request and fixes what it finds |
| **C. Swarm** | agent-swarm 0.10.3 from npm, from the request to the last closed plan, with `autonomy: "full"` |

B matters most. If B is as good as C, the gain comes from a second look and not from the process.

- The main session is Opus at the same effort in all three. C picks the models of its workers and reviewers from its own `models.json`, limited to Claude, as a user would get them.
- Same Claude Code version, container, tools, permissions and browser. No personal settings, plugins, memory or `CLAUDE.md`.
- All get the same request, word for word, plus the same answer sheet with product decisions. Questions are answered only from the sheet, else with "decide yourself". A design or plan is approved without comments. No step is switched off.

## The three tasks

New domains that no prompt of this repo was tuned on. Each request fixes the outer interface (commands, routes, labels), so that the same hidden tests run on every result.

| | Start | Request | Where defects are likely |
|---|---|---|---|
| **T1 small** | An existing CLI for recurring bills, about 300 lines | Add "every last weekday of the month" and "skip once" | Short months, year change, old data files |
| **T2 medium** | An existing API for a tool library, with SQLite | Add reservations with a waiting list and expiry | Two requests at once, expiry during a pickup, repeated requests, migration of old data |
| **T3 large** | An empty folder | A shift planner for a small shop, in the browser | Night shifts, overlaps, lost input, reload, phone layout, keyboard |

## Scoring

1. **Hidden tests.** Written before any run by an author who sees only the request and the answer sheet. Each test names the sentence of the request that it checks; what the request does not settle is not tested. The tests must pass on a reference solution and fail on at least 5 broken copies of it per task.
2. **Blind review.** Two judges, one Claude and one Gemini, get only the code under a random label. Plans, `.swarm/`, handovers, lessons and the git history are removed. A defect counts only after it was reproduced by running the code. Traces of the process can remain in the code, so blinding is not perfect.

**Main measures**
- Share of hidden tests passed.
- Number of serious defects: a wrong stored value, lost data, or a main function that does not work in normal use. From both sources, each defect once.

**Side measures:** cost of all sessions and subagents, minutes, number of times a human was needed, whether it stopped early, and lines of code.

A run that stops or reaches its cap is scored with the code that it left. Only an outage or a broken fixture makes a run invalid; it is then repeated and reported.

## Steps and cost caps

The same cap holds for all three ways. These are ceilings, not estimates. The only basis so far is one app built with 0.9.0 for $16.45.

| Step | Sessions | Cap per run | Ceiling |
|---|---|---|---|
| **0. Pilot:** T1, once each. Repairs the setup and does not count | 3 | $5 | $15 |
| **1. First result:** T1, T2, T3, once each | 9 | $5, $12, $30 | $141 |
| Judges for step 1 | | | $10 |
| **Total up to here** | | | **$166** |
| **2. Repeat:** two more runs per cell | 18 | as in step 1 | $282, plus judges |

- After step 0 the real costs are reported, with a new estimate, and the user decides about step 1.
- Step 2 needs its own approval. To spend less, repeat only the size where step 1 is unclear.
- **Changed before the first run:** B goes on from the very result of A of the same round, so A and B differ only in the review, and A is paid once. The cap covers both sessions of B.
- Runs of one task start at the same time, so that a slow hour hits all three.
- Writing and checking the tasks and hidden tests also uses quota. It is not in the table.

## Rules for the decision, fixed before the runs

Read per task size, C against B:

| Result | What follows |
|---|---|
| C has fewer serious defects, and no lower share of hidden tests | The swarm is worth recommending for this size, with its price named in the README |
| Equal quality, and C costs more | Recommend a single session with a review for this size. Design `lite`, or let `agent-swarm` say that the task is too small |
| C is worse | Find the cause in the logs before any new feature |
| B is no better than A either | The task was too easy and says nothing. Replace it |

- **After step 1** every result is called a signal. No claim goes into the README.
- **After step 2** a claim needs the same direction in all three runs of that size. Every single run is published, also the bad ones.
- Three runs per cell find only large differences. "Not shown" is not "equal".

## Limits

- Three tasks by one author, one main model, only Claude Code.
- It measures the first delivery, not how easy the code is to change a month later.
- With `"full"`, nobody corrects the swarm during a run, and nobody corrects A or B either. Work with an attentive human is not measured.

## To build, only after the approval

- A runner for T1 that reuses the sandbox of `benchmarks/review/run.mjs`, then the pilot. T2 and T3 follow only if the pilot works.
- Check in the pilot: the reported cost includes subagents; C really ran its hooks, reviews and plan audit; A and B did not see agent-swarm.
