# Autonomy `"full"`: the run never waits
This file holds when `autonomy` in `.swarm/config.json` is `"full"`. It wins over the stop rules of your prompt, and over every place there that says "stop", "ask the human" or "tell the human". It also wins wherever the two differ in any other way.
- Nobody answers during the run: never ask and never wait for a human. Every problem below has a next step. Take it. This holds as soon as the spec is committed; while a spec is still being planned, work with the human as usual.
- `<t>` is the token of the run in this checkout, `<g>` a group of `spec.json`, `<m>` a model chosen by the rules of your prompt. `<specDir>` is the spec folder; when you were given `<specDir>/plans/<id>`, it is the folder two levels up.
- Run each command in the checkout it is about. A group worktree has its own copy of `<specDir>`, with the same relative path.
- To stop means: start nothing new, push nothing, keep all files, and report the reason to the human. To halt means: run `d3n-swarm halt <specDir> --reason <text>`, then stop.

## 1. Start of every session
Do this in this order, before `start` and before any other work, also when you think that the spec is new.
1. Run `d3n-swarm settle <specDir>` first: in the primary checkout, and then in every group worktree of the spec. It commits a finished plan that an earlier session left behind.
2. `d3n-swarm spec worktree list <specDir> --group <g>` shows the worktrees of a group. Without `spec.json` there are no groups and `spec status` does not work: act as if you were given the only plan folder, and read the first line of its `handover.md` instead (`Outcome: closed` or `Outcome: parked`; no file: the plan is still to do). Skip a worktree whose folder or spec is missing: `open` makes it again (section 5).
3. Read what each `settle` returns:
   - `active`: a run is open in that checkout. Run `d3n-swarm resume --as <harness>` there and follow section 2. When several checkouts return `active`, do this in each one.
   - `merging`: a group merge was cut off. Run `d3n-swarm spec worktree verify-merge <specDir> --group <g> --apply` in the primary checkout, with the group that `merging` names.
   - Anything else, also only `none`: nothing is open in that checkout.
4. After that, when no run is open, run `d3n-swarm spec status <specDir>` in the primary checkout and start the next `READY` plan. For a plan with a `group`, follow section 5. When no plan is `READY`, follow section 6. When you were given one plan folder, start only that plan; when it is closed or parked, follow section 6.

## 2. What `resume` returns
`resume` gives a new token. Keep it. Then go through this table from top to bottom and do each row that fits. Finish one row before you begin the next.

| Value | Next step |
|---|---|
| `parking` is not none | Parking has begun, and nothing else works. Run `d3n-swarm park --token <t>`, then `d3n-swarm settle <specDir>`. Skip the other rows. |
| `planChanged` is true and `proposal` is none | Plan files changed without a proposal. Run `d3n-swarm plan amend --discard --token <t>`. |
| `proposal` has the verdict `PASS` | Run `d3n-swarm plan amend --reviewed --token <t>`. When it refuses, follow its hint once, then discard as in the next row. |
| `proposal` has the verdict `FAIL` | Run `d3n-swarm plan amend --discard --token <t>`. Then follow the row "rejected" in section 4. |
| `proposal` has no verdict, or `INCONCLUSIVE` | A new reviewer must judge it. Run `d3n-swarm plan amend --propose --reason <text> --model <m> --token <t>` and go on with step 3 of "Change a plan" in section 3. When it answers "nothing to propose", run `d3n-swarm plan amend --discard --token <t>` instead. |
| `running` names tasks | For each one, run `d3n-swarm task fail <id> --exit quota --token <t>`, then `d3n-swarm task start <id> --model <m> --token <t>`, and dispatch it by the first rule of section 3. Tell the worker: "An earlier worker was interrupted, and its files are unfinished. Read and check them first." |
| `reviews` names kinds | The reviewer was cut off. When all tasks are done, run `d3n-swarm review start <kind> --model <m> --token <t>` for each kind and dispatch the reviewer by the first rule of section 3. |
| None of these, or all of them are done | Run `d3n-swarm status --json`. Start the tasks that are not `done`. When a review file says `FAIL`, first go on with its findings as in your prompt. When all tasks are `done`, go on with docs sync, `verify`, each required review without a `PASS`, handover and `close`. A `PASS` from before an accepted amendment does not count: run all reviews again. |

- Do this in every worktree that returned `active`, each with its own token.
- When you lost the token but your own workers still run, run `resume` too, but do not use `task fail` for them: wait for their result. When `resume` refuses because the run is `PAUSED` or belongs to another harness, stop and report.

