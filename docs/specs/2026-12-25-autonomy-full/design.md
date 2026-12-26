# Design: `autonomy: "full"`, runs that finish without a human

> Status: APPROVED by the user on 2026-12-25. Planned for 0.8.0. The fixes after the third design challenge were not challenged again.

## Context

`autonomy: "auto"` (`docs/specs/2026-12-23-autonomy/design.md`) commits, merges groups and opens a draft PR, but it still stops for a human:

| Where it stops today | Source |
|---|---|
| A retry cap is reached | `agents/orchestrator.md` §2.3, stop rules in §4 |
| An amendment is risky | `riskyChanges()` in `scripts/lib/cmd/amend.mjs`, `E_AMEND_NEEDS_HUMAN` |
| A review stays `INCONCLUSIVE`, or test and plan contradict each other | `orchestrator.md` §2.1, §3.1 |
| One plan is stuck | It has no way out: `abort` needs a terminal, and `start` refuses while a run exists |
| The orchestrator's own quota is used up | Nothing starts a new session |

There is also a hole in the other direction: an agent can call `plan amend --reset-task` without limit, because the call needs no human and sets `attempts` back to 0.

### What was checked first

**Seen** means observed on this machine on 2026-12-25, with Claude Code 2.1.358 and agy 1.6.4. **Read** means documentation only. The tests of `auto` mode ran in throwaway repos, after the user had allowed them.

| Question | Claude Code | Antigravity (`agy`) |
|---|---|---|
| How is a used-up quota reported? | **Seen** in the transcript of a real headless session (2026-12-20): HTTP 429, `usage_limit_reached`, `rateLimitType: "five_hour"`, text "You've hit your 5-hour limit · resets 11pm". **Read:** the JSON result has `is_error: true`, but `subtype` stays `"success"`. | **Seen** in the log of a real print-mode run: `RESOURCE_EXHAUSTED (code 429): Individual quota reached. … Resets in 3h19m57s.` **Read:** also `AGY_ERROR: {…}` on stderr with exit code 3, which other errors share. |
| Is the reset time included? | **Seen:** `resetsAt` in Unix seconds, in that transcript and, while quota is left, in the `rate_limit_event` of `stream-json`. The event at the moment of rejection was **not seen**. | **Seen:** a duration in the message. `agy usage --json` gives `remaining_fraction` and `reset_time` (UTC) per model group, without a terminal or a model turn. **Read:** the time can be missing, and a user report shows 429 while quota is left. |
| Does it wait by itself? | **Read:** only with `CLAUDE_CODE_RETRY_WATCHDOG=1`; `…_MAX_USAGE_LIMIT_WAIT_MS` makes a request fail at once when the reset is further away. The names exist in the installed binary; the behavior was **not tried**. | **Read:** up to 4 minutes. It does not continue after a longer wait. |
| What does a headless session need? | **Seen:** with default permissions and with `dontAsk`, `d3n-swarm status`, `Write`, `git add`, `git commit`, `git status` and `npm --version` were all denied. **Seen:** the exit code was still 0, `subtype` was `"success"`, and the result listed `permission_denials`. **Seen** with `--permission-mode auto`: the CLI, `Write`, `git add` and `git commit` all worked, nothing was denied. | **Seen:** `git status --short` ran with the user's settings (`allow: ["read_file"]`, no `--mode`). **Seen** with `--mode auto`: the CLI and file writes worked, but `git add` and `git commit` failed, because `.git` was mounted read-only. The run still ended with `SUCCESS` and exit code 0. |
| Do background subagents finish? | **Read:** `claude -p` stops them 10 minutes after the last turn, unless `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0`. **Seen:** a worker of 45 s finished after the turn had ended; the stream then held several `result` events. | **Seen:** the same worker finished. |
| Can it switch to paid usage? | **Seen:** `isUsingOverage` in the event (`false` here). | **Read:** only with `useG1Credits`, off by default; a user report says the setting can come back on. |

Two consequences: the exit code and the final status say nothing about the work, so progress must be read from the repo; and agy cannot commit in the permission mode that the user chose, so the watcher starts with Claude Code only (ADR-11).

## Business Context

