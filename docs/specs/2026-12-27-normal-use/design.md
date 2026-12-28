# Design: normal use in plans and reviews

> Status: DONE, approved by the user on 2026-12-28. Asked by the user on 2026-12-27, in the same PR as [`2026-12-27-builtin-role-skills`](../2026-12-27-builtin-role-skills/design.md). Built without the swarm. It began as three parts; the skills for security and docs were measured and dropped.

## Context

An app built in a live trial had four functional defects:

| Defect | Where it came from |
|---|---|
| The date field keeps an old date after saving, also on the next day | The plan asked for it |
| A point in an amount is dropped, so `1.5` becomes 15 | The contract asked for it |
| `45`, meant as 45 thousand, is stored as 45 without a hint | The design left it open |
| "Cancel" while a delete runs still deletes | A review found it and rated it `Minor` |

Two causes:

1. **The plan audit did not run.** The person who played the user (an agent) told the session that no audit was needed. Nothing in the approval showed that this step was missing.
2. **Reviews accept what the plan asks for.** One review wrote about the date: "not a defect", "as plan.md requires".

## Goals & Non-Goals

- **G1:** A plan that makes normal users store wrong values or lose data is noticed before the code.
- **G2:** A review of the code reports such a defect as `Important`, also when the plan asks for it.
- **G3:** A skipped plan audit is visible to the human who approves the plan.
- **G4:** `security-agent` and `docs-agent` get a skill of their own only if a trial shows that it helps.
- **Not:** a new role, a new stop for the human, a check in the CLI that an audit ran.

## What ships

| Where | Change |
|---|---|
| `d3n-test-audit`, section 3 (read by `d3n-plan-intake` before the criteria are frozen) | One more question: does normal use hold? Play one week on paper, with what is stored after each step |
| `d3n-brainstorm`, dimension 1 | The same question while the design is made |
| `spec-reviewer`, audit of a plan | Answers the questions of that section |
| `spec-reviewer` and `quality-reviewer` | "Normal use" rule: a likely wrong value, wrong item or lost data without a clear sign is at least `Important`, also when the plan asks for it; the finding names the line of the plan. `Minor` when the plan names the effect as accepted by the user |
| `orchestrator`, `agent-swarm`, `AUTONOMY_FULL.md` | A finding caused by the plan does not reopen a task: the human changes the plan or keeps the behavior. With `"full"`, an added criterion or `park` |
| `d3n-plan-intake`, plan audit | The request for approval gives the result of the audit, or says that it did not run |

## Trials (2026-12-27)

Each side was the role as it ships, with and without the change. Reviewers were Opus unless noted. Fixture authors did not see the new texts, and answer keys stayed outside the fixtures. The fixtures and logs are not in the repo.

### Normal use: ships

| Material | Without | With |
|---|---|---|
| Real plan of the trial app, 3 defects that a plan can show, 3 runs a side | 2 of 9 | 9 of 9 |
| Two plans of other domains, 5 hidden defects each, 2 runs a side, blind judge | 18 of 20 | 20 of 20 |
| Two easier plans, 4 defects each, 1 run a side | 8 of 8 | 8 of 8 |
| Review of the real code, 2 runs a side | `PASS`, `PASS` | `FAIL`, `FAIL`: 1 and 3 of the real defects as `Important` |

- **Read the first and last row with care:** the texts were written after these defects were known. The second row is the fair test, and its gain is small. The audit was already good; it only has to run.
- For the second row, the blind judge found no false finding on either side.
- **Changed after the fact:** the draft asked for no false alarm on a clean plan. That plan turned out not to be clean: both sides answered `FAIL`, with 6 findings without the change and 8 with it. The rule could not be applied, and the two harder plans were added for this reason. Expect one or two more findings per audit.

An independent review of the change then found that a defect caused by the plan went into the reopen loop of the workers, and that a user could not keep a behavior on purpose. The two rules for this (last rows of "What ships") were added and tried once each: the review still answered `FAIL` with two real defects as `Important`; with a plan that names the date effect as accepted, that defect was no longer raised and the other one still was; the orchestrator prompt led to a question to the human, and with `"full"` to `park`.

