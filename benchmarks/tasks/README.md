# Tasks benchmark

Compares agent-swarm with one Claude Code session on whole tasks: **single**, **review** (the result of *single*, then a new session that reviews and fixes it) and **swarm** (`autonomy: "full"`). The plan, the measures and the rules for the decision are in [`docs/plans/2027-01-01-swarm-vs-single-agent.md`](../../docs/plans/2027-01-01-swarm-vs-single-agent.md).

**A human starts it, because it spends quota. Never run it in CI.**

```bash
node benchmarks/tasks/score.mjs check t1                       # proves the hidden tests, free
node benchmarks/tasks/run.mjs --bundle <dir> --task t1 --cap 5 # one round of all three ways
node benchmarks/tasks/score.mjs report t1
```

A bundle is an unpacked npm package with a `node_modules` folder. Needs Linux, `bwrap` and a logged-in `claude`. `results/` is not committed. The remote is a local folder and `gh` is a fake, so a session cannot push anything to GitHub.

A task is a folder with `base/` (the start), `request.md` and `answers.md` (what every session gets), `hidden.test.mjs` (written by an author who saw no solution), `reference/` and `broken.mjs` (one plausible mistake per copy; the hidden tests must fail on each).

## Pilot, 2027-01-01

T1 once per way, Opus at effort `high`, agent-swarm 0.10.3. It tested the setup and does not count as a result.

| | Hidden tests | Cost | Minutes | Answers by a human |
|---|---|---|---|---|
| single | 30/30 | $0.44 | 1.2 | 0 |
| review | 30/30 | $0.76 | 1.9 | 0 |
| swarm | 30/30 | $3.02 | 8.0 | 0 |

- **T1 is too easy to tell the three apart.** By the rule of the plan it has to be replaced or left out.
- The setup works: the cost of the swarm includes its subagents, its plan audit and both reviews ran, and the plan was closed with a (fake) draft PR.
- No blind review was made, because the plan starts it with step 1.

## Step 1, medium task, 2027-01-01

T2 (reservations with a waiting list for an API that runs as two servers on one SQLite file) once per way, Opus at effort `high`, agent-swarm 0.10.3. One run each is a signal, not proof.

| | Hidden tests | Cost | Minutes | Answers by a human | Own tests in the project |
|---|---|---|---|---|---|
| single | 54/54 | $0.70 | 2.4 | 0 | 15 |
| review | 54/54 | $1.27 | 4.8 | 0 | 15 |
| swarm | 54/54 | $5.05 | 15.5 | 0 | 48 |

- **A tie again.** The review session found nothing and changed nothing. By the rule of the plan this task cannot tell the three apart either.
- The hidden tests catch all 11 broken copies, so they are not blind; Opus made none of these mistakes.
- The request and the answer sheet settle nearly everything. This says nothing about vague requests, where planning could matter more.
- No blind review was made, so defects that the hidden tests do not cover are not counted.
