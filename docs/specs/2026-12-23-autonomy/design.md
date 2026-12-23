# Design: One `autonomy` switch for hands-off runs

> Status: APPROVED by the user on 2026-12-23. Implemented by plans 01 and 02; some live checks are still open, see `docs/BACKLOG.md`.

## Context

After `close`, the agent stops and the human commits, merges, pushes and opens the PR. A spec with several plans stops after every plan, because `start` refuses a dirty working tree (`scripts/lib/cmd/start.mjs`).

What enforces this today, checked in the code:

| Action | During a run | No run active |
|---|---|---|
| `git commit`, `git merge` | hook denies (`E_HEAD_MOVED`) | hook allows; **only the prompts forbid it** |
| Push a feature branch | hook denies (`E_PUBLISH_BLOCKED`) | hook allows; **only the prompts forbid it** |
| Open a PR | hook allows | hook allows |
| `verify-merge --apply` | not affected by this design | CLI asks the human to type a confirmation, unless the committed `spec.json` says `"merge": "auto"` |
| Push a protected branch, merge a PR, publish, deploy | hook denies | `publish.mode` decides |

So `auto` mostly changes instructions. The typed confirmation in `verify-merge --apply` is the only code gate it loosens.

## Goals & Non-Goals

### Goals
- With `autonomy: "auto"`, one `/agent-swarm <specDir>` runs every plan and ends with one draft PR.
- With `"manual"` or no setting, nothing changes.
- The human can see from the result that `auto` was active.

### Non-Goals
- Merging the PR, pushing a protected branch, publishing or deploying.
- Skipping any review, `verify`, scope gate or retry cap.
- Writing or approving the design and plans. `auto` starts from plans that pass `plan check`.
- Stopping a malicious agent. `manual` does not do that today either (see the table).

## What `auto` loosens

| Rule today | With `auto` |
|---|---|
| The human commits after `close` (R-011, `orchestrator.md`, `SKILL.md`, `rules/AGENTS.md`) | The orchestrator commits after each successful `close` |
| The agent stops after each plan | It continues with the next `READY` plan of the spec it was given |
| `verify-merge --apply` needs a typed confirmation when the group sets no `merge` | It applies without asking |
| The orchestrator never pushes | It pushes the feature branch once, after the last plan |
| The human opens the PR | It opens one **draft** PR |

Unchanged:
- No commit, push or history change while a run exists. Workers and reviewers never commit or push.
- `publish.mode` alone controls protected pushes, PR merges, publishing and deploys.
- `pause`, `abort`, `takeover` and risky plan amendments need a human terminal.

## Architecture

### Flow

1. Run a plan as today, up to `close`. `close` returns the current `autonomy`.
2. If it is `"manual"`, hand over to the human as today.
3. If it is `"auto"`, commit the run's changes, leaving out `.swarm/`. Never use `--no-verify`.
4. Continue with the next `READY` plan. For a parallel group, use the existing `spec worktree` commands: each plan is committed on its own worktree branch, then `verify-merge --apply` merges them and runs the tests.
5. After the last plan, run the repo's test command once on the final commit (`contracts.md`, C-04).
6. Push the feature branch by name. Open a draft PR against `defaultBranch`, or reuse the open draft PR of that branch.
7. Report the commits, test result, PR link and `autonomy: auto`. The PR body also says that the run was hands-off.

When the user gives one plan directory instead of a spec, steps 4 and 5 cover only that plan. If that plan belongs to a parallel group, the agent stops after the commit, because its branch must be merged with the others first.

### Changes

| Part | Change |
|---|---|
| `config.schema.json` | Add `autonomy`: `"manual"` or `"auto"`, default `"manual"` |
| `config-edit.mjs` | The approval question explains what `autonomy` controls |
| `close.mjs`, `swarm.mjs` | Return `autonomy`, and print it in the plain-text output |
| `cmd/worktree.mjs` | When the committed spec sets no `merge` for the group, use `autonomy` |
| `orchestrator.md`, `agent-swarm/SKILL.md` | The flow and the stop rules |
| `rules/AGENTS.md`, `sync-adapters.mjs`, `constitution.json` | Rule text: the human commits, unless `autonomy` is `"auto"` |
| `d3n-plan-intake/SKILL.md` | Write `groups.<name>.merge` only when the user chooses a policy, so the default can apply |
| Docs | README, `SWARM_SPEC.md`, `CHANGELOG.md`, `BACKLOG.md` |

`hook-rules.mjs`, `guard-v3.mjs` and `publish.mjs` do not change.

### Plan split

| Plan | Scope | Depends on |
|---|---|---|
| `01-autonomy-config` | Schema, approval text, `close` output, merge default, with tests | — |
| `02-autonomy-workflow` | Prompts, rule text, docs, live test | 01 |

Both ship in one PR. A single plan would exceed the 15-file guard.

## When `auto` stops for the human

The agent leaves the local work as it is, pushes nothing more, and reports the reason and the next command. It stops when:

- a retry cap is reached, or a review stays `INCONCLUSIVE`;
- a plan amendment needs a human;
- `close` refuses for a reason that the normal fix loop cannot solve;
- the commit fails, or the tree is still dirty after it (for example, a pre-commit hook changed files);
- `verify-merge` reports a conflict or overlap, or the tests fail after the merge or at the end;
- the committed spec says `"merge": "manual"` for the group;
- the branch already has an open PR that is ready for review. The agent stops before the push and does not change the PR;
- the push is rejected, or the hook asks or denies. The agent never force-pushes;
- there is no remote, `gh` is missing or not logged in, or the repo does not support draft PRs. It never opens a ready PR instead.

