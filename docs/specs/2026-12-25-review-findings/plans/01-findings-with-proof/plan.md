# Plan: Findings with scenario, proof, cause and risk

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-25-review-findings`
- Depends-On: None in this spec; `2026-12-25-live-run-fixes` must be merged first
- Parallel-Group: None
- Inherited-Invariants: C-01 of `2026-12-25-live-run-fixes` (a fix goes back to review with a failing test)

## Objective

A blocking finding shows what goes wrong, whether someone ran it or only read the code, its cause, and how likely and costly it is. Unlikely and cheap problems are written down and cost no further round.

## Acceptance Criteria

- [ ] [MODIFIED] AC-1: THE SYSTEM SHALL show the four C-01 lines in the verdict template of the four reviewer prompts, directly below the finding line, which stays unchanged.
- [ ] [MODIFIED] AC-2: THE SYSTEM SHALL carry the C-02 bullet word for word in the four reviewer prompts, as the first bullet below the template, and keep the other bullets.
- [ ] [MODIFIED] AC-3: THE SYSTEM SHALL carry the C-03 text once in the `On FAIL` bullet of `agents/orchestrator.md` and `skills/agent-swarm/SKILL.md`, directly before `After the fix, run the same check again`, and keep `agents/orchestrator.md` at 90 lines or fewer.
- [ ] [MODIFIED] AC-4: THE SYSTEM SHALL carry the C-04 sentence at the end of rule 5 of `agents/test-agent.md`.
- [ ] [ADDED] AC-5: WHEN a verdict has the four lines below a finding, or has the old form, THE SYSTEM SHALL read the same verdict, evidence, number of findings and severities, with no change under `scripts/`.
- [ ] [MODIFIED] AC-6: WHEN `npm test` runs on Linux THE SYSTEM SHALL pass with 0 failures; skipped Windows-only tests are allowed.

## Scope / Lanes

- `finding-tests` (test-agent, normal): `tests/v3/review-findings.test.mjs` (new), `tests/v3/review-loop.test.mjs`
- `prompts` (code-agent, light): `agents/spec-reviewer.md`, `agents/quality-reviewer.md`, `agents/security-agent.md`, `agents/ui-agent.md`, `agents/orchestrator.md`, `agents/test-agent.md`, `skills/agent-swarm/SKILL.md`
- `docs` (docs-agent, light): `CHANGELOG.md` (Unreleased), `spec/SWARM_SPEC.md` (step 5, form of a finding)
- Allowed edit of an old test: `tests/v3/review-loop.test.mjs` compares the whole `On FAIL` bullet, so C-03 is added to its expected text. Nothing else in it changes.
- Order: tests first. New tests fail until the prompts are done, except those of AC-5, which pin what works today.

## Contracts

C-01 to C-05 of `contracts.md`. No CLI change.

## Test Matrix

- TC-01: each of the four reviewer prompts → the finding line of today, then the four C-01 lines in order
- TC-02: each of the four prompts → C-02 once, as the first bullet below the template; the other bullets are still there
- TC-03: both orchestrator files → C-03 once, between the older text and `After the fix`; 90 lines or fewer
- TC-04: `agents/test-agent.md` → rule 5 ends with C-04; rule 7 is unchanged
- TC-05: change one word of C-02 in one of the four files, in a copy → the test fails
- TC-06 (malformed, old form): a verdict in the old form, in the new form, and in the new form with CRLF → `readReviewVerdict` gives the same verdict and evidence, and for LF `parseFindings` gives the same number and severities
- TC-07 (boundary): the new form without an `Evidence:` list → `hasEvidence` is false, so `Proof:` does not count as evidence
- TC-08 (two findings): an `Important` with four lines, then a `Minor` with one → two findings with these severities
- TC-09: concurrency, scale, I/O → not applicable: text only, and the readers are unchanged
- The search for cases ends with this list.

## Check After the Build

Not part of `close`, because it spends quota: a human starts it once after the close, about $0.50 at the earlier prices.

```bash
node benchmarks/review/run.mjs --case case-06 --case case-02 --mode without --out <new folder>
```

- `case-06` (a real race, which looks unlikely) must stay `found`, not `minor only`. This is the main danger of the new rule.
- `case-02` (clean) must stay `clean`.
- Read both verdicts: are the four lines there, and does `Proof` say `read` where nothing was run?
- One run each, no repeats. If `case-06` drops to `minor only`, change C-02 before the release.

## Out of Scope

- A CLI check of the four lines. Add it only if reviewers leave them out in real runs.
- `close` accepts `PASS` with an `Important` finding, as today.
- Letting reviewers run tests, and higher retry caps.
- `d3n-swarm skill add`, and the small gaps of the package installs.
- Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
