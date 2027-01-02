# agent-swarm

Multi-agent orchestration CLI and runtime hooks for **Antigravity (`agy`)**, **Claude Code (`claude`)**, **OpenAI Codex CLI (`codex`)**, and generic **`AGENTS.md`** repositories. Only Antigravity and Claude Code have been tried in real sessions; Codex CLI and generic are [experimental](#supported-harnesses).

[![CI](https://github.com/d3nhatv0lam/agent-swarm/actions/workflows/ci.yml/badge.svg)](https://github.com/d3nhatv0lam/agent-swarm/actions/workflows/ci.yml)
[![Version](https://img.shields.io/badge/version-0.10.3-blue.svg)](CHANGELOG.md)
[![Node](https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg)](package.json)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

`agent-swarm` keeps run state in `.swarm/current/run.json` and enforces file lanes, test verification, independent reviews, and publish gates through the `d3n-swarm` CLI and `PreToolUse`/`PostToolUse` hooks.

---

## Highlights

- Pure Node.js (`>= 22`) runtime with zero dependencies for `d3n-swarm` CLI and hooks (interactive setup wizard uses `@clack/prompts`).
- Sealed run state in `.swarm/current/run.json`, mutated only through tokenized `d3n-swarm` commands while hooks block direct edits to state, config, and bundle files.
- Two-tier parallel execution: per-task file and shell lane isolation inside a single plan (Tier 1), and isolated linked git worktrees for parallel `spec.json` groups (Tier 2).
- Four read-only reviewer roles (`spec`, `quality`, `security`, `ui`) that run after all tasks finish, prefer a different model from the builders, and bind verdicts to content fingerprints.
- Publish gate (Law #5) that blocks unauthorized pushes to protected branches, PR merges, package publishes, and deploys. It works between runs too, once the repository has a `.swarm/` folder (created by your first run or by adding `.swarm/config.json`).
- Configurable per-task and per-review retry caps in `.swarm/config.json` before stopping for human input.

---

## Supported Harnesses

| Harness | Flag | Tried in real sessions | Hooks & Guardrails | Parallel Task Pinning | Adapter Export |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Antigravity** | `agy` | Yes | `PreToolUse` + `PostToolUse` (`deny` / `force_ask`) | Auto-pinned via `PostToolUse` (`invoke_subagent`) | Native plugin bundle |
| **Claude Code** | `claude` | Yes | `PreToolUse` + `PostToolUse` (`deny` / `ask`) | Auto-pinned from the worker's first prompt | `.claude/agents/*.md`, skills, `settings.json` |
| **OpenAI Codex CLI** | `codex` | **No, experimental** | `PreToolUse` (stderr + `exit 2`) | `SWARM_TASK` / `SWARM_ROLE` env | `.codex/agents/*.toml`, `.agents/skills/`, `hooks.json` |
| **Generic** | `generic` | **No, experimental** | CLI gates via `d3n-swarm` | Manual via `d3n-swarm` | `AGENTS.md` block, `.agent-swarm/roles/*.md`, and skills in `.agent-swarm/*.md` |

- **Yes** means that real sessions were run, not that every feature was tried there. New features are usually tried on Claude Code first; for example, [`autonomy`](#hands-off-runs-autonomy) has not been tried on Antigravity.
- **Codex CLI** has automated tests only, with sample data written from its public documentation. Nobody has confirmed that its hooks block anything in a real session, so do not rely on them as protection yet.
- **Claude Code's `PowerShell` tool** is checked like `Bash`, on every system; after an update from 0.5.1 or older, restart open sessions. This has test input only: no live Windows session and no real PowerShell was run. The hook reads plain spellings and is not a sandbox.
- **Generic** has automated tests for the installer and the CLI only. No agent has been seen following the exported instructions, and there are no hooks to stop one that does not.

**Help wanted:** if you use Codex CLI or another agent that reads `AGENTS.md`, see [how to test a harness](CONTRIBUTING.md#testing-codex-cli-and-generic).

See [spec/HARNESS_MATRIX.md](spec/HARNESS_MATRIX.md) for wire formats, role binding, and live fixture capture (`scripts/hook-selftest.mjs`).

---

## Quick Start

### Prerequisites

- Node.js `>= 22`
- Git (in a repository with at least one commit)

> **Windows:** the CLI follows `core.autocrlf` from the Git for Windows system config, unless you set your own value. Up to 0.4.3 it ignored that setting and could report a fresh checkout as changed; there, run `git config --global core.autocrlf true`. Up to 0.4.3, `verify` could not start `npm` there. The test suite runs on Windows in CI; no live agent session has been tried there yet.

### Install

```bash
npx @d3nhatv0lam/agent-swarm
```

| Name | What it is |
| :--- | :--- |
| `npx @d3nhatv0lam/agent-swarm` | The installer. You need it once; see [all options](#installer-options) |
| `d3n-swarm` | The command in your terminal, including `d3n-swarm update` |
| `/agent-swarm` | The skill you type inside your agent to run a plan |

The setup wizard finds your agents, asks whether to install for one project or for all of them, and offers to put the `d3n-swarm` command on `PATH`. Accept that offer if you do not have the command yet. Later, [`d3n-swarm update`](#updating) is all you need.

Without questions:

```bash
# For one project
npx @d3nhatv0lam/agent-swarm --local --harness claude,codex --shim-dir ~/.local/bin -y

# For all projects (agy, claude, codex); Antigravity supports only this one
npx @d3nhatv0lam/agent-swarm --global --harness all --shim-dir ~/.local/bin -y
```

To pin a version, use `npx @d3nhatv0lam/agent-swarm@0.10.3`. `npm install -g @d3nhatv0lam/agent-swarm` followed by `agent-swarm` also works, but it needs npm's global `bin` folder on `PATH` and can leave you with two copies of `d3n-swarm`.

> **Installing directly from GitHub (pre-publish / bleeding edge):** Pass `--allow-git=all` on newer npm versions (`npm install -g --allow-git=all github:d3nhatv0lam/agent-swarm` or `npx --allow-git=all github:d3nhatv0lam/agent-swarm`), or clone locally and run `npm install && npm install -g .`.

Or paste this prompt into Antigravity, Claude Code, Codex CLI, or another coding agent inside your repository:

```text
Install @d3nhatv0lam/agent-swarm into this repository.
1. Check that Node.js >= 22 and git are available.
2. Run a non-interactive local install (auto-detects installed harnesses; pass --harness <claude|codex|generic> if needed; use --global instead of --local for Antigravity or if I asked for a global install):
   npx @d3nhatv0lam/agent-swarm --local --shim-dir ~/.local/bin -y
   (On Windows, omit --shim-dir or point it to a directory on PATH such as %APPDATA%\npm.)
3. Verify the setup with `d3n-swarm --help` and `d3n-swarm status` (or `node <bundle>/scripts/swarm.mjs status`, where `<bundle>` is the path the installer printed).
4. Report which harnesses, hooks, skills, and files were configured.
```

A local install puts agents, skills and hook settings in your project, and the bundle in `~/.agent-swarm/<project>-<hash>`, because `start` refuses a bundle that workers could edit. The hook settings contain that absolute path, and `start` needs a clean working tree, so:

- **Working alone:** commit the installed files.
- **In a team:** use `--global`. It puts nothing in the repository, so nobody commits a path that exists only on their machine; hooks with a missing path do not block anything.

If you move the project folder, run the `--local` install again. Folders in `~/.agent-swarm/` that belong to deleted or moved projects can be deleted.

If you already have a skill or agent with the same name as one of ours, the installer keeps your file and prints a warning. Files that agent-swarm installed are replaced on every install, including any edits you made to them.

Check that the CLI works:

```bash
d3n-swarm --help
d3n-swarm status
# or without --shim-dir:
node <bundle>/scripts/swarm.mjs --help
```

### Set up your project

After the install, run this once in your project, in a terminal:

```bash
d3n-swarm init
```

It asks at most a few questions: the test command (it suggests one for npm, pnpm, yarn, bun, Python, Cargo and Go), `autonomy`, and whether to [share the config](#sharing-the-config). A question is left out when the config or `.gitignore` already answers it. It then shows what it will write and asks you to confirm once:

- `.gitignore`: a rule for `.swarm`, and patterns for files that the tests generate, such as `__pycache__/`;
- `.swarm/config.example.jsonc`: a copy of [`spec/config.example.jsonc`](spec/config.example.jsonc);
- `.swarm/config.json`. Values that are already there stay; only missing keys are added.

It never runs the test command. Without a terminal, or with `--json`, it asks and writes nothing, only shows the proposal and exits with code 2. At the end, also when you do not confirm, it lists what is still missing, such as a first commit, the remote `origin` or a `gh` login, with the command for each.

### Updating

```bash
d3n-swarm update
```

It updates the CLI, hooks and skills to the latest npm version, for the harnesses you chose before. Then restart open agent sessions.

- It updates the project's local install, your global install, and the npm package if you installed with `npm install -g`, and it lists each one. From a linked worktree it updates the main checkout's local install, so commit the changed files there. It only warns about a local install in another worktree of the repository.
- If an update fails, fix the problem it shows and run it again. It installs again even when the version is current.
- It does not find an install made with `--dest`: run the installer again with the same options. Copies installed with pnpm, yarn or bun are updated with that tool.
- It refuses while a run exists in the repository or one of its worktrees. It cannot see runs in other repositories, so close those before you update a global install.
- Up to 0.3.0 this command does not exist. Run `npx @d3nhatv0lam/agent-swarm@latest --update` once instead. If you installed with `npm install -g`, also run `npm install -g @d3nhatv0lam/agent-swarm@latest`.

### Uninstalling

There is no command for it. Close or abort every run first. Remove the hooks before the bundle, because a hook without its script prints an error at each tool call. The files are in the project after a `--local` install, and in your home folder after a `--global` one:

1. **Hooks:** in `.claude/settings.json` or `.codex/hooks.json`, delete the entries whose command contains `hook-claude.mjs` or `hook-codex.mjs`. Keep all others.
2. **Our roles and skills:** delete the [roles](#roles-agentsmd) in `.claude/agents/` or `.codex/agents/`, and the [skills](#bundled-skills-skillsskillmd) in `.claude/skills/` or `.agents/skills/`. For Generic, delete `.agent-swarm/` and the agent-swarm block in `AGENTS.md`.
3. **Bundle:** delete `~/.agent-swarm/<project>-<hash>` (local), or `~/.agents/plugins/agent-swarm` or `~/.gemini/config/plugins/agent-swarm` (global).
4. **Command:** delete `d3n-swarm` in your `--shim-dir`. If you used `npm install -g`, run `npm uninstall -g @d3nhatv0lam/agent-swarm`.
5. **Project state:** delete `.swarm/` when you no longer need its config and archive.

You can install again at any time.

---

## Usage

### 1. With Slash Commands / Skills

Inside Antigravity, Claude Code, or Codex CLI, run the bundled skills in sequence:

```text
/d3n-brainstorm <describe your feature or architecture goal>
/d3n-plan-intake <path/to/design.md>
/agent-swarm <path/to/plan-dir>
```

`/d3n-brainstorm` asks for the business context first. After writing `design.md`, it starts one extra subagent per design, without asking, that did not see the interview and tries to disprove the design. If `Critical` findings change the design, a new subagent checks again, up to 3 in one session; then it asks you how to go on. A change you make at the approval, or your answer to a finding written as a question, also starts it again, within the same limit. The approval request lists open and rejected findings, and says when the challenge did not finish or was not independent (a harness without subagents re-reads the design itself). It costs extra tokens. It never blocks: you decide. If a session stops before approval, the next one runs the challenge again.

When a `design.md` exists, `/d3n-plan-intake` writes plans from it only if its status is `APPROVED`. With a `DRAFT` it goes back to `/d3n-brainstorm`, unless you say that you approve the design. When the status is missing or unknown, it asks you once.

The orchestrator validates the plan, starts a run, dispatches `test-agent`, `code-agent`, and `docs-agent` workers inside their file lanes (by default, code tasks wait for the tests of their criteria), checks that docs match the change, runs verification, invokes the reviewers, and writes handover notes and lessons before closing. After `close` it hands over to you, unless [`autonomy`](#hands-off-runs-autonomy) is `"auto"` or `"full"`. Once `docs/LESSONS.md` has 40 lessons, `close` also prints a reminder with the path of [`spec/DISTILL.md`](spec/DISTILL.md). It never blocks: the agent passes it on and distills only when you ask, and you approve the table of proposed actions before any edit.

#### Light mode

```text
/d3n-light <a clear request>
```

For a request that one session can hold, without a plan and without a run. The session writes code, tests and docs itself. One new subagent, which gets your request word for word and no summary, reviews the change and fixes what it finds. Then the session runs the tests again and reports, also what nobody checked. It commits only when you ask, or when [`autonomy`](#hands-off-runs-autonomy) is `"auto"` or `"full"`.

It protects less than a run:

| | Full swarm | Light mode |
| :--- | :--- | :--- |
| Push to a protected branch, merge, release, publish and deploy need you (the repo has `.swarm/`, the harness has hooks) | yes | yes |
| Writes to hook configs and the installed bundle are refused | yes | yes |
| `git reset --hard`, `git stash` and early commits are refused | yes | no, only the prompt says so |
| File lanes, read-only reviewers, no unplanned packages | yes | no |
| Goes on after a cut-off, keeps an archive and evidence of the reviews | yes | no |

**Start with this mode when the request is clear.** In the [tasks benchmark](benchmarks/tasks/README.md), with one run each, it passed as many hidden tests as the full swarm for about a quarter of the cost. Take the full swarm for long runs without supervision, or when you need the audit trail.

### 2. Direct CLI Lifecycle (`d3n-swarm`)

```bash
# 1. Validate plan (checks schema, overlapping globs, DAG cycles, and Open Questions)
d3n-swarm plan check <plan-dir>

# 2. Start run (returns a one-time --token; stored hashed on disk)
d3n-swarm start <plan-dir> --as <harness> --json

# 3. Start a task, print its brief (includes contractNotes and done testFiles), and mark done
d3n-swarm task start <task-id> --model <model> --token <token>
d3n-swarm task brief <task-id>
d3n-swarm task done <task-id> --token <token>

# 4. Run the test command and record run.verify
d3n-swarm verify --token <token>

# 5. Start independent reviews once all tasks are done
d3n-swarm review start <spec|quality|security|ui> --model <reviewer-model> --token <token>
# If a review fails, check the finding first. If it holds, reopen the task, fix it, re-verify, and re-review.
# A wrong behavior that no test catches gets its failing test first (reopen the test task before the code task).
# If it does not hold, start the review again without reopening a task. Do the same for INCONCLUSIVE
# if the reviewer can finish now; otherwise a human decides.
# After a fix, the repeated review covers only what changed; add --full to review everything again:
# d3n-swarm task reopen <task-id> --reason "<reason>" --token <token>

# 6. Close the run after writing handover.md and updating docs/LESSONS.md (prints the autonomy value; from 40 lessons, a reminder to distill them)
d3n-swarm close --token <token>
```

### 3. Parallel Multi-Plan Worktrees (`spec worktree`)

For multi-plan specs that define parallel `groups` in `spec.json`. Plans of a group keep their lessons in `handover.md`; add them to `docs/LESSONS.md` after the merge, because `verify-merge` refuses a file that two plans changed. With [`autonomy: "full"`](#full-the-run-does-not-stop-for-you), `verify-merge --apply` adds them itself, and both commands skip parked plans and the plans that wait for them.

```bash
# Create linked git worktrees outside the repo (default: ../.swarm-worktrees/...)
d3n-swarm spec worktree open <spec-dir> --group <group>

# Check live runs aggregated across all linked worktrees
d3n-swarm spec status <spec-dir>

# Dry-run merge conflict and cross-plan overlap checks (read-only)
d3n-swarm spec worktree verify-merge <spec-dir> --group <group> --into <target-branch>

# Merge sequentially and run integration tests (committed groups.<name>.merge, else autonomy)
d3n-swarm spec worktree verify-merge <spec-dir> --group <group> --into <target-branch> --apply

# Remove clean, closed worktrees
d3n-swarm spec worktree clean <spec-dir> --group <group>
```

`verify-merge --apply` takes its merge policy from the `spec.json` committed on the target branch:

1. If that file is missing or does not match the schema, lists a plan twice, or `groups` has a leftover or misspelled name that no plan uses, the policy is `manual`.
2. Otherwise `groups.<name>.merge` wins: `"manual"` asks you to type a confirmation in a terminal, `"auto"` merges without asking.
3. If the group sets no `merge`, [`autonomy`](#hands-off-runs-autonomy) in `.swarm/config.json` decides (default `manual`; `"auto"` and `"full"` merge without asking).

A typo in a plan's own `group` cannot be detected. It makes a separate group with no policy of its own, so `autonomy` decides for it. `--apply` into a protected branch is always refused.

After a group merge, `--apply` runs only `verify.test` from `.swarm/config.json`, or `npm test` when it is not set, never the plans' own `verify.test`. A repository without `npm test` must set `verify.test` in the config to merge groups.

If those tests fail or never finish, the merge stays on the branch, and `start` and `spec worktree open` refuse to build on it (`E_MERGE_UNVERIFIED`), with any `autonomy`. Commit a fix and run the same `verify-merge --apply` again, which repeats the tests, or reset the branch to before the merge. If the plan branches are gone, run the tests yourself and delete the record: `git for-each-ref refs/swarm` lists it, `git update-ref -d <record>` deletes it. The record stays in this clone, belongs to the branch name, and does not follow a rename or a copy that has new commits.

### 4. Human Controls (Interactive TTY)

Run these directly from your terminal when you need to intervene in an active run:

- `d3n-swarm pause` and `d3n-swarm resume [--as <harness>]`: pause a run to do side-work as the root orchestrator, then resume (`--as` is required when resuming an `ACTIVE` run).
- `d3n-swarm takeover --as <harness>`: rotate the ownership token to another harness or session.
- `d3n-swarm plan amend --reason "<text>" [--reset-task <id>...] --token <token>`: apply plan changes. Risky edits need your confirmation in a terminal, and the question lists what changes. `--reset-task` resets the retry counters of a blocked task. Without a human it works once per task and run, in every `autonomy` mode; a reset that you confirm does not count. Run it without `--token` in a terminal to confirm any amendment yourself: that also resets the review and reopen counts, which an amendment by the agent keeps. If the plan did not change, the reviews stay, and the next one can cover only what changed since; otherwise they are cleared.
- `d3n-swarm abort`: end and archive the active run.
- `d3n-swarm spec approve <spec-dir> [--retry <plan-id>]`: go on after an [`autonomy: "full"`](#full-the-run-does-not-stop-for-you) run halted or parked a plan.

### 5. New packages in a plan

A `code-agent` or `test-agent` can install packages during a run only when its task lists them in `packages`. Its `globs` must cover `package.json` and the lockfile:

```jsonc
{
  "id": "t-deps",
  "role": "code-agent",
  "globs": ["package.json", "package-lock.json"],
  "weight": "light",
  "deps": [],
  "acs": [],
  "packages": ["react", "vite@^7"]
}
```

- The plan names the packages, and you approve them with it; `start` itself asks nobody. A changed list needs a human in `plan amend`.
- It works with npm, pnpm, yarn and bun, in the repo root, for example `npm install react "vite@^7"`, spelled exactly as in the plan.
- Removing or updating packages, workspaces and other tools stay refused during a run. The exact rule is in [spec/TOOL_POLICY.md](spec/TOOL_POLICY.md#2-package-installs-during-a-run).
- **Install scripts of these packages may run, and the hook does not see what they do.** The package manager may hold them back: npm 12 blocks them unless `allowScripts` in `package.json` allows them.
- CLI versions up to 0.7.0 refuse a plan with `packages`.

---

## How It Works

```mermaid
flowchart LR
    P["1. Plan & Spec Check"] --> S["2. Start Run"]
    S --> E["3. Execute Tasks (Tier 1 / Tier 2)"]
    E --> V["4. Green Verify"]
    V --> R["5. Independent Reviews"]
    R -->|FAIL, finding holds| O["Reopen Task"]
    R -->|INCONCLUSIVE, or finding does not hold| R
    O --> E
    R -->|All PASS| C["6. Handover, Lessons & Close"]
```

- **Tier 1 (Intra-Plan Isolation):** Concurrent workers pin `sessionId -> taskId` from `# Task Brief: <id>` (or `SWARM_TASK`). File tools and shell writes are checked against the pinned task's globs. If two or more tasks of the same role run without a pinned `taskId`, hooks fail closed.
- **Tier 2 (Inter-Plan Worktrees):** `spec worktree` puts parallel `spec.json` groups into separate linked worktrees outside the repo. `verify-merge --apply` merges them under the [merge policy](#3-parallel-multi-plan-worktrees-spec-worktree) and always refuses protected branches (Law #5).

<details>
<summary><strong>CLI Reference (<code>d3n-swarm</code> &amp; Installer)</strong></summary>

#### `d3n-swarm` Commands

| Command | Description |
| :--- | :--- |
| `d3n-swarm --help` / `--version` | Show CLI usage summary or installed version |
| `d3n-swarm init [--json]` | [Set up a project](#set-up-your-project) in a terminal: writes `.gitignore`, `.swarm/config.example.jsonc` and `.swarm/config.json` after one confirmation, and lists the skills of each role and what is still missing. Without a terminal, or with `--json`, it only shows the proposal (`E_HUMAN_REQUIRED`, exit 2) |
| `d3n-swarm plan check <plan-dir>` | Validate `plan.json`, `plan.md`, globs, DAG cycles, and open questions. Warns (`ac-untested`) about acceptance criteria that no `test-agent` task covers, and (`code-before-tests`) about code tasks that do not wait for the tests of their criteria. For a task with `packages`, fails when its role is not `code-agent` or `test-agent` (`packages-role`), or its globs miss `package.json` or every lockfile (`packages-files`). Also warns (`no-test-command`) when the plan has no usable [test command](#test-command-and-generated-files), and still exits `0` |
| `d3n-swarm plan amend --reason "<text>" [--reset-task <id>...] --token <token>` | Amend an active plan (TTY confirmation required for risky changes) |
| `d3n-swarm plan amend --propose --reason "<text>" --model <model> [--effort <level>] --token <token>` | `full` only. Store the changed plan files as a proposal and return the `dispatch` for a `spec-reviewer` |
| `d3n-swarm plan amend --reviewed --token <token>` | `full` only. Apply the proposal after the reviewer wrote `PASS` with evidence |
| `d3n-swarm plan amend --discard --token <token>` | `full` only. Restore the approved plan files; the dropped text is saved in `.swarm/current/reviews/` |
| `d3n-swarm escalate --reason "<text>" --token <token>` | `full` only. Once per run: every retry cap rises by one, and blocked tasks can start again |
| `d3n-swarm halt <spec-dir> --reason "<text>"` | `full` only. Stop the spec until a human runs `spec approve` |
| `d3n-swarm park --reason "<text>" [--needs-human] --token <token>` | `full` only. Put a stuck plan aside: its files go to a local branch and the tree goes back to `HEAD`. Needs an `escalate` first, or `--needs-human`, and no running task |
| `d3n-swarm park <plan-dir> --reason "<text>"` | `full` only. Put aside a plan that has no run |
| `d3n-swarm settle <spec-dir> [--message "<text>"]` | `full` only. Commit a closed or parked plan when the files are provably the right ones; otherwise halt |
| `d3n-swarm finish <spec-dir\|plan-dir> [--json]` | `full` only. Final test, push and draft PR; merge and release if the config says so and you confirm. See [`finish`](#finish-the-end-of-a-full-run) |
| `d3n-swarm auto <spec-dir> --as claude [--max-hours <n>] [--max-sessions <n>] [--max-stalled <n>] [--json]` | `full` only, in a terminal. Starts one Claude Code session after the other until the spec is done or a limit is reached, then runs `finish`. See [`auto`](#d3n-swarm-auto-work-on-a-spec-without-you) |
| `d3n-swarm spec approve <spec-dir> [--retry <plan-id>]` | Terminal only. Accept what differs from the baseline and clear a halt; `--retry` also un-parks a plan |
| `d3n-swarm spec check <spec-dir>` | Validate `spec.json` and all member plans. Warns (`group-unused`) about a name in `groups` that no plan uses, because every group then needs a human to merge it |
| `d3n-swarm spec status <spec-dir>` | Compute plan waves and aggregate live runs across linked worktrees. A parked plan shows as `PARKED`, and the plans that need it as `BLOCKED` |
| `d3n-swarm spec worktree open <spec-dir> --group <group> [--base <ref>] [--dir <path>]` | Create linked worktrees for a parallel `spec.json` group. With `full`, it skips parked and blocked members (listed in `skipped`), makes only the missing worktrees and returns only those |
| `d3n-swarm spec worktree list <spec-dir> [--group <group>]` | List worktrees, branches, run status, and dirty state for a spec |
| `d3n-swarm spec worktree verify-merge <spec-dir> --group <group> [--into <branch>] [--apply]` | Check merge conflicts and cross-plan overlaps; optionally merge (under the [merge policy](#3-parallel-multi-plan-worktrees-spec-worktree)) and run tests. With `full`, it skips parked and blocked members, and `--apply` also commits their parked handovers and the lessons of the merged plans |
| `d3n-swarm spec worktree clean <spec-dir> --group <group>\|--plan <id> [--delete-branches]` | Remove clean, closed worktrees (and optionally delete their branches) |
| `d3n-swarm start <plan-dir> --as <harness> [--json]` | Create `.swarm/current/run.json` and return a one-time `--token`. With `full`, also `guide`, the path of [`spec/AUTONOMY_FULL.md`](spec/AUTONOMY_FULL.md). Refuses (`E_PLAN_INVALID`, `No usable test command`) and writes nothing when there is no usable [test command](#test-command-and-generated-files) |
| `d3n-swarm status [--json]` | Show active run state, `headMoved`, and `planChanged` |
| `d3n-swarm task start <id> --model <model> [--effort <level>] --token <token>` | Mark a task `running` and check its dependency and retry gates. With `full`, after `escalate`, it can warn `model-reused` |
| `d3n-swarm task brief <id>` | Print the task brief with `contractNotes`, completed `testFiles`, and any configured `skills` |
| `d3n-swarm task done <id> --token <token>` | Lock `task.files` and unlock dependent tasks |
| `d3n-swarm task fail <id> --exit <quota\|model-unavailable\|error> --token <token>` | Record a task failure (quota/model-unavailable and error exits use separate caps). With `full`, a task that becomes `blocked` gets a `hint` with the next command |
| `d3n-swarm task reopen <id> [--reason "<text>"] --token <token>` | Reopen a `done` task after a failed review (checked against `maxReopens`; once `spec` has passed, it waits for the verdicts of the other required reviews) |
| `d3n-swarm try -- <program> [args]` | Run one command in a throwaway copy of the repo, for 100 seconds at most; works without a run too. Reviewers use it to run the program. Ignored files are not copied, `node_modules` is linked. It is no sandbox: see [the tool policy](spec/TOOL_POLICY.md) |
| `d3n-swarm verify --token <token>` | Run the [test command](#test-command-and-generated-files) and save `run.verify`. A run that does not pass exits with `1` and also shows why: a program that did not start, the files that the tests changed (20 at most, with a hint), and the last 10 lines of the log. With `--json`: `changedFiles`, `changedCount` and `startError` |
| `d3n-swarm review start <spec\|quality\|security\|ui> --model <model> [--effort <level>] [--full] --token <token>` | Start a read-only review after all tasks are `done` with model diversity checks. Returns `dispatch` (model and effort), `scope` (a repeated review lists only the files changed since the last one, unless `--full` is given), and any configured `skills` |
| `d3n-swarm close --token <token>` | Verify reviews, `handover.md`, and `docs/LESSONS.md`, then archive the run and return `autonomy` and `lessons` (the number of lessons), plus from 40 up `distill`, the path of `spec/DISTILL.md`, which never blocks. A `PASS` without an `Evidence:` list is refused (`MISSING_EVIDENCE`) |
| `d3n-swarm update` | [Update](#updating) the CLI, hooks and skills to the latest npm version. Refused while a run exists |
| `d3n-swarm pause` / `resume [--as <harness>]` / `takeover --as <harness>` / `abort` | Controls for pausing, resuming, transferring, or aborting a run. They ask in a terminal, except `resume --as` of an active run by the same harness. `resume` returns a new token, `running`, `reviews` (started, no verdict), `proposal`, `planChanged`, `parking`, and with `full` also `guide` |

#### Installer Options

For `npx @d3nhatv0lam/agent-swarm` (or `agent-swarm` after `npm install -g`). It has no subcommands.

| Flag | Description |
| :--- | :--- |
| `--update` | Re-apply the saved installation with this package's version. [`d3n-swarm update`](#updating) downloads the latest version and does this for you |
| `--local` / `-g, --global` | Install for one project (bundle in `~/.agent-swarm/`) or for your user (global plugin directory) |
| `--harness <csv\|all>` | Select harnesses: `agy` (global only), `claude`, `codex`, `generic` (local only), or `all` |
| `--shim-dir <dir>` | Write a `d3n-swarm` executable shim into `<dir>` |
| `--project <dir>` | Target project directory for local install (default: current directory) |
| `--source <dir>` / `--dest <dir>` | Override the bundle source or destination directory (`--dest` must be outside the project and its git repository, and new, empty or an earlier agent-swarm bundle; the two default global bundle folders are always accepted as a location) |
| `--clean-loose-skills` | Remove loose bundled skills under `.agents/skills/` before exporting |
| `--no-gitignore` | Skip adding `.swarm/` to `<project>/.gitignore`. A file with its own rule for `.swarm` is [left alone](#sharing-the-config) anyway |
| `--run-tests` | Run source repository tests before promoting the bundle |
| `--dry-run` / `--json` / `-y, --yes` | Preview without writing, output JSON, or run non-interactively |

Every install and update, also `--global` and `--dry-run`, stops with exit code 2 while a run exists in the project (`--project`, or the current folder) or in any worktree of its repository. It also stops when git cannot list the worktrees, except when git reports "not a git repository" or is not installed. It does not see runs in other repositories.

</details>

---

## Configuration & Model Routing

Optional per-repository settings go in `.swarm/config.json`. An agent may propose a change to this file, and you approve it; see [Changing the config through an agent](#changing-the-config-through-an-agent). [`d3n-swarm init`](#set-up-your-project) writes a first one. [`spec/config.example.jsonc`](spec/config.example.jsonc) explains every key.

```json
{
  "schema": "d3n-swarm/config@1",
  "defaultBranch": "main",
  "autonomy": "manual",
  "verify": {
    "test": ["npm", "test"],
    "timeoutSec": 900
  },
  "uiGlobs": ["src/**/*.css", "src/**/*.tsx", "src/**/*.vue"],
  "publish": {
    "mode": "pr-only",
    "protectedBranches": ["main", "master"]
  },
  "retries": {
    "maxAttempts": 2,
    "maxReopens": 2,
    "maxReviewStarts": 3,
    "maxQuotaRetries": 6
  },
  "models": {
    "reviewer": [
      { "model": "agy:gemini-*carbon", "effort": "high" },
      { "model": "claude:opus", "effort": "high" }
    ]
  },
  "commands": {
    "wrappers": ["abc", "abc run"],
    "readOnly": { "spec-reviewer": ["jq"] }
  },
  "worktree": {
    "dir": "../.swarm-worktrees",
    "bootstrap": ["npm", "ci"],
    "copyFiles": [".env.local"]
  },
  "skills": {
    "code-agent": ["agent-skills/systematic-debugging"]
  }
}
```

- `autonomy`: `"manual"` (default), `"auto"` or `"full"`. See [Hands-off runs](#hands-off-runs-autonomy). Versions up to 0.7.2 refuse a config with `"full"`.
- `publish.mode`: `"pr-only"` (default) asks the human when idle and denies during an active run for protected branch pushes, merges, publishes, and deploys. Codex CLI cannot ask, so it denies when idle too. `"allow"` lets idle publish pass, but with `autonomy: "full"` the hook counts it as `"pr-only"`; there `"allow"` only lets [`finish`](#finish-the-end-of-a-full-run) merge and release. Setting `AGENT_SWARM_ALLOW_PUBLISH=1` in the human's shell also allows idle publish.
- `publish.protectedBranches`: branch names or patterns such as `release/*` (`*` stops at `/`, `**` does not). The hook guards pushes to them, and `start`, `spec worktree open` and `verify-merge --apply` refuse them, also with `autonomy: "auto"` or `"full"`: hands-off runs work on a feature branch. For the hook, your list replaces the default `main` and `master`, so repeat them; `defaultBranch` is always protected.
- `finish`: how far [`d3n-swarm finish`](#finish-the-end-of-a-full-run) goes with `autonomy: "full"`: `level`, `mergeMethod`, `checks`, `release`, `guardedFiles`.
- `retries`: Independent caps per task (`maxAttempts`, `maxReopens`, `maxQuotaRetries`) and per review kind (`maxReviewStarts`). Hitting a cap returns `E_ATTEMPTS_EXHAUSTED` until a human runs `plan amend` without `--token` (review and reopen caps) or `abort`. A blocked task (`maxAttempts`, `maxQuotaRetries`) also needs `--reset-task <id>`, which the orchestrator can run without you once per task and run. With `autonomy: "full"` it first uses `escalate` (once per run), then parks the plan.
- `models`: your own lists for `light`, `normal`, `heavy` and `reviewer`. Each list you give replaces that list in the bundle's [`models.json`](models.json); `models` in a `plan.json` wins over both. See [Model lists](#model-lists).
- `commands.wrappers`: tools that run another command, such as `abc git push`. The hook skips them and checks the real command. It refuses names it already checks, such as `git` or `npm`. An option with a separate value must be part of the entry (`"abc -c f"`). For reviewers only the exact entry is skipped, and it must be followed by one plain command. Characters such as `|`, `;`, `>` and `$` are refused there even in quotes (`abc rg "a|b"`), because some wrappers pass the text to a shell. A wrapper that renames commands (`abc del` for `rm`) cannot be recognized.
- `commands.readOnly`: extra commands for `spec-reviewer`, `quality-reviewer`, `security-agent` or `ui-agent`, matched by whole words. **The hook cannot tell whether a program it does not know writes files:** adding `node` or `npm test` lets that reviewer change the repo. Reviewers can run these commands only inside the repo and outside `.swarm/`. The four read-only roles can already run plain reading commands (`cat`, `ls`, `grep`, `rg`, `git grep`, `head`, `tail`, `wc` and [a few more](spec/TOOL_POLICY.md)) inside the repo and the installed bundle, so add only other commands. An entry such as `cat` here lifts that path limit for the role.
- `skills`: optional map from role (`code-agent`, `test-agent`, `docs-agent`, `spec-reviewer`, `quality-reviewer`, `security-agent`, `ui-agent`) to relative folder paths in the repo. See [Skills per role](#skills-per-role-skills).

### Test command and generated files

The test command is `verify.test` of `plan.json`, else of `.swarm/config.json`, else `npm test`. `start` refuses a run that has no usable one:

- A command whose program is a bare name, such as `pytest`, needs that program on `PATH`. A path, such as `.venv/bin/python`, is not checked.
- Without `verify.test`, `npm` must be on `PATH`. Also, `package.json` in the repo root needs a test script, or a task of the plan must own `package.json`.

`verify` does not pass when the tests change files. Make git ignore what the tests generate, such as `__pycache__/`, and commit that before `start`. When a run is already open:

- You can add the pattern to the exclude file of git (`git rev-parse --git-path info/exclude` prints its path). After `close`, move it to `.gitignore`.
- A change of `.gitignore` during the run is out of scope unless a task owns it.
- If a done task recorded such a file, also run `task reopen <id>` and finish that task again.
- If the tests change tracked files, such as snapshots, the task that owns them must update them first. Or change the test command with `plan amend`.

With [`full`](#full-the-run-does-not-stop-for-you), the agent proposes an amendment with a new task for `.gitignore`.

### Sharing the config

A local install adds `.swarm/` to `.gitignore`. To commit `.swarm/config.json`, the rules must be these two lines:

```gitignore
.swarm/*
!.swarm/config.json
```

[`d3n-swarm init`](#set-up-your-project) asks whether to share the config and writes these two lines for you. It asks only when there is no config file yet and `.gitignore` has no other rule for `.swarm` than one for the whole folder. Otherwise, edit `.gitignore` yourself.

The installer leaves a `.gitignore` with its own rule for `.swarm` as it is. After a local install, it warns when git then does not ignore `.swarm/current/`, `.swarm/archive/` or `.swarm/auto/`.

> **Risk:** the config holds rights of agents, such as `autonomy` and `publish.mode`. Once it is committed, a pull or a branch switch can change them.

### Skills per role (`skills`)

`skills` lists relative folder paths in the repository for each worker or reviewer role. `task brief` includes them for workers, and `review start` hands them to reviewers in a file under `.swarm/current/`.

`d3n-swarm init` shows the skills of each role, built-in and configured. `init` and `start` also name a skill folder in `agent-skills/` that no role lists.

A skill that cannot be found does not stop the run: `start` warns, and the brief or `review start` lists it as missing. A reviewer also does not get a skill whose files changed during the run. `review start` also names the unchanged skills of the workers (`workers`), so that a reviewer does not report what such a skill asks for as unrequested. Next to the list, agents are told that their role, the brief and the plan win over a skill.

To copy a skill from [`obra/superpowers`](https://github.com/obra/superpowers):

1. Clone `https://github.com/obra/superpowers` outside your repository.
2. Copy the skill folder into `agent-skills/` with symlinks dereferenced:
   ```bash
   mkdir -p agent-skills
   cp -RL ../superpowers/skills/systematic-debugging agent-skills/systematic-debugging
   ```
3. Read the copied `SKILL.md` and any files it references, then commit `agent-skills/systematic-debugging`.
4. List `"agent-skills/systematic-debugging"` under the desired role in `.swarm/config.json`.

Limits to keep in mind:

- References to other skills (such as `superpowers:<name>`) are not resolved automatically.
- `.agents/skills/` and `.claude/skills/` are loaded by harnesses for every role, so keep role-specific skills in a separate folder like `agent-skills/`.
- An ignored folder is not checked for changes by `review start`, so a worker that can write there could edit its own skill unseen. Commit the skills.
- Scripts inside a skill folder get no extra permission from `skills`.
- Versions up to 0.6.0 refuse a config with `skills`, so update every install first.

### Hands-off runs (`autonomy`)

`autonomy` says what the orchestrator does after a successful `close`. `close` reads it each time, so switching back to `"manual"` takes effect at the next `close`.

- **`"manual"`** (default, also when the key is missing): the agent hands over to you. You commit, push and open the PR.
- **`"full"`**: like `"auto"`, but the run also does not stop for you when a plan is stuck. See [`full`](#full-the-run-does-not-stop-for-you).
- **`"auto"`**: the orchestrator does this without asking:
  1. Commits everything outside `.swarm/` after each plan. This includes edits you make in that checkout while it runs.
  2. Given a spec directory, runs every `READY` plan. It merges parallel groups with `verify-merge --apply` and then adds their lessons to `docs/LESSONS.md`. Given a plan directory, it runs only that plan, and stops after the commit if the plan is in a parallel group.
  3. Runs the tests on the last commit.
  4. Pushes the feature branch and opens a **draft** PR, or updates the branch's open draft PR with a comment. The PR says that the run was hands-off.

It needs a remote named `origin` and a logged-in `gh`. It starts from plans you already have; it does not approve a design for you. Apart from the merge default, the flow is instructions to the agent, not code.

It has been tried live on Claude Code only, with very small plans and a fake `gh`: `manual`, two plans in sequence, a parallel group (its plans ran one after the other), resuming from a prepared state where a group was committed but not merged or merged with failing tests, and a failing pre-commit hook. Not tried yet: Antigravity and Codex CLI, a branch with a ready PR, a repo without a remote, a group with `"merge": "manual"`, and a session that dies after the last commit.

**What `auto` never does:**
- Commit or push in a worktree while a run exists there. In a parallel group, one plan can be committed while another still runs in its own worktree. Workers and reviewers never commit or push.
- Merge a PR, create a release, publish, deploy, or push to a protected branch. `publish.mode` controls what the hook does with these; `"auto"` does not change it (`"full"` does).
- Force-push, commit with `--no-verify`, or open a ready PR.
- Skip a review, `verify`, scope check or retry cap.

**It stops and reports to you** when:
- a retry cap is reached, a review stays `INCONCLUSIVE`, or a plan amendment needs you;
- `close` keeps refusing, the commit fails, or the tree is still dirty after it;
- `verify-merge` refuses (also for a `manual` group), or tests fail after a merge or at the end;
- the branch already has a PR that is ready for review;
- the push is rejected, or the hook asks or denies;
- there is no remote, `gh` is missing or not logged in, or the repository does not support draft PRs;
- a new session finds a plan that was closed but never committed, or a dirty group worktree with no run. It asks you, because nothing proves that the files are still the reviewed ones.

**Risks before you turn it on:**
- **Code you have not read leaves your machine.** Reviews do not guarantee that a secret is caught.
- On a public repository, the pushed branch and the draft PR are public.
- A whole spec can use much quota before you look. The only limits are the retry caps.
- **On Antigravity with `--dangerously-skip-permissions`, an agent could turn `auto` on without you seeing the question**, and the same holds for `full` (see [below](#changing-the-config-through-an-agent)).

#### `full`: the run does not stop for you

> **Warning: code that nobody has read leaves your machine**, as a pushed feature branch and a draft PR. On a public repository both are public. The risks listed above for `auto` apply too.

`"full"` is new. It was tried with live Claude Code sessions on Linux in small temporary repositories: a plan at its retry cap, a session that died inside a task, a rejected amendment and a half-open parallel group. `finish` was tried on Linux with one small private GitHub repository and real GitHub Actions, including a merge and a release that were confirmed in code, not typed in a terminal. Not tried: Windows, macOS, Codex CLI, Antigravity, merge queues and auto-merge, and large specs.

The agent follows [`spec/AUTONOMY_FULL.md`](spec/AUTONOMY_FULL.md). Where `"auto"` would stop and ask you, it does this:

| Problem | Next step |
| :--- | :--- |
| A retry cap is reached, or `close` keeps refusing | `escalate`: one more round, once per run. If that fails, park the plan |
| A plan or contract must change | A `spec-reviewer` judges the change (`plan amend --propose`, then `--reviewed` or `--discard`) |
| Only a human can help | Park the plan and go on with the plans that do not need it |
| A plan is closed or parked | `settle` commits it |
| Going on could lose work, or later plans would build on a problem | `halt` the spec and report |

At the end the agent runs [`d3n-swarm finish`](#finish-the-end-of-a-full-run). It runs a final test, pushes the feature branch and opens or updates a draft PR. For an agent the run ends there. The title starts with `[incomplete]` when not every plan is closed. When no plan is closed, nothing is pushed.

These are instructions to the agent. In a session that you start yourself, nothing restarts a session that dies or runs out of quota, and the harness or the hook can still ask you a question; then the run waits. [`d3n-swarm auto`](#d3n-swarm-auto-work-on-a-spec-without-you) starts new sessions for you, and its sessions never ask.

**Hard limits.** No agent or reviewer may:

- change or remove an acceptance criterion or invariant (adding one is allowed);
- remove a required review or a contract, or change a contract that a closed plan or another plan of the same group uses;
- change `verify`, `models` or `packages` of an approved plan;
- merge into a protected branch, merge a PR, create a release, publish or deploy.

Only [`finish`](#finish-the-end-of-a-full-run) merges and releases, and only after you confirm in a terminal, either for `finish` or at the start of [`auto`](#d3n-swarm-auto-work-on-a-spec-without-you).

The CLI and the hook check these, but they are not a sandbox, and there are [known gaps](docs/BACKLOG.md). `AGENT_SWARM_ALLOW_PUBLISH=1` in your shell still lets publish commands pass between runs.

With `"full"`, the hook also does this:

- A command that starts with an entry of `finish.release`, and `gh workflow run`, count as a release. A main session that can ask asks you. Otherwise the command is denied. During a run it is always denied.
- `git stash` with `-u` or `-a` (also `--include-untracked`, `--all`) and a forced `git clean` are denied. They can take away the baseline.

In every `autonomy` mode, removing or moving the `.swarm` folder of any checkout is denied.

**Do not edit while it runs.** The first `start` of a spec saves a baseline of the spec, its plans and contracts in `.swarm/auto/` of the primary checkout. A later change that did not go through an accepted amendment halts the spec. A spec with several plans needs a `spec.json`.

**Coming back.** Read the report and the draft PR.

- A parked plan has its reason in `plans/<id>/handover.md`. Its files are in the local branch `swarm-parked/<specId>/<runId>` (a plan that never ran has none). The agent is told never to push that branch. Do not push it blindly: it can hold files that the run stopped ignoring, such as `.env`.
- After a halt, or to try a parked plan again, run this in a terminal. It lists what differs, and you type the spec folder name to accept it:

```bash
d3n-swarm spec approve <spec-dir>                      # accept the differences and clear the halt
d3n-swarm spec approve <spec-dir> --retry <plan-id>    # also make a parked plan READY again
```

`--retry` removes the parked handover in a commit; the old work stays in the parked branch. For a plan of a group, it also removes that plan's worktree and branch, including ignored files in the worktree, and refuses when they hold more than the handover. Then start the agent again.

| Error | Rule | Meaning |
| :--- | :--- | :--- |
| `E_BASELINE_CHANGED` | R-043 | The spec, a plan, a contract or a plan outcome differs from the baseline. The spec is halted |
| `E_SPEC_HALTED` | R-044 | The spec waits for a human |
| `E_PLAN_PARKED` | R-045 | The plan is parked; take another one, or use `spec approve --retry` |
| `E_UNATTENDED_BLOCKED` | R-046 | `finish` or `auto` cannot go on; the `reason` says why, for example `test-failed`, `gh-auth` or `claude-missing` |

##### `finish`: the end of a `full` run

```bash
d3n-swarm finish <spec-dir>    # the whole spec
d3n-swarm finish <plan-dir>    # one plan only: never more than a draft PR
```

Run it on the feature branch, with a clean tree and no run. Every plan you name must be closed or parked, or blocked by a parked one, and at least one must be closed. It works only with `autonomy: "full"` and a GitHub repository, with a remote `origin` and a logged-in `gh`.

It runs the final test: `verify.test` from the config, else the `verify.test` of the closed plans, else `npm test`. Then it pushes the branch and opens or updates the draft PR.

A new PR goes into `defaultBranch` of the config, or else into the default branch that GitHub reports. `finish` refuses to run on the default branch that GitHub reports. When [`auto`](#d3n-swarm-auto-work-on-a-spec-without-you) calls `finish`, it merges only into `defaultBranch`, or else GitHub's default branch.

It can also merge the PR and release. You turn that on in `.swarm/config.json`:

```json
{
  "schema": "d3n-swarm/config@1",
  "autonomy": "full",
  "publish": { "mode": "allow" },
  "finish": {
    "level": "release",
    "mergeMethod": "squash",
    "checks": ["Test (ubuntu-latest, Node 22)"],
    "release": [["npm", "run", "release"]],
    "guardedFiles": ["scripts/release/**"]
  }
}
```

| `finish` key | Meaning |
| :--- | :--- |
| `level` | `"draft-pr"` (default), `"merge"` or `"release"` |
| `mergeMethod` | `"squash"` (default), `"merge"` or `"rebase"` |
| `checks` | Exact names of the GitHub checks that must be green. With an empty list, nothing is merged |
| `release` | Commands as argument lists. They run in order, at the merge commit. With an empty list, `"release"` only merges |
| `guardedFiles` | Globs. If the PR would merge a change of such a file, `finish` stops at the draft PR |

It merges only when all of this holds:

- `publish.mode` is `"allow"`.
- All plans of the spec are closed, and you gave the spec folder, not a plan folder.
- The config is unchanged since the baseline.
- Every commit since the start was recorded by `settle`, `verify-merge` or `spec approve`.
- No workflow or action under `.github/`, no `scripts` of a `package.json` and no file in `guardedFiles` changed. This counts what the PR merges (since its merge base with the base branch) and everything since the start of the spec.
- With `level: "release"`, no release command starts with `git`.
- You type the spec folder name in a terminal, for `finish` or at the start of [`auto`](#d3n-swarm-auto-work-on-a-spec-without-you). An agent has no terminal, so it stops at the draft PR.
- Every check in `checks` is green for exactly the pushed commit. It waits up to 60 minutes.

Otherwise it stops at the draft PR and names the reasons in `lowered`.

> **Warning:** with `merge` or `release`, code that no human read reaches your main branch or the public.

- **Release commands run at most once per spec.** After a failure, or a release that was cut off, do the rest by hand. `finish` never runs them again.
- Release commands run in a new temporary worktree. It has only committed files and what `worktree.bootstrap` makes. `worktree.copyFiles` is not copied. Each command has 30 minutes.
- A release command must not start with `git`.
- `checks` must run on draft PRs. A workflow that skips drafts never becomes green.
- A release always needs green checks, also when you merged the PR yourself. They count on the tested commit. If the base branch moved, the merged files were not tested, so they must be green on the merge commit. Without CI on the main branch it then stops after the merge.

It is safe to run `finish` again. If you merged the PR yourself, it goes on to the release, when you confirm and the checks are green. It refuses a PR that someone else closed or marked ready. A PR that `finish` marked ready goes back to a draft when a later call may not merge it.

##### `d3n-swarm auto`: work on a spec without you

The watcher is a small process without a model. It starts a Claude Code session (`claude -p "/agent-swarm <spec-dir>"`, permission mode `auto`), commits a closed or parked plan that the session left behind, and starts the next one. When every plan is closed, parked or blocked by a parked one, it runs `finish`. It reads the state from the repo, not from what a session says.

It is new. It had three live runs, on Linux, with Haiku as the orchestrator: each with a spec of two small plans in a private GitHub repository. In the first, the session was killed while it called `finish`, and the watcher finished the work. In the second, it was killed during a review of the first plan; a new session resumed the run at that review and both plans were closed. In the third, it was killed in a code task, just after the files were written; a new session gave the task to a new worker, which kept them. All three ended with a draft PR, green CI, a merge and one harmless release command. Not seen live: a half-written file, Ctrl-C, a real quota refusal, macOS and large specs.

```bash
tmux
d3n-swarm auto <spec-dir> --as claude    # then type the spec folder name
```

It needs Claude Code (no other harness), Linux (macOS was not tried; Windows is refused), `autonomy: "full"`, the primary checkout on a feature branch, `claude` on `PATH` and logged in, and a logged-in `gh`. Before the first session it ends the sessions that earlier watchers left behind, of every spec in this checkout (not without a terminal), checks the repo and shows the spec, the branches, the `finish` level, the release commands and the limits. It starts only after you type the folder name of the spec. For a spec without a baseline it then runs the tests once: `verify.test` from the config, else those of the closed plans, else `npm test`. If the branch changes after your confirmation, it ends with exit code 2 (`E_BAD_BASE`). A halt that the summary shows is removed after your confirmation (for a spec without a baseline, only once these tests have passed), but only when no file or plan outcome differs from the baseline; otherwise use `spec approve`.

| Flag | Default | Largest | Ends the work when |
| :--- | :--- | :--- | :--- |
| `--max-hours` | 24 | 168 | that much time has passed by the clock; a running session is stopped |
| `--max-sessions` | 10 | 100 | that many sessions have run |
| `--max-stalled` | 3 | 20 | that many sessions in a row closed or parked no plan, finished no task and wrote no verdict |

**Quota.** When the quota is used up, it waits until two minutes after the reset time and goes on. Without a usable reset time it retries after 15, 30, then every 60 minutes. If the quota returns only after the time limit, it ends. A session that was refused before any work is not counted. When paid extra usage begins, it stops the session and waits in the same way.

**Stop and go on.** Ctrl-C, `SIGTERM` or closing the terminal ends the running session and the final test and writes the report; a release that has begun is finished first. Run the same command to go on. A signal, also one during a `gh` or `git` call, stops the merge or release that would come next. Before the merge the PR becomes a draft again. A signal or the time limit between the merge and the release starts no release: `finish` reaches `merge` with `deadline` in `lowered`, and a later `finish` in a terminal or a new `auto` releases.

| Exit code | Meaning |
| :--- | :--- |
| `0` | `finish` ran. It can still have stopped below its level (`lowered`) |
| `2` | A halt, a refusal, or a `finish` that refused |
| `3` | A limit or the quota ended the work |
| `64` | Wrong usage, also another `--as` value and Windows |
| `73` | Another `d3n-swarm` process works in this checkout, on this spec or another one |
| `130` | Stopped by a signal |

An unexpected error exits with `1`. The report `report.md` and the logs of `auto` and `finish` (`session-<n>.ndjson`, `session-<n>.err`, `start-test.log`, `finish-*.log`) are in `.swarm/auto/<spec folder>/`, readable only by you. The report ends with the next command to run.

> **Risks:**
> - Sessions run for hours without a person and use the quota of your account.
> - **Turn off paid extra usage** in your Claude account. `auto` notices it only after it has begun.
> - With `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` set, the sessions may be billed to that key, and `auto` cannot see that. The summary warns.
> - With `finish.level` `merge` or `release`, it merges and releases without a further question after the start.
> - A computer that sleeps for more than an hour makes a running session look silent. It is stopped, and another one starts if the limits allow.
> - Do not commit or edit files in the repo while it runs.

### Model lists

Each list names models in order of preference. The orchestrator uses the first one that is available, and `task start` and `review start` refuse models that are not in the list.

`*` stands for a version, so a new release needs no edit: `agy:gemini-*neon` matches `gemini-4-neon`. On Antigravity, the orchestrator runs `agy models` to see what your account offers, so the same lists work after you switch accounts. A completely new model family must be added by hand, because `agy models` does not say how strong a model is. `claude:opus` and `claude:sonnet` always mean the latest version.

**Kimi, DeepSeek and other providers** can work through Claude Code when they offer an Anthropic-compatible endpoint. Set the variables from their guide ([Kimi](https://www.kimi.com/code/docs/en/third-party-tools/claude-code.html), [DeepSeek](https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code/)) before you start Claude Code. We have not tested this. Two things to know:
- The run still records `claude:opus` or `claude:sonnet`, not the real model.
- If both names point to the same model, the check that the reviewer differs from the builder cannot notice it.

### Changing the config through an agent

Ask the agent for the change. When no run is active, the hook checks the new content and asks you, naming every setting that changes. A change too long to show in full is denied.

| Harness | What happens |
| :--- | :--- |
| Claude Code | You approve or refuse in the prompt. Denied in `bypassPermissions` and `dontAsk` modes. |
| Antigravity | Same prompt, but not yet checked in an interactive session. **With `--dangerously-skip-permissions`, Antigravity approves it without showing it,** and the hook cannot detect that, so an agent could change `publish.mode`, or set `autonomy` to `"auto"` or `"full"`, unseen. |
| Codex CLI | Its hooks cannot ask, so the edit is denied and the agent prints the JSON for you to paste. |
| Generic | No hooks, so nothing is blocked or asked. |

Agents cannot change the config during a run, through a shell command, from a subagent, or in another checkout or worktree. You can edit it by hand at any time; new model lists apply to the next `task start` or `review start`.

---

## What's Inside

### Roles (`agents/*.md`)

| Role | Access | Responsibility |
| :--- | :--- | :--- |
| `orchestrator` | State & spec only | Plans, dispatches tasks and reviews, holds `--token` |
| `code-agent` | Task globs | Implements production and UI code within its assigned lane |
| `test-agent` | Test globs | Writes spec-first tests and checks acceptance criteria |
| `docs-agent` | Doc globs (no shell) | Updates README, guides, and CHANGELOG against source |
| `spec-reviewer` | Read-only | Audits diffs against plan acceptance criteria (`reviews/spec.md`) |
| `quality-reviewer` | Read-only | Audits maintainability, edge cases, and test strength (`reviews/quality.md`) |
| `security-agent` | Read-only | Traces untrusted inputs to sinks (`reviews/security.md`) |
| `ui-agent` | Read-only | Compares the screen with the approved screen map, checks layout, contrast, responsiveness, and console errors (`reviews/ui.md`) |

### Bundled Skills (`skills/*/SKILL.md`)

| Skill | Purpose |
| :--- | :--- |
| `d3n-brainstorm` | Business context and design interview, 6-dimension audit, ADRs, `design.md`, and a challenge of the design by a subagent |
| `d3n-plan-intake` | Turns designs into `contracts.md` and validated execution plans (`plan.json` + `plan.md`) |
| `agent-swarm` | Runs a `READY` plan end-to-end through `d3n-swarm` |
| `d3n-light` | Light mode: build, one review by a fresh subagent that also fixes, proof. See [Light mode](#light-mode) |
| `d3n-nfr-audit` | NFR, scale, pagination, and hot-path budget audit |
| `d3n-ui-audit` | UI/UX edge-case, accessibility, and latency budget audit |
| `d3n-ui-design` | What a screen is for, what comes first and where the rest goes, before and while a UI is built |
| `d3n-test-audit` | Edge cases by problem type, plans that fail in normal use, and tests that would miss a real bug |

### Five Core Laws

1. **Single Owner per Lane:** Edit only paths matching your active task globs. During a run, a worker installs only the [`packages` of its task](#5-new-packages-in-a-plan).
2. **Strict Tool & Bundle Scope:** Enforce `readOnly` roles, `commandAllowlist`, and write protection on the bundle and host hook configs.
3. **Verifiable Proof & Test Integrity:** Report verified outputs and file lines. Never delete, weaken, or skip existing test assertions.
4. **No Commits During Run & Retry Cap:** Block history-rewriting and work-losing git commands during active runs, and stop when retry caps run out. After `close`, you commit, unless you approve the agent doing it or [`autonomy`](#hands-off-runs-autonomy) is `"auto"` or `"full"` (orchestrator only; with `"full"` it commits with `settle`).
5. **No Auto-Deploy (Human Gate):** Never push to protected branches, merge PRs, publish packages, or deploy without explicit human confirmation. `autonomy: "auto"` or `"full"` is not that confirmation.

---

## Documentation & Architecture

- [spec/SWARM_SPEC.md](spec/SWARM_SPEC.md): Run lifecycle, permissions, and parallel execution specification
- [spec/HARNESS_MATRIX.md](spec/HARNESS_MATRIX.md): Multi-harness hook wire formats and adapter exports
- [spec/TOOL_POLICY.md](spec/TOOL_POLICY.md): Runtime guard rules and hook enforcement policy
- [docs/LESSONS.md](docs/LESSONS.md): Cross-run engineering lessons
- [CHANGELOG.md](CHANGELOG.md): Release history

---

## Development & Contributing

```bash
git clone https://github.com/d3nhatv0lam/agent-swarm.git
cd agent-swarm
npm install
npm test
```

Contributions are welcome, including community README translations under `docs/i18n/README.<lang>.md`. See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, Conventional Commits, and test requirements.

## License

Licensed under the [Apache License 2.0](LICENSE).
