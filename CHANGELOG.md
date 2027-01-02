# Changelog

All notable changes to `agent-swarm` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- The skill `d3n-light`, a light mode for a clear request: the session builds with tests, one fresh subagent reviews and fixes, and the session proves the result. No plan and no run. In the [tasks benchmark](benchmarks/tasks/README.md), one run per task, it passed all hidden tests of a medium and a large task for $1.45 and $6.28; the full swarm passed 54 of 54 and 169 of 170 for $5.05 and $25.73.
- `d3n-swarm try -- <program> [args]` runs one command in a throwaway copy of the repo. `spec-reviewer`, `quality-reviewer` and `security-agent` can use it during a run and try the likely cases before a `PASS`. Before, they could only read, and did not run the program once in the two logs of the benchmark.

### Changed
- Plans keep the request word for word and mark rules that nobody asked for with `(added by the plan)`. `spec-reviewer` reads the request before the plan.
- A finding that is unlikely and loses nothing is `Minor` also when a skill rates it `MAJOR`, so it starts no new round. Plans ask for no `ui` review of a placeholder page.
- `d3n-plan-intake` and `agent-swarm` offer `d3n-light` first when the request fits one session or nothing in the plan can run at the same time.
- `d3n-ui-audit`: the guard against double clicks leaves out controls that people press quickly on purpose, such as `Undo`.

## [0.10.3] - 2027-01-01

### Changed
- Once `spec` has passed, `task reopen` waits until the other required reviews have a verdict on the same files, so that one reopen per task covers the findings of all reviews.

## [0.10.2] - 2026-12-28

### Fixed
- `d3n-ui-audit` says that a guard against double clicks blocks only the quick repeat, and that a later, deliberate press is a new action unless the plan says otherwise. Before, `code-agent` often blocked every later press of Save too, and the `spec` review then failed. In a benchmark with one page, 20 of 20 sessions got it right, against 0 of 20 with 0.10.1.

## [0.10.1] - 2026-12-28

### Added
- `init` notes when the project has UI files (such as `.css`, `.tsx` or `.vue`) but the config has no `uiGlobs`, and shows the globs to add.

### Changed
- `verify` exits with `1` when the run does not pass, so `verify && review start` stops. The JSON is the same: `ok: true` with `pass: false`.
- `plan amend` without `--token` keeps the reviews when the plan did not change, and only resets the counts. The next review can then cover only what changed, if the last one ended with a verdict and evidence.

### Fixed
- `init` no longer lists the same commit command twice in a project without a commit.

### Upgrade note
- A script that runs `d3n-swarm verify` and stops on a non-zero exit code now stops on failing tests.
- Update every install on the machine together. After such a `plan amend`, version 0.10.0 cannot read `run.json` until the next `review start`.

## [0.10.0] - 2026-12-28

### Added
- `d3n-swarm init` lists the skills of each role: the built-in ones and those of `skills` in the config. With `--json` they are in `skills`.
- `init` and `start` name a folder in `agent-skills/` that holds a `SKILL.md` but that no role lists (`skill-unlisted`). The run goes on.
- The skill `d3n-ui-design`: what a screen is for, what comes first and where the rest goes. `code-agent` reads it when a task changes what the user sees; no copy and no config is needed. Its ideas come from `impeccable` and `ui-ux-pro-max`, in our own words. In one trial with an expense app, three independent judges who did not know which version had used it all preferred that version; one trial is a signal, not proof.
- For a new or changed screen, `d3n-brainstorm` puts a screen map and a simple mockup into the design, and you approve them with it. `d3n-plan-intake` copies the map into the contracts, and `ui-agent` reports a deviation from it as `Important`.

### Changed
- Plans are checked for normal use: `d3n-brainstorm`, `d3n-plan-intake` and the plan audit play one week of it on paper and look for a wrong value, a wrong item or lost data.
- `spec-reviewer` and `quality-reviewer` report such a defect as at least `Important`, also when the plan asks for it. They name the line of the plan. The orchestrator then asks you whether to change the plan or to keep the behavior, and with `"full"` it adds a criterion or parks the plan. Expect a `FAIL` where a review used to pass.
- When an agent asks you to approve a plan, it gives the result of the plan audit, or says that the audit did not run.
- `d3n-plan-intake` gives docs tasks the weight `normal` instead of `light`; `light` stays for docs edits of a few lines. On one large docs task, Gemini passed 10 to 14 of 50 checks at effort `low` and 41 to 48 with the models of `normal`. Docs tasks take longer and use more quota.

### Upgrade note
- Reviews can now return `FAIL` where they used to pass, because plans and code are checked for normal use.
- Docs tasks in new plans take longer and use more quota, because their default weight is `normal`.

## [0.9.0] - 2026-12-27