### Skills for security and docs: dropped

A first, easier round had no room for a gain (security 12 of 12, docs 25 of 27, with and without the skill). The user asked for harder material. The rules were fixed before any run on it: a fixture counts when the role without the skill misses at least 25%, and a skill ships when it adds at least 10 points without more false findings.

| Hard fixture | Model | Runs a side | Without | With |
|---|---|---|---|---|
| Records of several clinics, 14 defects over several files, 8 decoys | Opus (heavy) | 3 | 14, 14, 14 | 14, 14, 14 |
| The same | Sonnet | 2 | 14, 14 | 14, 14 |
| The same | Haiku | 2 | 10, 7 | 5, 4 |
| The same | Gemini Helium `high` | 3 | 14, 14, 14 | 14, 14, 14 |
| The same | Gemini Hydrogen `high` | 3 | 10, 12, 13 | 13, 13, 13 |
| Marketplace with refunds, credit and payouts, 14 defects, 8 decoys | Opus | 2, without only | 14, 14 | not run, no room for a gain |
| Job scheduler, 31 pages, 14 changes, 50 checks | Sonnet (the model of `docs-agent`) | 3 | 49, 49, 50 | 49, 49, 49 |
| The same | Haiku | 2 | 47, 48 | 46, 46 |
| The same | Gemini Helium `low` | 3 | 14, 12, 12 | 13, 12, 13 |
| The same | Gemini Hydrogen `low` | 3 | 11, 12, 10 | 13, 14, 12 |

- **Security:** over all models the skill found 160 of 182 and the role without it 164 of 182, so it fails the rule. The models differ: Haiku found fewer (9 of 28 against 17), Hydrogen more (39 of 42 against 35, which is 9.5 points), Opus, Sonnet and Helium had no room for a gain.
- **Security, false findings:** fewer with the skill: Haiku 0 against 4, Hydrogen 0 against 4, Helium 2 against 22. Many of the 22 are real but older than the change, and 13 come from one run. The skill asks for three proofs before a finding may be reported, which may explain both effects; that was not tested. The rule set beforehand does not count this as a reason to ship.
- **Docs:** 316 of 550 with the skill, 314 without. Hydrogen gained 4 points of 100, Helium nothing, and there was one more new false statement with it on each of the two.
- **A finding about the model, not the skill:** Gemini at effort `low` passed about a quarter of the docs checks. It stopped after about a minute and left most how-to pages as they were, and some reports said so. `models.json` gives this model and effort to tasks of weight `light`, so docs for a large change should have weight `normal`. The Claude runs did not run at effort `low`, so the two families cannot be compared.
- **Measured on 2026-12-28, without a skill, 3 runs each:** at the models of weight `normal` the same task passed 48, 48, 45 of 50 on Hydrogen (`high`) and 41, 46, 45 on Helium (`medium`), against 10 to 14 at `low`. The judges did not know the efforts, and two old `low` runs among them got 13 and 11 (14 and 12 before). A run took 3 to 4 minutes instead of one. So `d3n-plan-intake` now gives docs the weight `normal`, and `light` only for edits of a few lines; such small edits were not measured.
- All fixture defects were proven by tests. Judges did not know the sides, except for the marketplace, which was compared with the key by the author of this spec.
- **Also dropped:** a line that tells the plan author when to add the `security` review. It made no difference in 8 requests, and the plans of the trial app already had it in the right place.
- **Not tested:** Gemini Neon and Carbon (not offered on the test machine), Codex models, and changes much larger than about 1,400 lines.

### Sources

Read for the two dropped skills: `trailofbits/skills` at `c8b8821` (CC-BY-SA-4.0), `anthropics/claude-code-security-review` at `a036246`, `addyosmani/agent-skills` at `702dac3`, `blader/humanizer` at `772ddef` (all MIT). Nothing of them ships.

## Risks

- **Small numbers:** a few runs are a signal, not proof.
- **More `FAIL` for a mistake in the plan:** the finding names the line, and the human decides through `plan amend`. The audit before `start` is there to make this rare.
- **The report about the audit is only a sentence in a skill.** An agent can still forget it. A check in the CLI is the next step if that happens.
