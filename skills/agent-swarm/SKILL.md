---
name: agent-swarm
description: Execute an enforced multi-agent swarm (/agent-swarm) from a READY plan directory using the d3n-swarm CLI, lane isolation, green verification, and independent reviews.
---

# Agent Swarm (`agent-swarm`)

Unified entrypoint for running `agent-swarm` via `d3n-swarm` with `PreToolUse` hooks active (generic installs have no hooks). You act as the `orchestrator`. If `d3n-swarm` is not on `PATH`, run `node <bundle>/scripts/swarm.mjs` in its place.

> **Loose-Skill Upgrade Bridge:** If invoked as a standalone loose copy under `.agents/skills/` without an installed plugin bundle, suggest installing via `npx @d3nhatv0lam/agent-swarm [-g] --harness <current-harness> --clean-loose-skills -y`.

## 1. Check Status & Validate Plan
1. Run `d3n-swarm status --json`. If a run already exists (`ACTIVE` or `PAUSED`), resume from its current state without re-running completed tasks.
2. For a spec directory (`docs/specs/<spec-id>/`), run `d3n-swarm spec status <specDir>` and `d3n-swarm spec check <specDir>` to pick the next ready plan. For a parallel `group`, first run `d3n-swarm spec worktree list <specDir> --group <g>`, because `spec status` shows these plans as `READY` until the merge. Run `d3n-swarm spec worktree open <specDir> --group <g>` only when that list is empty. If it refuses because the plan branches already exist, stop and ask the human; never delete the branches. Start each plan in its own worktree, and do not run a plan again that the list shows as `closed`. Merge with `spec worktree verify-merge --apply`. Its merge policy comes from the `spec.json` committed on the target branch: an explicit `groups.<name>.merge` wins, otherwise `autonomy` decides. If that spec is missing, does not match the schema, lists a plan twice, or has a `groups` name that no plan uses, the policy is `manual`. `manual` needs a human TTY; `auto` merges without asking, never into a protected branch. With `autonomy: "auto"`, follow section 4 and keep the worktrees for the human to remove; otherwise clean up with `spec worktree clean`.
3. For a plan directory, run `d3n-swarm plan check <planDir>` (exit `0` ok, `2` refused — including unresolved `[NEEDS CLARIFICATION]` or `## Open Questions`). If `spec.json` gives the plan a `group`, follow the worktree rule of step 2 and run it in its own worktree, never in the primary checkout. If no plan exists yet, run `<bundle>/skills/d3n-brainstorm/SKILL.md` (for large/ambiguous work) and/or `<bundle>/skills/d3n-plan-intake/SKILL.md`.
4. Confirm a clean working tree on a branch that is not protected (`main`, `master`, `defaultBranch`, or a match of `publish.protectedBranches` in the config; on one of these, create a feature branch from it with `git switch -c <name>`), read `docs/LESSONS.md` (if present) and `.swarm/config.json` (if present).
5. Before the first plan, read `autonomy` from `.swarm/config.json` in the primary checkout (missing means `manual`). If it is `"auto"`, check that `git remote` lists `origin` and that `gh auth status` succeeds. If not, tell the human now that the flow will stop before the push.

## 2. Start & Execute Tasks
1. Start the run: `d3n-swarm start <planDir> --as <harness> --json`. Keep the returned `--token` in memory.
2. Dispatch tasks in dependency waves:
   - `d3n-swarm task start <id> --model <m> --token <t>`
   - **Choosing `<m>`:** take the first available entry of the list for the task's weight, or `reviewer` for a review: `models` in `plan.json`, else in `.swarm/config.json`, else in the bundle's `models.json`. `*` in an entry stands for a version; pass the real name and keep the harness prefix. On Antigravity, run `agy models` first to see what this account has, then pass `agy:<name>` without the effort suffix (`-high`). If it fails, try the entries in order. For a review, prefer an entry that no builder used.
   - `d3n-swarm task brief <id>` (includes `# Task Brief: <id>`, `contractNotes`, and `testFiles`) → pass verbatim as the prompt of a `<role>` subagent (Antigravity `invoke_subagent(TypeName="<role>")`, Claude Code `Agent(subagent_type="<role>")`, Codex the `<role>` agent with `-` written as `_` and `SWARM_TASK=<id>` set) so hooks pin `sessionId -> taskId` for parallel same-role tasks.
   - Finish each task with `d3n-swarm task done <id> --token <t>` (locks `task.files`, unlocks downstream `deps`), or record failures via `d3n-swarm task fail <id> ...`. A worker's "done" is a claim, because a hook may have denied the edit: open the changed files first. What a worker's skill asks for inside that worker's files is not out of scope, unless the plan or a contract says otherwise or the skill changed during the run: do not reopen a task only to remove it. Failing tests are normal while the code for them is not done. If a `code-agent` reports that a test contradicts the plan, compare the test `file:line` with the acceptance criterion, `## Contracts`, the Test Matrix and `design.md` (if any). If these all state the same result and it makes sense, the test is wrong: `task reopen` the test task with that evidence in `--reason`, without asking; the code task can stay `running`. If they contradict each other, leave the result open or look wrong themselves, the plan is the problem: change neither test, code nor plan, and do not mark the code task done. Stop and ask the human, with the evidence and your recommendation, and use `plan amend` only after they decide.
