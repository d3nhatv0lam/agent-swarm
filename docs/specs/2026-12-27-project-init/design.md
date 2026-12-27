# Design: first steps in a new project (`d3n-swarm init`)

> Status: APPROVED (2026-12-27, by the user). Produced by `d3n-brainstorm`.

## Context

The installer brings the CLI, the hooks and the skills, but nobody prepares the project. On 2026-12-27, version 0.8.0 from npm was installed with an empty home folder into an empty folder, and a small Python plan was taken by hand from `git init` to `verify` and a first `close`. No live agent took part, no review ran, and `close` never succeeded.

### Where a new user got stuck

| # | Seen | Evidence |
| :--- | :--- | :--- |
| 1 | Without a test command, `start` falls back to `npm test`, also in a project without npm | `start` returned `"warnings":[]`. `verify` said `pass: false`, `exit: 254`; the reason (`npm error enoent Could not read package.json`) was only in the log. Cause: the fallback in `scripts/lib/cmd/start.mjs:426` |
| 2 | An agent cannot repair that during the run | `start` stores the command in the run. With `verify.test` added to the plan, `plan amend` refused: `E_AMEND_NEEDS_HUMAN`, `verify.test (none) -> ["python",…]`. `abort` without a terminal: `E_HUMAN_REQUIRED` |
| 3 | Files that the tests create break the run | First `verify`: `pass: false` with `exit: 0` and no reason. The plain output leaves out `treeChanged`, and no output names the files. Second `verify`: `pass: true`. Then `close`: `E_OUT_OF_SCOPE` for three `.pyc` files (`unowned`, `done-task-changed`) |
| 4 | `.swarm/config.json` cannot be committed the usual way | A local install ignores all of `.swarm/`. With `.swarm/*` and `!.swarm/config.json` written by hand, the next install appended `.swarm/`, and `git check-ignore -v` named that new line. Cause: the pattern in `scripts/install.mjs:313` does not know `.swarm/*` |
| 5 | An install into a folder without git reports success | Later `status` says `E_NO_REPO` |
| 6 | After the install, nothing says what to do next | Without `--shim-dir`, nothing says that the `d3n-swarm` command is missing either |
| 7 | `E_BAD_BASE` prints the same text for uncommitted files and for a protected branch | The real reason (`Working tree has uncommitted changes`) is only in `--json`: `formatRefusal` prints a fixed hint per code and drops the message |
| 8 | `close` refuses with `E_OUT_OF_SCOPE` and names no file | The paths, and the other reasons of the same refusal, are only in `--json` |
| 9 | Before `start`, the user must commit the installed files and the plan and leave `main` | One refused `start` for each. A new machine also has no git identity (`Author identity unknown`) |
| 10 | After a global install, `start` leaves `?? .swarm/` | `git add -A` would add the run state |

**The ways out of #3, tried in the same run:**

| Way out | Result |
| :--- | :--- |
| Delete the files and run `verify` again | The tests create them again: `pass: false`, and `close` refuses |
| Add `__pycache__/` to `.gitignore` during the run | `verify` passes, but `close` refuses `.gitignore` itself (`unowned`) |
| Add `__pycache__/` to `.git/info/exclude` | `verify` passes, and `close` no longer reports a file |

So a hint that only says "add it to `.gitignore`" would lead into the next refusal.

## Business Context

- **Goal:** a new user gets from the install to a first finished run without reading the source or a log. (assumption)
- **Real scale:** one known user and a few repositories; the package is public. (assumption)
- **Deadline and budget:** no date. Two plans, the fixes first. (user)
- **Who operates it:** the user maintains it; every user runs `init` alone. (assumption)
- **Cost of a failure:** lost time and quota. The worst case is `init` or the installer damaging a file of the user. (assumption)
- **Hard to change later:** the command name `init`, the new JSON fields, and what the installer writes into `.gitignore`.

## Goals & Non-Goals

