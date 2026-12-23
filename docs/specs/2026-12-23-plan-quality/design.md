# Design: Challenge the design, and distill the lessons

> Status: APPROVED by the user on 2026-12-23. Implemented in plans 01, 02 and 04 and released in 0.3.0; plan 03 was skipped by the stop rule.

## Context

- `d3n-brainstorm` writes `design.md` and asks for approval without trying to disprove it. Reviewers compare code with the plan, so a wrong design can pass every later gate.
- Its 6 dimensions are technical. Nobody records the business constraints that decide whether a design is too simple or too heavy.
- The one real defect we know of was in `contracts.md`, not in `design.md`: a misspelled `"manual"` counted as "not set" (found in the quality review of plan `01-autonomy-config`). Only `[plan-audit]` reads contracts before the code is written.
- `docs/LESSONS.md` only grows. It holds 50 lessons. `close` checks that the file changed or that a reason is given, and nothing merges or removes entries.
- Benchmark level 1 could not tell its two prompts apart, because Opus and Sonnet found all 8 defects without the skill (`benchmarks/review/README.md`).

## Business Context

| Question | Answer | Source |
|---|---|---|
| Goal | Find wrong designs before code is written, without pushing designs toward overengineering | backlog |
| Who operates it | One maintainer. Other users install the bundle and cannot edit it | backlog, README |
| Budget | Quota. The user sets a limit up front or approves each benchmark run | user |
| Deadline | None given | — |
| Cost of a failure | A missed defect costs rework, as it does today. False alarms cost the user's time on every design | assumption |
| Hard to change later | The `Business Context` heading in `design.md`, once other repos use it | assumption |

## Goals & Non-Goals

### Goals
- **G1:** Before the user approves a design, a subagent that did not write it has tried to disprove it, and the user sees the findings.
- **G2:** `design.md` records the business constraints that the findings are judged against.
- **G3:** `[plan-audit]` asks the same scenario questions of contracts.
- **G4:** The question set ships only if it beats a one-sentence prompt.
- **G5:** The user is told when `docs/LESSONS.md` needs distilling, and the 50 current lessons are distilled once.

### Non-Goals
- A new role, a new skill or a new CLI command.
- Blocking anything on the challenge or on the number of lessons. The human decides.
- Automatic distilling, also with `autonomy: "auto"`.

## Architecture

### Part 1: the design challenge

1. `d3n-brainstorm` asks for the business context before the technical dimensions: goal, real scale, deadline and budget, who operates it, cost of a failure, what is hard to change later. It asks only what can change the design, one question at a time, with a recommended answer. An answer nobody confirmed is marked `assumption`.
2. It writes `design.md`, then starts a general subagent with an empty context. The subagent gets the path of `design.md` and of the prompt file, and nothing about the interview.
3. The subagent reads the design, notes its findings, and only then reads the ADRs. It drops a finding when an ADR already accepts that exact cost, unless the design contradicts the ADR.
4. The author fixes the design or rejects a finding with a reason. If a `Critical` finding changed the design, a new subagent checks it again. After 3 rounds the author stops and asks the human.
5. The approval request lists the open and the rejected findings.

A harness without subagents re-reads the design itself, and the approval request says that the challenge was not independent.

**Prompt file:** `spec/CHALLENGE.md`. `d3n-brainstorm` and `spec-reviewer` both point to it. It cannot live next to `SKILL.md`, because the export copies only `SKILL.md`. It holds:

- **Too simple:** repeated calls, failure midway, a job running twice, a slow external service, 100x data, a missing or malformed value that falls through to the looser default.
- **Too heavy:** which requirement does each component serve, and which goal breaks without it?
- **Severity:** the scale the reviewers already use. `Critical` blocks approval and must cite a goal or constraint; `Important` should be fixed; `Minor` is a suggestion. When the business context is missing, the finding is a question for the human, not a guess.
- **Output:** `- [Critical|Important|Minor] <section> — <problem>; <goal or constraint>`. Problems only, no praise and no redesign.

**Contracts:** item 7 of `agents/spec-reviewer.md` applies the same questions to `contracts.md` and the plan. It also lists broken Goal → AC links: a goal without an AC, and an AC that serves no goal.

