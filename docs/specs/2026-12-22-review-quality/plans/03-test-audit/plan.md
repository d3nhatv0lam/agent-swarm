# Plan: Add the d3n-test-audit skill and fix role prompts

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-22-review-quality`
- Depends-On: None
- Parallel-Group: `foundation`
- Inherited-Invariants: `INV-01`, `INV-02`, `INV-03`, `INV-04`, `INV-05`

## Objective

Help agents choose edge cases that fit the problem and find tests that would stay green when the code is wrong. Also remove instructions that a role cannot follow on its harness.

## Acceptance Criteria

- [ ] AC-1 [ADDED] THE SYSTEM SHALL provide skills/d3n-test-audit/SKILL.md in at most 90 lines, with a problem-type table, a test-strength check, requirement questions and a GAP report format.
- [ ] AC-2 [MODIFIED] WHEN adapters are exported for claude, codex or generic, THE SYSTEM SHALL export d3n-test-audit with the existing five skills.
- [ ] AC-3 [MODIFIED] THE SYSTEM SHALL reference d3n-test-audit from d3n-plan-intake, test-agent and quality-reviewer with a path that resolves after export.
- [ ] AC-4 [MODIFIED] THE SYSTEM SHALL have spec-reviewer label findings as missing, partial, contradicts or unrequested.
- [ ] AC-5 [MODIFIED] THE SYSTEM SHALL direct d3n-nfr-audit and d3n-ui-audit output to v3 paths that their reviewer roles may write.
- [ ] AC-6 [ADDED] IF loose-skill cleanup finds a d3n-test-audit skill that does not belong to agent-swarm, THEN THE SYSTEM SHALL keep it.
- [ ] AC-7 [ADDED] THE SYSTEM SHALL direct code-agent to find the callers and related tests of a shared function before changing it, run those tests while editing, and leave the full suite to verify.
- [ ] AC-8 [ADDED] THE SYSTEM SHALL tell docs-agent that its brief is the prompt it receives, to stop and report when that brief is missing, and never to run a shell command.
- [ ] AC-9 [MODIFIED] THE SYSTEM SHALL tell ui-agent to use whatever browser tool or subagent its harness provides, and to write INCONCLUSIVE with the reason when it has none.
- [ ] AC-10 [MODIFIED] WHEN agents are exported for claude, THE SYSTEM SHALL use the Claude tool names in contract C-05 in agent bodies and leave the other exports and all skills unchanged.

## Scope / Lanes

- `skills/d3n-test-audit/SKILL.md` — docs-agent (skill)
- `skills/d3n-plan-intake/SKILL.md` — docs-agent (skill)
- `skills/d3n-nfr-audit/SKILL.md` — docs-agent (skill)
- `agents/test-agent.md` — docs-agent (skill)
- `agents/quality-reviewer.md` — docs-agent (skill)
- `agents/spec-reviewer.md` — docs-agent (skill)
- `README.md` — docs-agent (skill)
- `agents/code-agent.md` — docs-agent (skill)
- `scripts/sync-adapters.mjs` — code-agent (export)
- `tests/templates.test.mjs` — test-agent (tests)
- `tests/sync-adapters.test.mjs` — test-agent (tests)
- `tests/install.test.mjs` — test-agent (tests)
- `tests/doc-contracts.test.mjs` — test-agent (tests)
- `tests/fixtures/skills/d3n-plan-intake.expected.md` — test-agent (tests)
- `skills/d3n-ui-audit/SKILL.md` — docs-agent (skill)
- `agents/docs-agent.md` — docs-agent (skill)
- `agents/ui-agent.md` — docs-agent (skill)

## Contracts

- [ADDED] `skills/d3n-test-audit/SKILL.md`; its description includes `agent-swarm`, which loose-skill cleanup uses to recognize our skills.
- [MODIFIED] `EXPORTED_SKILLS` = `["agent-swarm", "d3n-plan-intake", "d3n-brainstorm", "d3n-nfr-audit", "d3n-ui-audit", "d3n-test-audit"]`. `LOOSE_SKILL_NAMES` follows it, then the four retired names.
- Allowed existing-test edits: skill lists and counts from 5 to 6 (`templates` TC-05; `sync-adapters` lines 656–684; `install` lines 116 and 882–951), the partial-bundle case (`sync-adapters` line 747), the README names in `doc-contracts` TC-10, and the `d3n-plan-intake` golden file.
- The `d3n-` prefix matches our other skills. Export already keeps a user-owned skill with the same name.
- Write skill references as `<bundle>/skills/<name>/SKILL.md`; export does not rewrite the bare `skills/...` form.
- In `d3n-ui-audit`, replace `.swarm/reviews/ui.md` with `.swarm/current/reviews/ui.md`, and `.swarm/artifacts/` with the UI scratch folder that `allowedWrite` in `scripts/lib/perm.mjs` permits (`.swarm/current/scratch/ui/`). Also remove what v3 no longer has: the `.swarm/inbox.md` append and the `Reviewed-Diff:` line. In `d3n-nfr-audit`, use `.swarm/current/reviews/quality.md`.
- Reviewers cannot run tests (PR #18). The skill must not tell them to; they judge test strength by reading.
- [MODIFIED] `docs-agent` has no shell on any harness, so it cannot run `d3n-swarm task brief`. The orchestrator already passes the brief as its prompt, starting with `# Task Brief: <id>`.
- [MODIFIED] `ui-agent` names a `browser` subagent that Claude Code does not have. Name it only as the Antigravity example. Without a browser, checks that need one are INCONCLUSIVE, never PASS.
- [MODIFIED] C-05 in `../../contracts.md`. The `agent-swarm` skill lists the spawn call of every harness on purpose, so skills are not rewritten.
- README here covers the skill table only. `CHANGELOG.md` is deferred to plan 04 (INV-06).

