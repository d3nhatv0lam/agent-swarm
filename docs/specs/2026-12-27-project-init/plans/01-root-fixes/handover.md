Outcome: closed
Run: 01-root-fixes-20261227T032554Z
Base: 3cdf72409b6c85c6b242567691849dc54030acfa

# Handover: 2026-12-27-project-init / 01-root-fixes

## Summary

- **Spec-Id:** `2026-12-27-project-init`
- **Plan-Id:** `01-root-fixes`
- **Branch:** `feat/project-init`
- **Status:** `start` refuses without a usable test command, `verify` and refusals say why and name files, and the installer leaves own `.gitignore` rules alone.

## Completed (with proof)

- AC-1 to AC-3: `scripts/lib/test-command.mjs`, `scripts/lib/cmd/start.mjs`, `scripts/lib/cmd/check.mjs` — `tests/v3/test-command.test.mjs`
- AC-4 to AC-7: `scripts/lib/explain.mjs`, `scripts/lib/cmd/verify.mjs`, `scripts/swarm.mjs` — `tests/v3/plain-output.test.mjs`
- AC-8: `scripts/lib/gitignore.mjs`, `scripts/install.mjs` — `tests/v3/gitignore-rules.test.mjs`
- AC-9: `tests/v3/autonomy-full-prompts.test.mjs`
- Whole suite: `npm test` -> exit 0, 0 failures (Linux, Node 26).
- Docs: `README.md`, `CHANGELOG.md`, `spec/SWARM_SPEC.md`, `spec/AUTONOMY_FULL.md`, `skills/d3n-plan-intake/SKILL.md`

## Frozen Contracts & Invariants

- INV-01 to INV-04 and C-01 to C-05 stay for plan 02; only the text that C-08 names changes.

## Known Gaps & Deferred

- Windows and macOS were not tried by hand; the Windows rules of `PATH` are tested through a parameter, and CI runs the suite on Windows.
- `verify-merge` and `finish` keep their own fallback to `npm test`.
- `spec/AUTONOMY_FULL.md` is at its limit of 90 lines: the next line needs a real cut.
- A local `--dry-run` of the installer does not show the new `.gitignore` warning.

## Pitfalls & Lessons

- A hint must be tried to its end: "add it to `.gitignore`" would have led into the next refusal of `close`, and the exclude file alone fails for files that a done task recorded. Try each way out in a real run before writing it into a message.
- A new refusal at the start of a flow breaks every test that uses the flow. Put the refusal into a temporary copy first and run the suite: 62 red tests needed one line in a shared fixture.

## Next Exact Action

Commit, then start `02-init`.