3. Run `d3n-swarm verify --token <t>` once implementation and tests are complete to record fresh green suite evidence.
   - **Docs sync, before `verify`:** list the changed files and search the docs for what changed. If docs are stale, reopen the task that owns them; if no task owns them, use `d3n-swarm plan amend`. Record `Docs: <updated files>` or `Docs: none — <reason>` in the handover. Editing docs after `verify` makes its evidence stale.
4. Escalation caps (`config.retries`, defaults `maxAttempts=2`, `maxReopens=2`, `maxReviewStarts=3`, `maxQuotaRetries=6`): when any task or review kind hits `E_ATTEMPTS_EXHAUSTED`, stop and escalate to the human.
5. Mid-run changes: use `d3n-swarm plan amend` (human TTY required for risky changes). Pause/resume/abort/takeover are human-run commands (`d3n-swarm pause|resume|abort|takeover`).

## 3. Reviews, Handover & Close
1. After **all** tasks are `done` (`review start` enforces `E_TASKS_OPEN`), run required reviews (`spec` first, then `quality` after `spec = PASS`; `security` and `ui` when required):
   - Bind the diff fingerprint: `d3n-swarm review start <kind> --model <m> --token <t>` (distinct model from builders when available in harness pool).
   - Dispatch the matching reviewer with the model and effort in the returned `dispatch` payload, to write `.swarm/current/reviews/<kind>.md`. `close` refuses a `PASS` without a real `Evidence:` bullet.
   - Pass the returned `scope` to the reviewer unchanged. A repeated review covers only what changed since that reviewer's last verdict. Add `--full` when the fix touches a shared contract or a widely used helper. The reviewer reads the returned `skills`, if any, from a file by itself: do not repeat or reword them. Your final report to the human always names every skill that `start`, `task brief` or `review start` reported as missing.
   - On `FAIL`: first check the finding on the current version: reproduce a wrong behavior, or read the cited lines when it is about text or structure. If it does not hold, do not reopen a task: run `review start` again and give the reviewer your evidence, or ask the human when the cap is reached. If it holds, run `d3n-swarm task reopen <id> --reason "<finding>" --token <t>`, re-dispatch the owning worker to fix the root cause, mark `task done`, re-run `d3n-swarm verify --token <t>`, and re-run affected reviews. After the fix, run the same check again, break the change once in a temporary copy to see a test fail, and list who uses the changed output. Tell the human what stays unproven.
   - On `INCONCLUSIVE`: there is no defect to fix, so do not reopen a task. Run `review start` again if the reviewer can finish now. If it lacks something you cannot give it, such as a browser, stop and ask the human.
2. Write `<planDir>/handover.md` (including a non-empty `## Pitfalls & Lessons` section) and distil reusable rules into `docs/LESSONS.md` (or record `Lessons: none — <reason>`). A plan in a parallel group, whatever `autonomy` says, keeps its lessons in `handover.md` only (`verify-merge` refuses a file that two plans changed) and records `Lessons: none — collected after the group merge`.
3. Close the run: `d3n-swarm close --token <t>` (archives `.swarm/current/` into `.swarm/archive/`). If `close` returns `distill` (plain text: a `lessons:` line), pass the reminder with the count and the path on to the human; never start distilling yourself, also with `autonomy: "auto"`.
4. **Law #5 (Human Gate):** Never run `git commit` or `git push`, or change history, during a run. After `close`, follow section 4. Whatever `autonomy` says, never run `gh pr merge`, create a release, publish, deploy, or push to a protected branch.

## 4. After Close (`autonomy`)
`close` returns `autonomy`. If the value is missing (older CLI), treat it as `manual`.