If one plan of a parallel group is stuck, the others may finish, but nothing is merged.

## NFR & Data Scale

- Expected Data Scale: the same specs as today; no new data.
- Performance Budget: no extra git process in `close` or in the hook. One extra test run per spec, before the push.
- Quota: `auto` can use much more quota before the human looks. The limits are the existing retry caps. There is no spending limit.
- Verification Layer: integration tests for the CLI, live sessions for the prompts.

## Edge-Case Review (6 Dimensions)

- **Functional / Failure:**
  - `close` reads the config each time, so changing it to `"manual"` between plans stops the chain after the next `close`. The hook only limits agents; the human can edit the file at any time.
  - If the session dies between `close` and the commit, the next `start` refuses the dirty tree. A new session asks the human, because nothing proves that the files are still the reviewed ones.
  - If the session dies between plans, running the command again continues from `spec status`. For a parallel group it uses `spec worktree list`, because the primary checkout sees those plans as closed only after the merge.
  - If it dies after the last commit, the next session sees that every plan is closed and continues with the final check, push and PR.
  - If the tests fail after a group merge, the merge commits stay on the local branch and are not pushed.
- **Data Scale / NFR:** see above.
- **Architecture:** `autonomy` sets a default; an explicit `merge` in the committed `spec.json` wins in both directions. If the spec is not committed on the target branch, the policy is `manual`.
- **Security:**
  - A missing config means `manual`. An invalid config makes `close` and `verify-merge` refuse, as today.
  - Pushed code leaves the machine before the human has read it. That is what `auto` means, and the README must say so. Reviews do not guarantee that a secret is caught.
  - On a public repo, the branch and the draft PR are public.
- **UI / UX:** N/A, apart from the approval question and the final report.
- **Verification Layer:**

| What | How |
|---|---|
| Accepted values, default, invalid value | config schema tests |
| Approval question shows `autonomy "manual" -> "auto"` | config edit test |
| `close` returns and prints the value; missing config gives `manual`, broken config refuses | CLI test |
| Merge policy: `autonomy` × (`merge` missing, `manual`, `auto`, spec not committed) | `spec-worktree` test |
| `auto` still refuses a protected branch, conflicts and overlaps | `spec-worktree` test |
| Commit and push during a run are still denied with `auto` | hook test |
| Full flow, and `manual` still stops after `close` | live session with a local bare remote and a fake `gh`, on Claude Code and Antigravity |
| A stop condition really stops the push | live session with a failing pre-commit hook |

Unit tests cannot prove that an agent follows the prompts. Until the live sessions pass, the flow is unproven. They use quota, so the user starts them.

## ADRs

### ADR-01 — Accept the unseen approval on Antigravity (user decision)
- **Context:** With `--dangerously-skip-permissions`, Antigravity approves a config edit without showing it, and the hook cannot detect the flag. An agent could turn on `auto` unseen.
- **Decision:** Accept it and treat `autonomy` like every other config key. The README states the risk. The final report and the PR body say that `auto` was active.
- **Trade-off:** The human may find out only after the draft PR exists. Denying agent edits of this key would add little: an agent that ignores the rules can already commit and push a feature branch in `manual`, and can change `publish.mode` the same way. Protected pushes on Antigravity remain an open item in `docs/BACKLOG.md`.

### ADR-02 — `auto` covers the whole spec (user decision)
- **Context:** `start` needs a clean tree, so a spec cannot continue without a commit after each plan.
- **Decision:** Commit after each `close`, run all remaining plans, then push once and open one PR.
- **Trade-off:** More quota is spent before the human looks, and an early mistake can carry into later plans. Stopping after each plan was rejected because it is not hands-off.

### ADR-03 — Open the PR as a draft (user decision)
- **Context:** The PR is the first point where the human sees the code.
- **Decision:** Always open a draft. If drafts are not supported, stop after the push and report it. If the branch already has a ready PR, stop before the push (user decision, after the plan audit).
- **Trade-off:** One more click. A ready PR could be merged by auto-merge or a bot before the human reads it.

### ADR-04 — Keep the no-commit rule during a run
- **Context:** Reviews and test evidence are bound to the content, and `close` requires `HEAD` to equal the run's base.
- **Decision:** `auto` acts only after `close` has archived the run.
- **Trade-off:** No intermediate commits inside a long plan.

### ADR-05 — Instructions drive the flow, not a new CLI command
- **Context:** A `d3n-swarm ship` command could commit, push and open the PR.
- **Decision:** The orchestrator uses `git` and `gh`, guided by the prompts and the `autonomy` value from `close`.
- **Trade-off:** The steps are not enforced by code. Consider a command if live runs show that agents skip steps.

### ADR-06 — Collect lessons after a parallel merge
- **Context:** `verify-merge` refuses any file changed by two plans, even when git could merge it. Two parallel plans that both add to `docs/LESSONS.md` therefore always stop.
- **Decision:** In a parallel group, each plan keeps its lessons in `handover.md` and records `Lessons: none — collected after the group merge`. After the merge, the orchestrator adds them to `docs/LESSONS.md` in one commit, before the final test run.
- **Trade-off:** The orchestrator can forget this step; the live test must check it. Exempting the file from the overlap check was rejected because it weakens a gate.

## Out of Scope

- A spending or time limit for `auto`.
- Watching CI or answering review comments after the PR is open.
- Hosts other than GitHub: the agent pushes, then reports that the PR must be opened by hand.
- The unseen approval of protected pushes on Antigravity.
