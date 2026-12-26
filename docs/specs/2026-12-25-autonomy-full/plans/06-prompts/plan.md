# Plan: Prompts and docs for runs that never wait

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-25-autonomy-full`
- Depends-On: `05-parallel-groups`
- Parallel-Group: None
- Inherited-Invariants: `INV-01`, `INV-02`, `INV-04`, `INV-06`

## Objective

The orchestrator and the reviewers learn the new steps, so that a session with `"full"` escalates, parks, settles or halts where it stops for a human today. The user docs explain the mode and its risks. The draft PR still comes from the prompt steps; plan 07 replaces them.

## Acceptance Criteria

- [ ] [MODIFIED] AC-1: spec/AUTONOMY_FULL.md SHALL name, for each row of the table "What replaces each stop" in design.md, the situation and the exact command for full, and the orchestrator prompt and the agent-swarm skill SHALL tell the agent to read that file when autonomy is full.
- [ ] [ADDED] AC-2: spec/AUTONOMY_FULL.md SHALL tell every new session to run settle first, in the primary checkout and in every worktree of the spec, and then to read what resume returns, with one next step for each value.
- [ ] [ADDED] AC-3: spec/AUTONOMY_FULL.md SHALL say for an interrupted task: record it with task fail --exit quota, dispatch it again, and tell the worker that the files are unfinished and must be checked first.
- [ ] [ADDED] AC-4: The spec-reviewer prompt SHALL say how to judge a proposed amendment: only whether something required is lowered or removed, with the diff file as input and reviews/amend.md as output.
- [ ] [MODIFIED] AC-5: The rule text SHALL keep the bans on commits during a run, on merges, releases and deploys by agents for every value of autonomy.
- [ ] [MODIFIED] AC-6: README.md and SWARM_SPEC.md SHALL document full, its hard limits, the new commands with their options, the error codes and the way back with spec approve, and SHALL warn that unread code leaves the machine.
- [ ] [MODIFIED] AC-7: The prompt text for manual and auto SHALL keep its meaning.
- [ ] [ADDED] AC-8: The tests of plans 01, 04 and 05 SHALL pass on a machine without a global git identity and on Windows, without a weaker assertion about the product.

## Scope / Lanes

- `tests/v3/autonomy-full-prompts.test.mjs` — test-agent (`tests`)
- `tests/v3/autonomy-prompts.test.mjs` — test-agent (`tests`)
- `tests/sync-adapters.test.mjs` — test-agent (`tests`)
- `tests/v3/autonomy-full-baseline.test.mjs` — test-agent (`ci-tests`)
- `tests/v3/autonomy-full-groups.test.mjs` — test-agent (`ci-tests`)
- `tests/v3/autonomy-full-park.test.mjs` — test-agent (`ci-tests`)
- `spec/AUTONOMY_FULL.md` — code-agent (`prompts`)
- `agents/orchestrator.md` — code-agent (`prompts`)
- `agents/spec-reviewer.md` — code-agent (`prompts`)
- `skills/agent-swarm/SKILL.md` — code-agent (`prompts`)
- `rules/AGENTS.md` — code-agent (`prompts`)
- `scripts/sync-adapters.mjs` — code-agent (`prompts`)
- `scripts/schemas/constitution.json` — code-agent (`prompts`)
- `scripts/lib/cmd/start.mjs` — code-agent (`prompts`)
- `scripts/lib/cmd/owner.mjs` — code-agent (`prompts`)
- `scripts/swarm.mjs` — code-agent (`prompts`)
- `README.md` — docs-agent (`docs`)
- `spec/SWARM_SPEC.md` — docs-agent (`docs`)
- `spec/TOOL_POLICY.md` — docs-agent (`docs`)
- `CHANGELOG.md` — docs-agent (`docs`)
- `docs/BACKLOG.md` — docs-agent (`docs`)
- Order: tests first (default)

## Contracts

The shared contracts are in `docs/specs/2026-12-25-autonomy-full/contracts.md`; read the ones named here. They win over this section.

- Source for the steps: "What replaces each stop", "Interrupted work" and "An interrupted task" in `design.md`; for the commands: C-04 to C-08.
- `agents/orchestrator.md` has exactly 90 lines, the limit in `tests/templates.test.mjs`, and the skill has 74 of 80. So the text lives in `spec/AUTONOMY_FULL.md`, and the two files get the pointer inside existing lines. The path is the one in the installed bundle: `close` returns such a path for `spec/DISTILL.md`; do the same for `"full"` in `start` and `resume` (field `guide`), so that no prompt has to guess it.
- The section "After Close" must be the same in both files; a test pins that. The sentence that a missing value means `manual` stays.
- AC-6 has no test of its own on purpose: the spec reviewer compares the docs with the CLI help.
- README.md (list of `plan amend`, and `retries`) and `spec/SWARM_SPEC.md` ("Escalation Caps") still say that `--reset-task` needs only the token. Since plan 02 an agent can reset each task once per run, in every mode.
- `orchestrator.md` and the skill say: never run `plan amend --propose` again while a reviewer of an earlier proposal still works (C-06, accepted limit 3).
- Walk through the text as a new session once for each point where the old one can die (LESSONS, `[Plan]`): during a task, a review, a proposal, after `close`, during and after `park`, in a half-open group, in a half-made merge.
- Until plan 07, a session with `"full"` ends with the push and draft PR steps of `"auto"`; the title starts with `[incomplete]` when a plan is parked, and the body lists parked and blocked plans with reasons.
- `tests/sync-adapters.test.mjs` and `tests/v3/autonomy-prompts.test.mjs` pin present sentences; list in the handover which ones changed and why.
- Live check after the reviews, before a PR (orchestrator, throwaway repo, build of this branch): a plan that cannot succeed is escalated once and parked, and the next plan runs; a session killed inside a task is continued. At least three runs each, also on the weakest model that is used as orchestrator.

- AC-8 (added during the run, user decision 2026-12-26): CI of PR #61 is red on Ubuntu and Windows. Only the test setup changes: git identity, `core.symlinks`, the hidden `.git` file, and call counts that leave out `git config`, because Git for Windows causes one more such call. No production code.

## Test Matrix

Each oracle comes from `contracts.md`, not from the code. See every new test fail before the code exists.

- TC-01: each row of the table has its command in the file; both prompts point to it; `start` and `resume` return `guide` in JSON and plain output with `"full"` and not with `"auto"` (AC-1)
- TC-02: for each death point above, the sentence that leads to the next step exists; deleting it makes a test fail (AC-2)
- TC-03: `task fail --exit quota` and the sentence for the worker (AC-3)
- TC-04: the reviewer prompt names the input, the output file and the one question (AC-4)
- TC-05: the bans stand without a condition on `autonomy` in all rule files (AC-5)
- TC-06: the tests for `manual` and `auto` stay green (AC-7)
- TC-07: every new command and error code of C-02 and C-04 to C-08 occurs in README.md; checked by the spec reviewer (AC-6)
- TC-08: the three files pass without a global git identity; the Windows part is proven only by CI after the push (AC-8)

## NFR & Performance Budget

- Expected Data Scale: N/A, text only.
- Performance Budget: `spec/AUTONOMY_FULL.md` has at most 90 lines, and sessions with another value do not read it.
- Verification Layer: text tests, then live sessions; a text test does not prove that an agent follows the text.

## Out of Scope

- `finish` and `auto` in the docs (plans 07 and 08).
- Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