### Added
- `d3n-swarm init [--json]`: sets up a project for its first run. In a terminal it asks for the test command, `autonomy` and whether to share the config, then writes `.gitignore`, `.swarm/config.example.jsonc` and `.swarm/config.json` after you confirm. Existing values stay, and it never runs the test command. It lists what is still missing, with the command for each. Without a terminal, or with `--json`, it only shows the proposal (`E_HUMAN_REQUIRED`, exit 2).
- `spec/config.example.jsonc` explains every key of `.swarm/config.json`.
- After a first install, the installer prints a `Next:` line that names `init`, and with `--local` notes a folder that is not a git repository yet. The refusal of `start` without a test command names `init` too.
- `plan check` warns with `no-test-command` when the plan has no usable test command, and still exits 0.
- `verify` says why a run did not pass: a program that did not start, the files that the tests changed, a hint about ignoring them, and the last 10 lines of the log. With `--json` it adds `changedFiles`, `changedCount` and `startError`.
- `spec/AUTONOMY_FULL.md` and `d3n-plan-intake` say what to do about generated files that git does not ignore and about a missing test command.

### Changed
- `start` refuses with `E_PLAN_INVALID` (`No usable test command`) and writes nothing, when the program of `verify.test` is not on `PATH`, or no command is set and `npm test` cannot work.
- With `autonomy: "auto"`, the orchestrator is told to commit in a command of its own, because the hook refuses one that also contains `close`.
- The four reviewer prompts name the only files that a reviewer may read in `.swarm/current/reviews/`. Before, most reviews lost one command to a refusal of the hook.
- Refusals print their reason in the plain output. `close` and `task done` also list the refused files, with a hint when there is one.

### Fixed
- The hook no longer reads the mode in `chmod +x <file>` or `chmod 755 <file>` as a file, so a worker can make a file of its own task executable.
- `close` accepts `- Lessons: none — <reason>` as a list item, and a group merge does not copy that line into `docs/LESSONS.md`.
- The installer no longer adds `.swarm/` to a `.gitignore` that has its own rules for `.swarm`, which could override a rule that keeps `.swarm/config.json`. After a local install it warns when those rules leave `.swarm/current/`, `.swarm/archive/` or `.swarm/auto/` not ignored.

### Upgrade note
- `start` now refuses without a usable test command. In a repository without `npm test`, set `verify.test` in `.swarm/config.json` or in `plan.json`.

## [0.8.0] - 2026-12-26

### Added
- `autonomy: "full"`: like `"auto"`, but a stuck plan does not stop the run. The orchestrator escalates once, lets a `spec-reviewer` judge plan changes, parks what it cannot finish, goes on with the other plans and ends with `finish`, which for an agent stops at a draft PR, or halts the spec. No agent can lower criteria, remove reviews or contracts, change `verify`, `models` or `packages`, merge, release, publish or deploy. **Code that nobody has read leaves your machine** as a pushed feature branch and a draft PR. The steps are in `spec/AUTONOMY_FULL.md`; `start` and `resume` return its path as `guide`. Tried with live Claude Code sessions on Linux in small temporary repositories (a plan at its retry cap, a session that died inside a task, a rejected amendment, a half-open parallel group). Not tried: Windows, macOS, Codex CLI, Antigravity, merge queues and auto-merge, and large specs. `finish` was tried on Linux with one small private GitHub repository and real GitHub Actions, including a merge and a release that were confirmed in code, not typed in a terminal.
- `d3n-swarm auto <spec-dir> --as claude` (`"full"` only, Claude Code only, not Windows; macOS not tried): a watcher that you start in a terminal. It runs one session after the other, waits while the quota is used up, commits closed or parked plans and ends with `finish`, within `--max-hours` (24), `--max-sessions` (10) and `--max-stalled` (3). It writes `report.md` and the session logs to `.swarm/auto/<spec folder>/`. **It works for hours without a person and uses your quota; turn off paid extra usage, and with `finish.level` `merge` or `release` it merges and releases without a further question.** Three live runs, on Linux, with Haiku as the orchestrator, each on two small plans in a private GitHub repository: one session was killed in each: while it called `finish` (the watcher finished the work), during a review and in a code task (a new session resumed the run). All ended with a draft PR, green CI, a merge and one harmless release command. Not seen live: a half-written file, Ctrl-C, a real quota refusal, macOS, large specs. With `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` set, sessions may be billed to that key. The form of a real quota refusal in the stream was not seen yet, so this part is only tested with built events.
- `d3n-swarm finish <spec-dir|plan-dir>` (`"full"` only): final test, push of the feature branch and draft PR. With the new config key `finish` (`level`, `mergeMethod`, `checks`, `release`, `guardedFiles`) and `publish.mode: "allow"` it can also merge the PR after the named checks are green, and run your release commands at most once, after you type the spec folder name in a terminal. Anything in doubt stops it at the draft PR, with the reasons in `lowered`. **With `merge` or `release`, code that no human read reaches your main branch or the public.** GitHub only.
- Commands for `"full"`: `escalate`, `plan amend --propose|--reviewed|--discard`, `park` (with a run or for a plan folder, `--needs-human`), `settle` (`--message`), `halt`, and for you `spec approve <specDir> [--retry <planId>]` in a terminal. Parked work is kept in the local branch `swarm-parked/<specId>/<runId>`.
- Error codes `E_BASELINE_CHANGED` (R-043), `E_SPEC_HALTED` (R-044), `E_PLAN_PARKED` (R-045) and `E_UNATTENDED_BLOCKED` (R-046, returned by `finish` and `auto`).
- `spec status` shows `PARKED`. With `"full"`, `spec worktree open` and `verify-merge` skip parked and blocked group members, and `verify-merge --apply` also commits their handovers and the lessons of the merged plans.
- `resume` returns `reviews`, `proposal`, `planChanged` and `parking`, and `status` returns `parking`, in every mode.