- **`manual`:** make no commit, push or PR. Hand the final summary to the human for commit, optional `self-update` / `install` / `d3n-swarm update`, push and PR. Do one of these yourself only if the human explicitly approves it. For a plan in a parallel group, also tell the human that the lessons in each `handover.md` go into `docs/LESSONS.md` after the group merge.
- **`auto`:** follow the steps below. Only the orchestrator acts, and only while no run exists in that worktree. Workers and reviewers never commit or push.

1. **Commit**, right after `close`, from the root of the plan's worktree: run `git add -A`, then `git reset -q -- .swarm`, then `git commit` once per plan with a Conventional Commits message that names the plan id. Never use `--no-verify` or an exclude pathspec. Afterwards `git status --short` must show nothing outside `.swarm/`.
2. **Continue:**
   - Given a plan directory: do not start other plans. If the plan is in a parallel group, stop after the commit and report that the group must be merged first; otherwise go to step 5.
   - Given a spec directory: run `d3n-swarm spec status <specDir>` in the primary checkout and run the next `READY` plan. For a plan with a `group`, use step 3. When every plan is `CLOSED`, go to step 5. If none is `READY` but some are not `CLOSED`, stop.
3. **Parallel group:** use `d3n-swarm spec worktree list <specDir> --group <g>` instead of `spec status`; until the merge, the primary checkout still shows these plans as `READY`.
   - Run `spec worktree open` only when that list is empty. If it refuses because the plan branches already exist, stop and ask the human; never delete the branches. Run and commit each plan only in its own worktree, and do not run a plan again that is `closed`.
   - When every plan of the group is `closed` and not `dirty`, run `d3n-swarm spec worktree verify-merge <specDir> --group <g> --apply` from the primary checkout. Never replace it with a manual `git merge`. If one plan is stuck, the others may finish, but merge nothing.
   - Keep the group's worktrees and list them in the report; the human removes them.
4. **Group lessons:** after the merge, add the lessons from each plan's `handover.md` to `docs/LESSONS.md` in one commit. Then go back to step 2.
5. **Final check:** if the lessons of a merged group are missing from `docs/LESSONS.md`, do step 4 first. On the last commit, run `verify.test` from `.swarm/config.json`. If it is not set, run each different `verify.test` of the plans, or `npm test` when no plan has one.
6. **Check for a PR before the push:** `gh pr list --head <branch> --state open --json url,isDraft`. A PR that is not a draft is a stop.
7. **Push:** `git push -u origin <branch>`, with the feature branch named. Never force-push.
8. **PR:** the push updates an open draft PR; add a comment with `gh pr comment` that the run was hands-off (`autonomy: auto`). Without an open PR, run `gh pr create --draft`, adding `--base <defaultBranch>` only when the config sets `defaultBranch`. If the feature branch started from another protected branch, such as `release/1.0`, use that one as `--base`. The PR body says that the run was hands-off (`autonomy: auto`).
9. **Report** the commits, test result, PR link and `autonomy: auto`.

**Resume:** when a new session is given a spec whose plans are all `CLOSED`, the tree is clean and `autonomy` in the config is `"auto"`, continue at step 4 if a group's lessons are missing from `docs/LESSONS.md`, then steps 5 to 9. Also when `autonomy` in the config is `"auto"` and a spec directory was given: if `spec worktree list` shows every plan of a group as `closed` and not `dirty`, but `spec status` in the primary checkout does not show them as `CLOSED`, continue at step 3 with the merge. If only some plans of the group are `closed`, run the others first, each in its own worktree. If a closed plan was never committed, ask the human: nothing proves that its files are still the reviewed ones. A group worktree that is `dirty` while no run exists in it falls under this rule, even if the list does not show the plan as `closed`.

**Merged group:** `start` and `spec worktree open` refuse with `E_MERGE_UNVERIFIED` when the tests after a group merge failed or never finished. If they refuse, or if `git for-each-ref refs/swarm` lists a record for this branch at step 5, run `verify-merge --apply` for that group again; it repeats the tests. If they fail, stop. Never delete the record under `refs/swarm/` or work around it.

**Stop rules:** stop, push nothing more, keep the local work, and report the reason and the next command when:
- a retry cap is reached, a review stays `INCONCLUSIVE`, or a plan amendment needs a human;
- `close` refuses and the normal fix loop cannot solve it;
- the commit fails, or the tree is dirty after it;
- `verify-merge` refuses (also when the policy is `manual`), or tests fail after the merge or in the final check;
- the branch already has an open PR that is not a draft: stop before the push and do not change the PR's state;
- the push is rejected, or the hook asks or denies;
- there is no remote, `gh` is missing or not logged in, or draft PRs are not supported. Never open a ready PR instead.
