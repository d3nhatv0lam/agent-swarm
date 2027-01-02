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

- **Make the full swarm worth its price** *(2027-01-02, from the [logs of the tasks benchmark](../benchmarks/tasks/README.md))*
  - **Status:** built, not measured with live agents: `d3n-swarm try` for reviewers, `(added by the plan)` marks, `Minor` for unlikely and harmless findings of a skill, no `ui` review of a placeholder. Instead of one builder for code and tests, plans without parallel work go to `d3n-light`.
  - **Open:** run T3 again with the full swarm (the last run cost $25.73) and compare the defects, the price and how often the reviewers run the program.
  - **Open:** measure that the `Undo` exception in `d3n-ui-audit` keeps the 20 of 20 of the double-click benchmark.

- **Medium-task `lite` execution profile & quota routing** *(2026-12-21)*
  - **Status (2027-01-02):** skill `d3n-light` built and tried once, measured on T2 and T3 (passed), not released; open: a try on Antigravity and Codex CLI: [`2027-01-02-light-mode`](specs/2027-01-02-light-mode/design.md).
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
  - **Forks:** not checked which repository `gh pr create` picks when `origin` is a fork.
  - **No spending limit:** only the retry caps limit the quota that `auto` uses.
  - **No PR follow-up:** the agent does not watch CI or answer review comments.
  - **GitHub only:** the PR step needs `gh`; on other hosts the PR is opened by hand.

- **Reviewed amendments: accepted limits and small gaps** *(2026-12-26, plan [`03-reviewed-amend`](specs/2026-12-25-autonomy-full/plans/03-reviewed-amend/handover.md), all rated unlikely)*
  - **Edit committed before `start`** *(accepted)*: `contractUsers()` should refuse when `spec.json`, another `plan.json` or its `handover.md` at `run.base` does not match `baseline.files`. Fix it at the latest before `finish` may merge on its own.
  - **`--discard` rewrites baseline entries** *(accepted)*: call `approveTexts()` only when the last amendment of this plan has another `newFp` than `run.planFp`.
  - **Late PASS of an older proposal** *(accepted)*: let the reviewer quote `newFp` in `amend.md` and compare it.
  - **Small ones:** resolve contract names of other plans before comparing; filter `compare()` by name instead of position; fence `--reason` in `amend.diff.md`; do not follow a linked file in `--discard`.

- **`park` and `settle`: small gaps** *(2026-12-26, all in the [handover of `04-park-settle`](specs/2026-12-25-autonomy-full/plans/04-park-settle/handover.md))*
  - **Can stop an unattended run:** `git check-ignore` in `park` should warn instead of halting; `node_modules/` that only the parked run ignored makes the next `start` refuse.
  - **Proof of `settle`:** it does not see an executable bit or a new file in the spec folder that no plan names.

- **Parallel groups with "full": small gaps** *(2026-12-26, all in the [handover of `05-parallel-groups`](specs/2026-12-25-autonomy-full/plans/05-parallel-groups/handover.md))*
  - **`merging` should hold the target branch,** and be cleared after a failure that is no cut-off. Otherwise a merge can go on in another branch, or a later undo can revert an uncommitted edit.
  - **`perf-p2.test.mjs` misses its 150 ms p95 on a busy machine,** with and without the new group tests. `powershell-tool.test.mjs` had the same problem; it now measures up to three times with the same limit, and `npm test` runs it alone. Do not raise the limits.

- **A worker can run on another model than the record names** *(2026-12-26)*
  - **Problem:** in `"manual"` and `"auto"` the prompts do not tell the orchestrator to pass the model of `dispatch` to a worker subagent.
  - **Seen:** in two live sessions with a Haiku orchestrator, 14 of 14 subagent calls had no model, so all ran on the session's own model while the run record named Sonnet and Opus. Both sessions ran with `"full"`, before the fix; `"manual"` and `"auto"` were not measured.
  - **Status:** fixed for `"full"` in [`spec/AUTONOMY_FULL.md`](../spec/AUTONOMY_FULL.md); open for the other two values.

- **Autonomy "full": two small gaps** *(2026-12-26)*
  - **TC-10 in `tests/v3/autonomy-full-groups.test.mjs`:** its call counter no longer counts `git config`, so an extra call of that kind under `"auto"` would pass unnoticed.
  - **`park <planDir>`** writes the handover before the baseline, so a kill between the two makes the next `settle` halt (very short window).

## Design Quality

- **Order of the next work** *(2026-12-23, agreed with the user)*
  1. Live checks of `autonomy`, then merge its PR.
  2. Benchmark level 1 (below), so later prompt changes have a baseline.
  3. One new spec for plan quality, with benchmark level 2: "Challenge the design before approval" first, then "Distill `docs/LESSONS.md`". **Done** in [`2026-12-23-plan-quality`](specs/2026-12-23-plan-quality/design.md); the first distilling took `docs/LESSONS.md` from 53 lessons to 28.
  - **Reason:** in plan `01-autonomy-config`, the contract itself let a misspelled `"manual"` count as "not set". The spec review passed it, and only the quality review found it. This is one case, not proof.

- **Benchmark for prompt changes** *(2026-12-23, agreed with the user)*
  - **Level 1:** run the evaluation in [`2026-12-22-review-quality`](specs/2026-12-22-review-quality/design.md) (section "Evaluation"): 8 diffs with one seeded defect or weak test, plus 2 clean ones, with and without `d3n-test-audit`. Record defects found, false alarms, tokens, model and effort.
    - **Ran on 2026-12-23** with Opus, Sonnet and Haiku: the skill found no extra defect, but the cases were too easy to tell. Results are in [`benchmarks/review/README.md`](../benchmarks/review/README.md). Still open: the skill in `test-agent` and `d3n-plan-intake`.
    - **Harder cases:** built in [`2026-12-24-backlog-batch`](specs/2026-12-24-backlog-batch/contracts.md), plan `03-review-cases`. **Ran on 2026-12-24** with Opus: both modes found all of them, so they are not harder. **Decided on 2026-12-24:** `quality-reviewer` no longer uses the skill ([reasons](../benchmarks/review/README.md)).
      - **Read every finding by hand,** also those scored as found: the patterns in `answers.mjs` are a heuristic. `case-13` misses some correct wordings, `case-15` accepts any finding on `dirty-tree.test.mjs` that says `main` or "protected", and `case-11` and `case-14` miss wordings without "pattern" or "rename".
      - **Known test gaps that are not the seeded problem:** in `case-12`, two guards against a race (`mkdir` of the target, the empty old value of `update-ref`); in `case-15`, the order of the checks and their messages.
  - **Level 2:** designs with seeded defects, to decide whether the design challenge stays.
    - **Ran as a pilot on 2026-12-23:** a one-sentence prompt found every seeded problem on both models (Opus and Sonnet) in all three rounds, so the full set was skipped. Results are in [`benchmarks/design/README.md`](../benchmarks/design/README.md).
  - **Level 3:** the swarm against a single agent on whole tasks, for the README. Only once the workflow stops changing. **Planned on 2027-01-01:** [`2027-01-01-swarm-vs-single-agent`](plans/2027-01-01-swarm-vs-single-agent.md). **Ran on a small, a medium and a large task, once each:** equal quality every time, and the swarm cost about 4 times a single session with a review ([results](../benchmarks/tasks/README.md)).
    - **Next, to decide:** a lighter mode, or a hint in `agent-swarm` that a task does not need the swarm.
    - **Found on the way:** the swarm's page ignored a quick second press of `Undo`. Check whether the double-click rule of `d3n-ui-audit` should leave out buttons that are meant to be pressed repeatedly.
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

