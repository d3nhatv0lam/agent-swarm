Outcome: closed
Run: 02-exit-record-20261224T055859Z
Base: 78ac72efe73ca04898c26ecebb2992806d5e0eb4

# Handover: 2026-12-24-backlog-batch / 02-exit-record

## Summary

- Both tasks `done`, no `task fail`, no reopen, no amendment. Builders: Claude Sonnet. Reviews: Claude Opus, a new agent for each kind.
- `npm test`: 2228 tests, 2228 pass, 0 fail, 0 skipped (Linux).
- Reviews: spec PASS (no findings), quality PASS (two Minor findings, below).

## Completed

- **AC-1, AC-2:** `formatBrief` in `scripts/lib/cmd/brief.mjs` prints the C-02 sentence on the line after the path. The `--json` output did not change.
- **AC-3:** the sentence is in `## Exit Record` of `agents/code-agent.md` (after the field list), `agents/test-agent.md` and `agents/docs-agent.md`, and in the Claude Code and Codex exports.
- **AC-4:** no hook file changed. `tests/v3/exit-record.test.mjs` asserts the denies and the allowed file tool on Claude Code, Antigravity and Codex.
- `tests/v3/p4/brief.test.mjs` needed no change.
- The AC-1 and AC-3 tests were red before the text existed (6 of 10). In temporary copies, removing the sentence from any one of the four files, or switching off the hook's run-state deny, turned tests red.

## Deferred findings

Both Minor, neither fixed.

| Finding | Location |
|---|---|
| No test covers the file tool on `exit.md` for `docs-agent` or `test-agent`, only for `code-agent`. Confirmed for `docs-agent`: with it removed from `WORKER_WRITE_ROLES`, six hook-related test files stayed green (61 tests; the full suite was not run that way). A probe in a temporary copy showed that the hook allows both roles today on all three harnesses. | `tests/v3/exit-record.test.mjs`, `scripts/lib/perm.mjs:12-18` |
| `assert.doesNotMatch(SENTENCE, HARNESS_TOOLS)` compares two constants of the test, so it cannot fail through a product change. The other assertions check the real text. | `tests/v3/exit-record.test.mjs:69` |

## Unproven

- Whether live workers now create the record. The comparison with live agents follows after the draft PR.
- Windows and macOS: the suite ran on Linux only.

## Docs and lessons

Docs: none — README.md, CHANGELOG.md, spec/ and docs/BACKLOG.md belong to plan 04 (INV-04). The backlog item "Workers try to write `exit.md` with the shell" is still open there.

Lessons: none — collected after the group merge

## Pitfalls & Lessons

- When a hook rule must allow something for every worker role, test each role. The check ran as `code-agent` only, and `docs-agent`, which has no shell and so no other way to write the file, could have lost the permission without a red test.
