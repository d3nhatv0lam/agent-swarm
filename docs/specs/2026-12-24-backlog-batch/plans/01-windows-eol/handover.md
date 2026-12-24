Outcome: closed
Run: 01-windows-eol-20261224T055848Z
Base: 78ac72efe73ca04898c26ecebb2992806d5e0eb4

# Handover — 01-windows-eol

## Summary

- `git()` in `scripts/lib/git.mjs` reads `core.autocrlf` and `core.eol` from the system config and passes them with `-c` to `status`, `diff`, `merge`, `worktree add` and `worktree remove`. A key that any other config sets is left to git.
- The lookup runs once per process, repository and `GIT_CONFIG_SYSTEM`, with the same hardening as every other call. Commands outside the list still start one git process, so the hook costs the same.
- `contentFp` is unchanged and still hashes raw bytes.
- Tests: new `tests/v3/windows-eol.test.mjs` (42 tests), and the allowed edits in `seams`, `cli` and `p4/perf`.

## Evidence

- `d3n-swarm verify`: `npm test` 2260 pass, 0 fail, 0 skipped (2218 before this plan).
- Without the change to `git.mjs`, 38 of the 42 new tests fail. The other four guard behaviour that must not change.
- The orchestrator broke `git.mjs` in 10 ways in a temporary copy; the new tests caught each one.
- Reviews: spec PASS, quality PASS, each with two Minor findings. No task was reopened. Both reviewers only read the code; the hook denied them other commands.

Docs: none — plan 04 owns `README.md`, `CHANGELOG.md`, `spec/` and `docs/BACKLOG.md`.

Lessons: none — collected after the group merge

## Notes for plan 04 and the group merge

- C-01 says that a lookup that "exits non-zero adds no flag". `git config --get-regexp` exits with 1 when nothing matches, so for the second lookup exit 1 means "no other config sets a key" and the flags stay (AC-1, TC-02). Do not copy the sentence as it is into the docs.
- TC-07 says that `isClean` stays `true` after CRLF is rewritten to LF. Real git (2.56.1) reports the file as modified until `git add`, because its size differs from the index. The test runs `git add` first. AC-5 is not affected.

## Not proven

- Nothing ran on real Windows. The proof is a system config file set with `GIT_CONFIG_SYSTEM` on Linux. Before a release, run `d3n-swarm start` on a fresh checkout on Windows.
- `GIT_CONFIG_NOSYSTEM=0x10` or `1k` is true for git and false for the CLI, so the lookup runs and can add a flag. Not fixed: C-01 does not list these forms, and nobody is likely to use them.

## Pitfalls & Lessons

- [Infra] `git config --get-regexp` exits with 1 when nothing matches. When code reads "non-zero" as "failed", it treats the normal case as an error; tell 1 from the other codes.
- [Test] `git status` refreshes the index and hides a wrong "modified" result from the next check. Give each check of a fresh checkout its own clone, and set an old `mtime`, or the result depends on timing.
- [Plan] When a contract describes what an outside tool returns, run the "nothing found" case too before you freeze the text. Both wrong sentences in this plan were about a case that nobody had run.
