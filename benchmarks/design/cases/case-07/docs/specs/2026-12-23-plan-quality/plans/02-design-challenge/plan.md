# Plan: Challenge the design before approval

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-23-plan-quality`
- Depends-On: `01-challenge-pilot`
- Parallel-Group: None
- Inherited-Invariants: `INV-01`, `INV-02`, `INV-03`, `INV-05`, `INV-07`, `INV-08`

## Objective

`d3n-brainstorm` records the business context, then lets a subagent that did not write the design try to disprove it. The user approves with the findings in view. `[plan-audit]` asks the same questions of contracts.

## Acceptance Criteria

- [ ] AC-1 [ADDED] THE bundle SHALL ship spec/CHALLENGE.md in the variant that the pilot decided, as C-02 states.
- [ ] AC-2 [MODIFIED] WHEN d3n-brainstorm interviews the user, THE skill SHALL ask for the business context before the technical dimensions, and THE design template SHALL hold the section of C-04.
- [ ] AC-3 [MODIFIED] WHEN design.md is written, THE d3n-brainstorm skill SHALL start a subagent with an empty context and give it only the paths of design.md and spec/CHALLENGE.md.
- [ ] AC-4 [ADDED] WHEN a Critical finding changed the design, THE skill SHALL have a new subagent check it again, and SHALL stop after 3 rounds and ask the human.
- [ ] AC-5 [MODIFIED] WHEN the skill asks for approval, THE request SHALL list the open findings and the rejected ones with reasons, and SHALL say so when the challenge did not finish or was not independent.
- [ ] AC-6 [ADDED] WHEN d3n-brainstorm runs on an existing design.md, THE skill SHALL ask only what changed, update the business context and list the decisions that relied on the old values.
- [ ] AC-7 [MODIFIED] WHEN there is no design.md, THE d3n-plan-intake skill SHALL ask the business questions that matter for the plan and point to d3n-brainstorm for them.
- [ ] AC-8 [MODIFIED] WHEN spec-reviewer audits a plan before start, THE role SHALL carry the sentences of C-03 that belong to the shipped variant.
- [ ] AC-9 [ADDED] THE README SHALL say that d3n-brainstorm starts one extra subagent per design without asking, and up to 3 when Critical findings change the design.

## Scope / Lanes

- `spec/CHALLENGE.md` — docs-agent (prompts)
- `spec/DESIGN.template.md` — docs-agent (prompts)
- `skills/d3n-brainstorm/SKILL.md` — docs-agent (prompts)
- `skills/d3n-plan-intake/SKILL.md` — docs-agent (prompts)
- `agents/spec-reviewer.md` — docs-agent (prompts)
- `tests/plan-quality.test.mjs` — test-agent (tests)
- `tests/templates.test.mjs` — test-agent (tests)
- `tests/fixtures/skills/d3n-plan-intake.expected.md` — test-agent (tests)
- `README.md` — docs-agent (docs)
- `CHANGELOG.md` — docs-agent (docs)
- `spec/SWARM_SPEC.md` — docs-agent (docs)

| Task | Role | Weight | Reason |
|---|---|---|---|
| `prompts` | docs-agent | heavy | The behavior is this wording. |
| `tests` | test-agent | normal | Wording, exports and one golden file. |
| `docs` | docs-agent | light | README, CHANGELOG, SWARM_SPEC. |

## Contracts

- [ADDED] C-01, C-02, C-04. [MODIFIED] C-03. All in `../../contracts.md`.
- **Variant:** read the decision in `benchmarks/design/README.md` before start. With the short variant, `spec/CHALLENGE.md` equals the common part and S1 is not added; everything else in this plan is the same.
- `d3n-brainstorm` refers to the prompt as `<bundle>/spec/CHALLENGE.md`. The export rewrites `<bundle>/spec/<file>` (`rewriteBundleScriptRefs` in `scripts/sync-adapters.mjs`) and copies only `SKILL.md` from a skill folder, so the file must not live next to the skill.
- The wording must not name one harness's subagent tool. A harness without subagents re-reads the design itself and says in the approval request that the challenge was not independent.
- The skill keeps its current numbering style. The challenge comes after `design.md` is written and before the approval request, so a new session that starts at the top meets the steps in order.
- The author rejects a finding only with a reason. No finding is dropped silently.
- `README.md`, `CHANGELOG.md` and `spec/SWARM_SPEC.md` describe the challenge without naming the scenario questions, so they stay right if plan 03 ships the short variant.
- `d3n-plan-intake` gets one bullet that points to `<bundle>/skills/d3n-brainstorm/SKILL.md`; it does not copy the questions.
- Allowed existing-test edits: in `tests/templates.test.mjs`, add `## Business Context` to the headings of `DESIGN.template.md`. Regenerate `d3n-plan-intake.expected.md` from the changed skill; only the new bullet may differ.

## Test Matrix

Problem types: state/workflow (the order of steps and the round cap) and many conditions (variants, missing subagent). These tests check the text. They cannot prove that an agent follows it; the live check does.

- TC-01: `spec/CHALLENGE.md` has the five common points and the exact format line of C-01. Full variant: every scenario of the question part and both questions for "too heavy". Short variant: it equals `benchmarks/design/baseline.md`.
- TC-02: `spec-reviewer.md` item 7 ends with S1 and S2 in that order (full), or with S2 and without S1 (short).
- TC-03: in `d3n-brainstorm`, the positions in the text are in this order: business context, 6 dimensions, writing `design.md`, challenge, approval.
- TC-04: `d3n-brainstorm` states: only the two paths are passed; a new subagent per round; 3 rounds, then ask; open and rejected findings; "not independent"; "did not finish"; the rule for an existing `design.md`.
- TC-05: exports for Claude, Codex and generic: `d3n-brainstorm` and `spec-reviewer` point to a `spec/CHALLENGE.md` that exists, and no `<bundle>` remains.
- TC-06: `DESIGN.template.md` has `## Business Context` directly after `## Context`, with the six points and the word `assumption`.
- TC-07: line limits and the ban on model names hold for the files of INV-07 and for both changed skills. README and CHANGELOG are not covered.
- TC-09: the `d3n-brainstorm` part of `README.md` states the extra subagent, that it starts without asking, and the maximum of 3.
- TC-08: before the tests are done, delete each clause of TC-04 once and see a test go red. The exit record lists the result.

**Live check** (follows the quota choice of INV-01): one `d3n-brainstorm` session on Claude Code in a scratch repo, with this branch's build bound over the installed one. Expected: the business questions come first, a subagent starts with only the two paths, and the approval request lists the findings. Record the cost in `quota.md`, and what differed in the handover. If the choice does not allow it, the handover lists the check as not done.

## Out of Scope

Measuring the question set (plan 03), a separate business context skill, live checks on Antigravity and Codex CLI.

Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