- **Goal:** the user is away, and the run goes on to the end without waiting for a human (user, 2026-12-25).
- **Real scale:** one user with one machine, specs of 1 to 10 plans. `assumption`
- **Deadline and budget:** the quota of the existing subscriptions, no paid extra usage. `assumption`
- **Who operates it:** the user who starts it; nobody watches it while it runs.
- **Cost of a failure:** an idle night is acceptable. A lowered requirement presented as done, lost work, or an unwanted merge or release is not. `assumption` for the ranking
- **Hard to change later:** config values and command names, because the npm package is public.

## Goals & Non-Goals

### Goals
- In a session that the watcher started, no state waits for a human: each one goes on, parks the plan, or halts with a report. In an ordinary session with `"full"`, the flow has the same steps, but the harness and the hook can still ask.
- A used-up quota is waited out, within limits.
- The result says what is finished, what is parked and why.
- `finish` can go up to merge or release, only where the user configured it.
- `"manual"` and `"auto"` change in one point only: the budget for `--reset-task`. Every other rule below applies only with `"full"`.

### Non-Goals
- Changing the harness in the middle (user decision).
- Repairing red CI, or answering PR comments.
- agy, Codex CLI, generic harnesses and Windows in the watcher. `"full"` itself does not depend on the watcher.
- Protection against a malicious agent. As before, the hook guards against mistakes.

## Hard limits in every mode

Agents never do these, and no reviewer can approve them:
- change or remove an existing acceptance criterion or invariant;
- remove a required review or a contract;
- change `verify`, `models` or `packages` of an approved plan;
- change a contract that a closed plan was built on, or that another plan of the same parallel group uses.

When a plan cannot go on without one of these, it is parked.

With `"full"`, agents also never merge into a protected branch, publish, release or deploy by themselves; only `d3n-swarm finish` does. Today `publish.mode: "allow"` lets every agent command of that kind through once no run exists (`publishDecision()` in `scripts/lib/publish.mjs`). With `"full"`, the hook therefore treats `"allow"` like `"pr-only"`, and the value only unlocks `finish`.

## Architecture

### Plans

| Plan | Scope | Depends on |
|---|---|---|
| `01-never-wait` | `"full"` in the schema, baseline and `spec approve`, hook rule for `"allow"`, `escalate`, budget for `--reset-task`, reviewed amendments, `park`, `settle`, `halt`, interrupted work, parallel groups, prompts | none |
| `02-finish` | `d3n-swarm finish`: `draft-pr`, `merge`, `release` | 01 |
| `03-watcher` | `d3n-swarm auto` | 01, 02 |

The order of the last two is swapped compared with the backlog: the watcher then ends by calling `finish`, instead of trusting a session to push. Each plan is usable without the later ones. Plan 1 is large; `d3n-plan-intake` may have to split it to stay within the size guard.

### Plan 1: never wait

**Baseline.** The limits must also hold between two runs. Today nothing protects a plan that has not started: an agent can change its criteria, the `deps` in `spec.json` or a parked handover, and `start` takes the result as approved. With `"full"`, the watcher, or else the first `start` of a spec, stores a baseline in `.swarm/auto/<specId>/` of the primary checkout. It requires a clean tree and a committed spec, and holds:
- the start commit, and the fingerprints of `spec.json`, `design.md`, every plan and contract, and the config;
- a ledger of the commits that `settle` and `verify-merge` make, and of approved amendments and parked plans.

`start`, `settle` and `finish` compare with it, in linked worktrees too. A changed plan, contract or `spec.json` halts the spec. The hook protects the folder from agents.

A baseline is created once per spec. Starting the watcher again never replaces it: the start commit and the ledger stay, so earlier commits by hand and changed guarded files keep their effect. Writes to it take a lock, because group worktrees share it.

**The way back for a human** is `d3n-swarm spec approve <specDir> [--retry <planId>]`, with a typed confirmation. It lists what differs from the baseline (files, config, commits outside the ledger, a halt), accepts exactly that, and keeps the start commit. `--retry` also removes the handover of a parked plan and commits that. Changed guarded files still stop an automatic merge.

**Specs without `spec.json`.** With one plan folder, it counts as a spec of one plan. With several, `start` refuses with `"full"` and asks for a `spec.json`. A session that was given one plan directory of a larger spec ends with `finish <planDir>`, which can reach `draft-pr` only.

