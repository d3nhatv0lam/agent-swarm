# Plan: Watcher that carries a spec across sessions

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-25-autonomy-full`
- Depends-On: `07-finish`
- Parallel-Group: None
- Inherited-Invariants: `INV-01`, `INV-03`, `INV-04`, `INV-05`, `INV-06`, `INV-07`

## Objective

`d3n-swarm auto` runs a whole spec without a human: it starts Claude Code sessions, waits when the quota is used up, continues after a crash or a hang, and calls `finish` at the end. It uses no model itself and stops at clear limits.

## Acceptance Criteria

- [ ] [ADDED] AC-1: WHEN auto starts, THE SYSTEM SHALL check every condition of "Check before the start" in design.md, show the summary, and start only after a human typed the spec id in a terminal; every --as value except claude, and Windows, SHALL be refused.
- [ ] [ADDED] AC-2: WHEN a session starts, THE SYSTEM SHALL use the command and environment of C-11, and IF its first system/init event names a permission mode other than auto, or the session ends without one, THEN THE SYSTEM SHALL end it and stop, unless the quota is the cause.
- [ ] [ADDED] AC-3: WHEN a session ends or is stopped, and when auto starts after an earlier watcher died, THE SYSTEM SHALL end every process that carries the stored session id before it starts another one, and IF one is left, THEN THE SYSTEM SHALL stop.
- [ ] [ADDED] AC-4: WHEN a session ended, THE SYSTEM SHALL run settle in every checkout of the spec and then choose the next step from the state of the repo and the last quota event, never from the exit code or the final text.
- [ ] [ADDED] AC-5: WHEN the quota is used up and returns before the deadline, THE SYSTEM SHALL wait until two minutes after the reset; IF it returns later, THEN THE SYSTEM SHALL report and end; IF no time is known, THEN THE SYSTEM SHALL try again after 15, 30 and then every 60 minutes.
- [ ] [ADDED] AC-6: THE SYSTEM SHALL end at max-hours by the clock, at max-sessions, after max-stalled sessions in a row without progress as design.md defines it, or when the config changed since the start.
- [ ] [ADDED] AC-7: WHEN a session writes no event for 60 minutes and is not waiting for quota, or paid usage is active, THE SYSTEM SHALL stop it.
- [ ] [ADDED] AC-8: WHEN every plan is closed, parked or blocked by a parked one, THE SYSTEM SHALL call finish as the watcher, and a deadline SHALL NOT interrupt a release that has begun.
- [ ] [ADDED] AC-9: WHEN auto ends for any reason, also after SIGINT, SIGTERM, SIGHUP or an error, THE SYSTEM SHALL write the report, release the lock and leave no session running; a new start SHALL continue the same spec with the same baseline.
- [ ] [ADDED] AC-10: THE SYSTEM SHALL process a session stream of any length without keeping it in memory, and lines that are not JSON or of an unknown type SHALL NOT end it.

## Scope / Lanes

- `tests/v3/watch-rules.test.mjs` — test-agent (`tests-rules`)
- `tests/v3/fixtures/claude-stream/**` — test-agent (`tests-rules`)
- `tests/v3/auto.test.mjs` — test-agent (`tests-auto`)
- `tests/v3/fixtures/fake-claude.mjs` — test-agent (`tests-auto`)
- `tests/v3/finish-pr.test.mjs` — test-agent (`tests-auto`)
- `tests/v3/finish-merge.test.mjs` — test-agent (`tests-auto`)
- `tests/v3/fixtures/fake-gh.mjs` — test-agent (`tests-auto`)
- `scripts/lib/watch-rules.mjs` — code-agent (`rules`)
- `scripts/lib/cmd/auto.mjs` — code-agent (`watcher`)
- `scripts/lib/session.mjs` — code-agent (`watcher`)
- `scripts/swarm.mjs` — code-agent (`watcher`)
- `scripts/lib/github.mjs` — code-agent (`watcher`)
- `scripts/lib/cmd/finish.mjs` — code-agent (`watcher`)
- `scripts/lib/finish-merge.mjs` — code-agent (`watcher`)
- `README.md` — docs-agent (`docs`)
- `spec/SWARM_SPEC.md` — docs-agent (`docs`)
- `CHANGELOG.md` — docs-agent (`docs`)
- `docs/BACKLOG.md` — docs-agent (`docs`)
- Order: tests first (default)

## Contracts

The shared contracts are in `docs/specs/2026-12-25-autonomy-full/contracts.md`; read the ones named here. They win over this section.

- [ADDED] C-11.
- Deep module: `watch-rules.mjs` holds pure functions without a clock or a process. `session.mjs` starts and ends one session. `auto.mjs` is the loop.
- Seen in Claude Code 2.1.358: `system/init` has `permissionMode`; `rate_limit_event` has `rate_limit_info` with `status`, `resetsAt` (Unix seconds), `rateLimitType`, `isUsingOverage`; a run can write several `result` events, so only the end of the process ends a session. A real refusal has HTTP 429, `usage_limit_reached` and the text "You've hit your 5-hour limit · resets 11pm"; `status` was `rejected` in the stored transcript.
- UNVERIFIED: the stream events at the moment of the refusal. Accept each of: `status: "rejected"`, a result with `api_error_status` 429, and the text of the message. Fixtures say for each line whether it was seen or built.
- Finding processes: Linux reads `/proc/<pid>/environ`; macOS uses `ps eww` (UNVERIFIED, no Mac here). Some own processes cannot be read (seen on Linux); skip them. When the start check cannot find a marked test process, `auto` refuses to start.
- End a process with SIGTERM, after 10 seconds with SIGKILL.
- Wait in steps of at most one minute and compare clock times. Clock, sleep and spawn are passed in, so that no test waits.
- From plan 07: `git` must not wait for a person when the watcher calls `finish`. `GIT_TERMINAL_PROMPT=0` does not stop ssh from asking for a passphrase or a host key, so `gitEnv` in `github.mjs` also sets `GIT_SSH_COMMAND` with `-o BatchMode=yes` for the watcher, unless the user has set it or `core.sshCommand`.
- The start summary names the base branch into which `finish` may merge. `finish` can wait for more than an hour.
- Lock: `withRunLockAsync` with `watch.lock`. It takes over the lock of a dead owner, whose session may still run; that is why `session.json` exists.
- Progress: number of plans closed or parked, tasks done, and verdicts, over all worktrees of the spec, compared before and after a session.
- The session does not get the owner token; each new one calls `resume --as claude`.
- After a signal: end the session and a running final test, write the report, exit 130. A release that has begun is finished first.
- `auto.mjs` lies in `scripts/lib/cmd/` and must not import `child_process`; `session.mjs` does that.

## Test Matrix

Each oracle comes from `contracts.md`, not from the code. See every new test fail before the code exists.

- TC-01: no terminal, wrong text, `--as agy`, Windows, `"auto"`, run `PAUSED`, group with `"manual"`, dirty tree for a new spec, failing tests at the start → each refused before a session starts (AC-1)
- TC-02: a continued spec with half-written files of an active run → accepted (AC-1)
- TC-03: environment and arguments that the fake `claude` got; first event with `default` → ended (AC-2)
- TC-04: the fake starts a detached child that writes a file every 100 ms and then exits → no write after the next session begins; `kill -9` on the watcher, start again → the old session and its child are ended first (AC-3)
- TC-05: exit code 0 and "all done" without any progress → counts as stalled; killed between `close` and `settle` → the watcher commits the plan itself and goes on (AC-4)
- TC-06: reset 1 s before and after the deadline; reset in the past; no reset time; refused at once four times → waits of 15, 30, 60, 60 (AC-5)
- TC-07: limits at their exact value: 10 sessions, 3 stalled, 24 h; a quota session is not stalled but counts; one refused at once does not count; config changed during a session → exit 2, `finish` not called (AC-6)
- TC-08: the clock jumps by 8 hours during a wait → goes on at once (AC-5)
- TC-09: 59 and 61 minutes without an event; the same while waiting for quota; `isUsingOverage: true` (AC-7)
- TC-10: every plan closed or parked, but: a run still exists, a group merge is unverified, a group is closed and not merged → another session, not `finish` (AC-8)
- TC-11: an old halt: confirmed without file changes → goes on; with a changed plan → refused (AC-1)
- TC-12: all plans settled → `finish` called once with `watcher: true`; deadline during a release → release ends first (AC-8)
- TC-13: SIGINT, SIGTERM, SIGHUP during a session and during the final test, an exception, a full disk → report or message, no process left, lock free; SIGINT during a release → release ends first; start again → continues (AC-9)
- TC-14: a second watcher at the same time → exit 73 (AC-9)
- TC-16: `finish` called by the watcher → push and fetches cannot ask through ssh; a `GIT_SSH_COMMAND` or `core.sshCommand` of the user stays (AC-8)
- TC-15: 200 MB of events, a line of 5 MB, half a line at the end, unknown types → memory stays below 200 MB more than at the start (AC-10)

## NFR & Performance Budget

- Expected Data Scale: 24 hours, 10 sessions, stream files of up to some hundred MB.
- Performance Budget: at most 200 MB of additional memory for a stream of 200 MB; one wake-up per minute while waiting.
- Verification Layer: unit tests of `watch-rules.mjs`; integration tests with a fake `claude`; before a PR the live checks 1, 2 and 4 of `design.md` with real sessions, which the user starts.

## Out of Scope

- agy, Codex CLI and Windows (ADR-11).
- Mail or chat messages, running as a system service.
- The built-in wait of Claude Code (ADR-05).
- Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
