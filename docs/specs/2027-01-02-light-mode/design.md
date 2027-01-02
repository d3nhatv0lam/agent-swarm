# Design: light mode

> Status: APPROVED by the user on 2027-01-02, with the name `d3n-light` and no commit of its own under `"manual"`. Built on 2027-01-02, with one [live trial](../../../benchmarks/tasks/README.md) on Claude Code; not released. The measurement below ran on the same day and passed both limits ([result](../../../benchmarks/tasks/README.md)). Replaces options A to C of the [`lite` proposal](../../plans/2026-12-21-lite-profile-proposal.md).

## Context

The [tasks benchmark](../../../benchmarks/tasks/README.md) compared three ways of working on the same clear requests, one run each:

| Task | single | single + review | swarm 0.10.3 |
|---|---|---|---|
| T1 small | 30/30, $0.44 | 30/30, $0.76 | 30/30, $3.02 |
| T2 medium | 54/54, $0.70 | 54/54, $1.27 | 54/54, $5.05 |
| T3 large | 170/170, $4.15 | 170/170, $6.01 | 169/170, $25.73 |

The swarm costs about 4 times a single session with a review and was not better. The [plan of the benchmark](../../plans/2027-01-01-swarm-vs-single-agent.md) fixed the consequence before the runs: recommend a session with a review, and design a light mode.

On T3 the swarm started 30 subagents. Each one reads the plan, the code and the diff again. That is a likely reason for the price, not a measured one.

## Business Context

- **Goal:** agent-swarm is worth using every day, also when the full process is not.
- **Real scale:** one developer, a few requests a day. `assumption`
- **Cost of a failure:** wasted quota, or a defect that a reviewer would have found.
- **Hard to change later:** the name of the skill.

## Goals & Non-Goals

- **G1:** One command takes a clear request to reviewed, tested code.
- **G2:** It costs at most 1.25 times "single + review" and is no worse on the hidden tests.
- **G3:** The full swarm stays as it is, for those who choose it.
- **Not:** better quality than "single + review". Nothing measured suggests that it is possible here, so nothing may claim it.
- **Not:** a run with lanes, tokens, `close` or an archive; an automatic choice between light and full; a new role; a change of the CLI or the hook.

## How it works

A new skill, `d3n-light`, of about 40 lines. The main session follows it:

1. **Check.** If a run is active (`d3n-swarm status`), stop and say so. Need a clean tree and a branch that is not protected; else create a feature branch. Keep the base commit. Ask only what changes the result and cannot be read from the repo, in one message.
2. **Build.** The main session writes the code, the tests and the docs itself. No plan files. Then it runs the test command (`verify.test` of `.swarm/config.json`, else the one of the repo).
3. **Review and fix.** One new subagent that may edit gets the request and the user's answers **word for word**, the base commit, and the order to review the whole change critically and fix every problem that it finds. It does not get the builder's summary, which would tell it what to believe. For each fix of a wrong behavior it adds a test.
4. **Prove.** The main session reads the fixes, runs the tests again and looks for weakened or removed assertions in the diff.
5. **Report.** What was built, what the review changed, the test result, and what nobody checked. Commit, push and draft PR only when the user asks for them or `autonomy` is `"auto"` or `"full"`; never a merge or a release.

The review runs once. A second round was not measured.

### What protects the user without a run

Read in `scripts/lib/guard-v3.mjs` and `scripts/lib/publish.mjs`, not tried live for this design:

| Protection | Full swarm | Light |
|---|---|---|
| Push to a protected branch, merge, release, publish, deploy | yes | yes, in a repo with `.swarm/` |
| Writes to hook config, the installed bundle, `.swarm/config.json` | yes | yes |
| `git reset --hard`, `stash`, commits during the work | yes | **no** |
| File lanes, read-only reviewers, blocked dependency changes | yes | **no** |
| Resume after a cut-off, archive, fixed evidence | yes | **no**, only git and the session's own history |

The README has to show this table, so that nobody takes light for the full process.

### When to use which

| | Recommend |
|---|---|
| Clear request, one session can hold it | `d3n-light` |
| Long run without supervision that has to survive cut-offs, or an audit trail is needed | full swarm |
| Vague request | not measured; `d3n-brainstorm` first, then either one |

## ADRs

### ADR-01: A skill, not a profile of the run
- **Decision:** light mode is a prompt beside the run machinery, not `"profile": "lite"` in `plan.json`.
- **Trade-off:** no CLI evidence that the review happened, only the report. A profile would need changes in `start`, `verify`, `review start`, `close`, the hook and three schemas, and would keep the plan and the handoffs, which probably cause the cost. If light mode proves itself and the missing proof hurts, a small command can follow.

### ADR-02: The reviewer also fixes
- **Decision:** unlike in the full swarm, the reviewer edits.
- **Trade-off:** nobody reviews its fixes except the main session and the tests. This is the very form that was measured as "single + review"; a read-only reviewer sends each finding back and adds rounds. ADR-0009 stays valid for the full swarm.

### ADR-03: The harness's general subagent, not `code-agent`
- **Decision:** use the general-purpose subagent of the harness. `code-agent` may not touch tests or docs.
- **Trade-off:** its name differs per harness. Claude Code has `general-purpose`. Antigravity has `self`, by its own answer in one session, not tried in a review. Codex CLI was not checked. Where none can edit, the skill says so and tells the user to start the review in a new session.

### ADR-04: The full swarm stays the meaning of `/agent-swarm`
- **Decision:** a new name, and no change of what an existing command does.
- **Trade-off:** users have to know both. The README names `d3n-light` first once the measurement below has passed, not before.

## Edge cases

- **The request is a file or several messages:** pass the path, or all messages in order. Never a summary.
- **The review finds nothing:** normal, as on T2. The report says so.
- **The review breaks the tests:** the main session fixes the cause or reverts that one fix, and names it in the report.
- **The review stops at a limit:** the report says "not reviewed". Never present the work as reviewed.
- **The task turns out too large for one session:** stop at a working state, say what is missing and offer the full swarm.
- **A screen changes:** both steps open it in a browser when one is available, otherwise the report says that nobody looked at it.

## Measurement, fixed before any run

Needs its own approval, because it spends quota. `benchmarks/tasks/run.mjs` gets a fourth way, `light`, on T2 and T3, one run each. T1 is left out: it is too easy.

| | Cap |
|---|---|
| T2 | $4 |
| T3 | $12 |
| **Ceiling** | **$16** |

| Result | What follows |
|---|---|
| Hidden tests at least as many as "single + review" (54 and 170), and cost at most $1.59 and $7.51 | Release it, and name it first in the README, with the words "one run each" |
| As good, but more expensive | Find out why in the log, and change the skill once before deciding |
| A hidden test fails | Look for the cause first. One run cannot tell chance from a defect of the skill, so repeat that task once, after approval |

Also count: whether the review subagent really ran, whether it got the request word for word, and whether the three defects found in T3 (absence stored twice, lost focus, lost line breaks) are there.

If light mode only equals "single + review", its value is one command, the hook, and a report that says what was not checked. That is the honest claim.

## Work

One plan: the skill, its entry in `EXPORTED_SKILLS`, the tests that count skills, README, `CHANGELOG.md`, and the fourth way in `run.mjs`. Then a live trial on Claude Code, then the measurement.

## Out of scope

- Exempting repeat buttons such as `Undo` from the 500 ms rule of `d3n-ui-audit`. It has its own benchmark for prompt changes.
- Making the full swarm cheaper.
- A vague-request task, and weaker models as builders.
