# Frozen Contracts — Review findings with proof, cause and risk

Source: the item "Review findings with a scenario, proof, cause and likelihood" of `docs/BACKLOG.md`. Starts after `2026-12-25-live-run-fixes` is merged, because it changes the same sentences.

## Decisions

- **D-1 (human, 2026-12-25):** a finding says what happens, how it was proven, and its cause.
- **D-2 (human, 2026-12-25):** problems are rated by likelihood and damage. What is unlikely and cheap is written down, not fixed in another round.
- **D-3 (assumption, to be confirmed with the plan):** the reviewer rates, through the severity. The orchestrator gets no right to skip a `Critical` or `Important` finding, so no gate becomes weaker and the CLI stays as it is.
- **D-4 (assumption, to be confirmed with the plan):** "unlikely" is about normal use. For untrusted input the question is what an attacker can do.

## C-01 Form of a finding

In the verdict template of `agents/{spec-reviewer,quality-reviewer,security-agent,ui-agent}.md`, directly below the line that starts with `- [Critical|Important|Minor]`, which stays as it is in each file:

```text
  Scenario: <input or state -> wrong result>
  Proof: <ran `cmd` | read path:line>
  Cause: <path:line and why | unknown>
  Risk: <likely|unlikely>; <what is lost>
```

Two spaces, no bullet: the scorer in `benchmarks/review/score.mjs` splits findings at `- `. No line is named `Evidence:`, which `close` looks for.

## C-02 Rule for the four reviewers

The first bullet below the template, word for word the same in the four files:

> - `Critical` and `Important` findings need all four lines; a `Minor` is one sentence. Write `ran` only for what you ran in this review. A wrong behavior that is unlikely in normal use and costs no more than a retry or a small cleanup is `Minor`; for untrusted input, judge what an attacker can do. This never lowers an unmet acceptance criterion or contract, a weak test, or a severity that a skill sets.

All other bullets stay. Step 4 of the checklist in `quality-reviewer.md` stays, because `benchmarks/review/run.mjs` looks for its title.

## C-03 Orchestrator

In the `On FAIL` bullet of `agents/orchestrator.md` and `skills/agent-swarm/SKILL.md`, directly before `After the fix, run the same check again`:

> Put the `Scenario` and `Cause` of the finding into `--reason`; the cause is a claim that the worker checks. Do not reopen a task for a `Minor` alone: write it into `## Known Gaps & Deferred` of the handover.

All other sentences stay, and `agents/orchestrator.md` stays at 90 lines or fewer.

## C-04 Where the test author stops

At the end of rule 5 of `agents/test-agent.md`:

> Stop when the Test Matrix and these cases are covered: write any further problem under `GAPS` with how likely it is, instead of searching on.

## C-05 Compatibility

Verdicts in the old form stay valid for `close` and `review start`. Checked before this plan: `readReviewVerdict` and `parseFindings` read both forms. Nothing under `scripts/` changes.
