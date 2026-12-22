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

- **Per-repo model lists in `.swarm/config.json`** *(2026-12-22, proposed for `0.2.0`; separate PR after #18, not yet approved)*
  - **Problem:** model lists are fixed in the bundle's `models.json`, and edits there are lost on upgrade. The only override is `models` in each `plan.json`. Seen live: an `agy` account with only Gemini Hydrogen and Helium gets stuck at `review start`, because the only `agy` reviewer allowed is Carbon and Helium is not listed at all.
  - **Step 1:** add optional `models` (`light`, `normal`, `heavy`, `reviewer`) to `config.schema.json`. Precedence: `plan.json`, then `.swarm/config.json`, then the bundle's `models.json`. Only `task start` (`scripts/lib/cmd/task.mjs`) and `review start` (`scripts/lib/cmd/review.mjs`) read the lists.
  - **Step 2, later:** the installer detects available models (for example with `agy models`) and suggests a config for the human to approve. Not checked: whether Claude Code and Codex can list models.
  - **Keep:** agents choose only from the allowed list and cannot edit `.swarm/config.json`, so an agent cannot pick a weak model to review its own code.

## Autonomy

- **One `autonomy` switch for hands-off runs** *(2026-12-22, direction agreed; separate spec after `2026-12-22-review-quality`)*
  - **Config:** `.swarm/config.json` `autonomy: "manual" | "auto"`, default `"manual"`. Only the human can set it, because agents cannot write that file.
  - **`auto`:** after `close`, the agent commits, merges plans into the feature branch, runs integration tests, pushes the branch and opens a PR. It stops there.
  - **Kept separate:** `publish.mode` alone controls protected-branch pushes, PR merges, publishing and deploys. `autonomy: "auto"` never changes it.
  - **Precedence:** an explicit `groups.<name>.merge` in the committed `spec.json` wins; otherwise `autonomy` sets the default.
  - **Still stops for the human:** exhausted retry caps, risky plan amendments and merge conflicts. Every review, verify and scope gate still applies.

## Design Quality

- **Challenge the design before approval** *(2026-12-22, idea from [`NamIvsb02/project-template`](https://github.com/NamIvsb02/project-template) `/challenge`; after `2026-12-22-review-quality`)*
  - **Context:** `d3n-brainstorm` writes `design.md` and asks for approval without trying to disprove it. Reviewers compare code with the plan, so a wrong design can still pass.
  - **Idea:** Before approval, re-read the design as an outsider and report only problems, each with a location and a level (blocking / should fix / suggestion). Ask concrete scenarios: repeated calls, failure midway, a job running twice, a slow external service, 100x data.
  - **Traceability:** In `[plan-audit]`, list only broken Goal → AC links: goals without an AC, and ACs that serve no goal. Plan `01-ac-coverage` covers AC → test.
  - **Unbiased reviewer** (addyosmani `doubt-driven-development`): give the challenger only the design and its constraints, not the author's conclusions or reasoning. Keep evidence that contradicts the design. Stop after 3 rounds and ask the human.
  - **Trade-off to check:** Prompt-only and unproven. Try it on 1–2 real designs before keeping it.

- **Ideas to distill from other skill repos** *(2026-12-22; after `2026-12-22-review-quality` and its evaluation)*
  - **Rules:** Restate in our own words and credit the source; `trailofbits/skills` is CC BY-SA 4.0, the others are MIT. Extend existing skills and roles instead of adding new ones. Add one idea at a time and keep it only if it finds more seeded defects without more false alarms.
  - **System scale → `d3n-nfr-audit`** (addyosmani `performance-checklist`) — *do first*: only for projects with a server, queue or cache. Instances × pool max stays under the database's `max_connections`; pool exhaustion fails fast; hot cache keys have stampede protection; cache keys include tenant and viewer; origin errors are never cached. Queue backlog and retry storms still need a source.
  - **Lessons become checks → `docs/LESSONS.md` process** (mattpocock `retro`) — *do first*: when a lesson describes a mechanical mistake, add a test, lint rule or CLI check. Keep prose for judgement calls.
  - **Reproduce before guessing → `code-agent` rule 5** (mattpocock `diagnosing-bugs`): have one command that fails on the exact symptom before forming a hypothesis. For races, raise the reproduction rate first: loop, run in parallel, inject sleeps.
  - **Prove the finding → `quality-reviewer`, `security-agent`** (trailofbits `fp-check`): before reporting a race, show that both paths can run at the same time; before reporting missing validation, trace the checks that run earlier.
  - **Compare task pairs → `[plan-audit]`** (superpowers `preflight`): for each pair of tasks sharing a file or interface, compare what one produces with what the other consumes.
  - **Observability → `d3n-brainstorm`** (spec-kit `clarify`): ask which logs, metrics or traces will show that the feature is failing. The 6 dimensions do not cover this.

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

## Reviewer & Worker Commands

- **Harmless commands denied in live runs** *(2026-12-22, seen in a smoke run)*
  - Reviewers: fixed in PR #18 (`cd`, `git -C`, `git ls-files`, and commands that the `rtk` plugin rewrites to `rtk git ...`). The hook skips only the `rtk` prefix; generalize if another tool also adds one.
  - Workers, still open: `mkdir -p .swarm/current/tasks/<id>` is denied with `E_STATE_WRITE`, while the Write tool may create files there.

- **Let users declare new command-line tools in `.swarm/config.json`** *(2026-12-22, proposed; fits the same PR as per-repo model lists)*
  - **Problem:** the hook knows a fixed list of wrappers (`LAUNCHERS` in `scripts/lib/hook-rules.mjs`, and `rtk` in `guard-v3.mjs` and `readonly-rules.mjs`). With an unknown wrapper `abc`, reviewers are denied `abc git diff`, while `abc git push` and `abc rm -rf .swarm/current` are not recognized for any role. Users can only edit role files in the bundle, and an update overwrites them.
  - **Idea:** two optional lists. One names wrappers to skip before the real command is checked. The other adds read-only commands per restricted role.
  - **Keep:** unknown commands stay denied for read-only roles, because the hook cannot tell whether they write. The human decides what is added (see the next item). The option checks in `readonly-rules.mjs` still apply to added commands.
  - **To check:** wrappers that also rename the command, as `rtk` does with `cat` → `rtk read`; and whether a wrapper has its own options before the command.

- **Let an agent edit `.swarm/config.json` when the human approves** *(2026-12-22, proposed; needed for the item above and for per-repo model lists)*
  - **Problem:** the hook denies every agent write to this file, even when the user asked for the change, so the user must edit JSON by hand.
  - **Idea:** same pattern as the publish gate. With no run, the hook answers `ask`, so the user sees the change and approves it. During a run it stays denied, so an agent cannot loosen its own limits midway. Subagents stay denied.
  - **Codex and headless sessions cannot ask:** keep denying, and have the agent print the change for the user to apply.
  - **To check:** whether `ask` still shows a prompt when the user runs the harness with automatic approval. If not, a change to `publish` or the allowed lists could pass unseen. Validate the file against `config.schema.json` after the edit.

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