**Escalation.** `d3n-swarm escalate --reason <text> --token <t>` works once per run and only with `"full"`. It is meant for a reached cap, or a `close` that keeps refusing; the CLI needs no proof, because there is only one. It raises every cap of this run by 1, sets blocked tasks to `failed` so that they can start again, and makes the tasks that failed, or are reopened after it, use the `heavy` model list. A task that is already `heavy` gets a model that has not worked on it, if one is available; otherwise the same model starts with a fresh context.

**Budget for `--reset-task`, in all modes.** Without a human, each task can be reset once per run. The CLI counts the `reset` events in the task's history. A human at a terminal can always reset, and that does not count.

**Reviewed amendments.** `riskyChanges()` returns a class for each change:

| Class | Changes | With `"full"` |
|---|---|---|
| free | none in the text of the plan: only `--reset-task` | as today |
| reviewable | every other change of `plan.json`, `plan.md` or a contract, such as a scope, the Test Matrix or an added criterion | an independent reviewer decides |
| forbidden | everything under "Hard limits", and a stored plan copy that is missing or out of date | refused; park |

`plan.md` counts because the reviewers check the code against it, and today it can change without anyone looking. `"manual"` and `"auto"` keep their rules.

1. The orchestrator edits the plan files and runs `plan amend --propose --reason <text>`. The CLI refuses a forbidden change, writes the old and new text to `reviews/amend.diff.md`, and binds the proposal to the old and new plan fingerprint. An older `reviews/amend.md` is deleted.
2. A fresh `spec-reviewer`, with a model chosen and recorded by the rules of `review start`, answers one question: does this lower or remove anything that was required? It writes `reviews/amend.md`. The hook lets only that role write the file.
3. `plan amend --reviewed` applies the change only with `PASS`, evidence and matching fingerprints. The record says `human: false, reviewed: true`. Retry counts stay, and all reviews and `verify` must run again.
4. On `FAIL`, `plan amend --discard` restores the plan files from the stored copy. A changed contract is listed in the PR. At most `maxReviewStarts` proposals are allowed per run.

**Parking.** `d3n-swarm park --reason <text> --token <t>` ends a run that cannot go on. It requires a used escalation, or `--needs-human` for something that another attempt cannot solve. The CLI cannot check that claim; parking too early costs work but never presents unfinished work as done. It refuses while another task is `running`: the orchestrator first stops those workers and records them with `task fail`, because a late worker could write into the restored tree, where no lane rule holds any more. It does these steps in order, and running it again after a crash continues:

1. Save every changed file outside `.swarm/` as one commit on the local branch `swarm-parked/<specId>/<runId>`, built with a temporary index, so that `HEAD` and the user's index stay as they are.
2. Read that commit back and compare the hashes. Only then restore exactly those paths in the working tree. Ignored files are never touched.
3. Write `plans/<id>/handover.md` with `Outcome: parked` as its first line, then the reason, the failed attempts, the open findings, the question for the human and the branch name.
4. Archive the run with the outcome `parked`. If the plan installed packages, run `worktree.bootstrap` again, because ignored folders such as `node_modules` keep them.

A `READY` plan that `plan check` or `start` refuses has no run. For it, `park <planDir>` only writes the handover.

`spec status` shows `PARKED`; plans that depend on it stay `BLOCKED`, and the others go on. `start` refuses a parked plan with `E_PLAN_PARKED` until a human runs `spec approve --retry`. The branch is never pushed.

**`settle`** commits a closed or parked plan, and with `"full"` it replaces the commit step of the prompts. Every new session calls it first, so a session that died before the commit is no problem. What it needs as proof:
- **closed plan:** `HEAD`, the plan fingerprint and the content fingerprint match the archived run. If the session died inside `close`, after the archive and before the last rename, `settle` finishes that rename first. The content fingerprint leaves out the spec folder and `docs/LESSONS.md`, as `close` does today; the baseline covers the plans and contracts there.
- **parked plan:** the tree equals `HEAD`, except for the handover of that plan and `docs/LESSONS.md`.

If the proof fails, or the commit fails, the spec is halted.

**`halt`.** `d3n-swarm halt <specDir> --reason <text>` stores in the baseline folder that this spec cannot go on without a human. `start` then refuses, and the watcher reports instead of starting another session. Only a human clears it, with `spec approve` or by starting the watcher, which shows the reason first.