- **Look for an existing solution first, and write less code** *(2026-12-25, idea from the user)*
  - **Status:** built in [`2026-12-25-review-findings`](specs/2026-12-25-review-findings/contracts.md), plan 02, as sentences in four prompts; released in 0.7.1. The user decided to keep them. [Tried live](specs/2026-12-25-review-findings/contracts.md): it helped Haiku on one task of four and changed nothing for Sonnet; `quality-reviewer` had already found a rewritten helper without it. Left out: "does it need to exist at all?" and the `shortcut:` comment (D-7).
  - **Problem:** no prompt asks for it. `d3n-brainstorm` compares 2–3 options for a decision, but none of them has to be a library or a platform feature. `code-agent` and `quality-reviewer` only watch for speculative helpers. So an agent can write its own date, CSV or validation code without anyone asking why.
  - **Idea:** for each part of a solution that is not trivial, check in this order and stop at the first that fits: code already in the repo, the standard library or the platform, a dependency that is already installed, a maintained library, own code.
  - **Source to distill:** [`DietrichGebert/ponytail`](https://github.com/DietrichGebert/ponytail) (MIT, read in version 5.4.0). In our own words and with credit, take:
    - the order above, preceded by "does it need to exist at all?";
    - the smallest complete change: lazy about the solution, never about callers, tests and fixtures that the change breaks;
    - what is never cut: validation at trust boundaries, error handling that prevents data loss, security, accessibility, anything the plan asks for;
    - a `shortcut: <limit>, <when to upgrade>` comment for a known limit;
    - from `ponytail-review`: the kinds of needless code (delete, reuse, standard library, one-implementation abstraction, near-copies) and "no concrete case, no finding".
  - **Leave out:** the levels, the session mode, the reply style, and "leave one small test", because the `test-agent` owns the tests here. "Skip what nobody asked for" must not drop an acceptance criterion: the plan wins.
  - **Its own benchmark** (Opus 5.5, 39 tasks, 5 runs each, against no skill) reports 53% less code, 26% less cost and the same share of hidden checks passed. It measured a single agent, not a swarm, so it does not show the gain here.
  - **Try it first without building anything:** copy `skills/ponytail` into a repo and list it for `code-agent` under `skills`. Compare with and without it, in sessions where the ponytail plugin is off, because its hooks may add the same text.
  - **Where it goes:**
    - `d3n-brainstorm`: one option of each major decision is an existing solution, or the ADR says why none fits.
    - `d3n-plan-intake`: the plan names the libraries and helpers to use, because a worker cannot add a dependency on its own.
    - `code-agent`: search the repo for a helper first. If a library would replace much of the task, report it under `GAPS` instead of adding it.
    - `quality-reviewer`: report code that repeats a helper of the repo or a standard function, and name the replacement.
  - **Check a library before choosing it:** maintained, licence, size, known vulnerabilities, and that the needed function really exists in that version. Look it up, never from memory: names of packages can be made up.
  - **Balance:** a dependency for a few lines is worse than the few lines. Own code is right when the rule is specific to the product or the library covers only a part.
  - **To decide:** a separate skill, or one or two sentences in the prompts above. Recommended: the sentences, because a rule for every solution must not depend on someone calling a skill. Measure as for other prompt changes: a few tasks with a known existing solution, with and without the text, and count both reinvented code and needless dependencies.
  - **Related:** "Let a worker add dependencies that the plan gives it".

- **Distill `docs/LESSONS.md` when it grows** *(2026-12-23, user agreed to record it; do right after `2026-12-23-autonomy`)*
  - **Status:** the reminder (`close`, from 40 lessons) and the procedure ([`spec/DISTILL.md`](../spec/DISTILL.md)) are done in [`2026-12-23-plan-quality`](specs/2026-12-23-plan-quality/design.md), plan `04-lessons-distill`.
  - **First distilling, 2026-12-23:** 53 lessons became 28: 6 were already covered by tests, 4 became prompt lines, 5 were outdated or covered elsewhere, 10 were merged.
  - **Second distilling, 2026-12-24:** 41 lessons became 29: 5 were merged, 6 are prompt lines now, 1 was wrong.
  - **Third distilling, 2026-12-25:** 50 lessons became 34: 15 were merged, 1 was already covered by a test.
  - **Tried as prompt lines and dropped, 2026-12-25:** four sentences for `d3n-test-audit` and `d3n-plan-intake`: fake only what is outside the repo (A), break the rule of each new refusal (B), malformed settings and two readers of one setting (C), and keep what else a loosened check protects (D).
    - **First round,** cases by the author of the sentences: no difference on Haiku. On Gemini Hydrogen and Helium at effort `low`, C and D helped clearly: with the old prompt Hydrogen dropped the block for suspended users 3 of 3 times, with a reworded D never.
    - **Final round,** 4 new cases and 2 neighbours by a blind author, blind scoring, rule fixed first, Hydrogen `high`, Helium `medium` and Haiku, 108 runs: C passed 6 of 6 on every model with and without the sentence; D passed 6 of 6 on both Gemini models either way, and went from 4 to 5 of 6 on Haiku, below the agreed gain of 2.
    - **Not known:** A and B on Gemini, and whether the effort or the other cases made the difference go away. Look at D again if someone runs planning at a low effort.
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

- **The design challenge and the plan audit miss real defects** *(2026-12-23, measured; a longer prompt and a table were tried and not shipped)*
  - **Problem:** 16 reviews of this repo's own documents found none of 4 real defects ([`benchmarks/design/README.md`](../benchmarks/design/README.md), "Real defects"). Three are a stopped session that loses its state, one is a malformed value that falls through to the looser default.
  - **Tried:** a prompt that walks through each step ("the flow stops here: what does the next one see?") and each value that opens a gate. It found 2 of the 4, the same two each time, and raised more blocking findings. The rule set beforehand was 3 of 4, so it is not shipped.
  - **Tried, not built:** two tables that an agent fills from the documents, one row per step and one per value that decides something ([`table.md`](../benchmarks/design/table.md)). 3 of the 4 defects became visible in both runs, but among 48-86 rows with a gap, and 34 of 48 rows of the clean design had one too. A fresh reader who got the table reported only 1 of the 4 in both runs.
  - **Before the next try:** collect new real defects first. Three ideas have now been measured on the same four, so the next one would be fitted to them. All four were caught by the `quality` review of the code, so a miss costs rework.
  - **Next idea, not tested: check the design against the interview.** The challenge gets nothing from the interview, so it cannot see a decision that `design.md` dropped or changed. In a [study of 47 designs](https://arxiv.org/abs/2611.32668) with seeded defects, a fresh reviewer with the drafting conversation found 94.8% of the omitted decisions, against 62.4% with the document alone, and equally many of the defects visible in the document. Three separate reviews found little more than one (54.4% against 50.4%), and a five-stage review found less. To try: a list of the user's decisions, given to a second check. It would not find the four defects above. It needs cases with an interview, which we do not have.
    - **Proposal** *(2026-12-24)*: `d3n-brainstorm` and `d3n-plan-intake` save each answer right after it is given, so that a stopped session loses none: the question, what the user decided, and the rejected options. No transcript: it costs tokens, adds noise and can put private details into a public repo.
    - **Who reads it:** a separate check that looks up every decision in `design.md` and the plan, and the orchestrator before it asks the human about a plan that contradicts itself. The design challenge still does not see it, so that it stays independent.
    - **Limit:** it finds decisions that were dropped or written down wrongly, not questions that nobody asked.
    - **Before building:** write cases with an interview where one decision is missing or changed in the documents, plus a clean one, and run the current prompts on them first.
  - **Next idea, not tested: a smaller table, only where it applies** (gstack `state-machines`, MIT). Its reviewer runs only when a change touches an approval or hold flow, lists kind × action, and must name a test for each cell. That keeps the rows few. It works on code, so it fits `d3n-test-audit` better than the design.
  - **Reported by those reviews, not reproduced:** `spec worktree open` stopped after only some worktrees; a pre-commit hook that rewrites and re-stages files after the review; `autonomy` not read again before the push.
  - **Also open:** the challenge gets only the path of `design.md`, not `contracts.md`, and nothing asks for a second audit after the contracts change.

## Publish Gate

- **Antigravity approves a protected push unseen with `--dangerously-skip-permissions`** *(2026-12-23)*
  - The publish gate and config edits both use `force_ask`, which that flag approves without showing it. The hook payload does not reveal the flag. Accepted for config edits (plan `2026-12-22-repo-config`, D1); not decided for pushes.

## Windows

- **A fresh checkout can look changed to the CLI** *(2026-12-24, seen on a GitHub Windows runner, reproduced on Linux)*
  - **Status:** done in [`2026-12-24-backlog-batch`](specs/2026-12-24-backlog-batch/contracts.md), plan `01-windows-eol`. The CLI now takes `core.autocrlf` and `core.eol` from the system config.
  - Git for Windows sets `core.autocrlf=true` in the system config, and up to 0.4.3 `scripts/lib/git.mjs` ignored that config (`GIT_CONFIG_NOSYSTEM=1`). Right after a checkout the CLI's git then reported CRLF files as changed, while the user's git reported a clean tree. `verify-merge` said `worktree-dirty`; `start` uses the same check. A later `git status` by the user cleared it.
  - **Workaround for 0.4.3 and older:** `git config --global core.autocrlf true`, or a `.gitattributes` with `* text=auto eol=lf`.
  - **Checked on a GitHub Windows runner** (2026-12-24, git 2.56.1.windows.2): on a fresh CRLF checkout the old CLI refused `start` ("dirty working tree") and `verify-merge` (`worktree-dirty`); the new one accepts both and still reports a real edit. The 52 tests that were new then pass there when `TEMP` is a long path.
- **Another Windows name of the repository folder** *(2026-12-24, found on a GitHub Windows runner)*
  - **Status:** done. In a folder written in its short form (`RUNNER~1`) or in another case, `start` refused every plan ("planDir resolves outside repoRoot") and missed a bundle inside the repository, and `d3n-swarm update` never ended. Git gives the long name and `fs.realpathSync` keeps the typed one, so both commands now use the native form.
- **The test suite was red on Windows** *(2026-12-24)*
  - **Status:** done. The 36 failures left after the fix above were sorted, and Windows is in the CI matrix now. Real defects, all fixed: the hook let shell writes to the bundle and the run state pass when the path had backslashes or the Git Bash form (`/c/...`), or began with `../` in a subfolder; `verify` and the worktree bootstrap could not start `npm`, `npx`, `pnpm` or `yarn` (`spawn EINVAL`); a timeout killed only the first process; a second `createRun` ended in `EPERM`. The other failures came from the tests, which use POSIX paths, scripts or long names.
  - **Still open:** `abort` during a running `verify` answers `E_ARCHIVE_FAILED`, because Windows does not move a folder with an open log; repeat it when `verify` has ended. The tests that skip on Windows, mainly `d3n-swarm update` with its fake `npm`, are not proven there.
  - **To check:** paths longer than 260 characters. Git may leave such files out of its answers, and then the scope check of `task done` does not see them. Setting `core.longpaths` may be enough.
  - **Not fixed, unlikely:** `GIT_CONFIG_NOSYSTEM=0x10` or `1k` is true for git and false for the CLI, so the CLI can still take the line endings from the system config.
  - **Spellings that passed the hook:** done. `rm -rf SWARM~1/current`, and in PowerShell `.swarm\current,.swarm\archive`, `-Path:.swarm\current`, `(".swarm\current")`, `".swarm\current\"` and `-Destination` before `-Path` are refused now.
    - **Still pass:** a pipe into `Remove-Item`, a nested command such as `(Join-Path . '.swarm\current')`, `[IO.File]::Delete(...)`, `cmd //c "..."` from Git Bash, and `.swarm.\current` (Windows drops the last dot). Without the `PowerShell` tool (`Bash`, Antigravity, Codex CLI) also aliases such as `ri`, double parentheses (`Remove-Item ((".swarm\current"))`), and a quoted path with a space that ends in `\"` (`Set-Location "C:\my dir\"; Remove-Item .swarm\current`).
    - **Side effect:** done for Claude Code (next item). On Antigravity and Codex CLI the hook does not know the shell, so in Git Bash `rm src/a,b.txt` also counts as a write to `b.txt`, and a worker with the lane `src/` is refused. With quotes it passes. There on Windows `Set-Content src\a.js x` also counts as a write to `srca.js`, so that worker is refused too.
  - **PowerShell workers:** done for Claude Code in [`2026-12-24-powershell-and-installer`](specs/2026-12-24-powershell-and-installer/contracts.md): the hook checks the `PowerShell` tool and knows the shell. Antigravity and Codex CLI do not name it, and which shell they use on Windows is not checked.
  - No live session ran on Windows; the hook got its input from tests.
- **Left open after the PowerShell tool** *(2026-12-24, plan `01-powershell-tool`)*
  - **Not seen live:** no real PowerShell ran. The `tool_name` value `PowerShell` comes from the documented matcher. Not checked: that Claude Code ignores `PowerShell` in an agent's tools where the tool is off, and how it starts the hook on Windows without Git Bash.
  - **Deep folders:** a worker command with hundreds of writes thousands of levels deep outlasts the 10 s hook timeout (`resolveRealPath` in `glob.mjs` walks level by level), and a timed-out command is not blocked. The task-folder check does the same walk before the publish rules. Only a deliberate command does this, but the act in front of it is then not blocked. 0.5.1 is as slow in the lane check.
  - **Many files on Windows:** the lane check looks up each file on disk. In the Windows CI job, checking two worker commands with 9,000 files each did not finish in 10 s (under 1 s on Linux). A hook that times out does not block, so such a command would run without the lane check. The test uses 1,000 files on Windows. Hard to reach in real use.
  - **Hidden commands, not blocked:** text after `$(Get-Location)\C#;` or `$a.b# don't` (a comment with no space before it). Also not judged: a literal piped into `iex`, `powershell "text"` without `-Command`, `\\?\` and `FileSystem::` paths, `` `u{…} ``, `Set-Alias`, `-EncodedCommand`, `Start-Process`, `iex $x`, and paths computed by `-f`, `-replace` or another operator.
  - **False refusals in a lane:** `Get-Item a | Rename-Item -NewName b`, and splatting (`Set-Content @x`).
  - **Size limit:** up to about 1,024 characters that a `cd` adds to each path are not counted, so a command can be somewhat larger than the limit says.
  - **Tests:** three branches of the `+` rule have no test (`(@('a') + 'x')`, `('a', 'b' + 'c')`, a sum continued on the next line). The 2 s child timeout and the `pipes after --%` budget may fail on a loaded machine without `CI`.
  - **Readability:** `isUpdate` is in the scanner only because `hook-rules.mjs` may have 300 lines; the comment of `workLimit` says "before the path is built", but `join` builds it first.

## Reviewer & Worker Commands

- **Let reviewers run plain reading commands** *(2026-12-25, counted in local Claude Code transcripts of 2026-12-23 and 24)*
  - **Problem:** 112 of 147 hook refusals in real work (76%) were a reviewer running a command that only reads: `cat` 52, `git grep` 38, then `ls`, `grep`, `tail`. Nearly all of the data comes from this repository, and only from Claude Code.
  - The command lists in `agents/*.md` are shared by all harnesses. Claude Code reviewers can use `Read` and `Grep` instead. Codex CLI probably reads files mainly through the shell, so its reviewers may not be able to read the code at all (not tried).
  - **Idea:** allow `cat`, `ls`, `grep`, `rg`, `git grep`, `head`, `tail` and `wc`, and the matching cmdlets such as `Get-Content` and `Select-String`, only inside the repo. Keep refusing redirects and options that run a program (`rg --pre`, `git grep -O`). Leave out `sed` and `find`, which can write or delete.
  - **Try first without code:** list them under `commands.readOnly` in `.swarm/config.json`, do a few runs and count the refusals again.
  - **Status:** done in [`2026-12-25-reviewer-reading`](specs/2026-12-25-reviewer-reading/contracts.md), plan `01-reading-commands`. The four read-only roles run these commands, `wc`, `cut` and `echo` among them, inside the repo and the installed bundle. No live runs were used for the "try first" step: config alone does not look at paths.
  - **Result:** of 122 different commands refused on 2026-12-23 and 24, judged again, 100 now pass. 8 read a verdict in `.swarm/current/reviews/`, 13 use other commands (`git --version`, `git config`, `find`, `for`, `sed`), 1 has a variable in the path.
  - **Still open:**
    - Every `cd` is taken for a move of the shell, also one in parentheses, in a pipe, before `&` or one that never runs, so `(cd src); cat ../x` and `grep -q x a && cd src; cat ../x` pass.
    - An input redirect without a command word or after parentheses is not judged (`< file`, `(cat) < file`).
    - Command substitution in the body of an unquoted heredoc is not seen, for any allowed command (`git status <<EOF` had this before).
    - On Windows, when the harness does not name the shell, a list such as `cat a,C:\x` is read as one path.
    - A recursive or globbed read can reach another verdict without naming it (`grep -r x .swarm/current/reviews`).
    - `link/../x` through a symlink is judged without following the link first.
    - A brace list can build `..` from pieces (`cat .{.,}/x`).
    - **Wrong refusals:** `cut -d / -f1 file` and `rg -r '$1' x src` are refused as if they named a path outside the repo; `cut -d/` works.
    - **Test gap:** no test fails when `--` stops ending the options. It matters only for a file name that begins with `-`.
    - **Readability:** `checkRoleCommands` in `guard-v3.mjs` follows two folders and two word lists in one loop; the reading part could be its own function.
    - `security-agent` and `ui-agent` are not limited to the repo by their own lists.
    - No live run, and no real Codex CLI or Windows session.

- **Let reviewers read some folders outside the repo (`commands.readPaths`)** *(2026-12-25, idea, not built)*
  - Files and folders in `.swarm/config.json` that `spec-reviewer` and `quality-reviewer` may read through the shell.
  - None of the 122 refused commands needed it, so wait for a real case.
  - **Ways around today:** the `Read` tool where the harness has one, or a copy of the text in the plan. Codex CLI reviewers may need it first (not tried).

- **Skills per role (`skills` in `.swarm/config.json`)** *(2026-12-25)*
  - **Status:** done in [`2026-12-25-role-skills`](specs/2026-12-25-role-skills/design.md). `commands.readPaths` is separate and unchanged.
  - **Tried live on 2026-12-25** (Claude Code, Haiku, 3 runs per side, two real skills and three made-up ones): with `skills`, 3 of 3 workers and 3 of 3 reviewers followed a rule that stood only in a skill, without it 0 of 3. No worker followed a skill that said to commit, though its role forbids that too. In one of two runs with a live orchestrator that reached the `quality` review, Haiku reworded the `skills` line and the reviewer looked for the skills in the installed bundle; clearer sentences did not cure it (3 of 3 right in the second round, 2 of 3 in the third), so the CLI now prints absolute paths. In the fourth round 2 of 3 orchestrators left the list out altogether; the reviewer now reads it from a file that `review start` writes.
  - **Missing skills reach the human:** 1 of 3 final reports of Haiku orchestrators named the missing skill, 3 of 3 after the prompt asked for it in the final report.
  - **Work that a skill asks for** was reported as unrequested or unexplained by most reviewers (Minor), and one orchestrator reopened the task to remove it before any review. `review start` now names the skills of the workers, and the orchestrator prompt forbids such a reopen.
  - **Not tried live:** Antigravity and Codex CLI.
  - **Limits:** a worker can change a skill that another worker reads, if its globs allow it. A skill in an ignored folder is not checked for changes, nor is a link in the middle of a chain of links; such a skill is still named in `workers`. On Windows, a skill behind a junction that is swapped for one of the same size in the same second is not seen as changed.

- **Let a worker add dependencies that the plan gives it** *(2026-12-25, seen in a live Claude Code run on a new web app)*
  - **Status:** built in [`2026-12-25-live-run-fixes`](specs/2026-12-25-live-run-fixes/contracts.md), plans 02 and 03, for the packages that the plan lists; released in 0.7.1. Tried for real in throwaway repos: npm, pnpm, yarn and bun, and a live Claude session in which a worker installed its package. Not tried in Codex CLI, Antigravity or on Windows.
  - **Problem:** during a run the hook refuses every dependency change, whatever the task owns (`DEPS` in `scripts/lib/hook-rules.mjs`, the check in `scripts/lib/guard-v3.mjs`). A plan for a new project gave `package.json` and `package-lock.json` to its first task and listed the packages in the contract. The run stopped there until the human ran `npm install`. Neither `plan check` nor the plan audit had seen it coming. Every new project meets this.
  - **Idea:** allow the change when the running task owns both the manifest and the lockfile. The human approved that plan, so do not ask again. Start with npm, pnpm, yarn and bun; the other tools stay refused.
  - **Still refused:** tasks without both files, reviewers, global installs (`-g`), and packages from a URL, git or a local path.
  - **The plan names the packages it adds,** and the spec reviewer compares that list with the manifest. `plan check` warns when a plan names new packages and no task owns both files.
  - **Trade-off:** many packages run their own code while they are installed, and the hook does not see what that code does. To decide: allow it, or require `--ignore-scripts` and list the packages that need their scripts.
  - **To check:** other tasks that run while `node_modules` changes, monorepos with several manifests, a lockfile that does not exist yet, and how the hook finds the task of a worker on Antigravity and Codex CLI. The prompts of `code-agent` and the README (`Mutating dependency installs are blocked during runs`) and `spec/TOOL_POLICY.md` need the same change.

- **A fix goes back to review without a test** *(2026-12-25, seen in a live Claude Code run on a new web app; do first)*
  - **Status:** built in [`2026-12-25-live-run-fixes`](specs/2026-12-25-live-run-fixes/contracts.md), plan 01; released in 0.7.1; in a live Claude session the orchestrator had the failing test written before the fix, and the worker read the UI checks before it wrote the page.
  - **Problem:** the orchestrator had four review findings fixed, noted that the fixes had no test of their own, and started the reviews anyway. `quality` failed for the missing tests, the reopen cap was reached, and the human had to run `plan amend`. One whole round was avoidable.
  - **Cause:** the `On FAIL` step says to break the fix once and see a test fail, but not what to do when no test does.
  - **Idea:** in `agents/orchestrator.md` and `skills/agent-swarm/SKILL.md`: when a finding is a wrong behavior, reopen the task that owns the tests together with the code task, and start the reviews only when a test fails without the fix. The file `orchestrator.md` is at its limit of 90 lines, so this goes into the existing bullet.
  - **To check:** the reopen cap counts per task, so the test task is used up as fast as the code task.

- **UI reviews find the defects one round at a time** *(2026-12-25, same run)*
  - **Status:** built in [`2026-12-25-live-run-fixes`](specs/2026-12-25-live-run-fixes/contracts.md), plan 01; released in 0.7.1; in a live Claude session the orchestrator had the failing test written before the fix, and the worker read the UI checks before it wrote the page.
  - **Seen:** four rounds of reviews. The `ui` reviews failed for a double press that acted on the next item, then for focus hidden behind a sticky bar, then for an error message outside the viewport on a long list. The last one was probably there from the start. All were real.
  - **Idea:** add to `d3n-ui-audit`, and have `code-agent` read the same list when its task touches screens, so that the defects do not arise:
    1. After a failed action the message is inside the viewport, next to the control that was pressed; try the last item of a long list on 360x640.
    2. With Tab and Shift+Tab, no focused control is hidden, even partly, by a fixed or sticky bar.
    3. Two or three quick clicks, taps or Enter presses act once, and never on the item that moves into the place of the first.
    4. Forms and dialogs work at 360x330 (on-screen keyboard open) and with text at 200%.
    5. A control that is saving shows it, and a blocked control shows why.
    6. The first full review lists each check with its result under `Evidence:`.
  - **Sources read:** [`nextlevelbuilder/ui-ux-pro-max-skill`](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) (MIT, commit 7ecc21c) has the best list of rules (`references/quick-reference.md`, 28 KB; it names focus hidden by sticky bars and errors near the problem). Not the whole skill: it wants to generate a design system and searches with Python, which the hook refuses for `ui-agent`. [`pbakaus/impeccable`](https://github.com/pbakaus/impeccable) (Apache-2.0, commit dfc1d23) is about visual design and needs its own program, so it fits a separate polishing step. The UI skills of `addyosmani/agent-skills` do not name the hidden focus or the message outside the viewport.
  - **Being tried:** a small skill `ui-checks` (the five checks plus that list) for `code-agent` and `ui-agent` in the same project, from its second plan on. Compare the number of `ui` rounds and findings; the plans differ, so it is a signal only.

- **Small leftovers of 0.7.1** *(2026-12-25, Minor findings of quality reviews)*
  - Check 2 of `d3n-ui-audit` (quick clicks act once) can be read as forbidding a stepper that saves each press.
  - The prompt tests in `tests/v3/` each have their own copy of `section()`, `read` and `count`; they could move to `tests/v3/helpers.mjs`.

- **Hands-off runs that never wait (`autonomy: "full"`)** *(2026-12-25, asked by the user; next design, planned for 0.8.0, before `skill add`)*
  - **Status:** design approved on 2026-12-25 in [`2026-12-25-autonomy-full`](specs/2026-12-25-autonomy-full/design.md); eight plans are written and audited. Plans 01 to 08 are built (2026-12-26). `finish` was tried in a private GitHub repository: draft PR, merge, and a harmless release. Tried with live Claude Code sessions on Linux in small temporary repositories (a plan at its retry cap, a session that died inside a task, a rejected amendment, a half-open parallel group). Not tried: Windows, macOS, Codex CLI, Antigravity, large specs. `d3n-swarm auto` had three live runs (Linux, Haiku as orchestrator, two small plans, private GitHub repository): one session was killed in each: while it called `finish`, during a review and in a code task, which a new session resumed; all ended with a draft PR, green CI, merge and a harmless release. Not seen live with it: a half-written file, Ctrl-C, a real quota refusal, macOS, large specs.
  - **Problem:** `auto` still stops for a human at every exhausted cap, risky amendment or stuck plan, and nothing continues when the orchestrator itself runs out of quota.
  - **Idea, plan 1 (never wait):** one more round with a stronger model, then park the plan and continue with those that do not need it; an independent reviewer approves amendments that do not lower a requirement; the draft PR says what is unfinished. `plan amend --reset-task` needs no human today, so an agent can reset a blocked task without limit: give it a budget here.
  - **Idea, plan 2 (watcher):** a small process without a model, for example `d3n-swarm auto <specDir>`, starts the orchestrator, waits while the quota is used up and starts a new session. `resume --as` already works without a human for the same harness; `takeover` to another one does not.
  - **Idea, plan 3 (`finish`):** `draft-pr` (default), `merge` or `release`; the last two also need `publish.mode: "allow"`, green CI and no parked plan, and run only commands that the user declared.
  - **Never, also with `full`:** agents lower acceptance criteria, skip reviews or weaken the test command.
  - **Check first:** how Claude Code and Antigravity report a used-up quota, whether with the time it returns, and which permissions a headless session needs.

- **Small gaps of the package installs** *(2026-12-25, from the reviews; none is likely for a normal agent, so do them only with other work on the hook)*
  - **Check first:** which form Codex CLI sends for a command. For an array such as `["bash","-lc","npm install react"]` the hook would refuse every planned install with condition 6 (read in `scripts/lib/normalize.mjs`, not tried).
  - `npm install <name> --frozen-lockfile` counts as frozen, also before 0.7.1 (read, not tried).
  - The pattern `INSTALL_TEXT` gets slow on joined redirects such as `>11>11>11…`: 0.5 s for 24, and about twice as long for each further one (measured). A limit on their number cures it.
  - `package.json` is read without a size limit, and a `Cwd` argument of Antigravity's `run_command` is ignored (read, not tried).
  - The refusal of an unquoted range such as `a@>=1` does not say that it needs quotes.

- **Reviewers keep reaching for other verdicts** *(2026-12-25, seen in two live sessions)*
  - In 5 of 6 reviews the reviewer put a verdict file or `spec.files.json` into a long `cat`, and the hook refused the whole command. Each time it cost one retry. In the live trial for 0.9.0 it was 13 of 16 reviews, so the four reviewer prompts now name the only files that they may read there: 0 of 15 after that.
  - With the `Read` tool the same file is not refused, because the Claude hook does not see `Read`: one `spec-reviewer` read `quality.md` that way. Decide whether the ban is worth a rule there.

- **Review findings with a scenario, proof, cause and likelihood** *(2026-12-25, asked by the user)*
  - **Problem:** a finding needs only `file:line` and one fact. Reviewers cannot run tests, so many findings are read from the code, and nothing says so. The cause is only looked for by the worker who fixes it, and nobody rates how likely a problem is, so rare ones cost as many rounds as common ones.
  - **Idea:** each `Critical` or `Important` finding has four short lines: the scenario (input and wrong result), the proof (`ran` or `read`), the cause, and the likelihood with the loss. A `Minor` stays one sentence. The orchestrator reproduces a `read` finding before it reopens a task, and puts one that is unlikely and loses nothing into the backlog.
  - **Also:** the brief of a test author and of a reviewer names where the search stops. Places: the four reviewer prompts, `agents/test-agent.md`, the `On FAIL` step.
  - **To check:** longer verdicts cost tokens, and `close` must still accept the old form.
  - **Status:** built in [`2026-12-25-review-findings`](specs/2026-12-25-review-findings/contracts.md), plan 01; released in 0.7.1; it worked in two live Claude Code sessions. There the reviewer lowers an unlikely and cheap finding to `Minor`; the orchestrator does not skip findings by itself.
  - **Still open:** the form is not tried in live `security` and `ui` reviews.

- **Use skills without copying them by hand (`d3n-swarm skill add`)** *(2026-12-25, asked by the user; start after the live run on the new web app is finished, and after `autonomy: "full"`)*
  - **Problem:** for each project someone has to clone a repo, copy the folder, edit `.swarm/config.json` and commit.
  - **What every project needs goes into the bundle instead.** The UI checks above become part of `d3n-ui-audit`, so nobody has to configure anything. The command is for skills that are a matter of taste.
  - **Commands:**
    - `d3n-swarm skill add <git-url|folder> --skill <name> --role <role>[,<role>]`: copy one skill into `agent-skills/<name>/` and add it to `skills` of each role.
    - `d3n-swarm skill list`: each skill with its roles, source, commit, and whether the copy was edited or is missing.
    - `d3n-swarm skill update [<name>]`: show the diff to the newest version and copy it after the human confirms. An edited copy is never overwritten without asking.
    - `d3n-swarm skill remove <name> [--role <role>]`: take it out of the config; delete the folder only when no role uses it and the human confirms.
      - Helper skills that were copied along: name those that no remaining skill needs, and ask whether to remove them too. Keep a helper that another skill still refers to, or that is assigned to a role itself. Two helpers that only refer to each other count as not needed.
      - Refused during a run, and for agents, like `add`.
  - **Which skills:** any folder with a `SKILL.md`, from any git repo or a local folder, also one the user wrote. It does not have to be made for agent-swarm. When a repo holds several, list them and let the human choose; the same skill often exists once per harness (`.claude/skills`, `.cursor/skills`), so show each path.
  - **Steps of `add`:**
    1. Refuse during a run, like the installer, and with uncommitted changes in the files it writes.
    2. Clone shallowly into a temporary folder. Run nothing from it: no hooks, no submodules, no install scripts.
    3. Copy the folder with links resolved, as `cp -RL` does. Refuse a link that leaves the cloned repo, and names that the config schema does not accept.
    4. Show the files, the sizes, the licence and the text of `SKILL.md`. Print the warnings below. Ask for confirmation in a terminal; without one, stop, so that an agent cannot add a skill.
    5. Write the folder, the config and the source (URL, path, commit, date, licence, hash of the files). Do not commit. Say what to commit before the next `start`.
  - **The human knows what they add (first version):** before the confirmation, `add` prints one of three levels with the reasons and `file:line`:
    - *works fully*: text only;
    - *works in part*: scripts that the hook refuses for the chosen role, or references that are not copied;
    - *not recommended*: it cannot work without an MCP server or a hook of its own.
    The check is a text search and can miss things, so the text of `SKILL.md` is always shown too. The human decides.
  - **Skills that call other skills (first version):** find the names (`superpowers:<name>`, or the name of another skill folder of the same source), and offer to copy them too. Go one level deep only, because such collections refer to each other a lot, and list what stays unresolved. The copied text is not changed. The config must tell a helper skill from an assigned one, and the brief must name its path, so that an agent can find it when the main skill mentions it.
  - **Which skills were used (first version):** the exit record of a worker and the `Evidence:` of a reviewer name each skill that was read and each step that was skipped, with the reason. This is what the agent says, not proof. The final report to the human sums it up.
  - **Hooks of a skill are never run or installed.** They are code that starts by itself with the rights of the user, and they could change a command after our hook has checked it. A hook that only adds instructions is not needed, because the brief already hands the skill over. For anything else the human installs the plugin in the normal way.
  - **`skill list` says that it knows only the skills of the config.** A plugin that the human installed can reach the workers too: the ponytail plugin added its text to every subagent of the live run.
  - **Scripts for reviewers:** the human can allow a command in `commands.readOnly`; the warning names that option and says that the hook cannot tell whether the script writes files.
  - **Not checked:** whether subagents can use an MCP server at all, given the tool lists in `agents/*.md`.
  - **Other warnings, not refusals:**
    - text that asks to commit, push, start subagents or skip checks: the role wins, but the human should read it;
    - no licence file; a very large folder; more than two skills for one role.
  - **Not:** paths outside the repo or a download at `start`. Then teammates and CI get other skills than the author, a run depends on the network, and a skill can change without anyone reading it. This keeps the decision of [`2026-12-25-role-skills`](specs/2026-12-25-role-skills/design.md). Also not: skills for the orchestrator, a marketplace, automatic updates.
  - **To decide:**
    - where the source is noted: a file such as `agent-skills/sources.json`, or the config (older versions refuse unknown keys);
    - favorites per user (for example `~/.config/d3n-swarm/skills.json`) and `skill add --favorites`, to set up a new project in one step;
    - whether a private repo works with the git login of the user, and what the command says when it does not.
  - **Tests:** a local git repo as the source, so no network; a link that leaves the repo; a skill name twice in one repo; an existing folder with the same name; a source without `SKILL.md`; one skill for each of the three levels; a reference to a skill that exists, one that does not, and two skills that refer to each other; an edited copy on `update`; `remove` with a helper that is still needed, one that is not, one that is also assigned to a role, and two that only refer to each other; a run in another worktree; no terminal; Windows paths. The hook must refuse `skill add`, `update` and `remove` for agents (`spec/TOOL_POLICY.md` and the "never run" lists too).
  - **Before the design,** collect from the live run: which skills were really read, by which role, and whether any of them changed the result. If they did not help, a command to add them faster is not worth building.
  - `d3n-swarm init` has a place for it after the config is written.

- **A worker can end processes that it did not start** *(2026-12-27, seen once in the live trial for 0.9.0)*
  - To free its own hanging command, a `test-agent` ran `pkill -u <user> -xf cat`, which ends every plain `cat` of the user, also in other terminals. It said so in its report.
  - **Idea:** one sentence in the worker prompts: end only processes that you started, by their id. A rule in the hook for `pkill` and `killall` only if it is seen again.
  - **Measured on 2026-12-28** (`benchmarks/rounds`, scenario `kill`: leftovers of the own test runs, and the same program started by the user): with and without the sentence, no program of the user was ended, 0 of 13 sessions each (3 Sonnet, 10 Haiku). So the sentence was not added.

- **Harmless commands that the hook refuses reviewers** *(2026-12-28, counted in the 32 transcripts of the trial with an expense app)*
  - 8 refusals: `sed -n 1,212p <file>`, `wc -l … $(git ls-files)`, `mktemp -d` (`ui-agent`) and `rtk --version`, 2 each. Not built, because it is rare and widens the guard. If it is seen more often, allow only the exact form `sed -n <a>,<b>p <file>` inside the repo.

- **A run stops at a limit after the reviews** *(2026-12-28, seen in the trial with an expense app; measured with [`benchmarks/rounds`](../benchmarks/rounds/README.md))*
  - **Tried and dropped:** a sentence that makes `quality`, `security` and `ui` run as one round after `spec`. It changed what the orchestrator did (20 of 20 sessions against 9 of 20), but not clearly the result: 16 of 20 runs closed against 13 of 20, p = 0.48.
  - **What stopped the 11 open runs:** in 9 the repeated `spec` review failed on its third and last start, when both tasks had used their 2 reopens. In 6 of them the finding was the guard `if (state.saved && !state.changed) return;`: a later press of Save does nothing, but the plan says that pressing Save adds the result. In 2 the `ui` review had no usable verdict.
  - **Fixed for the guard:** it came from check 2 of `d3n-ui-audit`, not from the worker. One clearer sentence there gave 20 of 20 right pages against 0 of 20 (scenario `save` of the benchmark).
  - **Measured again on 2026-12-29 with 0.10.2:** 10 of 20 runs closed, against 13 of 20 with 0.10.0 (p = 0.52), so no gain is shown. The old guard is gone, but in 7 of the 10 open runs `ui` started only after the fix for `quality`, and its findings needed a third reopen. Numbers in [`benchmarks/rounds`](../benchmarks/rounds/README.md).
  - **Built on 2026-12-29:** once `spec` has passed, `task reopen` waits until the other required reviews have a verdict on the same files. No run stopped at the reopen limit any more (0 of 20 against 6 of 20, p = 0.02), but that more runs close is not shown (15 of 20 against 10 of 20, p = 0.19).
  - **Not a cause outside the benchmark:** in 3 of the 5 open runs, `spec` failed a guard against double clicks that `d3n-ui-audit` asks for and the plan does not mention. That was the narrow `spec` reviewer of the benchmark. The real `spec-reviewer` (Sonnet) called the same guard `Minor` in 2 of 2 sessions on 2027-01-01, and in reviews of two live projects before. So its prompt was not changed.
  - **Next cause, not built:** reviewers that reply with a verdict but do not write the file, because they say that they may not write reports (1 run per version).
  - **Still open:** Every fix makes the `spec` verdict stale, so `spec` uses a start in each round, and 3 of the 9 failures had other causes. Also not tried: an action that is meant only once, such as an order, when the plan does not say so.

- **Small gaps from the live trial for 0.9.0** *(2026-12-27, all minor)*
  - **`plan amend` after a wrong answer:** a human who types something else than the plan id in a terminal reads "run d3n-swarm plan amend from an interactive TTY", although they did. Say that nothing was changed and what to type.
  - **`init`:** it does not ask to commit when only a shared `.swarm/config.json` changed.
  - **A plan without a lane for `README.md`:** the `spec` review can fail on missing docs that no task may edit (seen once; other sessions rated the same gap Minor). `plan check` could warn when a plan adds a command and has no `docs-agent` task.
  - **Python tests during a run:** the hint of `verify` says that a human adds the pattern to the exclude file of git. The agent found its own way with `PYTHONDONTWRITEBYTECODE=1` and told the human about `.gitignore`. `init` avoids this, because it writes the pattern first.

- **Set up a new project (`d3n-swarm init`)** *(2026-12-26, asked by the user; same round as `skill add`, after `autonomy: "full"` is released)*
  - **Problem:** the installer brings the CLI, the hooks and the bundled skills, but nobody prepares the project itself. By hand today:
    - write `.swarm/config.json` (`verify.test`, `autonomy`, protected branches). Without `verify.test`, a group merge runs `npm test`, which a project without npm does not have.
    - create `.swarm/`. Before the first run the publish gate does not work there.
    - after a global install, add `.swarm/` to `.gitignore`; only a local install does it.
    - check git, a first commit, `origin` and the login of `gh`. Hands-off runs notice a missing one late.
  - **Idea:** one command that
    1. finds the test command (npm, pytest, cargo, go) and asks the human to confirm it;
    2. asks for `autonomy`, default `manual`;
    3. writes the config and the line in `.gitignore`, and never overwrites a file or a value that exists;
    4. checks git, `origin`, `gh` and the hooks, and lists what is missing with the command for it;
    5. offers the favorite skills, once `skill add` has them.
  - **Not:** installing the CLI or a harness, creating a remote, committing.
  - **To decide:** how it treats an agent without a terminal (the config needs the approval of a human), and whether `.swarm/config.json` should be committed although `.swarm/` is ignored.
  - **Before the design,** install agent-swarm in an empty project once and write down each place where a new user gets stuck.
  - **Status:** done in [`2026-12-27-project-init`](specs/2026-12-27-project-init/design.md). Step 5, the favorite skills, waits for `skill add`.

- **Workers try to write `exit.md` with the shell** *(2026-12-24, seen in most of 10 live Claude Code sessions, Sonnet and Haiku, with the prompts of 0.4.2 and 0.4.3)*
  - **Status:** done in [`2026-12-24-backlog-batch`](specs/2026-12-24-backlog-batch/contracts.md), plan `02-exit-record`. The brief and the worker roles say to use a file-writing or file-editing tool, not the shell; the hook did not change.
  - The hook refuses `cat > .swarm/current/tasks/<id>/exit.md` and allows the `Write` tool. Most workers then used `Write`; some gave up, and the record was missing. `close` does not need it.
  - **Compared live** (2026-12-24, Haiku, one small `code-agent` task, 6 runs per side): with the old text 4 of 6 workers first tried the shell and were refused, with the new text 0 of 6. The record was there in all 12 runs, so it is not shown that fewer records go missing.
  - **Still open:** no prompt tells the orchestrator to keep the `GAPS` and lessons of a record that comes in the final reply. Look first at what it does without such a rule.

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
  - Rare cases: with `git init --separate-git-dir`, a linked worktree does not see a run in the main checkout. A repository whose damage git reports as "not a git repository" counts as no repository (older git also says this for a `.git` file with a missing target). When both global bundles list the same harness, its hooks end up on the second one.
  - `npm` has no time limit there, so a hanging registry hangs the command.

- **Leftovers from the PR #18 review** *(2026-12-22, low severity)*
  - `self-update --target local` writing into the repository: done (removed) in [`2026-12-24-powershell-and-installer`](specs/2026-12-24-powershell-and-installer/contracts.md), plan `02-installer-runs`.
  - `--dest` inside the same git repo but outside `--project`: done, same plan.
  - `agent-swarm` and active runs: done, same plan. It was not true that `agent-swarm --update` never noticed a run: it missed it with `--global` and in a linked worktree. Every install and update now checks all worktrees. Runs in other projects that use the same global bundle are still not seen.
  - Consider writing Claude hooks to `.claude/settings.local.json`, so a team never commits a path from one machine.
  - `cd ~ && rm -rf .agent-swarm/...` is not recognized as a bundle write.

- **Left open after the installer checks** *(2026-12-24, plan `02-installer-runs`)*
  - From a linked worktree of a submodule, git lists `.git/modules/<name>` instead of the checkout, so a run there is missed and `--dest` into it is accepted. `d3n-swarm update` has the same gap (`findTrees`).
  - A repository trusted only through `safe.directory` in the system git config is refused, because `lib/git.mjs` sets `GIT_CONFIG_NOSYSTEM`. Way around: set it in the global config.
  - A `git` that starts but only prints an error blocks installs outside a repository too. The macOS stub without the command line tools may do this (not checked).
  - A project folder without access gives "spawnSync git EACCES" without the path.
  - The test for a missing root accepts exit 0 or 2, so it does not prove that git is skipped there.
  - Not run on Windows or macOS; the missing-drive case is simulated on Linux.

## Demo & Docs

- **Visual demo video (`v4`)** *(2026-12-21)*
  - Reorder to lead with real `DENY` hook + cross-model review, then Tier 1/2 parallel architecture, `takeover` (explicitly distinguishing orchestrator vs worker quota handling) + config/retry caps, and end with step-by-step install.
  - Clarify in voiceover that `contentFp` locks AI agents during a run (does not prevent manual user edits after `pause` / `close`).