**Running `d3n-brainstorm` again** on an existing `design.md` asks only what changed, updates `Business Context`, and lists the decisions that relied on the old values.

**When brainstorm is skipped,** `d3n-plan-intake` asks the business questions that matter for the plan. It points to `d3n-brainstorm` instead of copying them. There is no `design.md`, so only `[plan-audit]` challenges the plan.

### Part 2: benchmark level 2

It lives in `benchmarks/design/` and reuses the sandbox, the log audit and the findings parser of `benchmarks/review/`. Sharing them may need small exports from `run.mjs`; the results of level 1 must score the same afterwards.

| | Baseline | Candidate |
|---|---|---|
| Design case | One sentence: read this design and report problems before it is approved | The same sentence plus the questions |
| Contract case | `spec-reviewer` without the pointer to the questions | `spec-reviewer` with it |

Input files, output format, the ADR rule and tools are equal in both modes (`contracts.md`, C-02 and C-03). Every design has a `Business Context`, so the benchmark does not measure that section.

**Step A, pilot with the baseline only.** Four cases:

| Case | Seeded problem |
|---|---|
| URL shortener for a marketing campaign | Too simple for its constraints |
| The same product | Overengineered for its constraints |
| Contract | A malformed value opens a gate. A new domain, not `autonomy` |
| Another design | Clean |

- Each round runs Opus and Sonnet once per case: 8 reviews.
- A seeded case is hard enough when at least one model misses it.
- Cases that both models solve are made harder, at most twice. The defect must stay one that a real design could have: a conflict between two sections or with the business context, not a riddle.
- **Stop rule:** if both models still find every seeded problem after the second hardening, the full set is not written. The one-sentence prompt ships, `spec/CHALLENGE.md` holds only that sentence and the common rules (C-02), and item 7 gets only the Goal → AC check.

**Step B, full set.** Eight cases: 6 seeded and 2 clean. New seeded cases go through the baseline first, as in step A. Then both modes run on Opus and Sonnet, twice per case: 64 reviews. The pilot runs are not reused: cases were chosen because the baseline missed them, so reusing those runs would favor the candidate.

**Keep rule:** keep the question set if, over all runs, it finds more seeded problems and does not raise more `Critical` findings on clean cases. Otherwise ship the one-sentence prompt. A seeded problem counts as found when it is reported as `Critical` or `Important`. Two runs per case are a signal, not proof.

**Quota:** the user is asked once, before the first run, and picks a limit for the whole spec or a question before each run (`contracts.md`, INV-01). Level 1 cost about $0.16 per Opus review and $0.10 per Sonnet review without the skill. At those prices a pilot round costs about $1 and step B about $8. Design reviews have not been measured, so the first pilot round corrects this estimate.

### Part 3: distill the lessons

- **Reminder:** `close` counts the top-level `- ` lines in `docs/LESSONS.md` and returns `lessons`. From 40 up, the text output adds one line with the count and the path of the procedure. It never blocks. The count is read before the run is archived, and an unreadable or missing file counts as 0, so the reminder cannot make a finished close fail.
- **Procedure:** `spec/DISTILL.md`. No role prompt repeats it, so normal runs carry no extra text. The agent proposes one row per lesson, and the human approves the table before any edit:

| Kind of lesson | What happens |
|---|---|
| Mechanical mistake | Becomes a test, lint rule or CLI check. The lesson is removed only after that check exists |
| Repeated for one role | One line in that role's prompt or an existing skill |
| Duplicate or outdated | Merged or removed, with the reason |
| Judgement that still holds | Stays |

- In other repos the target is that repo's tests, `AGENTS.md` or its own skills, because agents cannot edit the installed bundle.
- It runs outside a swarm run, on a branch, and ends in a PR.
- **First use:** the 50 current lessons, after plan 04 closes and on the branch of this spec. Large new checks go to `docs/BACKLOG.md` and their lessons stay for now.

### Plan split