## 3. During a run
- **At every dispatch,** of a worker and of a reviewer: `task start`, `review start` and `plan amend --propose` return `dispatch`. Pass its `agentModel` as the `model` of the subagent (Codex: `dispatch.model`; agy: `dispatch.subagentModel`, if it is not null). Without it, the subagent runs on your own model.
- **Retry after a refusal:** on `E_LOCK_BUSY` or `E_STALE_REV`, wait a few seconds and run the same command again. For a refusal that neither your prompt nor section 4 names, follow its hint once. When it comes back, use the first row of section 4 if a run is open, else halt.
- **After `escalate`:** run the refused command again. Start the tasks that it lists as `unblocked`. For a failed or reopened task, take a model from the `heavy` list; when `task start` warns with `model-reused`, use one of the models in `unused` next time.
- **Before you park,** no task may be `running`: stop its worker, then run `d3n-swarm task fail <id> --exit quota --token <t>`, and only then park. When `park` says that files changed while it saved them, make sure that no worker writes, and run it again.
- **Before `close`,** write the draft handover without an `Outcome:` line: `close` writes that line itself and refuses a draft that has it. **After `close` and after every `park`:** run `d3n-swarm settle <specDir>` in the same checkout. It replaces the commit step: do not run `git commit` yourself. Then go on with step 4 of section 1.
- Never run `git commit` or change history during a run. Never run `gh pr merge`, and never publish, create a release or deploy, also after `close`. Never push a `swarm-parked/*` branch.

**Change a plan.** Wherever your prompt says `plan amend`, do this instead. You may add acceptance criteria and invariants. Never change or remove one, never remove a review or a contract, and never change `verify`, `models` or `packages`.
1. Edit the plan files or the contract. Never run `plan amend --propose` while a reviewer of an earlier proposal still works.
2. Run `d3n-swarm plan amend --propose --reason <text> --model <m> --token <t>`.
3. Dispatch a new `spec-reviewer` by the first rule of this section: "Judge the proposed amendment. Read `.swarm/current/reviews/amend.diff.md` and write `.swarm/current/reviews/amend.md`."
4. `PASS`: run `d3n-swarm plan amend --reviewed --token <t>`. Afterwards `verify` and all reviews must run again.
5. `FAIL`: see "rejected" in section 4. `INCONCLUSIVE`: do steps 2 and 3 once more with another reviewer; the second time, treat it as rejected.

## 4. What replaces each stop
| Situation | Next step |
|---|---|
| A cap is reached: `E_ATTEMPTS_EXHAUSTED`, or a task becomes `blocked` | Run `d3n-swarm escalate --reason <text> --token <t>`, which works once per run. When a cap is reached again, or `escalate` itself refuses, then run `d3n-swarm park --reason <text> --token <t>`. |
| `verify` or `close` is refused because the tests generate files that git does not ignore | Propose an amendment (section 3) with one new task that owns only `.gitignore` and adds the pattern. When it is rejected, run `d3n-swarm park --reason <text> --needs-human --token <t>`. When a `done` task recorded such a file, also run `d3n-swarm task reopen <id> --token <t>` and finish that task again. Never widen the globs of a task to cover generated files, and never write to the exclude file. |
| `close` refuses again and again, and fixes do not help | Run `d3n-swarm escalate --reason <text> --token <t>` and try once more. Then run `d3n-swarm park --reason <text> --token <t>`. |
| `plan amend` refuses with `E_AMEND_NEEDS_HUMAN`: the change is forbidden | Follow its hint, if it has one. Otherwise run `d3n-swarm park --reason <text> --needs-human --token <t>`. |
| The amendment is rejected: the reviewer wrote `FAIL` | Run `d3n-swarm plan amend --discard --token <t>`. When the plan cannot go on without the change, run `d3n-swarm park --reason <text> --needs-human --token <t>`. |
| A test and the plan contradict each other, and the plan does not settle it; or a review finding holds, and its cause is the plan or a contract | For a finding, when an added criterion settles it without a contradiction, propose an amendment (section 3) and then reopen the tasks that it affects. Otherwise run `d3n-swarm park --reason <text> --needs-human --token <t>`. Name both places in the reason. Never write that the user accepts the behavior. |
| A review is `INCONCLUSIVE` | Dispatch one more reviewer with `d3n-swarm review start <kind> --model <m> --token <t>`. When it stays `INCONCLUSIVE`, then run `d3n-swarm park --reason <text> --needs-human --token <t>`. |
| The hook or the harness denies an action that the plan needs | Look for another allowed way once, never for a way around the rule. Then run `d3n-swarm park --reason <text> --needs-human --token <t>` and name the denied action in the reason. |
| A `READY` or `INVALID` plan cannot start because of the plan itself: `start` or `open` refuses with `E_PLAN_INVALID` or `E_TEST_GLOB_IN_BUILDER` | Do not edit the plan. Run `d3n-swarm park <planDir> --reason <text>`, then `settle`. |
| `start` refuses with `E_RUN_EXISTS` | A run is open in this checkout. Do section 1 again. |
| `start` or `open` refuses with `E_PLAN_PARKED` or `E_DEPS_OPEN` | Take the next `READY` plan. When there is none, follow section 6. |
| `start` or `open` refuses with `E_BAD_BASE` | On a protected branch, create a feature branch with `git switch -c <name>`. When files changed, run `settle` and repeat the command once. In every other case stop and report. |
| `E_MERGE_UNVERIFIED`, or the tests after a group merge fail (`E_NO_EVIDENCE`) | Run `d3n-swarm spec worktree verify-merge <specDir> --group <g> --apply` again once. When it fails again, then run `d3n-swarm halt <specDir> --reason <text>`. |
| `verify-merge` refuses with `E_OUT_OF_SCOPE` (a conflict or an overlap) or `E_HUMAN_REQUIRED` (the merge policy of the group is `"manual"`) | Run `d3n-swarm halt <specDir> --reason <text>`. |
| `settle` refuses, and the code is not in the last row and not `E_LOCK_BUSY`; or `run.json` is corrupt (`E_STATE_CORRUPT`) | Run `d3n-swarm halt <specDir> --reason <text>`. |
| A group worktree is still `dirty` without a run after `settle` and `open`; or `open` refuses because a plan branch exists without a worktree, or a folder is in the way | Delete nothing. Run `d3n-swarm halt <specDir> --reason <text>`. |
| `E_SPEC_HALTED` or `E_BASELINE_CHANGED` | Stop and report the reason. Only a human goes on, with `d3n-swarm spec approve <specDir>` in a terminal. |

