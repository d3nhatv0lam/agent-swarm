# Plan: Remind the user to distill the lessons, and how to do it

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-23-plan-quality`
- Depends-On: `03-challenge-benchmark`
- Parallel-Group: None
- Inherited-Invariants: `INV-02`, `INV-03`, `INV-05`, `INV-07`

## Objective

`close` tells the user when `docs/LESSONS.md` has 40 lessons or more, and points to a procedure for distilling them. After this plan closes, the 50 current lessons are its first use.

## Acceptance Criteria

- [ ] AC-1 [MODIFIED] WHEN close succeeds, THE SYSTEM SHALL return the number of lessons as C-08 states.
- [ ] AC-2 [ADDED] WHILE docs/LESSONS.md has 40 lessons or more, close SHALL return distill and print the reminder line.
- [ ] AC-3 [ADDED] IF docs/LESSONS.md is missing, unreadable or not a regular file, THEN close SHALL count 0 and keep its other results and exit code.
- [ ] AC-4 [ADDED] THE bundle SHALL ship spec/DISTILL.md with the procedure of C-09.
- [ ] AC-5 [MODIFIED] WHEN close returns distill, THE orchestrator prompts SHALL tell the agent to pass the reminder to the human and not to start distilling.
- [ ] AC-6 [ADDED] WHEN this plan closes, THE handover SHALL name the first distilling as the next exact action, with its done condition from C-09.

## Scope / Lanes

- `scripts/lib/cmd/close.mjs` — code-agent (cli)
- `scripts/swarm.mjs` — code-agent (cli)
- `spec/DISTILL.md` — docs-agent (prompts)
- `agents/orchestrator.md` — docs-agent (prompts)
- `skills/agent-swarm/SKILL.md` — docs-agent (prompts)
- `tests/v3/lessons-reminder.test.mjs` — test-agent (tests)
- `README.md` — docs-agent (docs)
- `CHANGELOG.md` — docs-agent (docs)
- `spec/SWARM_SPEC.md` — docs-agent (docs)
- `docs/BACKLOG.md` — docs-agent (docs)

| Task | Role | Weight | Reason |
|---|---|---|---|
| `cli` | code-agent | light | One count and one line of output. |
| `prompts` | docs-agent | normal | The procedure decides what is deleted. |
| `tests` | test-agent | normal | Boundaries and failures around `close`. |
| `docs` | docs-agent | light | README, CHANGELOG, SWARM_SPEC, BACKLOG. |

## Contracts

- [MODIFIED] C-08. [ADDED] C-09. Both in `../../contracts.md`.
- `close.mjs` returns `envelope({ archived, handover, autonomy })` after `archiveRun`. Count before `archiveRun`, through `fsImpl`, with every read error caught. `bundleRoot` is already a parameter.
- The threshold is one constant in `close.mjs`. `swarm.mjs` prints the line when `distill` is present and does not know the number.
- `agents/orchestrator.md` has 88 of 90 allowed lines. Extend the line of the `close` step; do not add lines. `skills/agent-swarm/SKILL.md` gets the same sentence.
- `spec/DISTILL.md` also says: what to use in a repo where the bundle is installed (its tests, `AGENTS.md` or its own skills); large checks go to the backlog and their lessons stay; the edit lands on a branch and in a PR; and if 40 or more lessons remain, tell the user.
- `docs/BACKLOG.md`: change only the two items about `docs/LESSONS.md`. If plan 03 was skipped, also mark benchmark level 2 and the challenge as done, with the result.
- Allowed existing-test edits: none. `tests/v3/autonomy.test.mjs` matches `handover:` and `autonomy:` on consecutive lines, so the new line goes after them.

## Test Matrix

Problem types: calculation/range (the threshold) and file I/O.

- TC-01: 0, 39, 40 and 41 lessons → `lessons` has that number; `distill` and the text line only for 40 and 41.
- TC-02: headings, indented bullets, blank lines and `* ` bullets are not counted; CRLF line endings give the same number.
- TC-03: the file is missing (with a `Lessons: none — <reason>` handover), a directory, or a symlink → `lessons: 0` and exit 0. A read that throws `EACCES` through an injected `fs` → the same, and the run is archived.
- TC-04: `distill` is an absolute path to an existing file, also when the bundle is installed in another folder.
- TC-05: a refused `close` prints neither field and keeps its current error output.
- TC-06: plain text with 40 lessons → the lines `handover:`, `autonomy:` and `lessons:` in that order; with 39 → the output of today.
- TC-07: `spec/DISTILL.md` states the five actions, approval before edits, "removed only after the check exists", and never during a run. Both prompts pass the reminder on and forbid starting. The line limits hold.

## After the close

The first use happens outside the run, on this spec's branch, because `spec/DISTILL.md` forbids it during one:

1. Propose the table for all lessons and wait for the user's approval. Stop here also with `autonomy: "auto"`.
2. Apply the approved rows in a separate commit. `check` rows that need more than a small test go to `docs/BACKLOG.md`.
3. Run `npm test`, then get an independent review of the diff: every removed lesson must have an approved row.
4. If 40 or more lessons remain, ask the user whether to raise the threshold. A new number is a separate change to `close.mjs`, C-08, the tests and the docs.
5. Add the result to the handover of this plan, so that a new session sees that it is done.

## Out of Scope

Automatic distilling, a configurable threshold, and proof that a distilled lesson stops the mistake from coming back.

Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
