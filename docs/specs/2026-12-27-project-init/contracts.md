# Contracts — first steps in a new project

Source: [`design.md`](design.md) (APPROVED). In details, this file wins over the design.

## Invariants

- **INV-01** — `--json` output of every existing command keeps its fields and values, except the added fields of C-02, the warning of `plan check` and the refusal of `start` in C-01.
- **INV-02** — The order of the test command stays: `verify.test` of the plan, then of the config, then `npm test`. The run schema does not change, and a run started by 0.8.0 goes on.
- **INV-03** — No command writes a user's file without the rules of C-04 and C-06, and `init` never runs a command that it found or that was typed.
- **INV-04** — No new package. Only Node, git and helpers of this repo.

## Plan 01

### C-01 — `scripts/lib/test-command.mjs`

- `isOnPath(program, { env = process.env, platform = process.platform, fs } = {})` → boolean. Moved from `scripts/lib/cmd/auto.mjs`, which now imports it. True when an entry of `PATH` holds a regular, executable file of that name. Empty entries are skipped, and `~` is not expanded. On `win32`: the variable name is matched without case, entries are split at `;`, and only what `scripts/lib/proc.mjs` can start counts: the name itself when it ends in `.exe`, `.com`, `.cmd` or `.bat`; for npm, npx, pnpm and yarn only `<name>.cmd`; else `<name>.exe` or `<name>.com`. No executable bit is checked there, and an entry counts when `lstat` finds it and it is not a folder, because `stat` can fail for the `python.exe` of the Microsoft Store.
- Files in `scripts/lib/` import errors from `errors.mjs`, never from `cmd/` (`tests/v3/p6-cleanup.test.mjs` checks it)
- `testCommandProblem({ planObj, config, repoRoot, env, platform, fs })` → `null` when usable, else a text:
  - Command set, and its program holds `/` or `\`: usable, without a check.
  - Command set, bare name not on `PATH`: `the program "<name>" of verify.test (<plan.json|.swarm/config.json>) is not on PATH: install it, or give its path, such as .venv/bin/python`
  - Not set: usable when npm is on `PATH` and either the `package.json` in the repo root has a non-blank string `scripts.test` without `no test specified`, or a glob of any task matches `package.json` (`matchesGlob`). Else: `no test command is set, and npm test cannot work here (<why>). Set verify.test in .swarm/config.json, for example "verify": { "test": ["python", "-m", "pytest"] }, or in plan.json for this plan only`. `<why>` is `no package.json with a test script in the repo root`, or `npm is not on PATH`; the first wins. A missing, unreadable or invalid `package.json` has no test script.
- `start` calls it after all its other checks (also `E_BUNDLE_WRITE`) and before it builds the run or a baseline. Refusal: `E_PLAN_INVALID`, message `No usable test command`, `details.errors: [{ path: "verify.test", message: <text> }]`. It writes nothing.
- `plan check` adds `{ kind: "no-test-command", message: <text> }` to `warnings` and still exits 0. `spec check` and the warnings of `start` do not have it.

### C-02 — `verify`

- `--json` gets, only when the tests changed files (`treeChanged: true`): `changedFiles` (first 20 by path, `{ path, change }`, `change` = `added`, `modified` or `deleted`) and `changedCount` (all). The files come from comparing the two `hashFiles` lists; the tree is not hashed a third time.
- Only when the program did not start: `startError`. Exit 127 with an empty log → `program not found: <argv[0]>`. An error of `runArgv` whose `syscall` starts with `spawn`, such as `EACCES` (every other error is thrown as today) → `exit: 126` and `cannot start <argv[0]>: <error code>`; the failed evidence is recorded as for any other failure, and the exit code of the command stays 0.
- Plain output, after the lines of today, in this order: `reason: <startError>`; `reason: the tests changed files`, one line `  <change> <path>` per entry, `  +<N> more`; the hint of C-03; and when the tests failed or timed out and there is no `startError`, `last lines of the log:` and up to the last 10 non-empty lines, each cut at 300 characters. A passing `verify` prints what it prints today. The log is read from its end, at most 64 KB.

### C-03 — Refusals in the plain output

- `scripts/lib/explain.mjs`: `clean(text)` replaces each run of `[\p{C}\p{Zl}\p{Zp}]` with one space; `sanitizeLine` of `scripts/swarm.mjs` uses it. `ignoreHint(repoRoot, paths, { verify })` → string or `null`. `logTail(file)` → string[]. They run only for the plain output; `--json` has no hint. Paths and the log are relative to the repo root, which is resolved from the current folder, so they work from a subfolder too.
- Second line `reason: <message>` for every refusal, also for an unknown or missing command (its own path in `main`), except when the message is empty, equals the code, or is already in the first line, and except for `E_SPEC_HALTED` and `E_UNATTENDED_BLOCKED` where a `reason:` line from the details is printed already. The separate line for `E_USAGE` with `details.specDir` goes away, because the message is printed anyway.
- `details.failures` (from `close`): for an entry with `paths`, one line per path `<CODE>: <path> (<reason>)`, 20 at most, then `<CODE>: +<N> more`. Any other entry: `<CODE>: <kind> <reason>`, without what is missing; `E_TASKS_OPEN` lists its `open` ids.
- `E_OUT_OF_SCOPE` with `details.paths` as a list of `{ path, reason }` (from `task done`): the same path lines.
- Hint, as the last line `hint: <text>`, for `verify` with changed files and for the path lines above. Tracked means listed by `git ls-files`:
  - At least one path is untracked: `if the tests or tools generated these files: during the run, a human adds a pattern to <exclude file>; after close, add it to .gitignore. A change of .gitignore during the run is out of scope unless a task owns it. If a done task recorded such a file, then also run task reopen <id> and finish that task again. If a worker wrote them, remove them or amend the plan`. `<exclude file>` is the output of `git rev-parse --git-path info/exclude`.
  - Else, only for `verify`: `the test command changes tracked files, such as snapshots: the task that owns them must bring them up to date first, or a human changes the test command with plan amend`.
  - Else none. When git cannot answer: none.

### C-04 — `.gitignore` in the installer

- `scripts/lib/gitignore.mjs`: `hasSwarmRule(text)` → true when a line that is not a comment is a rule for the root `.swarm`, plain or negated: `.swarm`, `/.swarm`, `**/.swarm`, each also with `/`, `*` or `/<anything>` behind it. `.swarm-worktrees/` and `docs/.swarm/` are none.
- `ensureGitignoreSwarmEntry` leaves a file with such a rule byte for byte alone. Otherwise it works as today, line endings included. Its checks for links and folders stay.
- When the file is left alone, the installer asks `git check-ignore --no-index` about a file in `.swarm/current/`, `.swarm/archive/` and `.swarm/auto/`. For each that is not ignored it adds one warning: `.gitignore has its own rules for .swarm and was left alone, but git does not ignore <folders, comma separated>`. No warning outside a repository, without git, with `--no-gitignore`, or when git fails.

### C-05 — Instructions for agents

- `skills/d3n-plan-intake/SKILL.md`: the sentence `Check that git ignores `node_modules` before `start`.` becomes `Check that git ignores `node_modules` and everything else that the test command generates, such as `__pycache__/`, before `start`.` Section 4 names the warning `no-test-command`: set `verify.test` in `.swarm/config.json` (the user approves it), or in `plan.json` for one plan only; a plan of a parallel group needs the config, because `verify-merge` reads only that. The warning may stay when an earlier plan creates `package.json`.
- `spec/AUTONOMY_FULL.md`, section 4, one new row: when `verify` or `close` is refused because the tests generate files that git does not ignore, propose an amendment (section 3) with one new task that owns only `.gitignore` and adds the pattern. When it is rejected, `park --needs-human`. When a `done` task recorded such a file, also reopen and finish that task. Never widen the globs of a task to cover generated files, and never write to the exclude file.

## Plan 02

### C-06 — `d3n-swarm init [--json]`

`scripts/lib/cmd/init.mjs`, `export async function run(args, ctx)`, with `ctx` as other commands (`cwd`, `env`, `io`, `bundleRoot`), plus `platform` for tests. Any other argument: `E_USAGE`.

**1. Look.** Refusals, in this order, all before any question. Every `E_BAD_BASE` of `init` has its message in `details.hint` too, because the fixed hint of that code does not fit:

| Case | Code |
| :--- | :--- |
| no repository | `E_NO_REPO`, with `git init` in `details.hint` |
| a linked worktree: `git rev-parse --git-dir` and `--git-common-dir` resolve to different folders (so a submodule works) | `E_BAD_BASE`, message names the primary checkout, or says `run init in a checkout that is not a linked worktree` when there is none (a bare repository) |
| a run in any worktree (`findTrees`, `runDirOf`) | `E_RUN_EXISTS`, message names the folder |
| `.swarm` is not a folder, or the config, the example or `.gitignore` is a link or not a regular file | `E_BAD_BASE`, message names the path |
| the config is invalid | `E_PLAN_INVALID` with `details.errors`, printed in the plain output |

A subfolder of the primary checkout works; the root is used.

A *rule for the whole folder* is `.swarm`, `.swarm/`, `.swarm/*` or `.swarm/**`, each also with `/` or `**/` in front, not negated.

**2. Ask,** with `io.readLine`, in this order. Each prompt holds the word in the first column.

| Prompt | Asked when | Answers |
| :--- | :--- | :--- |
| `Test command` | the config has no `verify.test` | a number takes that suggestion; Enter takes the first, or skips when there is none; `-` skips; else a command |
| `not on PATH` | the chosen bare program is not on `PATH` | Enter keeps it; `n` asks for the command again |
| `autonomy` | the config has no `autonomy` | Enter or `1` or `manual`; `2` or `auto`; `3` or `full` |
| `Share` | there is no config file, and `.gitignore` has no rule for `.swarm` other than one for the whole folder | `y` or `yes`; everything else is no |
| `Write` | something is to be written | `y` or `yes` writes; everything else writes nothing |

- A typed command is split at spaces. When it starts with `[`, it must be a JSON list of non-empty strings. Otherwise a quote or one of `` &|;<>$`\ `` is refused. After a refused answer or an unknown number or word, the reason is printed and the same question comes again.
- The text before `autonomy` says for `auto` and `full` that code which no human has read is pushed as a feature branch and a draft PR. The text before `Share` says that the file holds rights of agents and that a pull or a branch switch can then change them, and names a chosen `auto` or `full`.

**Suggestions:** `detectTestCommands(root, …)` in `scripts/lib/test-command.mjs`, from files in the root, in this order: `package.json` with a real `scripts.test` (`["npm","test"]`; `["pnpm","test"]`, `["yarn","test"]` or `["bun","run","test"]` by lockfile), Python (`[py,"-m","pytest"]` when `pytest.ini` exists or `pyproject.toml`, `setup.cfg`, `tox.ini` or `requirements*.txt` names pytest; else `[py,"-m","unittest","discover"]` when `pyproject.toml`, `setup.py`, `requirements.txt` or a `*.py` file exists), `Cargo.toml` (`["cargo","test"]`), `go.mod` (`["go","test","./..."]`). `py` is `python`, or `python3` when only that is on `PATH`.

**Patterns for `.gitignore`,** from the files and from the confirmed command: `node_modules/` (a `package.json`, or npm, pnpm, yarn, bun), `__pycache__/` (Python), `.pytest_cache/` (pytest), `target/` (Cargo). Added only when git does not ignore them yet; ask `git check-ignore` with the `/` at the end, or a missing folder counts as not ignored.

**3. The config.** An existing key keeps its value, also inside `verify`, `publish` and `retries`; unknown defaults are never guessed. Missing ones are added: `schema`, `verify.test` (the answer), `verify.timeoutSec` 900, `autonomy` (the answer), `publish.mode` `"pr-only"`, `publish.protectedBranches` `["main","master"]`, `retries` 2, 2, 3, 6, and `defaultBranch` only when `refs/remotes/origin/HEAD` names a branch other than `main` and `master`. The numbers come from the constants and the schema that the code uses. Two spaces, one line break at the end. A file with nothing missing stays byte for byte the same.

**4. `.gitignore`.** `nextGitignore(text | null, { share, patterns })` in `scripts/lib/gitignore.mjs` returns the new text; line endings are kept.
- Not shared: `.swarm/` at the end, unless `hasSwarmRule`.
- Shared: every rule for the whole folder and every `!.swarm/config.json` is replaced by the two lines `.swarm/*` and `!.swarm/config.json`, at the place of the first one, else at the end.
- Repair, without the question `Share`: a file that has `!.swarm/config.json` and after it a rule for the whole folder is treated as shared.
- Other own rules for `.swarm`: only `patterns` are added.

**5. The preview** before `Write`: the root, the new config, the added and removed lines of `.gitignore`, and whether `.swarm/config.example.jsonc` is new or replaced. Without a `.swarm` folder it says that creating it turns on the publish gate between runs.

**6. Write** (after `.swarm/` is created if it is missing) `.gitignore`, then `.swarm/config.example.jsonc`, then the config, each with `writeFileAtomicSync`. Before each: a run now exists → `E_RUN_EXISTS`; the file is not as it was read → `E_BAD_BASE`, message `<file> changed while init was open`. The place for `skill add` is a comment after this step.

**7. The result:** `{ ok: true, root, written: [paths], cancelled: boolean, checks }`, exit 0, also with open checks. `checks` is a list of `{ id, ok, level, text, command }`; `ok` is `true`, `false` or `null` (unknown), `level` is `missing` or `note`.

| `id` | `false` when | `command` |
| :--- | :--- | :--- |
| `git-identity` | `user.name` or `user.email` is not set | `git config user.name "<name>"`, `git config user.email "<email>"` |
| `first-commit` | no commit | `git add -A`, then `git commit` |
| `clean-tree` | uncommitted files outside `.swarm/` | the same |
| `branch` | `isProtectedBranch` | `git switch -c feat/<name>` |
| `hooks` | `detectExistingInstall` finds nothing | `npx @d3nhatv0lam/agent-swarm` |
| `cli` | `d3n-swarm` is not on `PATH` | the installer with `--shim-dir` |
| `origin` | no remote `origin` | `git remote add origin <url>` |
| `gh` | `gh auth status` fails or takes over 5 seconds (`null`) | `gh auth login` |

`origin` and `gh` have the level `note` with `manual`. The plain output lists what is not `true`, and ends with the next step: `/d3n-brainstorm` or `/d3n-plan-intake`.

**8. Without a terminal, or with `--json`:** no question and no write. `E_HUMAN_REQUIRED`, exit 2; `details`: `hint` (`run d3n-swarm init in a terminal; nothing was written`), `root`, `config` (first suggestion, `manual`), `gitignore` (the new text), `gitignoreAdded` and `gitignoreRemoved` (lists of lines), `checks`. The plain output prints the config, the added and removed lines and the checks too.

### C-07 — `spec/config.example.jsonc`

Every key of `scripts/schemas/config.schema.json`, also nested ones. JSON with `//` comments on lines of their own. The first line says that nothing reads this file and that `init` replaces it. Before each key, a comment: what it does, allowed values, the default, and a warning where it widens rights (`autonomy`, `publish.mode`, `commands`, `worktree`, `finish`, `testGlobs`). Without the comments it is valid JSON that the schema accepts. `init` writes it when the copy in the project is missing or different.

### C-08 — The installer points to `init`

- First install: before it, `detectExistingInstall` with the chosen target as `preferredTarget` finds nothing, whatever the version. After a successful one without `--dry-run`, plain output: `Next: run "<cmd> init" in your project`; `<cmd>` is `d3n-swarm` when it is on `PATH` or this install wrote a shim into a folder on `PATH`, else `node "<bundle>/scripts/swarm.mjs"`. The closing line of the wizard names the same command.
- With `--local` in a folder without a git repository, also `Note: <folder> is not a git repository yet: run git init there first`.
- The text of `testCommandProblem` for a command that is not set starts its advice with `Run d3n-swarm init in a terminal, or set verify.test in …`. This is the one change of C-01 in plan 02, and its tests change with it.