### Changed
- `plan amend --reset-task` without a human works once per task and run, in every `autonomy` mode, including `"manual"` and `"auto"`. Before, it had no limit. A reset that a human confirms does not count.
- The hook refuses writes to `.swarm/auto` of any checkout, and with `SWARM_UNATTENDED=1` denies what it would ask.
- With `"full"`, the hook treats `publish.mode: "allow"` as `"pr-only"` and denies a forced `git clean` and `git stash -u`/`-a`. Commands of `finish.release` and `gh workflow run` count as a release: it asks in a main session that can ask, and denies otherwise.
- In every mode, the hook denies removing or moving the `.swarm` folder of any checkout, not only of the current one.

### Upgrade note
- Versions up to 0.7.2 refuse a `.swarm/config.json` with `"autonomy": "full"`, so update every install (`d3n-swarm update`) before setting it.

## [0.7.2] - 2026-12-25

### Added
- A risky `plan amend` lists what changes, for example the old and new packages of a task, in the confirmation question, in the refusal and in `details.changes`.
- `plan amend` without `--token` in a terminal asks you to confirm any amendment. That clears the reviews and resets the review and reopen counts.

### Fixed
- An amendment that no human confirmed no longer resets the count for `maxReviewStarts`. Before, an agent could pass that cap with any small plan change.

## [0.7.1] - 2026-12-25

### Added
- `packages` on a `code-agent` or `test-agent` task in `plan.json`: the worker can install exactly these with npm, pnpm, yarn or bun, in the repo root, during a run. You approve them with the plan, and a changed list needs a human in `plan amend`. `task brief` lists them, and `plan check` has the new errors `packages-role` and `packages-files`. Limits: removing or updating packages, workspaces and other tools stay refused; install scripts may run and the hook does not see what they do (npm 12 blocks them unless `allowScripts` in `package.json` allows them). More limits are in [`spec/TOOL_POLICY.md`](spec/TOOL_POLICY.md).

### Fixed
- The hook did not see the npm spellings `in`, `ins`, `inst`, `insta`, `instal`, `isnt`, `isnta`, `isntal`, `isntall`, `it`, `install-test`, `link` and `ln`, so they could change dependencies during a run. They are refused now.

### Upgrade note
- Versions up to 0.7.0 refuse a plan with `packages`, so update every install (`d3n-swarm update`) before adding it.