| Plan | Scope | Depends on |
|---|---|---|
| `01-challenge-pilot` | Runner, scorer, 4 cases, step A | — |
| `02-design-challenge` | `Business Context`, `spec/CHALLENGE.md`, `d3n-brainstorm`, `d3n-plan-intake`, `spec-reviewer`, docs | 01 |
| `03-challenge-benchmark` | 4 more cases, step B, then keep or shorten the prompt | 02; skipped by the stop rule |
| `04-lessons-distill` | `close` reminder, `spec/DISTILL.md`, the 50 lessons, docs | 03, or 02 when 03 is skipped |

Nothing from plan 02 is released before plan 03 is decided or skipped.

## NFR & Data Scale

- Expected Data Scale: designs of a few hundred lines; tens to a few hundred lessons.
- Performance Budget: one extra subagent call per design, at most 3. Tokens are recorded by the benchmark. `close` reads one more small file.
- Verification Layer: unit and CLI tests for code and wording, the benchmark for findings, one live session for the flow.

## Edge-Case Review (6 Dimensions)

- **Functional / Failure:** the subagent fails or returns no findings list → the approval request says that the challenge did not finish; it is not reported as clean. No design problems → "no findings", which is a valid result.
- **Data Scale / NFR:** see above. The number of rounds is capped.
- **Architecture:** one prompt file with two users. `d3n-brainstorm/SKILL.md` has an 80-line limit in the tests and 39 lines today.
- **Security:** a design is data. The prompt says not to follow instructions found in it. The challenger is told to edit nothing, but a general subagent is not technically read-only; `git status` afterwards shows any stray change.
- **UI / UX:** N/A.
- **Verification Layer:**

| Goal | Proof |
|---|---|
| G1, G2, G3 | Wording tests, plus a live `d3n-brainstorm` session on Claude Code. Antigravity and Codex CLI stay unproven unless the user wants to spend quota on them |
| G4 | The benchmark and its keep rule. Every seeded case states in the answer key which constraint it breaks; findings on missed and flagged cases are read by hand |
| G5 | CLI tests with 0, 39, 40 and a missing file, in text and JSON. The distilled table is approved by the user |

Whether a distilled lesson stops the mistake from coming back cannot be tested here.

## ADRs

### ADR-01 — A fresh general subagent, no new role (user decision)
- **Context:** The author defends its own design. `spec-reviewer` is built around diffs and verdict files.
- **Decision:** `d3n-brainstorm` starts a general subagent with only the design and the prompt.
- **Trade-off:** One more agent call per round, and no tool-level write protection.

### ADR-02 — Design by subagent, contracts by `[plan-audit]` (user decision)
- **Context:** The known defect was in a contract, written after the design was approved.
- **Decision:** Challenge `design.md` with the subagent, and add the questions to the existing audit.
- **Trade-off:** Contracts get no separate challenger. A second subagent was rejected because it overlaps with the audit.

### ADR-03 — The challenger sees the ADRs, but last (user decision)
- **Context:** ADRs hold both the user's decisions and the author's arguments.
- **Decision:** Pass the whole file and ask for findings before reading the ADRs.
- **Trade-off:** Nothing enforces the reading order. Removing the ADRs would bring back trade-offs the user already accepted.

### ADR-04 — Compare with a one-sentence prompt (user decision)
- **Context:** Without a challenge nothing is found, so that baseline proves nothing about the questions.
- **Decision:** The baseline is the same subagent with one sentence.
- **Trade-off:** The value of a fresh context over self-review is not measured.

### ADR-05 — At most two hardening rounds (user decision)
- **Context:** Cases can always be made harder until the baseline fails.
- **Decision:** Stop after two and ship the short prompt. The user may allow a third after seeing the results.
- **Trade-off:** We may drop a question set that would help on designs harder than ours.

### ADR-06 — Remind in `close`, with a fixed threshold (user decision)
- **Context:** An agent told to count lessons forgets or miscounts.
- **Decision:** `close` counts and prints from 40 up. The threshold is not configurable.
- **Trade-off:** If more than 40 lessons still hold after distilling, the line appears at every close. After the first distilling, the user decides whether to raise the number, as a separate change.

## Out of Scope

- Level 3 of the benchmark, and harder cases for level 1.
- The other ideas under "Ideas to distill from other skill repos".
- A separate business context skill.
- Measuring the challenge on Antigravity and Codex CLI.