**Interrupted work.** A session can die at any point. `resume` returns what was open, and the next step for each:
- a running task: see "An interrupted task" below;
- a review that was started and has no verdict: its next start does not count toward `maxReviewStarts`, at most 6 times per kind. Today each start counts, so a few quota limits could use up the cap of a healthy plan;
- a proposed amendment: apply it if the verdict is `PASS`, otherwise ask a new reviewer;
- changed plan files without a proposal: `plan amend --discard`;
- a group of which only some members have a worktree: `spec worktree open` creates the missing ones. A half-made one without its own commits or changes is made again;
- a git operation cut in the middle (`index.lock`, an unfinished merge): the watcher has ended every process of the old session, so `settle` removes that lock and runs `git merge --abort` for a merge that `verify-merge` had recorded. Anything else is a halt.

**Parallel groups.** One stuck member must not stop the others:
- `spec worktree open` opens the `READY` members and skips those that are parked or blocked by a parked plan. Today it refuses the whole group.
- `verify-merge` skips the same members and merges the others. In the same operation it adds each parked handover to the target branch, or the primary checkout would show the plan as `READY` and run it again.
- It also copies the lessons of the merged handovers into `docs/LESSONS.md`, which is a prompt step today.
- An explicit `"merge": "manual"` still wins, and the spec is halted there.

**What replaces each stop with `"full"`:**

| Situation | Next step |
|---|---|
| A cap is reached, or `close` refuses and fixes do not help | escalate once, then park |
| Forbidden or rejected amendment; test and plan contradict each other | park with `--needs-human` |
| Review stays `INCONCLUSIVE` | one more reviewer, then park with `--needs-human` |
| The hook or the harness denies an action that the plan needs | find another allowed way once, never around the rule; then park with `--needs-human`, naming the action |
| A `READY` plan cannot start because of the plan itself | park it without a run |
| Tests after a group merge failed or never finished (`E_MERGE_UNVERIFIED`) | run `verify-merge --apply` again once, then halt |
| Group merge conflicts, `settle` refuses, `run.json` is corrupt, a group worktree is dirty without a run, or plan branches exist without a worktree | halt: every later plan would build on it, or going on could lose work |

### Plan 2: `finish`

```json
"autonomy": "full",
"publish": { "mode": "allow" },
"finish": {
  "level": "release",
  "mergeMethod": "squash",
  "checks": ["Test"],
  "release": [["npm", "run", "release"]],
  "guardedFiles": ["scripts/release/**"]
}
```

`d3n-swarm finish <specDir>` is code, not prompt. It runs without a model, only with `"full"`. An agent can reach `draft-pr` only; `merge` and `release` need the watcher or a typed confirmation in a terminal, because they can take longer than an agent's shell call may last. All of this must hold:
- no run exists in any worktree of the spec, and every plan is closed, parked or blocked by a parked one, read on the feature branch in the primary checkout, so a group must be merged first;
- the tree is clean, every plan is settled, and no unverified group merge is recorded under `refs/swarm`.

Every commit since the start must be in the ledger, and the config must be the one of the baseline. Otherwise, for example after an agent committed a fix by hand, the result is a draft PR that says so.

Each step checks first whether it is already done, and stores what it did.

| Level | Steps | Extra conditions |
|---|---|---|
| `draft-pr` (default) | final test, push the feature branch, open or update a draft PR | at least one plan is closed, and the final test passes; otherwise nothing is pushed |
| `merge` | wait for CI on the draft, mark the PR ready, merge with `mergeMethod` | `publish.mode: "allow"`, every plan closed, no guarded file changed, CI green |
| `release` | after the merge, run the `release` commands in order | as `merge`, the merged files are the tested ones, at least one command declared |