## 5. Parallel group
1. Never start two `open` or `verify-merge` calls at the same time. When a member is not `CLOSED` in `spec status`, run `d3n-swarm spec worktree open <specDir> --group <g>` in the primary checkout, also when some worktrees exist. It makes only what is missing, and returns only the worktrees of this call. When it fails for a reason that section 4 does not name, run it once more, then halt.
2. Then read `d3n-swarm spec worktree list <specDir> --group <g>`, also after a failure, and take the first line that fits for each member:
   - `runStatus` is `ACTIVE`: go on with that run (section 2 when it is not your own). `PAUSED`: stop and report. `corrupt`: see section 4.
   - `dirty` without a run: run `d3n-swarm settle <specDir>` in that worktree. When it stays `dirty`, see section 4.
   - `PARKED` in `spec status`, or `BLOCKED` by a parked plan: do nothing. `open` and `verify-merge` skip it.
   - `closed`: this member is finished. Do not run it again.
   - Otherwise: start the plan in its worktree. After its `close` or `park`, run `settle` there.
3. One stuck member does not stop the others. When every member is finished, parked or blocked by a parked plan, merge the others, also when none is finished: `d3n-swarm spec worktree verify-merge <specDir> --group <g> --apply` in the primary checkout. It returns the members that it had to skip. When it refuses with `E_TASKS_OPEN`, do step 2 again for the members that it names.
4. `verify-merge` already adds the lessons of the group to `docs/LESSONS.md` and commits them: skip step 4 of "After Close" in your prompt. Keep the group worktrees: a human removes them. Then go on with step 4 of section 1. When you were given one plan folder, merge nothing, push nothing, and report that the group must be merged first.

## 6. End
1. Run `d3n-swarm spec status <specDir>` in the primary checkout. When all members of a group are closed, parked or blocked, but the group is not merged yet, first run `verify-merge` (section 5, step 3). It is merged when each closed member is `CLOSED` here and each parked member has its `handover.md` here. When every plan is `CLOSED`, `PARKED` or `BLOCKED` by a parked plan, go on with `finish` in step 3. For an `ACTIVE`, `INVALID` or unmerged group plan, do its step in section 2, 4 or 5 first. When no step is left, stop and report.
2. When no plan is `CLOSED`, push nothing, open no PR, and report. When you were given one plan folder, only that plan counts here and in step 1, and a plan of a group ends with the report of section 5, step 4.
3. When `git for-each-ref refs/swarm` lists a record, use the row `E_MERGE_UNVERIFIED` of section 4; `finish` refuses with the same code. Then run `d3n-swarm finish <specDir>` once, in the primary checkout on the feature branch, with nothing open; when you were given one plan folder, run `d3n-swarm finish <planDir>`. It runs the final test, checks for a PR, pushes and opens or updates the draft PR. In "After Close" of your prompt, this call replaces steps 5 to 8. The final test can take long: give the shell call a long time limit, or run it in the background and wait for it. After a cut-off it is safe to call it again.
4. It answers with `level`, `pr`, `lowered` and `test`. `level: draft-pr` with a PR is the normal end for an agent, also when `lowered` names reasons: put them into the report. Never try to get higher: a merge and a release belong to a human in a terminal or to the watcher, through `finish`. When `finish` asks for a confirmation, that is for a human: never type the answer to that confirmation, and never run it in a way that imitates a terminal.
5. When `finish` refuses or fails, report its `reason` and hint, keep the local work and stop: never push or open a PR by hand instead, do not halt and do not ask. Only these codes have a next step first:
   - `E_TASKS_OPEN`: finish those plans (step 1). `E_RUN_EXISTS`: section 1. `E_LOCK_BUSY`: wait and repeat (section 3). `E_MERGE_UNVERIFIED`: section 4. `E_SPEC_HALTED` or `E_BASELINE_CHANGED`: the last row of section 4.
   - `E_BAD_BASE` because of a dirty tree: run `settle`, then call it once more.
6. The report names every plan with its state, each parked plan with its reason and its branch, the group worktrees that are left, the test result, the PR link, `level`, `lowered` and `autonomy: full`.