Required skill content:

1. **Choose 1–3 problem types from the diff, with a reason.**

| Type | Look for |
|---|---|
| Calculation, range | Each side of a boundary, zero, negative, overflow, rounding |
| Many conditions | Decision table, missing combinations |
| State, workflow | Invalid transition, repeated action, resume |
| Parser, serialization | Malformed input, Unicode, roundtrip |
| Concurrency | Race, duplicate submit, stale lock, idempotency |
| File, network, database | Partial failure, timeout, rollback, cleanup |
| Permission, security | Wrong role, path escape, deny by default |
| Time | Time zone, DST, exact expiry |

2. **Check test strength.** For each risky behavior, imagine a wrong constant, wrong branch, missing side effect, empty return or missing validation, and name the test that would fail. Flag tautological tests, tests tied to internals, and mocks that behave unlike the real dependency. Prefer the strongest property available. An injected exception does not prove crash or rollback behavior.
3. **Review to disprove.** List risks from the diff before reading the plan's Test Matrix, then compare. Spec silence is not permission.
4. **Ask of requirements (`d3n-plan-intake`).** Is each AC measurable? Are error, recovery and rollback behaviors stated?
5. **Report.** Give `risk → test path:line` or `GAP`. A GAP on a likely, harmful failure is `[Important]`; do not report hypothetical risks without a reachable path. List behavior considered but not judged, with the reason, as `[Minor]` findings so the verdict format stays unchanged.

Required `code-agent` rule:

- Before changing an exported or shared function, search the repo for its callers and related tests, including hooks, config and child-process CLI calls that a name search can miss.
- While editing, run the related tests with the repo's own runner: its related-test mode if it has one, otherwise the test files by path. If the related tests are unclear, say so and run the full suite.
- Record the callers checked and tests run under `PROOF:`, and any uncertainty under `GAPS:`. A narrow run is never close evidence; `d3n-swarm verify` still runs the full command.

## Test Matrix

- TC-01: Skill has valid frontmatter, at most 90 lines and no model names.
- TC-02: All 8 problem types and the `GAP` format are present.
- TC-03: Claude, Codex and generic exports each contain 6 skills.
- TC-04: One missing skill source → the other 5 export with one warning.
- TC-05: In a temporary export, the skill path referenced by each of the three connected files exists; `spec-reviewer` names the four labels.
- TC-06: `d3n-nfr-audit` and `d3n-ui-audit` contain no `.swarm/reviews/`, `.swarm/artifacts/` or `.swarm/inbox.md` path.
- TC-07: Cleanup keeps a user-owned `d3n-test-audit` and removes ours.
- TC-08: The exported `d3n-plan-intake` matches the updated golden file.
- TC-09: `code-agent` names the caller search, the related-test run, the full-suite fallback and the full `verify`.
- TC-10: `docs-agent` does not contain `d3n-swarm task brief`, and says where its brief is and what to do without one.
- TC-11: `ui-agent` ties the `browser` subagent to Antigravity and requires INCONCLUSIVE without a browser.
- TC-12: No Claude agent body contains `read_file`, `edit_file`, `write_file`, `invoke_subagent` or `TypeName`; the orchestrator contains `Agent(subagent_type=`.
- TC-13: Codex and generic agents still contain `read_file`, and the exported Claude `agent-swarm` skill still contains `invoke_subagent(TypeName=`.

## Out of Scope

Proving usefulness, which is the human-run evaluation in `design.md`; running mutation or property-testing tools; changing cleanup or overwrite rules in the installer; a built-in call graph or a narrow mode for `verify`; giving the Claude `ui-agent` browser tools.

Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
