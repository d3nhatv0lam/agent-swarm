Outcome: closed
Run: 01-reading-commands-20261225T011846Z
Base: 0fd6dbf6cac3008838b6660dd9c65bcc4b4d73a2

# Handover: 01-reading-commands

## Result

- The four read-only roles can run plain reading commands inside the repo and the installed bundle. The rule judges only commands that the role's own list and `commands.readOnly` do not allow.
- Of 122 different commands refused on 2026-12-23 and 24, judged again, 100 pass (0 before). The other 22: 8 read a verdict in `.swarm/current/reviews/`, 13 use other commands, 1 has a variable in the path. The human lowered the floor from 105 to 100 and kept the ban on verdicts of other reviews.

## Verification

- `d3n-swarm verify`: 3093 pass, 0 fail, 1 skipped (Windows only). An earlier run failed once in `perf-p2.test.mjs`; four interleaved runs against the base were equally fast, so it was the load of the machine.
- Plan audit before the start: 1 Critical and 3 Important findings, fixed in the plan.
- Reviews: `spec` FAIL, then PASS; `security` PASS; `quality` FAIL, then PASS. Fixed: a reading command behind a declared relative wrapper could run a program that the reviewer had written into the state folder; a regex that took 6 s for one 4,000-character word; four refusals without a test that goes red.
- Eleven of twelve mutants of the new rules make a test fail. The one that stays green: `--` as the end of the options, which matters only for a file name that begins with `-`.
- Not run: Windows and macOS (TC-09 has its first real run in CI), a live session, Codex CLI.

## Open points

- The limits are in `docs/BACKLOG.md`. Not listed there: a brace list that builds `..` from pieces (`cat .{.,}/x`), and that `spec/TOOL_POLICY.md` does not name the heredoc and `(cat) < file` limits.
- The heredoc limit was found in the security review; the human was told, but did not decide on it.
- `cut -d / -f1 file` and `rg -r '$1' x src` are refused with a message about files outside the repo; `cut -d/` works.
- `checkRoleCommands` follows two folders and two word lists in one loop; the reading part would read better as its own function.

## Docs

Docs: README.md, CHANGELOG.md, docs/BACKLOG.md, spec/TOOL_POLICY.md

## Pitfalls & Lessons

- The orchestrator's hint for the code ("a wrapped reading command must not be refused in the state folder") caused the hole that the spec review found. A hint is not a contract: compare it with the plan first.
- A number in a plan, such as "at least 105 must pass", must be counted again when a later edit of the plan adds a refusal.
- A test config that lacks a folder can hide a hole: the rule for missing folders refused the case before the broken rule was reached.

Lessons: added to docs/LESSONS.md
