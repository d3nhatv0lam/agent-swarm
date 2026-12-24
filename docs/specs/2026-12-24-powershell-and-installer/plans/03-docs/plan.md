# Plan: Docs for the PowerShell tool and the installer checks

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-24-powershell-and-installer`
- Depends-On: `01-powershell-tool`, `02-installer-runs`
- Parallel-Group: None
- Inherited-Invariants: None

## Objective

Users learn that the hook did not see the `PowerShell` tool before, that they must update to get the new matcher, and what the installer refuses now. This is a plan of its own because both code plans would change the same files.

## Acceptance Criteria

- [ ] AC-1 [ADDED] Changelog entries with an upgrade note.
- [ ] AC-2 [MODIFIED] `spec/TOOL_POLICY.md`, `spec/HARNESS_MATRIX.md` and `README.md` match the merged code.
- [ ] AC-3 [MODIFIED] The backlog has only what is still open.

## Scope / Lanes

- `CHANGELOG.md`, `README.md`, `docs/BACKLOG.md`, `spec/TOOL_POLICY.md`, `spec/HARNESS_MATRIX.md` — docs-agent

## Contracts

None

## Test Matrix

- TC-01 (AC-1 to AC-3): each statement about behavior is checked against the merged code or its tests → no statement without a source.
- TC-02: `npm test` passes, with the doc contract tests.

## Out of Scope

- Code and tests.
- Version numbers: the release PR sets them.
- Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
