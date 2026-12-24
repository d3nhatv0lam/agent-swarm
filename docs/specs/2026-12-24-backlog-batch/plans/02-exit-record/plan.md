# Plan: Tell workers how to write the exit record

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-24-backlog-batch`
- Depends-On: None
- Parallel-Group: `a`
- Inherited-Invariants: `INV-03`, `INV-04`

## Objective

Most live workers first try `cat > …/exit.md`, the hook refuses, and some give up, so the record is missing. After this plan, the brief and the three worker roles say how to create the file, in words that fit every harness.

## Acceptance Criteria

- [ ] AC-1 [MODIFIED] WHEN task brief runs without --json, THE SYSTEM SHALL print the C-02 sentence on the line after the path under ## exitRecord, for every role.
- [ ] AC-2 [MODIFIED] WHEN task brief runs with --json, THE SYSTEM SHALL return exitRecord as the bare path and no new key.
- [ ] AC-3 [MODIFIED] THE Exit Record section of agents/code-agent.md, agents/test-agent.md and agents/docs-agent.md SHALL contain the C-02 sentence, and the exported roles for Claude Code and Codex SHALL contain it unchanged.
- [ ] AC-4 [MODIFIED] THE hook SHALL still deny a shell write to a task's exit.md and still allow the file tool to create it.

## Scope / Lanes

- `tests/v3/p4/brief.test.mjs` — test-agent (tests)
- `tests/v3/exit-record.test.mjs` — test-agent (tests)
- `agents/code-agent.md` — code-agent (prompts)
- `agents/test-agent.md` — code-agent (prompts)
- `agents/docs-agent.md` — code-agent (prompts)
- `scripts/lib/cmd/brief.mjs` — code-agent (prompts)

| Task | Role | Weight | Reason |
|---|---|---|---|
| `tests` | test-agent | normal | Text checks and one existing hook rule. |
| `prompts` | code-agent | light | One sentence in four files. |

## Contracts

- [MODIFIED] C-02 in `../../contracts.md`. Copy the sentence word for word, including the backticks.
- `formatBrief(result)` in `scripts/lib/cmd/brief.mjs` builds the text; `run()` builds the JSON and does not change.
- In the roles, the sentence follows `Write your concise exit record to the path given in your brief…`. The list of fields stays as it is.
- `scripts/sync-adapters.mjs` replaces the words `edit_file` and `write_file` in the exported roles. The sentence contains neither.
- Allowed edits of existing tests: `tests/v3/p4/brief.test.mjs` may gain assertions. Its existing ones stay unchanged.

## Test Matrix

Problem types: parser, serialization (the text that a worker reads), and permission (the hook rule stays).

- TC-01: plain-text brief of a `code-agent`, a `test-agent` and a `docs-agent` task → the line after `## exitRecord` is exactly the path, the next line is exactly the sentence, and the next heading is `## rules`.
- TC-02: `--json` of the same tasks → `exitRecord` equals `.swarm/current/tasks/<id>/exit.md`, and the set of keys is unchanged.
- TC-03: each of the three role files contains the sentence once, below `## Exit Record`. The expected text is written out in the test, not read from the code.
- TC-04: the exported Claude Code and Codex roles contain it too.
- TC-05: neither the sentence nor the brief names `Write`, `write_file` or `apply_patch` (case-sensitive; the fixture's plan does not name them either).
- TC-06: hook, active run, task pinned: `cat > …/exit.md`, `tee`, `touch` and a heredoc → deny; the file tool on Claude Code, Antigravity and Codex (`apply_patch`) → no deny. An existing test that already asserts a row may be named instead of repeated.
- Not applicable: scale, concurrency, boundaries. The change is fixed text.
- `npm test` is green on Linux.

## Out of Scope

Hook changes; the reviewer roles; making `close` require the record; the comparison with live agents, which follows after the draft PR; docs (plan 04).

Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