- The final test is `verify.test` of the config, else each different one of the plans, else `npm test`, as in the prompts today.
- The PR title starts with `[incomplete]` when a plan is parked. The body lists closed, parked and blocked plans, the reasons, reviewed amendments and escalations.
- **Green CI** means that every name in `finish.checks` has the result "success" for the exact commit that was pushed. Skipped, missing or still pending after 60 minutes is not green. Workflows that skip drafts can therefore never become green; the start summary says so. Without `checks`, nothing is merged: "all checks passed" can be true before the slow ones have registered. The merge passes `--match-head-commit` and never `--admin`. If the merge fails, the PR becomes a draft again.
- **The merged files are the tested ones** when the merge commit has the same git tree as the pushed commit. If the base branch moved in between, the same checks must be green on the merge commit, or the release does not run. Many repos, like this one, have no CI on `main`.
- **Guarded files** decide what "green" and "declared" mean, so the spec itself must not have changed them: `.github/workflows/**`, `.github/actions/**`, the `scripts` of any `package.json`, and what the user lists in `guardedFiles`. If it did, the result is a draft PR that names them. A script that a release command calls is covered only when the user lists it.
- **An existing PR that is ready for review** is a stop before the push, as decided for `"auto"`. The exception is a PR that `finish` itself marked ready, according to its own record.
- A condition that is not met lowers the result to the highest level that is allowed. It never fails the work that is done.
- **Release** runs in a temporary worktree at the merge commit, after `worktree.bootstrap`. A record is written before the first command. If it exists, the commands never run again, because publishing twice cannot be undone; the report asks the human to look. The first failing command ends the release. The commands get no input and have 30 minutes each, because one that asks for a one-time password would wait forever; a timeout counts as a failure. The deadline of the watcher does not interrupt a release that has begun.
- The hook asks before an agent changes `finish`, like for every config key.

### Plan 3: the watcher

`d3n-swarm auto <specDir> --as claude [--max-hours 24] [--max-sessions 10] [--max-stalled 3]`

A human starts it in a terminal and types the spec id after a summary: limits, `finish` level, permission mode. It therefore cannot be started by an agent. It holds a lock and uses no model itself.

```text
check -> session -> read the repo state -> all plans settled? -> finish -> report
            ^                |
            +-- wait for quota, or start again <-+
```

**Check before the start:** `"full"` is set, the spec is valid, the branch is not protected, no run is `PAUSED` or owned by another harness, no group has `"merge": "manual"`, and `gh` is ready. For a new spec, the tree must also be clean, the spec committed, no group merge unverified, and the tests must pass once. For a spec that is continued, half-written files of an active run or a plan that is not settled yet are expected; it checks the baseline instead and points to `spec approve` when something differs. The summary shows an old `halt` and says that paid extra usage is only noticed after it has begun, so it should be off in the account. A problem is reported while the human is still there.

**Session.** Each one is new, in its own process group, with the repo as its only memory:
- `claude -p "/agent-swarm <specDir>" --permission-mode auto --permission-prompts none --output-format stream-json --verbose`, with `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0`.
- It gets `SWARM_UNATTENDED=1`. The hook then denies where it would ask, so no classifier can answer a question meant for the human.
- `AGENT_SWARM_ALLOW_PUBLISH` is removed from its environment, because the hook accepts it before it reads the config.
- The first event of Claude Code names the permission mode (**seen**). If it is not `auto`, the watcher stops: the session could do nothing.

**After a session** the watcher stops everything that the session started. The process group is not enough, because the CLI runs test commands in groups of their own (`detached` in `scripts/lib/proc.mjs`). So each session gets its own id in the environment, which every child inherits, and the watcher ends the processes that carry it. Noted process ids alone are not enough: a process can be missed, or its id reused. If one cannot be ended, or the environment cannot be read on this system, the watcher stops instead of starting a second writer. Then it reads the state from the repo, never from the exit code or the final text:

| Finding | Action |
|---|---|
| The spec is halted | report, end |
| Every plan is closed, parked or blocked by a parked one | run `finish`, report, end |
| Quota used up, reset before the deadline | wait until the reset plus 2 minutes, then a new session |
| Quota used up, reset after the deadline | report, end |
| 429 without a reset time | try again after 15, 30, then every 60 minutes |
| Paid usage is active (`isUsingOverage`) | stop the session, treat it as used-up quota |
| No output for 60 minutes and no quota wait | stop the session, start a new one |
| Anything else | start a new session |

**Limits:** 24 hours by the clock, including waiting; 10 sessions; 3 sessions in a row without progress. Progress is a plan newly closed or parked, a task newly done, or a new review verdict. A session that the quota ended does not count as one without progress, but it counts as a session. At the deadline a running session is stopped. A session that is refused at once for quota, before any work, does not count toward the 10. Progress is read in every worktree of the spec. Waiting for CI counts toward the 24 hours. When a limit ends the run early, nothing is pushed: the commits stay on the local branch, and the next start continues there. The watcher compares clock times once a minute, so a sleeping laptop does not extend the wait.

