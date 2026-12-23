# Backlog

Deferred ideas and post-`v0.1.0` improvements to evaluate later.

Plans of finished specs are removed from the tree; read an old one with `git show 0307085:<path>`.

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
  - **Live checks not done:** Antigravity, Codex CLI, plans of a group running at the same time, a session really killed midway, a branch with a ready PR, no remote, a group with `"merge": "manual"`, and a session killed after the last commit. The other cases passed on Claude Code on 2026-12-23, with very small plans and a fake `gh`. Use a scratch repo, a local bare remote and a fake `gh`. Expected for the open cases with `auto`:
    - a ready PR on the branch: stops before the push, the PR is unchanged;
    - no remote: stops with the local commits kept;
    - a group with `"merge": "manual"`: stops before the merge, no push;
    - killed after both group commits, before the merge: a new session merges and finishes, no plan runs twice;
    - killed after the last commit: a new session runs the final check, pushes and opens the PR.
  - **Duplicate plan id:** a committed spec that lists one plan id twice, in groups `g` and `G`, can follow `autonomy` although `G` says `manual`. `spec check`, `start` and `spec worktree open` refuse such a spec, so it must appear after the plans ran. Possible fix: `validateSpecObject` instead of `validate`.
  - **Forks:** not checked which repository `gh pr create` picks when `origin` is a fork.
  - **Worktrees inside the repo:** when `worktree.dir` points into the repo, `spec worktree open` run from a linked worktree prints a wrong `startCmd`, and `verify-merge` refuses with a false `not-closed-on-branch`. The default location is not affected.
  - **No spending limit:** only the retry caps limit the quota that `auto` uses.
  - **No PR follow-up:** the agent does not watch CI or answer review comments.
  - **GitHub only:** the PR step needs `gh`; on other hosts the PR is opened by hand.

## Design Quality

- **Order of the next work** *(2026-12-23, agreed with the user)*
  1. Live checks of `autonomy`, then merge its PR.
  2. Benchmark level 1 (below), so later prompt changes have a baseline.
  3. One new spec for plan quality, with benchmark level 2: "Challenge the design before approval" first, then "Distill `docs/LESSONS.md`". **Done** in [`2026-12-23-plan-quality`](specs/2026-12-23-plan-quality/design.md); the first distilling took `docs/LESSONS.md` from 53 lessons to 28.
  - **Reason:** in plan `01-autonomy-config`, the contract itself let a misspelled `"manual"` count as "not set". The spec review passed it, and only the quality review found it. This is one case, not proof.

- **Benchmark for prompt changes** *(2026-12-23, agreed with the user)*
  - **Level 1:** run the evaluation in [`2026-12-22-review-quality`](specs/2026-12-22-review-quality/design.md) (section "Evaluation"): 8 diffs with one seeded defect or weak test, plus 2 clean ones, with and without `d3n-test-audit`. Record defects found, false alarms, tokens, model and effort.
    - **Ran on 2026-12-23** with Opus, Sonnet and Haiku: the skill found no extra defect, but the cases were too easy to tell. Results are in [`benchmarks/review/README.md`](../benchmarks/review/README.md). Still open: harder cases, and the skill in `test-agent` and `d3n-plan-intake`.
  - **Level 2:** designs with seeded defects, to decide whether the design challenge stays.
    - **Ran as a pilot on 2026-12-23:** a one-sentence prompt found every seeded problem on both models (Opus and Sonnet) in all three rounds, so the full set was skipped. Results are in [`benchmarks/design/README.md`](../benchmarks/design/README.md).
  - **Level 3:** the swarm against a single agent on whole tasks, for the README. Only once the workflow stops changing.
  - **Rules:** the user starts each run because it uses quota; never in CI. One run per case is a signal, not proof. Add every real defect that slips past a review; the misspelled `"manual"` is the first.
  - **Fix before the runners are used again** (Minor review findings, not rechecked since): in `benchmarks/design/run.mjs`, `--all --case <unknown>` starts all paid reviews, `--budget` is not validated, and a `bwrap` that cannot start saves an invalid run with an unknown cost. In `benchmarks/review/run.mjs`, one output line that is not JSON discards the whole stream, also a paid result. In `tests/design-benchmark.test.mjs`, "Critical on clean" is not proven to leave out invalid runs.

