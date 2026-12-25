# Frozen Contracts — Review findings with proof, existing solutions first

Source: the item "Review findings with a scenario, proof, cause and likelihood" of `docs/BACKLOG.md`. Plan 02 comes from "Look for an existing solution first, and write less code" in the same file. Starts after `2026-12-25-live-run-fixes` is merged, because it changes the same sentences.

## Decisions

- **D-1 (human, 2026-12-25):** a finding says what happens, how it was proven, and its cause.
- **D-2 (human, 2026-12-25):** problems are rated by likelihood and damage. What is unlikely and cheap is written down, not fixed in another round.
- **D-3 (human, 2026-12-25):** the reviewer rates, through the severity. The orchestrator gets no right to skip a `Critical` or `Important` finding, so no gate becomes weaker and the CLI stays as it is.
- **D-4 (human, 2026-12-25):** "unlikely" is about normal use. For untrusted input the question is what an attacker can do.
- **D-5 (human, 2026-12-25):** the ideas of [`ponytail`](https://github.com/DietrichGebert/ponytail) (MIT, version 5.4.0) go into four existing prompts as one or two sentences each, in our own words and with credit. No new skill.
- **D-6 (human, 2026-12-25, changed after the trial):** the reviewer rates code that rewrites something that exists as before; C-07 sets no severity. A first version made most of it `Minor`, and with it Opus let a rewritten helper pass 4 of 4 times, which it blocked 4 of 4 times without the sentence.
- **D-7 (human, 2026-12-25):** left out: "does it need to exist at all?" (the plan decides that), the `shortcut:` comment, and the levels, session mode, reply style and "leave one small test".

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

## C-06 `agents/code-agent.md` (plan 02)

At the end of rule 3:

> Before you write a part that is not trivial, take the first that fits: code already in the repo, the standard library or the platform, an installed dependency; only then write your own, as little as meets every acceptance criterion, and never less validation, error handling, security or accessibility. If a library that is not installed would replace much of the task, name it under `GAPS`.

## C-07 `agents/quality-reviewer.md` (plan 02)

At the end of checklist item 3:

> Also report code that rewrites a helper of the repo, a standard function or an installed library, and name the replacement, which must give the result that the plan asks for.

## C-08 `skills/d3n-plan-intake/SKILL.md` (plan 02)

At the end of item 4, **Contracts (Source-Grounded)**, because `task brief` passes `## Contracts` on to the workers:

> For each part that is not trivial, name the helper of the repo, the standard function or the installed library to use, or say that it is own code. Propose a new package only when it saves much more than a few lines: look up its maintenance, licence, size, known vulnerabilities and the needed function in that version, never from memory, and list it in `packages`.

## C-09 `skills/d3n-brainstorm/SKILL.md` (plan 02)

At the end of the third bullet of section 3 (`present **2–3 concrete options with trade-offs**`):

> When the decision is about something to build, one option is an existing solution (code in the repo, the standard library or the platform, an installed dependency, or a maintained library that you looked up), or the ADR says why none fits.

## C-10 Limits of plan 02

All other text of the four files stays, also the numbers of rules and items. Nothing under `scripts/` changes. No model names, and no new `<bundle>` paths.

## Trial, 2026-12-25 (Claude, ponytail plugin off)

| What | Result |
|---|---|
| Review benchmark, final prompt, one run each | `case-06` found, `case-02` clean. All four lines are there, and `Proof` says `read`. |
| `code-agent`, Sonnet, 4 tasks, 2 runs each way | No difference: it reused what exists with and without C-06. |
| `code-agent`, Haiku, the same | CSV task: the installed library 2 of 2 times with C-06 (11-12 lines), 0 of 2 without (63-68 lines). No gain in the other three tasks. |
| `code-agent`, all 32 runs | Every hidden test passed, no package was added. |
| `quality-reviewer`, Opus, a rewritten helper | Without C-07 blocked 4 of 4. With the first C-07 (severity sentence) 0 of 4. With the final C-07 4 of 4. |
| `d3n-brainstorm`, Opus, one question | Offered a library that it had looked up and tried, next to own code and entering dates by hand. |
| Live session 1, Sonnet as orchestrator, from the request to `close` | The plan named the helper and the installed CSV library with its options, the workers used both, both reviews passed, and a `Minor` cost no extra round. All 20 tests passed, 5 of them hidden from the session. |
| Live session 2, a real defect behind green tests, from the reviews to `close` | `spec` failed with all four lines and `Proof: read`. The orchestrator reproduced the defect, reopened the tests first and then the code with scenario and cause, and the next review passed. A `Minor` went into Known Gaps. |

All of it cost about $6.

So C-07 shows no gain on this case, only that it does no harm.

Small tasks and few runs: a signal, no proof. Not tried: Codex CLI, Antigravity, Windows, and the new form of a finding in live `security` and `ui` reviews.
