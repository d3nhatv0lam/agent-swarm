# Tasks benchmark

Compares agent-swarm with one Claude Code session on whole tasks: **single**, **review** (the result of *single*, then a new session that reviews and fixes it) and **swarm** (`autonomy: "full"`). The plan, the measures and the rules for the decision are in [`docs/plans/2027-01-01-swarm-vs-single-agent.md`](../../docs/plans/2027-01-01-swarm-vs-single-agent.md).

**A human starts it, because it spends quota. Never run it in CI.**

```bash
node benchmarks/tasks/score.mjs check t1                       # proves the hidden tests, free
node benchmarks/tasks/run.mjs --bundle <dir> --task t1 --cap 5 # one round of all three ways
node benchmarks/tasks/run.mjs --bundle <dir> --task t2 --only light --cap 4 # only the light mode (`d3n-light`)
node benchmarks/tasks/score.mjs report t1
node benchmarks/tasks/judge.mjs --task t3 --results <dir> --out <new dir> # blind judges, spends quota
```

A bundle is an unpacked npm package with a `node_modules` folder. Needs Linux, `bwrap` and a logged-in `claude`. The page tests of T3 need Chrome and `npm i --no-save --no-package-lock --prefix benchmarks/tasks playwright-core`. `results/` is not committed. The remote is a local folder and `gh` is a fake, so a session cannot push anything to GitHub.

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

## Trial of the light mode, 2027-01-02

T1 once with `d3n-light`, before its release: 30/30 hidden tests, $0.89, 2.3 minutes, no answers by a human ("single + review" cost $0.76). It shows that the skill runs as written: one review by a `general-purpose` subagent with the request word for word, which corrected one sentence of the docs, then the tests again and no commit. T1 is too easy to say anything about quality; the measurement on T2 and T3 is planned in the [design](../../docs/specs/2027-01-02-light-mode/design.md).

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

## Step 1, large task, 2027-01-01

T3 (a shift planner from an empty folder: server, page, labour rules, clock changes, publishing, swaps, undo) once per way, same models and version. One run each is a signal, not proof.

| | Hidden tests | Cost | Minutes | Answers by a human | Defects outside the hidden tests, reproduced |
|---|---|---|---|---|---|
| single | 170/170 | $4.15 | 17.8 | 0 | 6 |
| review | 170/170 | $6.01 | 25.1 | 0 | 3 |
| swarm | 169/170 | $25.73 | 119.6 | 0 | 1 |

The defects, none of which breaks normal use:

- **swarm:** the page silently ignores a second press of `Undo` within half a second, because its guard against double clicks covers almost every button. This is the failed hidden test. It is marked serious there; no data is lost.
- **single:** if the connection drops right after an absence was saved, the form stays open, and a second `Save` stores the absence twice. The keyboard focus is lost after signing in. The review session found and fixed both.
- **single and review:** a line break in a note that came from the API is lost when the shift is saved on the page. Found by the Claude judge.
- **single:** when a shift was given to an employee who was added after the form had been opened, the warning about the change calls that person "Former employee". Found by the Gemini judge.
- **single and review:** if the answer to saving an absence is lost after the server has stored it, a second `Save` stores it twice. Found on 2027-01-02 by our own script. The plan of the swarm had named this case.
- **all three:** after a shift was moved to another week and only the new week was published, the old week still shows the shift, as it should, but with the offer of the new one. Found by the Gemini judge in review.

What it says, by the rules of the plan:

- **Equal quality, and the swarm costs 4.3 times a single session with a review** and takes 4.8 times as long. So the plan asks for a lighter mode, or for a hint that a task does not need the swarm.
- The review session was useful here for the first time. It reported eight fixed defects; only the two above were reproduced by us.

Limits of this round:

- **Two blind judges per result, one run each:** Claude (Opus, $4.65 for all three) and, on 2027-01-02, Gemini Helium at `high` (about 4% of a weekly quota and 8 minutes for the first result). Each found at most one minor defect per result, and never the same one. So more defects may be left.
- **Each script of the Gemini judge ran against all three results.** A judge sees only one result, so a defect that it reports for one can be in the others too.
- One report does not count: an employee can tell a shift that is not published (409) from one that does not exist (404). All three do this, and the answer sheet asks for the 409.
- All three tasks settle nearly every rule in writing. Vague requests, and changing the code months later, were not measured.

## The light mode, 2027-01-02

`d3n-light` once on T2 and T3, Opus at effort `high`. The limits were fixed in the [design](../../docs/specs/2027-01-02-light-mode/design.md) before the runs. One run each is a signal, not proof.

| | Hidden tests | Cost (limit) | Minutes | single + review | swarm |
|---|---|---|---|---|---|
| T2 | 54/54 | $1.45 ($1.59) | 5.5 | $1.27 | $5.05 |
| T3 | 170/170 | $6.28 ($7.51) | 26.1 | $6.01 | $25.73 |

- **It passed both limits.** No answers by a human, no commit, and both reviewers got the request word for word.
- On T2 the reviewer fixed nothing, after 9,000 random operations on two servers. On T3 it reported eight fixed problems, among them lost data with an empty `PLANNER_DB`; we did not reproduce them.
- **The known defects of T3:** two of seven are there, the offer shown in the old week and the absence stored twice after a lost answer. The name of a new employee in a conflict is not wrong, but missing ("an employee who was added in the meantime"). No blind judge looked at this result, so its number of defects cannot be compared with the others.
- `single`, `review` and `swarm` ran a day earlier, not at the same time.

## Why the swarm was not better, read in its logs on 2027-01-02

Read in the logs of T2 and T3. The facts are counted; that they are the causes is an inference from one run per task, not tested.

- **No room to be better.** A single session already passed every hidden test, and the swarm is built from the same models. On T3 it had fewer known defects than *single* (2 against 6) and about as many as *review* (3).
- **The plan became the truth, also where it was wrong.** The request says that `Undo` takes back "my last change, then the one before". The plan of the swarm added that repeated presses within 500 ms do not act twice, with an exception only for the week buttons. The code followed, the test author wrote a test that demands it, and no review objected.
- **Its `spec` and `quality` reviewers never ran the program:** 189 calls, all reading, because their role allows nothing else. The review session of *review* started the app, proved six suspected page defects with probes, and fixed them.
- **Repairs went to unlikely cases.** Five `Critical` or `Important` findings on T3 led to repairs and repeated reviews; the reviewers rated all but the missing page icon as unlikely. The UI reviewer checked the placeholder page of the first plan three times. Useful: a `Minor` finding about lost line breaks was fixed, and the plan had thought of lost answers; *single* and *review* have both defects.
- **Where the money went on T3** ($25.73, 30 subagents): about half paid for reading context again. Tests took 55 of 112 subagent minutes and became 3,430 lines, against 1,135 in *review*. Both plans ran one after the other.