**An interrupted task.** The new session calls `resume --as <same harness>`, which returns a new token and the running tasks. It records each one with `task fail --exit quota`, which does not count as a failed attempt (cap 6), and dispatches it again. The brief then says that an earlier worker was cut off and that its files are unfinished: read and check them first. For a parallel group, the session does this in every worktree with an active run.

**Report.** `.swarm/auto/<specId>/report.md` and the terminal show the result, plans, sessions, waits, denied actions and the next command. Session logs are in the same folder. If the config changes while the watcher runs, it stops.

## NFR & Data Scale

- Expected Data Scale: 1 to 10 plans per spec, up to 10 session logs per run. Logs are read as a stream, not kept in memory.
- Performance Budget: the watcher uses no quota. While waiting it wakes once a minute. No extra process in the hook.
- Quota: at most 10 sessions. Per run, a task gets its caps again once through `--reset-task`, and one more attempt through `escalate`.
- Verification Layer: integration tests with a fake `claude` and `gh` and a clock that the test controls; live sessions for prompts and permissions.

## Edge-Case Review (6 Dimensions)

- **Functional / Failure:** a crash inside `park` or `finish`, between `close` and the commit, or during a review or amendment has a defined next step (above). Ctrl-C stops the session, and the run stays `ACTIVE`; starting the watcher again continues with new limits. A closed terminal ends the watcher, so the README recommends `tmux`.
- **Data Scale / NFR:** see above.
- **Architecture:** `finish`, `park` and `escalate` are commands, because weak models skipped prompt rules in earlier live tests (`docs/LESSONS.md`). Every place that compares with `"auto"` must also accept `"full"`; today that is `mergePolicy` in `cmd/worktree.mjs` and the prompts. An older CLI refuses the new config value instead of ignoring it.
- **Security:** with `"full"`, the hook keeps denying direct merges and releases by agents, also with `publish.mode: "allow"`. PR text and repo files can contain instructions for the agent; the limits on amendments and `finish` are checked by the CLI. As before, the hook does not stop an agent that works around it on purpose. The classifier of `auto` mode is not a guarantee.
- **UI / UX:** N/A, apart from the start summary, the report and the PR body.
- **Verification Layer:**

| What | How |
|---|---|
| Classes of every kind of plan change; no forbidden one passes `--reviewed` | unit tests over the fields of the plan schema |
| `--reset-task` budget: agent once, human always | CLI test |
| `park` loses nothing: new, changed, deleted, renamed, executable, symlink and ignored files; crash after each step | integration test with real git |
| `finish` at each level with each condition missing | integration test with a fake `gh` |
| With `"full"` and `"allow"`, an agent's `gh pr merge`, push to `main` and `npm publish` are not allowed | hook test |
| Death at every point: during a review, a proposal, between `close`, `park` and `settle` | integration test, one case per point |
| A changed criterion, `deps` or parked handover between two runs halts the spec; a commit made by hand or a changed config lowers `finish` to a draft PR | integration test |
| A test process in its own group does not outlive its session | integration test |
| A restart after a limit, Ctrl-C and a halt keeps the start commit and the ledger, and continues an active run | integration test |
| `park` refuses while a task is running; a release command that waits for input times out | integration test |
| Group with one parked and one blocked member | integration test with real worktrees |
| Release never runs twice | integration test that stops after the first command |
| Watcher: quota with, without and with a late reset time; hang; no progress; deadline | integration test with fake harnesses, using the recorded messages as fixtures |
| `SWARM_UNATTENDED` turns every "ask" into "deny" | hook test |

**Live checks before a PR**, in a throwaway repo:
1. `/agent-swarm` starts from `claude -p` and runs a whole small spec. The parts were seen on their own: CLI, writes, commit, a background worker.
2. Events keep coming while workers run. If not, the 60-minute limit is adjusted.
3. A plan that cannot succeed is escalated once and parked, and the next plan runs.
4. A session killed in the middle of a task is continued by a new one.
5. A real quota limit, when one happens. It cannot be forced cheaply, so it may stay unproven at the release, and the changelog then says so.

## ADRs

