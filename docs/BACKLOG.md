# Backlog

Deferred ideas and post-`v0.1.0` improvements to evaluate later.

## Token & Quota Optimization

- **Delta Re-Review on `contentFp` mismatch** *(2026-12-22)*
  - **Status:** done in [`2026-12-22-review-quality`](specs/2026-12-22-review-quality/design.md), plan `04-delta-review`. Still open: measure tokens saved.
  - **Context:** Currently, `d3n-swarm review start` resets `reviews/<kind>.md` and binds a new run-wide `contentFp` (`scripts/lib/cmd/review.mjs:130-152`), so any hash change triggers a full re-review. (`d3n-swarm verify` also runs the full `verify.test` command, which costs wall-clock time rather than tokens; affected-only test selection is best delegated to the repo's own test runner via `.swarm/config.json`.)
  - **Idea:** Snapshot changed files / diff from the prior review attempt. On re-review after a reopen/fix, pass only the **open `FAIL` findings + new diff** (and direct callers when needed) so reviewers verify the fix without re-reading the entire repo/plan.
  - **Trade-off to check:** Guard against cross-file side effects when shared helpers change (fallback to full review if shared/core files are touched).

- **`contentFp` misses some changes** *(2026-12-22, found in the review-quality review)*
  - **Problem:** `hashFiles` (`scripts/lib/git.mjs`) hashes only path and content. It does not see `chmod`, a file replaced by a symlink whose target equals the file's text, a file name containing `\`, or a nested git repo. `close` accepts a `chmod` made after the reviews, and a delta `scope` does not list it.
  - **To check:** adding the file mode changes every fingerprint, so active runs need `verify` and reviews again after an upgrade.

- **Medium-task `lite` execution profile & quota routing** *(2026-12-21)*
  - See proposal: [`docs/plans/2026-12-21-lite-profile-proposal.md`](plans/2026-12-21-lite-profile-proposal.md) (covers Option A `lite` profile, Option B role-based effort tuning, and Option C planner vs dispatcher split).

## Model Routing

- **List models on Codex CLI** *(2026-12-23)*
  - On Antigravity the orchestrator picks from `agy models`. Not checked: whether Codex can list models too. Its entries in `models.json` still name versions.

- **Adapter for Kimi Code CLI** *(2026-12-23, blocked: needs someone with a Kimi account to test it live)*
  - Its docs describe `PreToolUse` hooks and subagents, so a full adapter looks possible. Until then, the README explains how to use Kimi through Claude Code.

- **Not tested for the repo config** *(2026-12-23, plan `2026-12-22-repo-config`)*
  - **The question in an interactive Antigravity session:** only headless sessions were tried. The user confirmed on 2026-12-23 that Claude Code shows it correctly.
  - **Codex CLI:** config edits and declared commands have unit tests only, no live session.
  - **Windows and macOS:** only read, not run. If `agy` is installed as `agy.cmd`, the CLI cannot start it, so `review start` refuses a reviewer from the builder's family even when the account has no other.
  - **Hook timeout:** what each harness does when the hook takes longer than 10 s.

## Autonomy

- **Left open after `autonomy`** *(2026-12-23, shipped by [`2026-12-23-autonomy`](specs/2026-12-23-autonomy/design.md))*
  - **Live checks not done:** Antigravity, Codex CLI, plans of a group running at the same time, a session really killed midway, a branch with a ready PR, no remote, a group with `"merge": "manual"`, and a session killed after the last commit. The other cases passed on Claude Code on 2026-12-23, with very small plans and a fake `gh`. The cases are in the "Live check" section of plan [`02-autonomy-workflow`](specs/2026-12-23-autonomy/plans/02-autonomy-workflow/plan.md).
  - **Worktrees inside the repo:** when `worktree.dir` points into the repo, `spec worktree open` run from a linked worktree prints a wrong `startCmd`, and `verify-merge` refuses with a false `not-closed-on-branch`. The default location is not affected.
  - **No spending limit:** only the retry caps limit the quota that `auto` uses.
  - **No PR follow-up:** the agent does not watch CI or answer review comments.
  - **GitHub only:** the PR step needs `gh`; on other hosts the PR is opened by hand.

## Design Quality

- **Order of the next work** *(2026-12-23, agreed with the user)*
  1. Live checks of `autonomy`, then merge its PR.
  2. Benchmark level 1 (below), so later prompt changes have a baseline.
  3. One new spec for plan quality, with benchmark level 2: "Challenge the design before approval" first, then "Distill `docs/LESSONS.md`".
  - **Reason:** in plan `01-autonomy-config`, the contract itself let a misspelled `"manual"` count as "not set". The spec review passed it, and only the quality review found it. This is one case, not proof.

- **Benchmark for prompt changes** *(2026-12-23, agreed with the user)*
  - **Level 1:** run the evaluation in [`2026-12-22-review-quality`](specs/2026-12-22-review-quality/design.md) (section "Evaluation"): 8 diffs with one seeded defect or weak test, plus 2 clean ones, with and without `d3n-test-audit`. Record defects found, false alarms, tokens, model and effort.
    - **Ran on 2026-12-23** with Opus, Sonnet and Haiku: the skill found no extra defect, but the cases were too easy to tell. Results are in [`benchmarks/review/README.md`](../benchmarks/review/README.md). Still open: harder cases, and the skill in `test-agent` and `d3n-plan-intake`.
  - **Level 2:** designs with seeded defects, to decide whether the design challenge stays.
  - **Level 3:** the swarm against a single agent on whole tasks, for the README. Only once the workflow stops changing.
  - **Rules:** the user starts each run because it uses quota; never in CI. One run per case is a signal, not proof. Add every real defect that slips past a review; the misspelled `"manual"` is the first.

- **Challenge the design before approval** *(2026-12-22, idea from [`NamIvsb02/project-template`](https://github.com/NamIvsb02/project-template) `/challenge`; after `2026-12-22-review-quality`)*
  - **Context:** `d3n-brainstorm` writes `design.md` and asks for approval without trying to disprove it. Reviewers compare code with the plan, so a wrong design can still pass.
  - **Idea:** Before approval, re-read the design as an outsider and report only problems, each with a location and a level (blocking / should fix / suggestion). Ask concrete scenarios: repeated calls, failure midway, a job running twice, a slow external service, 100x data.
  - **Business context first** *(2026-12-23, user feedback)*: the 6 dimensions in `d3n-brainstorm` are all technical, so nobody records the business constraints that the challenger needs. The planner asks for them before designing and writes a `Business Context` section in `design.md`: goal, real scale, deadline and budget, who operates it, cost of a failure, what is hard to change later. Ask only what can change the design, with a recommended answer. When brainstorm is skipped, `d3n-plan-intake` asks a short version.
  - **Updating the context later:** running `d3n-brainstorm` again on an existing `design.md` asks only about what changed, updates `Business Context`, and lists the decisions that relied on the old values so they are reviewed again. It does not restart the interview.
  - **No separate skill for now:** the questions live in `d3n-brainstorm`, and `d3n-plan-intake` points to them instead of copying them. Split them into their own skill (for example `d3n-business-context`) only if people often run this part alone, such as a PM filling in the context before a developer designs.
  - **Challenge in both directions:** the scenarios above only find designs that are too simple, so alone they push toward overengineering. Also ask of each component: which requirement does it serve, and which goal breaks without it?
  - **Tie findings to the business context:** a blocking finding must cite a goal or constraint; otherwise it is a suggestion. If the context is missing, the challenger asks the human instead of guessing. The human decides the trade-offs.
  - **Traceability:** In `[plan-audit]`, list only broken Goal → AC links: goals without an AC, and ACs that serve no goal. Plan `01-ac-coverage` covers AC → test.
  - **Unbiased reviewer** (addyosmani `doubt-driven-development`): give the challenger only the design and its constraints, not the author's conclusions or reasoning. Keep evidence that contradicts the design. Stop after 3 rounds and ask the human.
  - **Trade-off to check:** Prompt-only and unproven. Try it on 1–2 real designs before keeping it. Also try a URL shortener for a marketing campaign with two seeded designs, one overengineered and one too simple; the challenger should catch both. Keep the extra interview questions few.

- **Ideas to distill from other skill repos** *(2026-12-22; after `2026-12-22-review-quality` and its evaluation)*
  - **Rules:** Restate in our own words and credit the source; `trailofbits/skills` is CC BY-SA 4.0, the others are MIT. Extend existing skills and roles instead of adding new ones. Add one idea at a time and keep it only if it finds more seeded defects without more false alarms.
  - **System scale → `d3n-nfr-audit`** (addyosmani `performance-checklist`) — *do first*: only for projects with a server, queue or cache. Instances × pool max stays under the database's `max_connections`; pool exhaustion fails fast; hot cache keys have stampede protection; cache keys include tenant and viewer; origin errors are never cached. Queue backlog and retry storms still need a source.
  - **Lessons become checks → `docs/LESSONS.md` process** (mattpocock `retro`) — *do first*: when a lesson describes a mechanical mistake, add a test, lint rule or CLI check. Keep prose for judgement calls.
  - **Reproduce before guessing → `code-agent` rule 5** (mattpocock `diagnosing-bugs`): have one command that fails on the exact symptom before forming a hypothesis. For races, raise the reproduction rate first: loop, run in parallel, inject sleeps.
  - **Prove the finding → `quality-reviewer`, `security-agent`** (trailofbits `fp-check`): before reporting a race, show that both paths can run at the same time; before reporting missing validation, trace the checks that run earlier.
  - **Compare task pairs → `[plan-audit]`** (superpowers `preflight`): for each pair of tasks sharing a file or interface, compare what one produces with what the other consumes.
  - **Observability → `d3n-brainstorm`** (spec-kit `clarify`): ask which logs, metrics or traces will show that the feature is failing. The 6 dimensions do not cover this.

- **Distill `docs/LESSONS.md` when it grows** *(2026-12-23, user agreed to record it; do right after `2026-12-23-autonomy`)*
  - **Problem:** the file only grows. `close` checks that it changed, and nothing merges or removes entries. The role prompts tell only the orchestrator, `d3n-brainstorm` and `d3n-plan-intake` to read it; workers get a lesson only when a plan carries it. `autonomy: "auto"` will add lessons faster, and the human sees them later.
  - **Idea:** past a threshold (for example 40 entries; there are 43 today), the agent proposes what to do with each lesson, and the human approves it in a PR:
    - a mechanical mistake becomes a test, lint rule or CLI check, and the lesson is removed (see "Lessons become checks" above);
    - a repeated lesson for one role becomes a line in that role's prompt or an existing skill;
    - duplicates and outdated lessons are merged or removed;
    - judgement calls that still hold stay.
  - **In other repos:** agents cannot edit the installed bundle, so lessons go to that repo's tests, `AGENTS.md` or its own skills.
  - **Not automatic:** a wrong lesson turned into a skill would reach every subagent without review, and more skills cost context.
  - **To check:** where the threshold is shown (`close` output or prompt only), and whether distilled lessons really stop the mistake from coming back.

## Review Timing

- **Check each task before it is closed, keep the full review at the end** *(2026-12-22, direction agreed; not scheduled)*
  - **Problem:** `task done` checks only file scope, the plan and the base commit (`scripts/lib/cmd/task.mjs`). Test results are the worker's own claim, and `review start` waits for all tasks (`E_TASKS_OPEN`), so later tasks can build on a wrong one.
  - **Every task, before `task done`:** the orchestrator reads the task's diff and runs the related tests.
  - **Risky tasks only, before `task done`:** an independent reviewer reads that task's files. Risky means `heavy`, security-related, or a task that others depend on. The task is still `running`, so a fix does not use up `maxReopens`.
  - **End of run:** full `verify`, `spec` and `quality` reviews stay required, because per-task checks miss integration problems.
  - **Token cost:** higher when nothing is wrong (one more diff read per task, one more reviewer per risky task). It may pay off when an early fix avoids a reopen and a repeated full review. Not measured.
  - **First step:** prompts only (`agents/orchestrator.md`, `skills/agent-swarm/SKILL.md`, reviewer roles), no CLI change. Compare runs with and without it: tokens, defects caught early, reopens, repeated reviews. Make it a gate only if it pays off.
  - **Related:** plan `04-delta-review` makes repeated reviews cheaper, so measure after it lands.

## Publish Gate

- **Recognize `npm stage publish`** *(2026-12-22)*
  - The hook does not treat it as a publish command (`PUBLISH` in `scripts/lib/hook-rules.mjs`). Low risk, because a staged package still needs 2FA approval on npm.

- **Antigravity approves a protected push unseen with `--dangerously-skip-permissions`** *(2026-12-23)*
  - The publish gate and config edits both use `force_ask`, which that flag approves without showing it. The hook payload does not reveal the flag. Accepted for config edits (plan `2026-12-22-repo-config`, D1); not decided for pushes.

## Reviewer & Worker Commands

- **Give `ui-agent` browser tools on Claude Code** *(2026-12-22, deferred from plan `03-test-audit`)*
  - **Problem:** the exported Claude `ui-agent` gets only `Read, Glob, Grep, Write, Bash, Agent`, and Claude Code has no `browser` subagent. A required `ui` review can therefore end INCONCLUSIVE, which blocks `close`.
  - **Decided for now:** keep INCONCLUSIVE and let the human decide. A UI that nobody has seen must not pass.
  - **Idea:** let the export add browser tools to `ui-agent`. Tool names depend on which browser integration the user has installed, so they may need to come from `.swarm/config.json`.
  - **To check:** test in a live Claude session that the subagent can call the tools, and that they cannot write to the repo, because the hook matches only shell and file-edit tools.

## Installer

- **Leftovers from the PR #18 review** *(2026-12-22, low severity)*
  - `self-update --target local` still writes to `<repo>/.agents/plugins/agent-swarm`, which `start` refuses.
  - `--dest` inside the same git repo but outside `--project` installs, then `start` refuses it.
  - Updating the main checkout does not notice an active run in a linked worktree that uses the same bundle.
  - Consider writing Claude hooks to `.claude/settings.local.json`, so a team never commits a path from one machine.
  - `cd ~ && rm -rf .agent-swarm/...` is not recognized as a bundle write.

## Demo & Docs

- **Visual demo video (`v4`)** *(2026-12-21)*
  - Reorder to lead with real `DENY` hook + cross-model review, then Tier 1/2 parallel architecture, `takeover` (explicitly distinguishing orchestrator vs worker quota handling) + config/retry caps, and end with step-by-step install.
  - Clarify in voiceover that `contentFp` locks AI agents during a run (does not prevent manual user edits after `pause` / `close`).