- **Challenge the design before approval** *(2026-12-22, idea from [`NamIvsb02/project-template`](https://github.com/NamIvsb02/project-template) `/challenge`; after `2026-12-22-review-quality`)*
  - **Status:** done in [`2026-12-23-plan-quality`](specs/2026-12-23-plan-quality/design.md), plan `02-design-challenge`, in the short variant (one sentence plus common rules, no scenario questions), with the business context and the Goal → AC check. No gain over a one-sentence prompt was measured.
  - **Still open:** the split of the business questions into their own skill (for example `d3n-business-context`), only if people often run that part alone.
  - **Not tried live:** a harness without subagents, a challenge that does not finish, 3 rounds, a user who changes something at the approval, Antigravity and Codex CLI.

- **`d3n-plan-intake` used a design that was still `DRAFT`** *(2026-12-23, found in plan `02-design-challenge`)*
  - **Status:** done. It writes plans from a `design.md` only when that is `APPROVED`; a `DRAFT` goes back to `d3n-brainstorm`, and a missing or unknown status is asked once.
  - **Tried live on 2026-12-23** (Claude Code, Sonnet, one run per case): the old prompt wrote a plan from a `DRAFT`; the new one stopped, ran the challenge and asked for approval. A missing status was asked, and an `APPROVED` design, or a `DRAFT` that the user approved in the request, got its plan. A decision marked `to settle again` was asked before the status changed.
  - **Still open:** it is only an instruction. `plan check` does not read `design.md`, so nothing stops an agent that ignores it.

- **The orchestrator's `On FAIL` step** *(2026-12-23, added in `2026-12-23-plan-quality`)*
  - **Tried live on 2026-12-23** (Claude Code, Sonnet as `orchestrator`, one run per case, verdicts written by a script): with a true finding it reproduced the bug, reopened the tasks, had it fixed and got a `PASS`. With a false one it ran the code, reopened nothing, and gave the reviewer the evidence. The prompt needed no change.
  - **Two harder cases through `/agent-swarm`, same day:** a false finding about an internal function that does lose updates when called directly, while the public API queues them; and a true one about a queue that stays blocked after one failure. Both were judged correctly. In the false case the agent did not reopen the code task, but it reopened the test task, because the plan's TC-02 really had no test, and it ran the new tests against a broken copy to see them fail.
  - **Still open:** a finding about text or structure, the retry cap, Antigravity and Codex CLI. Every verdict was written by a script, and every case ran once.

- **Ideas to distill from other skill repos** *(2026-12-22; after `2026-12-22-review-quality` and its evaluation)*
  - **Rules:** Restate in our own words and credit the source; `trailofbits/skills` is CC BY-SA 4.0, the others are MIT. Extend existing skills and roles instead of adding new ones. Add one idea at a time and keep it only if it finds more seeded defects without more false alarms.
  - **System scale → `d3n-nfr-audit`** (addyosmani `performance-checklist`) — *do first*: only for projects with a server, queue or cache. Instances × pool max stays under the database's `max_connections`; pool exhaustion fails fast; hot cache keys have stampede protection; cache keys include tenant and viewer; origin errors are never cached. Queue backlog and retry storms still need a source.
  - **Lessons become checks** (mattpocock `retro`): done as the `check` action of [`spec/DISTILL.md`](../spec/DISTILL.md).
  - **Reproduce before guessing → `code-agent` rule 5** (mattpocock `diagnosing-bugs`): have one command that fails on the exact symptom before forming a hypothesis. For races, raise the reproduction rate first: loop, run in parallel, inject sleeps.
  - **Prove the finding → `quality-reviewer`, `security-agent`** (trailofbits `fp-check`): before reporting a race, show that both paths can run at the same time; before reporting missing validation, trace the checks that run earlier.
  - **Compare task pairs → `[plan-audit]`** (superpowers `preflight`): for each pair of tasks sharing a file or interface, compare what one produces with what the other consumes.
  - **Observability → `d3n-brainstorm`** (spec-kit `clarify`): ask which logs, metrics or traces will show that the feature is failing. The 6 dimensions do not cover this.

- **Distill `docs/LESSONS.md` when it grows** *(2026-12-23, user agreed to record it; do right after `2026-12-23-autonomy`)*
  - **Status:** the reminder (`close`, from 40 lessons) and the procedure ([`spec/DISTILL.md`](../spec/DISTILL.md)) are done in [`2026-12-23-plan-quality`](specs/2026-12-23-plan-quality/design.md), plan `04-lessons-distill`.
  - **First distilling, 2026-12-23:** 53 lessons became 28: 6 were already covered by tests, 4 became prompt lines, 5 were outdated or covered elsewhere, 10 were merged.
  - **Still open:** whether distilled lessons stop a mistake from coming back is untested. Two Minor findings in `spec/DISTILL.md`: a session on another branch does not see the saved table and proposes again; and it tells the agent to commit without saying whether approving the table covers those commits.

## Review Timing

- **Check each task before it is closed, keep the full review at the end** *(2026-12-22; on hold since 2026-12-23)*
  - **Problem:** `task done` checks only file scope, the plan and the base commit (`scripts/lib/cmd/task.mjs`). Test results are the worker's own claim, and `review start` waits for all tasks (`E_TASKS_OPEN`), so later tasks can build on a wrong one.
  - **Every task, before `task done`:** the orchestrator reads the task's diff and runs the related tests.
  - **Risky tasks only, before `task done`:** an independent reviewer reads that task's files. Risky means `heavy`, security-related, or a task that others depend on. The task is still `running`, so a fix does not use up `maxReopens`.
  - **End of run:** full `verify`, `spec` and `quality` reviews stay required, because per-task checks miss integration problems.
  - **Token cost:** higher when nothing is wrong (one more diff read per task, one more reviewer per risky task). It may pay off when an early fix avoids a reopen and a repeated full review. Not measured.
  - **First step:** prompts only (`agents/orchestrator.md`, `skills/agent-swarm/SKILL.md`, reviewer roles), no CLI change. Compare runs with and without it: tokens, defects caught early, reopens, repeated reviews. Make it a gate only if it pays off.
  - **Measured on 2026-12-23,** over the 5 runs of that day (17 tasks, about $54 at list prices): all 5 failed their first review, each time with a green `verify`, so running the related tests again catches none of it. A reviewer for each risky task (10 of 17) would add about 14% and could have avoided the repeated review in at most 3 runs.
  - **On hold because** in 4 of the 5 runs the defect was already open in the design or contracts, and a per-task reviewer checks against those same documents. Look at the design challenge and the plan audit first (next item).

- **The design challenge and the plan audit miss real defects** *(2026-12-23, measured; a longer prompt was tried and not shipped)*
  - **Problem:** 16 reviews of this repo's own documents found none of 4 real defects ([`benchmarks/design/README.md`](../benchmarks/design/README.md), "Real defects"). Three are a stopped session that loses its state, one is a malformed value that falls through to the looser default.
  - **Tried:** a prompt that walks through each step ("the flow stops here: what does the next one see?") and each value that opens a gate. It found 2 of the 4, the same two each time, and raised more blocking findings. The rule set beforehand was 3 of 4, so it is not shipped.
  - **Idea:** let the author write the table instead of asking a reader to imagine it: one row per step with "saved where" and "next session does", and one row per gate value with "missing, misspelled, wrong type". An empty cell is then visible, and a check could refuse it. Not tried.
    - **Draft:** a section in `design.md` with two tables, filled by the agent that writes the design. A small change writes `N/A — <reason>`. An existing design without the section only gets a warning. The challenge checks what code cannot: missing rows and wrong answers.
    - **Pilot before any code:** let a fresh agent fill the tables from the documents of cases 05-08 (3 different sets, twice each, about $3, with a limit the user sets). Build it only when at least 3 of the 4 defects become visible in both rounds.
    - **Known weakness:** the author can forget a whole step, or fill a cell with an empty phrase.
    - **Docs to change with it:** `spec/DESIGN.template.md`, `spec/SWARM_SPEC.md`, `README.md`, `CHANGELOG.md`, `agents/orchestrator.md`, the skills `d3n-brainstorm`, `d3n-plan-intake` and `agent-swarm`, and the line in this file that says `plan check` does not read `design.md`.
  - **Reported by those reviews, not checked against the code or the current prompts:** a group merge whose tests fail or never ran, after which a new session starts the next plan on it; `spec worktree open` stopped after only some worktrees; a pre-commit hook that rewrites and re-stages files after the review; `autonomy` not read again before the push.
  - **Also open:** the challenge gets only the path of `design.md`, not `contracts.md`, and nothing asks for a second audit after the contracts change.

## Publish Gate

- **Antigravity approves a protected push unseen with `--dangerously-skip-permissions`** *(2026-12-23)*
  - The publish gate and config edits both use `force_ask`, which that flag approves without showing it. The hook payload does not reveal the flag. Accepted for config edits (plan `2026-12-22-repo-config`, D1); not decided for pushes.

## Reviewer & Worker Commands

- **Give `ui-agent` browser tools on Claude Code** *(2026-12-22, deferred from plan `03-test-audit`)*
  - **Problem:** the exported Claude `ui-agent` gets only `Read, Glob, Grep, Write, Bash, Agent`, and Claude Code has no `browser` subagent. A required `ui` review can therefore end INCONCLUSIVE, which blocks `close`.
  - **Decided for now:** keep INCONCLUSIVE and let the human decide. A UI that nobody has seen must not pass.
  - **Idea:** let the export add browser tools to `ui-agent`. Tool names depend on which browser integration the user has installed, so they may need to come from `.swarm/config.json`.
  - **To check:** test in a live Claude session that the subagent can call the tools, and that they cannot write to the repo, because the hook matches only shell and file-edit tools.

## Installer

- **Left open after `d3n-swarm update`** *(2026-12-23)*
  - Not run on Windows, where it starts `npm.cmd` and `npx.cmd` through a shell and replaces the bundle it runs from.
  - Copies installed globally with pnpm, yarn or bun are not updated; the command only warns. An install made with `--dest` is not found.
  - The hook does not see an installer behind `npx -c`, `yarn`, `bun`, `xargs`, `$(…)`, a variable or a `node` option with a value. Most of these gaps also exist for `agent-swarm`. The command's own check for a run still applies.
  - Rare cases: with `git init --separate-git-dir`, a linked worktree does not see a run in the main checkout. A repository with a damaged `.git` counts as no repository. When both global bundles list the same harness, its hooks end up on the second one.
  - `npm` has no time limit there, so a hanging registry hangs the command.

- **Clearer output of `d3n-swarm update`** *(2026-12-23, agreed with the user; small)*
  - **Already current:** `0.4.1 (installed again)` reads as if something was overwritten for no reason. Say: "Already the latest version (0.4.1). Reinstalled to make sure hooks and skills are complete."
  - **One line per agent:** `Adapters exported: claude, codex` leaves out Antigravity, which reads the bundle folder directly, so a user thought it was not updated. Name every agent, and put the Codex `/hooks` note on its line.
  - **Keep reinstalling when the version is current:** skipping it once hid an update that had stopped before the hooks were installed.

- **Leftovers from the PR #18 review** *(2026-12-22, low severity)*
  - `self-update --target local` still writes to `<repo>/.agents/plugins/agent-swarm`, which `start` refuses.
  - `--dest` inside the same git repo but outside `--project` installs, then `start` refuses it.
  - `agent-swarm --update` does not notice an active run. `d3n-swarm update` does, also in a linked worktree.
  - Consider writing Claude hooks to `.claude/settings.local.json`, so a team never commits a path from one machine.
  - `cd ~ && rm -rf .agent-swarm/...` is not recognized as a bundle write.

## Demo & Docs

- **Visual demo video (`v4`)** *(2026-12-21)*
  - Reorder to lead with real `DENY` hook + cross-model review, then Tier 1/2 parallel architecture, `takeover` (explicitly distinguishing orchestrator vs worker quota handling) + config/retry caps, and end with step-by-step install.
  - Clarify in voiceover that `contentFp` locks AI agents during a run (does not prevent manual user edits after `pause` / `close`).