### ADR-01: Limits of the watcher (user decision)
- **Context:** Quota returns every 5 hours and every week. A run without limits can use all of it.
- **Decision:** 24 hours, 10 sessions, 3 without progress, all changeable by flag.
- **Trade-off:** A used-up weekly quota usually ends the run.

### ADR-02: The harness's `auto` permission mode (user decision)
- **Context:** The default denies everything that a run needs.
- **Decision:** `auto` mode, passed per session by flag. No settings file changes.
- **Trade-off:** The classifier can refuse something unexpectedly; the report lists it. A declared list of commands would be predictable but blocks on the first missing one. Skipping all checks was rejected.

### ADR-03: No change of the harness (user decision)
- **Context:** The quota usually ends inside a plan, where a change needs `takeover` by a human.
- **Decision:** One harness from start to end.
- **Trade-off:** Free quota of the other harness stays unused.

### ADR-04: Keep the files of an interrupted task (user decision)
- **Context:** A dead session leaves half-written files.
- **Decision:** Keep them and dispatch the task again as interrupted.
- **Trade-off:** The new worker can trust bad code; `verify` and the reviews still check it. Deleting the files loses work, and resuming the old conversation costs more quota without bringing the workers back.

### ADR-05: An own watcher, not the built-in wait of Claude Code
- **Context:** `CLAUDE_CODE_RETRY_WATCHDOG` already waits for the quota inside a session and would keep running workers alive. It does not cover a crash, a hang or a session that just ends.
- **Decision:** One loop handles all of these. The built-in wait stays off.
- **Trade-off:** Each quota limit interrupts the running tasks. If live runs show that this costs much, turning the variable on for Claude Code is a small change.

### ADR-06: Parked work goes to a local branch
- **Context:** `start` needs a clean tree, and the failed work can still help the human.
- **Decision:** One commit on `swarm-parked/…`, never pushed. The PR names it.
- **Trade-off:** The branch exists on one machine only, and the human deletes it.

### ADR-07: Three classes of amendments, decided by code
- **Context:** A reviewer that may approve everything could approve a weaker requirement.
- **Decision:** The CLI refuses the forbidden class before any reviewer sees it.
- **Trade-off:** Each change of the plan text costs a review. Harmless changes, such as a typo in a criterion or a needed new package, also park the plan. Loosen this only after real cases.

### ADR-08: `finish` is a command
- **Context:** The earlier autonomy design (ADR-05) left commit, push and PR to the prompts.
- **Decision:** With `"full"`, code does the final test, push, PR, merge and release. `"auto"` keeps its prompt steps.
- **Trade-off:** Two ways to open a PR exist for now.

### ADR-09: Changed CI or release scripts stop the automatic merge (user decision)
- **Context:** An agent that changes a workflow or the script behind a declared command changes what the user approved.
- **Decision:** Such a spec ends as a draft PR.
- **Trade-off:** Work on CI always waits for the human.

### ADR-10: With `"full"`, `publish.mode: "allow"` unlocks only `finish`
- **Context:** Found by the design challenge: the value opens merging and publishing for every agent command.
- **Decision:** The hook treats it as `"pr-only"` for agents.
- **Trade-off:** In an interactive session with `"full"`, the hook asks before a publish that it allows with `"auto"`.

### ADR-11: The watcher starts with Claude Code only (user decision)
- **Context:** In `--mode auto`, agy keeps `.git` read-only, so `settle` and group worktrees cannot work there.
- **Decision:** `--as claude` only in 0.8.0. Every other value is refused with this reason.
- **Trade-off:** The quota of agy is not used for hands-off runs. The alternative is `--mode accept-edits` with a list of allowed commands for each repo, which the user rejected for Claude Code in ADR-02 and which was not tried here.

### ADR-12: A baseline instead of trust between runs
- **Context:** Found by the second design challenge: the limits were checked only inside a run.
- **Decision:** Fingerprints at the start, and a ledger of commits.
- **Trade-off:** A human who edits the spec or commits during a hands-off run also halts it or gets a draft PR, until `spec approve`.

## Out of Scope

- Changing the harness when the quota is used up, and agy in the watcher.
- A fix loop for red CI or PR comments.
- Notifications by mail or chat, and running as a system service.
- Continuing a parked plan from its branch automatically.
- Hosts other than GitHub.