### Goals
- G1: `start` refuses before it creates a run when no usable test command exists, and says how to set one. When the command fails later, `verify` shows why without opening the log. (#1, #2)
- G2: when the tests changed files, `verify` names them and gives a way out that works during the run. (#3)
- G3: the installer never adds a line to a `.gitignore` that already has a rule for `.swarm`. (#4)
- G4: the plain output of a refusal has the real reason, and for `close` every failure with its files. (#7, #8)
- G5: `d3n-swarm init` prepares a project in one dialog and lists what is still missing, with the command for it. (#5, #6, #9, #10)
- G6: G1 to G4 hold without `init`.
- G7: `init` never changes a value that exists, and writes nothing before the human confirms.

### Non-Goals
- `d3n-swarm skill add`, favorite skills, or any code or output for them. `init` only has a fixed place for that step.
- Installing the CLI or a harness, creating a repository or a remote, committing, pushing, switching branches.
- Running the test command in `init`.

## Architecture

Two sequential plans. The second uses the helper of the first.

| Plan | Content |
| :--- | :--- |
| `01-root-fixes` | #1, #2, #3, #4, #7, #8, with docs. Useful alone |
| `02-init` | the command, the "next step" line of the installer, docs |

### Plan 01: the fixes

**Test command (`scripts/lib/test-command.mjs`, new).** One function decides, for `start` and `plan check`. It takes the plan, the config, the repo root and the environment. The order stays: `verify.test` of the plan, then of the config, then `npm test`.

| Case | Usable |
| :--- | :--- |
| Set in the plan or the config, program given as a bare name | when an executable file of that name is on `PATH`. The check is `isOnPath` of `scripts/lib/cmd/auto.mjs`, moved into the new helper; `findCommandOnPath` of the installer also accepts files that cannot be started. On Windows only what `scripts/lib/proc.mjs` can start counts: an `.exe`, or the `.cmd` of npm, npx, pnpm and yarn |
| Set in the plan or the config, program given as a path | always: a task may create it, such as `.venv/bin/python` |
| Not set | when `npm` is on `PATH`, and either the `package.json` in the repo root has a `scripts.test` that is not the placeholder of `npm init` (`no test specified`), or a task of the plan may write `package.json` |

- `start` refuses with the existing `E_PLAN_INVALID` and an entry in `details.errors`, which the plain output already prints. It checks this before it makes a baseline or a run. The message names `verify.test` in `.swarm/config.json` first, with an example, and `plan.json` as the place for one plan only: after a group merge, `verify-merge --apply` reads only the config.
- `plan check` gives the warning `no-test-command`, so that the plan is repaired before it is committed. It stays a warning, because an earlier plan may still create `package.json`. `spec check` does not warn, for the same reason. `d3n-plan-intake` gets one sentence about the warning, and its rule "check that git ignores `node_modules` before `start`" is widened to everything that the test command generates, such as `__pycache__/`.
- **Limit:** this shows that a program exists, not that the tests can run. `python -m pytest` passes without pytest installed. `verify` therefore explains a failure (next part).

**`verify`.** It already hashes every file before and after the tests. It now compares the two lists and adds to the result, only when they differ:

- `changedFiles`: up to 20 entries `{ path, change }`, `change` being `added`, `modified` or `deleted`; `changedCount`: the full number.
- The plain output prints `reason: the tests changed files`, the entries, `+N more`, and a hint. When the tests also fail or time out, those facts are printed too.
- When the test command itself fails, the plain output ends with the last 10 lines of the log, without control characters. `--json` keeps only the path of the log.
- When the program is missing (exit 127 with an empty log) or cannot be started (today a raw `EACCES` error without a result), `verify` records a failure and prints `reason: program not found: <program>` or `reason: cannot start <program>`. `--json` has the same text in `startError`.

**The hints,** the same texts for `verify` and for `E_OUT_OF_SCOPE` from `close` and `task done`. Ignore rules have no effect on tracked files, so `git ls-files` decides which hint is printed:

- At least one listed file is untracked:
  > If the tests or tools generated these files: during the run, a human adds a pattern to `<path of git's exclude file>`; after `close`, add it to `.gitignore`. A change of `.gitignore` during the run is out of scope unless a task owns it. If a worker wrote them, remove them or amend the plan.
- `verify`, and at least one listed file is tracked:
  > The test command changes tracked files, such as snapshots. The task that owns them must bring them up to date first, or a human changes the test command with `plan amend`.
- `E_OUT_OF_SCOPE` with tracked files only: no new hint; the existing first line says what to do.

The path comes from `git rev-parse --git-path info/exclude`, which is also right in a linked worktree. The hint names a human because an agent could hide a file from the scope check this way.

**With `autonomy: "full"`** nobody answers such a hint. `spec/AUTONOMY_FULL.md` gets a row for it: the agent proposes a plan change that gives a task `.gitignore`, for the pattern only (`plan amend --propose`, judged by a reviewer). When that is rejected, `park --needs-human`. It never widens globs to cover generated files. To check in the plan: that such a proposal is accepted while the other tasks are `done`.

**Refusals in the plain output (`scripts/swarm.mjs`).** Today the message of an error is dropped whenever the code has a fixed hint. The fix is for all codes, not only the two that were seen:

- The first line stays as it is. A second line `reason: <message>` follows, unless the message is only the code or the first line already contains it. `E_SPEC_HALTED` and `E_UNATTENDED_BLOCKED` already print a `reason:` from their details; they keep that one and get no second.
- For `close`, one line per entry of `details.failures`: the code, then its reason, review kind, or paths. Up to 20 paths per failure, then `+N more`.
- `task done` refuses with the same code and keeps its files in `details.paths`; they are printed the same way.
- Messages and paths can hold text from the repository, so control characters are removed, as `say` in `scripts/lib/github.mjs` does.
- `--json` does not change, except for the new fields of `verify` (`changedFiles`, `changedCount`, `startError`).

**Installer (`ensureGitignoreSwarmEntry`).** When a line that is not a comment has a rule for the root `.swarm` (`.swarm`, `/.swarm/`, `.swarm/*`, `**/.swarm/`, `!.swarm/config.json`, `.swarm/current/`), the file belongs to the user and stays byte for byte the same. Otherwise `.swarm/` is added, as today. When the file is left alone but `git check-ignore` says that a file in `.swarm/current/`, `.swarm/archive/` or `.swarm/auto/` is not ignored, the installer prints a warning that names the folder. It prints none when git cannot answer.

### Plan 02: `d3n-swarm init`

`d3n-swarm init [--json]`, run by a human in the primary checkout. `scripts/lib/cmd/init.mjs` is a list of steps in this order:

1. **Look, change nothing.** Refuse outside a repository (`E_NO_REPO`, with `git init` as the next command), in a linked worktree (it names the primary checkout), while a run exists in any worktree (`E_RUN_EXISTS`), and when `.swarm`, the config or `.gitignore` is not a regular folder or file, or the config is invalid.
2. **Ask,** only for keys that the config does not have. The other safe settings are written without a question (table below):
   - **Test command.** Suggestions come from files in the repo root (table below). The human takes one, types another, or skips it. A typed command is split at spaces; quotes and shell characters (`&&`, `|`, `$`) are refused with the advice to type a JSON array. A program that is not on `PATH` is asked for again, with the choice to keep it.
   - **`autonomy`:** `manual` (default), `auto` or `full`, each with one line on what leaves the machine. The answer is always written, also `manual`.
   - **Share the config through git?** Default no. Asked only when no config file exists yet, because the answer is not a key of the config. Not asked when `.gitignore` has rules for `.swarm` that `init` does not know.
   - **`defaultBranch`,** not a question: see the table below.
3. **Show** the repo root, the full new config, the changed lines of `.gitignore` and whether the example file is new or replaced, and ask once. Anything but yes writes nothing. When `.swarm/` does not exist yet, say that creating it turns on the publish gate between runs. When there is nothing to write, skip steps 3 and 4.
4. **Write** `.gitignore`, then the example file, then the config. Before each write, check again that no run exists and that the file still has the content read in step 1.
5. *(The place for `skill add` later: the config exists, the report is not printed yet. No code and no output now.)*
6. **Report** what is missing, each with its command. These are hints and do not change the exit code.

| File in the root | Suggested command | Ignored if git does not ignore it yet |
| :--- | :--- | :--- |
| `package.json` with a real `scripts.test` | `npm test`, or `pnpm`, `yarn` or `bun` by lockfile | `node_modules/` |
| `pytest.ini`, or `pytest` named in `pyproject.toml`, `setup.cfg`, `tox.ini` or `requirements*.txt` | `python -m pytest` | `__pycache__/`, `.pytest_cache/` |
| another Python project (`pyproject.toml`, `setup.py`, `requirements.txt`, or a `*.py` file) | `python -m unittest discover` | `__pycache__/` |
| `Cargo.toml` | `cargo test` | `target/` |
| `go.mod` | `go test ./...` | none |

The patterns also follow the confirmed command, not only the files: `python -m unittest` typed in an empty project adds `__pycache__/` too. After a skipped command in an empty project there is nothing to go by; then the widened rule of `d3n-plan-intake` (plan 01) covers it.

`python3` replaces `python` when only that one is on `PATH`. Several matches are listed for the human to choose. In an empty project there is no suggestion; after a skip, `start` refuses later with the message of plan 01.

**What `init` writes into the config.** The human must see which settings exist, but not every setting may be written:

| Setting | In `config.json` | Why |
| :--- | :--- | :--- |
| `verify.test` | the confirmed command; left out after a skip | asked |
| `verify.timeoutSec` | `900` | safe; slow test suites need more |
| `autonomy` | the answer | asked |
| `publish.mode` | `"pr-only"` | same as without the key |
| `publish.protectedBranches` | `["main", "master"]` | same as without the key. For the hook, a list replaces the default, so a human who adds `release/*` should see the two names to keep |
| `retries` (4 numbers) | `2`, `2`, `3`, `6` | same as without the key; raising them only costs quota |
| `defaultBranch` | only when `origin/HEAD` is known and is not `main` or `master` | without the key, `finish` asks GitHub. A guessed `main` would send the PR to the wrong branch |
| `uiGlobs` | example only | without the key it is off. It makes a `ui` review required, and without a browser that review blocks `close` |
| `testGlobs` | example only | a list replaces the default, and a wrong one lets code workers edit tests |
| `models` | example only | a list replaces the one of the bundle, so new models would never arrive |
| `skills` | example only | needs folders that exist in the repo |
| `commands` | example only | widens what the hook lets through |
| `worktree` | example only | only for parallel groups; runs a command and can copy secrets such as `.env.local` |
| `finish` | example only | only with `full`; can merge and release |

A key that already exists keeps its value, also inside `verify`, `publish` and `retries`; only missing ones of the upper part are added.

**`.swarm/config.example.jsonc`** shows every setting of the schema with a comment: what it does, the allowed values, the default, and a warning where it widens rights. Nothing reads it, and its first line says so. The bundle ships it in `spec/`, and `init` copies it after the same confirmation. It belongs to agent-swarm: a later `init` replaces it when the bundle has a newer one, and says so in the preview. It is never shared through git. A test compares its keys with the schema and the written defaults with the ones that the code uses.

**`.gitignore`.** Not shared: `.swarm/`, as the installer does. Shared: a line that ignores the whole folder is replaced by `.swarm/*` and `!.swarm/config.json`. `init` also offers to repair a file where 0.8.0 appended `.swarm/` below these two lines, also when a config exists. Both use the function of the installer, so there is one place that writes this file.

**The report** checks: git name and email, a first commit, uncommitted files, a protected branch (`git switch -c <name>`), hooks installed for this project or globally (`detectExistingInstall`), and `d3n-swarm` on `PATH`. A missing `origin` or `gh` login is a problem with `auto` and `full`, and a note with `manual`. It ends with the next step: `/d3n-brainstorm` or `/d3n-plan-intake` in the agent.

**Without a terminal, or with `--json`,** `init` writes nothing and exits with 2 (`E_HUMAN_REQUIRED`). `details` holds the suggested config, the `.gitignore` lines and the report; the plain output prints them too, and its first line says to run `d3n-swarm init` in a terminal. An agent can then propose the config with its file tool, where the hook asks the human if the harness can ask. If it cannot (Codex CLI, or a session without prompts), the hook denies the edit and has the agent print the JSON for the human to paste. The hook needs no new rule.

**Installer.** After a first install, not after an update, it prints `Next: run "d3n-swarm init" in your project`, or the `node <bundle>/scripts/swarm.mjs init` form when `d3n-swarm` is not on `PATH`. In a folder without git it says so in the same place. The message of `start` about the test command also names `init` from this plan on.

## NFR & Data Scale

- Expected Data Scale: repositories up to some 10,000 files. `verify` compares lists that it already has in memory; no second pass over the files.
- Performance Budget: `start` gets no new process, only a lookup on `PATH` and one small file. `init` answers in under 2 seconds without network; only the `gh auth status` check may use it, with a limit of 5 seconds, and no answer counts as "unknown".
- Verification Layer: unit for the decisions, integration with the real CLI in its own process and real git repositories, plus one live trial.

## Edge-Case Review (6 Dimensions)

- **Functional / Failure:**
  - `init` twice: the second run asks for a test command only if it was skipped. It asks for confirmation only when something is to be written: a missing setting, a newer example file, or the repair of `.gitignore`. Otherwise it only reports. To share the config later, the human changes the two lines by hand; the README shows them.
  - A config with some keys: only missing keys are added; the values stay, the formatting may change (two spaces).
  - Ctrl-C or the end of input at a question: nothing is written, and the exit code is not 0.
  - A failure between the writes: `.gitignore` is changed and the config is not; running `init` again finishes it.
  - A plan that creates `package.json` still starts without `verify.test`.
- **Data Scale / NFR:** 10,000 generated files give 20 lines and a count, in `verify` and in `close`.
- **Architecture:** `verifyCmd` of the run, its schema and the order of the three sources do not change. Runs that started with 0.8.0 go on. `init` and `start` share the `PATH` check.
- **Security:**
  - `init` never runs a command that it found or that was typed.
  - File names and messages from the repository are printed without control characters.
  - A shared config is like code: a pull or a branch switch can change `verify.test` (a command), `publish.mode` or `autonomy` without the hook asking. That is why the default is no; with `auto` or `full`, the question says that the setting is shared too.
- **UI / UX:** plain questions with the default in brackets; Enter takes it. No color is needed to understand the output.
- **Verification Layer:**
  - The table above under "The ways out of #3" becomes tests, so that the hint is proven to work, also in a linked worktree.
  - `.gitignore` tests ask `git check-ignore` for the result, not only the text of the file.
  - Real processes check that `--json` prints exactly one JSON document and that `init` without a terminal writes nothing.
  - A refusal at `start` breaks 62 tests, because their shared fixture has no `package.json`. The fixture gets one with a test script, and they pass again (tried in a copy); no test is weakened for G1.
  - **Live trial before the PR,** when `init` is done: one `claude -p` session in an empty project, prepared with `init`, up to `close`. It needs the user's permission again, because the auto mode of the harness refused it on 2026-12-27.

## ADRs

### ADR-01 — Refuse at `start`, not only warn
- **Context:** the command is stored at `start`, and only a human can change it later. A warning was considered.
- **Decision:** refuse with the existing `E_PLAN_INVALID`.
- **Trade-off:** a command whose program exists but whose module does not is only found by `verify`; trying it at `start` would run code and cost time. A program that a task would install during the run must be given as a path. With `autonomy: "full"`, `spec/AUTONOMY_FULL.md` parks a plan on this code. That is right here, because such a plan could not pass `verify` either; it only fails earlier.

### ADR-02 — Keep the `npm test` fallback
- **Context:** without a fallback the rule would be simpler, but every npm project without a config would be refused after an update.
- **Decision:** keep it and check that it can work.
- **Trade-off:** one more rule, for plans that create `package.json`.

### ADR-03 — Generated files still fail `verify`
- **Context:** `verify` could ignore untracked files that the tests create.
- **Decision:** no. The evidence must match the files that are reviewed and committed. Only the message changes.
- **Trade-off:** a user without `init` still meets this once, but with a way out.

### ADR-04 — Print the message for every refusal
- **Context:** the plain output has special lines for eight cases, added one by one.
- **Decision:** always print the message, and keep special lines only for details that no message holds.
- **Trade-off:** refusals get one line longer, and tests that compare the whole text change.

### ADR-05 — The installer goes by the text of `.gitignore`
- **Context:** `git check-ignore` is exact, but it also counts the user's global ignore file, which teammates do not have, and needs a repository.
- **Decision:** any own rule for `.swarm` means "leave the file alone". Git is only asked for the warning.
- **Trade-off:** a user with only `.swarm/archive/` no longer gets `.swarm/` added, but a warning.

### ADR-06 — The config is not shared by default
- **Context:** a shared config gives teammates and CI the same test command. It also holds permissions for agents on this machine, and linked worktrees then read the committed version instead of the one in the primary checkout.
- **Decision:** ask, with no as the default. Plans can carry their own `verify.test`.
- **Trade-off:** a team must answer yes once.

### ADR-07 — `init` lives in `d3n-swarm`, not in the installer
- **Context:** the installer's wizard could ask these questions. A global install has no project, and an existing project may need `init` without a new install. `npm init` and `git init` cannot do this job.
- **Decision:** a command of its own with the CLI's plain questions (`createDefaultIo`), and one line in the installer that points to it.
- **Trade-off:** two steps for a new user, and no menus as in the wizard.

### ADR-08 — Write the safe settings, show the others in an example file
- **Context:** the user wants people to see what they can change. JSON has no comments. Writing every setting would freeze lists such as `models`, and sample values of `commands`, `worktree` or `finish` would take effect.
- **Decision:** the config gets the settings whose written value is the one that applies without the key; an example file with comments shows all of them.
- **Trade-off:** the written numbers stay when a later version changes its defaults, and the example is as old as the last `init`.

## Out of Scope

- `verify-merge --apply` and `finish` keep their own fallback to `npm test`. After `init` they use the config. Refusing a group merge before it happens would need a rule for groups that create `package.json`.
- Test commands in subfolders of a monorepo, and tools such as `uv` or `poetry`: the human types the command.
- Windows, macOS and Antigravity were not tried here. Windows runs in CI; the rest stays open.
