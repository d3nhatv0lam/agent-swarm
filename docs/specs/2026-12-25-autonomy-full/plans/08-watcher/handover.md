Outcome: closed
Run: 08-watcher-20261226T115553Z
Base: 85b1932e1d282b3c3ac5a06add6907d0d2f3af6b

# Handover: 08-watcher

## What was built (only with `autonomy: "full"`)
- `d3n-swarm auto <specDir> --as claude`: a human types the spec folder name once. Then it starts one Claude Code session after the other, waits for the quota, commits what a session left behind (`settle`), and calls `finish` when every plan is settled. It uses no model itself.
- `watch-rules.mjs`: pure rules (`readEvent`, `nextStep`). `session.mjs`: starts one session, reads its stream, ends every process that carries its id. `cmd/auto.mjs`: start check, loop, report.
- `finish` (plan 07) changed: a signal or the time limit between the merge and the release starts no release; its logs have mode 0600; ssh cannot ask when the watcher calls it.

## Evidence
- `d3n-swarm verify`: 4508 tests, 0 failures, 1 skipped (Windows only).
- The test authors planted 125 faults in throwaway implementations of the rules and the loop; 122 were caught, one of the other three changes nothing.
- Three live runs with real Claude Code sessions (Linux, Haiku as orchestrator, two small plans, private GitHub repo with Actions). Each ended with a merged PR and one harmless release command:

| Session killed | Then |
|---|---|
| after both plans were closed, while it called `finish` | the watcher called `finish` itself; 5 minutes in all |
| during the review of the first plan | a new session resumed the run at that review and closed both plans; 7 minutes in all |
| in the code task, right after its files were written, before anyone had checked them (third run, after `close`, with the final code) | a new session resumed the run, failed the task as `quota`, gave it to a new worker that kept the files, and closed both plans; 6 minutes in all |

- A scan disabled each condition and each call of the watcher and of `finish`, one at a time (about 300 places), and ran their tests. 93 stayed green. Most only change a text or have a second check behind them; about 24 got a test, among them the stop check of the watcher, the restart after a crash, and `finish.level: "merge"` with release commands present. Reading had found 3 of them.
- The first two runs used older code. No live run was stopped by a signal; tests do that with a real SIGTERM.
- Reviews found and we fixed: a release that started after the human had stopped the work; two watchers in one checkout; no warning for an API key that is billed; an old session that was ended only after the confirmation.

Docs: README.md, spec/SWARM_SPEC.md, CHANGELOG.md, docs/BACKLOG.md.

## Decided during the run (the first two points are in C-11 now)
- `claude-missing`, `gh-failed`: more reasons of `E_UNATTENDED_BLOCKED`. `E_RUN_EXISTS` for a run of another spec, `E_BAD_BASE` for a linked worktree or a changed branch. An unexpected error exits 1, after the report.
- More files: `start-test.log`, and `.swarm/auto/checkout.lock` for one watcher per checkout (exit 73).
- A session refused for quota before any work counts neither as a session nor as stalled. A reset time in the past counts as unknown, or a wrong clock would start sessions in a tight loop.
- While a session waits for quota, the 60 minutes of silence begin at the reset; without a known reset at the last event.
- All plans settled goes before every limit: `finish` runs and lowers itself to the draft PR when the time is over.
- `settle` refuses after a session: noted in the report, the next session can repair it.

## Known Gaps & Deferred
- The events of a real quota refusal were never seen; the fixtures for them are built by hand.
- Not tried live: a file that is only half written when the session dies, parallel groups under the watcher, macOS (`ps`), large specs.
- Ctrl-C during the commit of `settle` can stop that commit too and halt the spec; `spec approve` continues it.
- A session that ends before its first event ends the whole work with `permission-mode` (AC-2 says so), also when Claude Code only failed to start once.
- SIGTERM or SIGHUP at the question ends the process without exit code 130; the next start takes over the lock.
- A signal in the instant between the last check and the start of the merge or the release is not seen.
- A computer that sleeps for more than an hour makes a running session look silent; it is replaced.
- Verdicts on amendments do not count as progress.
- No size limit for the session logs, no time limit for the git commands of the watcher, and a shared daemon that a session started first ends with it.
- When the session log fails first and the session has no visible id, the session is ended, but the report does not say `process-left`.
- Without a terminal, or when the processes cannot be listed, `auto` ends no old session at the start; C-11 does not say so, SWARM_SPEC does.
- `AFTER_RESET` exists in `auto.mjs` and in `watch-rules.mjs`; change both together.
- Without a test: a log error after the session has ended, `ps` that fails while a session is ended, and the wait between the views of a merged PR after a signal. The first two were tried with a script.
- `tests/v3/powershell-tool.test.mjs` can miss its limit of 100 ms on a busy machine (seen: 101 to 106 ms). Not from this plan.

## Pitfalls & Lessons
- Node sees a signal only when its event loop turns. After `spawnSync`, neither the next line nor an awaited resolved promise sees it; a turn of the loop does. One `setImmediate` is enough after a timer or another `setImmediate`, but not in code that goes on after a child has ended or a stream was read: there two are needed (20 of 20 runs). `seeSignals` does both. Tests with an injected clock cannot find that; a real signal does. Added to `docs/LESSONS.md`.
- A process group is not enough to end what a session started; an id in the environment is.
- In the first live run the session was killed too late to prove a resume. Look at what it was doing at that moment before you call a trial a success.
- Run such a scan before the first review, not after the last one: it needs no model, takes 15 to 35 minutes, and collects the gaps for one single reopen.