### Changed
- A fix for a wrong behavior that no test fails on goes back to review only with a test that fails without it: the orchestrator reopens the task that owns the tests (or adds one) before the code task, and collects all findings of a review round into one reopen per task.
- `d3n-ui-audit` has 10 checks. New: focus hidden by a fixed or sticky bar, forms and dialogs at 360x330, and a visible state while saving or blocked. Extended: repeated clicks, taps or Enter presses, error messages inside the viewport, and text at 200%. `code-agent` now reads these checks before it changes a screen.
- `Critical` and `Important` review findings now give a scenario, proof, cause and risk. A wrong behavior that is unlikely and cheap is `Minor` (for untrusted input, the reviewer judges what an attacker can do), but an unmet criterion or contract and a weak test are not lowered. A `Minor` alone does not reopen a task, and `test-agent` stops at the Test Matrix and the cases of its rule 5. Verdicts in the old form stay valid.
- Existing solutions first, with ideas from [ponytail](https://github.com/DietrichGebert/ponytail) (MIT), in our own words: `d3n-brainstorm` makes an existing solution one of the options or says why none fits, `d3n-plan-intake` names the helper, function or library for each part that is not trivial (or says it is own code) and looks up a new package before proposing it, `code-agent` reuses before writing its own and reports a missing library under `GAPS`, and `quality-reviewer` reports rewrites of what exists and names the replacement.

## [0.7.0] - 2026-12-25

### Added
- `skills` in `.swarm/config.json` to assign repository-local skill folders per worker or reviewer role (`task brief` and `review start` surface them, `start` warns on missing skills, and `review start` marks skills modified during the run as `changed` and tells reviewers which skills the workers were given).

### Upgrade note
- Versions up to 0.6.0 refuse a `.swarm/config.json` with `skills`, so update every install (`d3n-swarm update`) before adding `skills`.

## [0.6.0] - 2026-12-25

### Changed
- `spec-reviewer`, `quality-reviewer`, `security-agent` and `ui-agent` can read files with plain commands such as `cat`, `ls`, `grep`, `rg`, `git grep`, `head`, `tail`, `wc`, `Get-Content` and `Select-String`, so reviewers are refused far less often. Still refused: a path outside the repo and the installed bundle, a path the hook cannot resolve, the verdict of another review, redirects to a file, command substitution and options that run a program (`rg --pre`, `git grep -O`). `sed`, `find`, `for` loops, `git config` and `git --version` are still refused for `spec-reviewer` and `quality-reviewer`. What the command list of a role or `commands.readOnly` already allowed works as before, also outside the repo. The hook reads plain spellings and is not a sandbox.
- In Claude Code on Windows, a `Bash` command is no longer read as a PowerShell command too: a comma or parentheses do not make a list, so `rm src/a,b.txt` writes one file. The advice of 0.5.1 to quote such a name in Git Bash is no longer needed there. It still applies to Antigravity and Codex CLI, which do not tell the hook which shell runs a command. Paths with backslashes, `/c/...` or short names are still checked.
- Only the paths of a file cmdlet (`Set-Content`, `Copy-Item`, `New-Item` and the like) count as write targets, in every shell. Its content (`-Value`) and the values of other parameters do not, so `Set-Content notes.md ".swarm/current"` is a write to `notes.md` only. Still counted: the `-Name` of `New-Item`, the new name of `Rename-Item`, and the `-Value` of a new link. With a parameter that the hook does not know, other words may count too.
- The hook refuses a command that is too large to check (`E_STATE_WRITE`), in every shell, with or without a run: more than 10,000 write targets, more than 2,000,000 characters of target paths, a path longer than 32,767 characters, or in PowerShell more than 50 nested levels. Split the command into smaller ones.
- `self-update --target local` without `--dest` is removed, because it installed into the repository, where `start` refuses the bundle. It now exits with 1. Use `agent-swarm --local`.

### Fixed
- The hook did not see the `PowerShell` tool of Claude Code, so a command there could delete the run state, edit the bundle or the hook config, or push to a protected branch unchecked. The hook now checks it like `Bash`, on every system, also for read-only roles and command lists. Aliases such as `ri` count as their cmdlets there. The exported `.claude/agents/*.md` now list `PowerShell` as a tool wherever they list `Bash`. The hook reads plain spellings and is not a sandbox. This was tested with test input only: no live Windows session and no real PowerShell was run.
- The installer (`agent-swarm`) refuses every install and update, local or global, while a run exists in the project or in any worktree of its repository (exit code 2, nothing written). Before, `--update --global` installed during a run, and a run in a linked worktree was missed.
- The installer also refuses when git is there but cannot list the worktrees (for another reason than "not a git repository"), and when `--dest` is inside the repository of the project. The two default global bundle folders are still accepted.

### Upgrade note
- Run `d3n-swarm update`, then restart open agent sessions. The old hook matcher does not cover `PowerShell`, so until then those commands are not checked. `d3n-swarm update` covers your global installs and the local install of the current project, so run it in each project with a local install. For an install made with `--dest`, run the installer again with the same options; a `--dest` inside the project's repository is refused now (except the default global bundle folders), so choose a folder outside.

## [0.5.1] - 2026-12-24

### Changed
- `quality-reviewer` no longer follows `d3n-test-audit`. In 15 benchmark cases on Opus, it found the same problems without the skill, which had cost 13% more input tokens ([results](benchmarks/review/README.md)). Its own five-point test audit stays, and `test-agent` and `d3n-plan-intake` still use the skill. The two sections of the skill that only the reviewer used are removed.

### Fixed
- On Windows, the hook also refuses shell writes to the run state, the bundle and the hook config when the path uses a short name (`SWARM~1`), or one of these PowerShell forms: a list (`a,.swarm\current`), `-Path:.swarm\current`, a quoted path in parentheses, a quoted path that ends in a backslash, or `-Destination` before `-Path`. Before, such commands passed. A short name of another folder, such as `swarm-documents`, still passes.
- On Windows, a worker's lane is checked for each path of a PowerShell list. In Git Bash, put quotes around a file name with a comma (`rm "src/a,b.txt"`), or it is read as a list.

### Upgrade note
- Restart open agent sessions after upgrading, so they load the new prompt of `quality-reviewer`.

## [0.5.0] - 2026-12-24

### Added
- `plan check`, `spec check` and `start` warn with `code-before-tests` when a `code-agent` task does not depend, directly or through other tasks, on a `test-agent` task for the same acceptance criterion. The plan is still accepted.

### Changed
- Tests come before the code by default: `d3n-plan-intake` makes each code task depend on the test task for the same criteria. Before, its example ran both at the same time, so the code worker's brief listed no tests. Such plans take longer, because the code waits. Code and tests still run in parallel when the contracts fix every output and the plan says why.
- When a code worker reports that a test contradicts the plan, the orchestrator compares the test with the criterion, the contracts, the Test Matrix and the design. It reopens the test task only when these agree; if the plan is contradictory, silent or looks wrong, it stops and asks you.
- `d3n-plan-intake` asks for acceptance criteria that name every output a test will check, and any test failure that exists before the plan.
- `d3n-test-audit` also flags tests that stay green because another check refuses with the same error code, and says how to test the order of writes.
- The task brief and the worker prompts (`code-agent`, `test-agent`, `docs-agent`) say to create the exit record with a file-writing or file-editing tool, never with a shell command, because a shell write there can be refused. A worker without such a tool puts the record in its final reply.

### Fixed
- The CLI follows `core.autocrlf` and `core.eol` from the system git config, where Git for Windows sets `core.autocrlf=true`. Before, it ignored them, so right after a checkout it could report CRLF files as changed while your git reported a clean tree, and `start` or `spec worktree verify-merge` (`worktree-dirty`) refused. Your own setting still wins. Merges and worktrees that the CLI makes now get the same line endings as with your git.
- On Windows, `start` and `d3n-swarm update` work when the current folder is written in its short form (`RUNNER~1`) or in another case. Before, `start` refused every plan ("planDir resolves outside repoRoot") and did not notice a bundle inside the repository, and `update` never ended.
- On Windows, the hook also refuses shell writes to the run state, the bundle and the hook config when the path has backslashes or the Git Bash form (`/c/...`), or begins with `../` in a subfolder. Before, such commands passed.
- On Windows, `verify`, `spec worktree verify-merge` and `worktree.bootstrap` can run `npm`, `npx`, `pnpm` and `yarn`. Before, they stopped with `spawn EINVAL`. A timeout now also ends the processes that the command started. An argument with a line break or `%NAME%` is refused there, because `cmd.exe` would change it.

### Upgrade note
- Restart open agent sessions after upgrading, so they load the new prompts.
- Plans that you already have still work. If `plan check` warns with `code-before-tests`, add the test task to the `deps` of the code task, or keep the order and write the reason in `plan.md`.

## [0.4.3] - 2026-12-24

### Changed
- `start` also refuses the branches in `publish.protectedBranches`. Before, it refused only `main`, `master` and `defaultBranch`, so a run on a protected `release/1.0` committed there and stopped only at the push. To keep running on such a branch, remove it from the list.
- The agent prompts say what to do on a protected branch: create a feature branch from it. With `autonomy: "auto"`, the draft PR then targets the protected branch it started from, such as `release/1.0`.

### Fixed
- `spec worktree verify-merge --apply` and `spec worktree open` read `publish.protectedBranches` as patterns, as the hook does. Before, they compared exact names, so with `release/*` and `autonomy: "auto"` a group was merged into `release/1.0` without asking.
- A tag with the same name as the branch no longer hides it: with a tag `main`, `start` ran on `main`, and `spec worktree open` had the same gap. `open`, `list` and `verify-merge` also use the branch and not the tag, for the target branch and the plan branches. Before, an older tag could supply the merge policy or the base commit, or replace a plan branch, so the merge left out later commits.
- `verify-merge` treats a committed `spec.json` that lists a plan id twice as `manual`. Before, a plan that was also in a `manual` group could be merged without asking.
- `spec worktree open` and `verify-merge` refuse the spec folder of a linked worktree and name the one to use. With `worktree.dir` inside the repository, `verify-merge` called closed plans not closed, and `open` printed a wrong start command.
- `plan amend` drops the green test result when it takes a new `verify.test` from the config. Before, `close` accepted the result of the old command.

## [0.4.2] - 2026-12-23

### Changed
- `d3n-swarm update` says "Already the latest version" and why it reinstalled, instead of `(installed again)`.
- The installer prints one line per agent, also for Antigravity, which loads the bundle directly. The Codex `/hooks` note is on the Codex line.

### Fixed
- `start` and `spec worktree open` refuse a branch with a group merge whose tests failed or never finished (`E_MERGE_UNVERIFIED`). Before, the merged plans counted as `CLOSED`, so a new session could build the next plan on broken code. Fix the branch and run `verify-merge --apply` again, or reset it. Merges made by an older version, and a renamed branch, are not detected.

## [0.4.1] - 2026-12-23

The first version on npm with the changes of 0.4.0. See its upgrade note.

### Changed
- The README recommends `npx @d3nhatv0lam/agent-swarm` to install and `d3n-swarm update` to update. `npm install -g` still works. A short table says what `npx @d3nhatv0lam/agent-swarm`, `d3n-swarm` and `/agent-swarm` are for.
- `spec/TOOL_POLICY.md` and the agent prompts name `d3n-swarm update` next to the other installers.

## [0.4.0] - 2026-12-23

Not published on npm; 0.4.1 replaces it.

### Added
- `d3n-swarm update` updates the CLI, hooks and skills to the latest npm version: the project's local install, the global install, and the package of `npm install -g`. It refuses while a run exists in the repository or one of its worktrees, and agents cannot start it during a run. `agent-swarm --update` still works.
- `spec check` warns with `group-unused` about a name in `groups` that no plan uses. Since 0.3.0 such a name makes every group of the spec `manual`, without saying why.

### Changed
- The update notice says `d3n-swarm update`. The command it showed before failed when npm's global `bin` folder was not on `PATH`.

### Fixed
- The publish gate also covers `npm stage publish` and `npm stage approve`.

### Upgrade note
- To get this version, run `npx @d3nhatv0lam/agent-swarm@latest --update` once more, because older versions do not have `d3n-swarm update`. If you installed with `npm install -g`, also run `npm install -g @d3nhatv0lam/agent-swarm@latest`.
- Restart open agent sessions after upgrading.

## [0.3.0] - 2026-12-23

### Added
- `.swarm/config.json` accepts `autonomy`: `"manual"` (default) or `"auto"`. `close` returns the value and prints it.
- With `"auto"`, the orchestrator commits after each plan, runs the other ready plans of the spec, merges parallel groups, runs the tests, pushes the feature branch and opens a draft PR. **Code you have not read leaves your machine.** It never merges the PR, releases, publishes, deploys or pushes a protected branch. See "Hands-off runs" in the README for when it stops, and for what has been tried live (small plans and a fake `gh`, on Claude Code only).
- **On Antigravity with `--dangerously-skip-permissions`, an agent can turn `auto` on without the question being shown.**
- `d3n-brainstorm` challenges the design before you approve it: it starts an extra subagent, without asking, that did not see the interview and tries to disprove `design.md`. This costs extra tokens. It runs again when `Critical` findings change the design, when you change something at the approval, or when you answer a finding written as a question; after 3 rounds in one session it asks you how to go on. It never blocks; you decide. See the README.
- `design.md` has a `Business Context` section, and `d3n-brainstorm` asks for it before any technical question.
- `close` returns `lessons`, the number of lessons in `docs/LESSONS.md`. From 40 up it also returns `distill`, the path of the procedure, and prints a reminder line. It never blocks.
- `spec/DISTILL.md`: how to distill the lessons when you ask for it. The agent proposes one action per lesson, and you approve the table before any edit.

### Changed
- The README now says which harnesses were tried in real sessions: Antigravity and Claude Code. Codex CLI and generic are marked experimental, and `CONTRIBUTING.md` explains how to test them.
- `d3n-brainstorm` run on an existing `design.md` does not repeat the interview. It asks only what changed, challenges an unapproved design again, or hands off an approved one.
- `d3n-plan-intake` also asks the business questions that matter when there is no `design.md`.
- `d3n-plan-intake` no longer writes plans from a `design.md` that is still `DRAFT`: it goes back to `d3n-brainstorm`, unless you say that you approve the design. When the status is missing or unknown, it asks you once.
- The orchestrator opens the changed files before it marks a task done. When a review fails, it reproduces the finding, repeats the check after the fix, and tells you what stays unproven. `test-agent` compares every `TC-xx` sentence with an assertion before it finishes.
- When `spec-reviewer` audits a plan before start, it lists broken Goal → AC links: a goal without an acceptance criterion, and a criterion that serves no goal.
- `verify-merge --apply` uses `autonomy` when a group sets no `merge`, so with `"auto"` it merges without asking.
- The merge policy is now `manual` when the committed `spec.json` does not match the schema, or `groups` has a name that no plan uses. A typo in a plan's own `group` cannot be detected.
- With `"manual"`, the orchestrator still commits, pushes or opens a PR only when you explicitly approve it. Before, its instructions told it never to push, also when you asked.
- `d3n-plan-intake` leaves `groups.<name>.merge` out when you choose no policy.
- `/agent-swarm` runs a plan that belongs to a parallel group in its own worktree, also when you give it only the plan directory and with `"manual"`. Before, such a plan could run in the primary checkout, and `verify-merge` then refused the group.

### Fixed
- Plans of a parallel group keep their lessons in `handover.md` until the group is merged. Before, two plans that both edited `docs/LESSONS.md` made `verify-merge` refuse the group.
- `spec worktree list` no longer shows closed plans as `closed=false` when it runs inside a linked worktree.

### Upgrade note
- Older versions reject a config that has `autonomy`. Add it only after every install that uses the repo is upgraded.
- Restart open agent sessions after upgrading, so they load the new prompts.
- Remove names from `groups` in `spec.json` that no plan uses, and commit the change. One such name makes every group of the spec `manual`, so a group with `"merge": "auto"` no longer merges without you. `spec check` does not warn about it.
- A `design.md` without `Status: APPROVED` makes `d3n-plan-intake` stop or ask. Set the status in designs that you already approved.

## [0.2.0] - 2026-12-23

### Added
- Runs now check that docs match the code: plans add a docs task for user-visible changes, the orchestrator checks docs before `verify`, and `spec-reviewer` fails the review when docs are wrong or missing. On Antigravity, the rule also covers small edits outside a run.
- `/agent-swarm`, the skill that runs a plan, is now installed for Claude Code, Codex CLI and generic repositories. Before, only Antigravity had it.
- A repeated review covers only what changed. `review start` returns a `scope` with the files changed since the last review of that kind and that reviewer's last verdict. It asks for a full review when the last one did not finish or cannot be trusted, and `--full` forces one.
- `review start` returns the reviewer's model and `effort` in `dispatch`, and records the effort in `run.json`.
- `plan check`, `spec check` and `start` warn with `ac-untested` when no `test-agent` task covers an acceptance criterion.
- `.swarm/config.json` accepts `models`: your own model lists for this repo, which an upgrade does not overwrite. An invalid config now makes `task start` and `review start` refuse.
- `.swarm/config.json` accepts `commands`: `wrappers` names tools that run another command, so `abc git push` is checked like `git push`, and `readOnly` adds commands for a reviewer role.
- An agent can propose a change to `.swarm/config.json` when no run is active, and you approve it. Codex CLI cannot ask, so there the agent prints the JSON for you to paste. **On Antigravity with `--dangerously-skip-permissions`, the change is approved without being shown.**
- README: how to use Kimi or DeepSeek models through Claude Code (not tested).
- New skill `d3n-test-audit`: picks edge cases that fit the kind of problem and finds tests that would still pass if the code were wrong. `d3n-plan-intake`, `test-agent` and `quality-reviewer` use it.

### Changed
- Model lists name families instead of versions (`agy:gemini-*neon`), and the orchestrator picks the first one your Antigravity account offers. Helium is now in every list, Claude through Antigravity in `heavy`, `normal` and `reviewer`, and Neon also in `reviewer`.
- **Breaking:** `close` refuses a review that says `PASS` without at least one bullet under `Evidence:` (`E_REVIEW_INVALID`, reason `MISSING_EVIDENCE`).
- Reviewers finish everything they were asked to check before writing `PASS` or `FAIL`, and write `INCONCLUSIVE` otherwise. `spec-reviewer` labels each finding `missing`, `partial`, `contradicts` or `unrequested`.
- When a review is `INCONCLUSIVE`, the orchestrator repeats it or asks you, instead of reopening a task that has no defect.
- `code-agent` looks for callers and related tests before changing a shared function, and runs those tests while editing. `verify` still runs the full command.
- `ui-agent` writes `INCONCLUSIVE` when it has no browser. This blocks `close` when a `ui` review is required.
- **Breaking:** the skills are now `d3n-brainstorm`, `d3n-plan-intake`, `d3n-nfr-audit` and `d3n-ui-audit`, so they no longer clash with other skills. Type `/d3n-brainstorm` instead of `/brainstorm`. Reinstalling removes our copies under the old names, including any edits you made to them, and keeps your own skills.
- **Breaking:** `--local` now puts the bundle in `~/.agent-swarm/<project>-<hash>` instead of `.agents/plugins/agent-swarm` in your project. Reinstalling removes the old in-project copy, unless a harness you did not select still uses it, and updates a `d3n-swarm` shim that ran it. If you committed it, commit the deletion too.
- **Breaking:** `--local` no longer accepts `agy`; install Antigravity with `--global`. An old local copy that Antigravity loads is kept, with a warning.

### Fixed
- `review start` no longer refuses forever on Antigravity when the only other reviewer models in the list are not in your account.
- Workers can create their own task folder with `mkdir`.
- An agent can no longer change the `.swarm/config.json` of another checkout or worktree. Before, a session in a linked worktree could change the main one, which it reads when it has none.
- `rtk cd <dir>` and `sudo cd <dir>` no longer make the hook judge the next commands by the wrong folder. Reviewers must use plain `cd`. After a reviewer's command has left the repo (`cd /tmp; cd <repo>; git diff`), `git` is denied for the rest of that command, because the `cd` back may fail.
- Without `--json`, `task start` and `review start` now print `dispatch`, and warnings are shown in full. Before, only their number was printed.
- Claude Code: agent prompts use Claude's tool names, such as `Read` instead of `read_file`.
- `docs-agent` is no longer told to run a command, which it cannot do, and `d3n-nfr-audit` and `d3n-ui-audit` name report paths that reviewers may write.
- `start` works after a `--local` install. Before, it always refused with `E_BUNDLE_WRITE`.
- Hooks from a `--local` install keep working after the agent runs `cd`. Before, they were not found in a subfolder, so nothing was blocked there, including `git push`.
- Claude Code: two workers with the same role can now run in the foreground at the same time. Before, all their writes were refused.
- The bundle is also protected when a shell command writes to it through `~/` or `$HOME/`, or deletes a parent folder. On Windows, shell writes to a bundle outside the project were not recognized at all.
- Read-only roles can no longer write files or run programs through options of allowed commands, such as `find -delete`, `find -exec`, `curl -o`, `git diff --output`, `git branch <name>` or `rg --pre`.
- Reviewers can run commands that start with `cd`, `git -C <dir>` and `git ls-files`, are no longer blocked when the `rtk` plugin rewrites their commands, find the `d3n-nfr-audit` checklist, and are told where to read the test results.
- Reopening a task together with a task that depends on it no longer gets stuck. Before, `task done` refused with `E_OUT_OF_SCOPE` because of the dependent task's old files, while that task waited with `E_DEPS_OPEN`. A failed task's partial files no longer block other tasks either. Edits to a waiting task's files are still refused.
- `task done` with thousands of changed files is now refused with a clear message. Before, it reported success and left a `run.json` too large to read, which made the run unusable. It also leaves enough room for the verify, review and reopen steps that follow.
- The installer refuses a `--dest` folder that has other content. Before, it deleted that content.
- Codex CLI: hooks recognize the exported role names, such as `code_agent`.
- `task fail` now warns when it cannot record the files the task left behind.
- `plan check` now rejects a spec name that `start` would refuse, such as a folder without a date.
- `spec check` now rejects a spec id longer than 64 characters, as `start` does.

### Upgrade note
- Older versions reject a config that has `models` or `commands`. Add them only after every install that uses the repo is upgraded.
- Restart open agent sessions after upgrading a `--local` install; they may still use the old hook path.
- Finish or abort active runs before upgrading. `run.json` has new fields that older versions reject, and a review that says `PASS` now needs an `Evidence:` list.

### Removed
- Reinstalling removes `fast-executor`, an agent that older versions installed and v3 no longer uses.

## [0.1.1] - 2026-12-22

### Fixed
- The installer no longer overwrites your own skills or agents that share a name with ours (for example `brainstorm` or `test-agent`). It keeps your file and prints a warning.
- The README now says how to run a plan in Claude Code and Codex CLI, where `/agent-swarm` is not installed, and when the publish gate starts to apply.

## [0.1.0] - 2026-12-21

Initial public release of `agent-swarm`.

### Added
- **CLI State Machine (`d3n-swarm`):** Zero-dependency Node.js (`>= 22`) CLI managing `.swarm/current/run.json` with tokenized ownership (`start`, `status`, `task start|brief|done|fail|reopen`, `verify`, `review start`, `plan check|amend`, `spec check|status|worktree`, `close`, `--help`, `--version`) and interactive TTY human controls (`pause`, `resume`, `takeover`, `abort`).
- **Multi-Harness Support & Installer:** Interactive `@clack/prompts` setup wizard (`agent-swarm` / `scripts/install.mjs`) with Fresh Install and 1-step Quick Update (`--update`), smart `d3n-swarm` CLI shim detection, non-blocking 24h-cached npm update notices, adapter exports, and runtime hooks for Antigravity (`agy`), Claude Code (`claude`), OpenAI Codex CLI (`codex`), and generic `AGENTS.md` repositories.
- **Two-Tier Parallel Execution:**
  - **Tier 1 (Intra-Plan Isolation):** Session-to-task pinning (`sessionId -> taskId`) via `PostToolUse` (Antigravity `invoke_subagent`, Claude Code `Agent|Task`) or `SWARM_TASK` (Codex) with hybrid fail-closed file and shell lane guards.
  - **Tier 2 (Multi-Plan Worktrees):** `d3n-swarm spec worktree open|list|verify-merge|clean` for isolated linked worktrees outside the repo, cross-worktree `spec status`, read-only `git merge-tree` conflict/overlap checks, and per-group merge policies (`manual` TTY default or `auto` on non-protected feature branches).
- **Independent Reviews & Verification:** Single green `verify` evidence gate, four read-only reviewer roles (`spec`, `quality`, `security`, `ui`) with smart harness model diversity and fingerprint-bound verdicts, plus `task reopen` for review failures.
- **Safety Guardrails & Configurable Retries:** `PreToolUse` protection for run state, bundle, and host hook configs, Law #5 publish/deploy human gate (`publish.mode`), and configurable per-task / per-review retry caps in `.swarm/config.json`.
- **Roles, Skills & OSS Standards:** Eight canonical agent roles (`agents/*.md`), five bundled skills (`brainstorm`, `plan-intake`, `agent-swarm`, `nfr-audit`, `ui-audit`), Apache License 2.0 + `NOTICE`, `CONTRIBUTING.md`, and GitHub Actions CI.
