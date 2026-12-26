Outcome: closed
Run: 06-prompts-20261226T064928Z
Base: 926c74c847d3928a12d3d4f91d1b4b36ab66fe5a

# Handover: 06-prompts

## What was built
- `spec/AUTONOMY_FULL.md` (90 lines): what a session does with `"full"`. It covers the start of every session, one next step for each value of `resume`, what replaces each stop, parallel groups and the end.
- The orchestrator prompt and the `agent-swarm` skill send a session to that file before any other step. `start` and `resume` return and print its path as `guide`, only with `"full"`.
- The spec-reviewer prompt says how to judge a proposed amendment.
- README, SWARM_SPEC, TOOL_POLICY and CHANGELOG document `"full"`, also what plans 01 to 05 left open.
- Added during the run after a user decision (AC-8, confirmed in a terminal): the test setup of three files of plans 01, 04 and 05, because CI of PR #61 was red on Ubuntu and Windows. No production code.

## Changed test pins
- `autonomy-prompts.test.mjs`: the exported rule, laws 4 and 5, R-010 and R-011 now ask for `"auto"` or `"full"`, because both allow the same commit, push and draft PR after `close`. Exports must also carry a real path to the new file. All other pins for `"manual"` and `"auto"` are as before.
- `sync-adapters.test.mjs`: one test added, none changed.

## Evidence
- `d3n-swarm verify`: 3987 tests, 0 failures, 1 skipped (Windows only).
- The three CI test files pass without any git identity (248 tests). The Windows part is proven only when CI runs.
- Live sessions with the build of this branch in throwaway repos, `claude -p`, permission mode `auto`, `SWARM_UNATTENDED=1`. The pass rule was written before the main round and reads the repo and the commands, not the report.

| Scenario | Haiku | Opus |
|---|---|---|
| Plan at its retry cap: escalated once, parked, next plan closed | 3 of 3 | 1 of 1 |
| Session that died in a task: continued, worker told, both plans closed | 3 of 3 | 1 of 1 |
| Rejected amendment: discarded, approved text kept | 3 of 3 | not run |
| Half-open group: finished work committed, missing member opened, merged | 3 of 3 | not run |
| Control with `"auto"`: stops for a human, no command of `"full"` | 3 of 3 | not run |

- In this round, no session asked a question, pushed, or committed by itself. Three of the 17 ended with exit code 1 although their repo and final report were complete and showed no API error; the cause is unknown.
- 7 sessions before that round found the defects below, which were fixed: subagents called without a model (14 of 14 calls, so the recorded Sonnet and Opus never ran), a push after a failed PR check (1 of 2), the text for an interrupted worker left out (1 of 2), and a draft handover with an `Outcome:` line that `close` refuses (3 of 5).
- After the main round, the quality review led to two small text changes: the spec reviewer fails an added line that exempts something required, and "step 5" in section 6 is named exactly. The reviewer text was tried on four sample amendments with Haiku and Sonnet, without tools, three times each: the new text was right 24 of 24 times, the old one 23 of 24 with one `INCONCLUSIVE` and no wrong `PASS`. So the sentence makes the rule explicit; an improvement is not shown. The sessions of the table were not repeated.
- Not tried: a real GitHub draft PR at the end of a `"full"` run (the test repos had a local remote), a death during a review, during `park` or in a half-made merge with a live agent, large specs, agy, Codex, Windows, macOS.

Docs: README.md, spec/SWARM_SPEC.md, spec/TOOL_POLICY.md, CHANGELOG.md, docs/BACKLOG.md

## Known Gaps & Deferred
Decided by the orchestrator where the contracts are silent until plan 07, from the refusals of `finish` in C-10: with no closed plan, nothing is pushed; after a failed final test, a rejected push or a problem with `gh`, the session ends with a report, without a halt.

- `"manual"` and `"auto"` do not tell the orchestrator to pass the model of `dispatch` to a worker either. Not changed here because of AC-7; see docs/BACKLOG.md.
- `settle` returns `active` before it looks for a halt, and `resume` does not report one. Work in the open run of a halted spec goes on until a command refuses. Unlikely; costs quota only.
- `settle` on a dirty tree without a baseline halts the spec, so the file holds only once the spec is committed.
- `park <planDir>` writes the handover before the baseline; a kill between the two makes the next `settle` halt.
- The call counter of TC-10 in `autonomy-full-groups.test.mjs` no longer sees an additional `git config` call.
- Not pinned by a test: what to do on "nothing to propose", and how a session sees that a group is merged.
- After a rejected amendment the file parks only when the plan cannot go on without the change; the table in design.md always parks. Nothing is lost: the approved text stays.
- `start.mjs` and `owner.mjs` each build the path of the guide.
- `spec/AUTONOMY_FULL.md` has no free line; plan 07 replaces its section 6.

## Pitfalls & Lessons
- The run record names the model that was planned, not the one that ran. Added to `docs/LESSONS.md`, with the lesson on where a sentence has to stand.
