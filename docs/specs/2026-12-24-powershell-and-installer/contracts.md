# Frozen Contracts & Invariant Registry — PowerShell tool and installer

## Background

- Claude Code has a `PowerShell` tool next to `Bash`: on Windows it is on by default for most accounts, and the only shell tool without Git Bash; elsewhere it is opt-in. Its hook input has the same fields as `Bash`. A `Bash` matcher does not cover it ([hooks reference](https://code.claude.com/docs/en/hooks), section PowerShell). The exported matcher names only `Bash`, and `normalize.mjs` reads a command only from `Bash`.
- **Seen on `main` (5083a06):** `decide("claude", …)` denies `rm -rf .swarm/archive` and `git push origin main` for `Bash` and passes both for `PowerShell`.
- **Seen with the installer on `main`:** with a run in the project, `--update --local` refuses, but `--update --global` installs. With a run in a linked worktree, every install and update passes. `--global --dest <repo>/x` and `--local --project <repo>/pkg --dest <repo>/x` install into the repository, where `start` then refuses the bundle. `self-update --target local` does the same.

## Invariants

- **INV-01** — Everything that 0.5.1 refuses for `Bash`, on any system, stays refused, except what C-02 and AC-7 of plan 01 name.
- **INV-02** — On Linux and macOS, `Bash` commands give the same verdict as before, except for AC-7 of plan 01 and C-04.
- **INV-03** — The hook adds no process start, and reads 100 KB of any input within the budgets of `tests/v3/p5/rules.test.mjs`. Those budgets do not change.
- **INV-04** — Installing outside a git repository, and without git on the machine, works as before.
- **INV-05** — No test depends on the repository it runs in: the suite also passes while `.swarm/current` exists there, because `d3n-swarm verify` runs it in that state.

## Contracts

### C-01 — Shell of a command (plan 01)

- Entries of `commandEntries` get an optional `shell`: `"bash"` for the Claude tool `Bash`, `"powershell"` for the Claude tool `PowerShell`. Antigravity and Codex leave it out, because their payload does not say it.

### C-02 — Readings of a command in the guard (plan 01)

| `shell` | Windows | Linux, macOS |
|---|---|---|
| `"powershell"` | PowerShell reading only, every rule group | the same |
| `"bash"` | bash reading, every rule group; and the second reading of 0.5.1 without list splitting and without dropping parentheses, which counts for writes and for the groups `state`, `bundle` and `hookConfig` | bash reading |
| absent | both readings, as in 0.5.1 | bash reading |

- Allowed change: with `shell: "bash"` on Windows, `rm src/a,b.txt` writes one file, `src/a,b.txt`.
- So `..\.swarm\current`, `C:\a`, `/c/a` and `-Path:.swarm\current` stay covered for `"bash"` on Windows.
- PowerShell on Linux and macOS: `/x/…` stays an absolute path, not a drive.
- Text for a nested shell (`powershell -Command "…"`, `cmd /c "…"`) keeps the reading of that shell. Inside a `PowerShell` command, nested `pwsh` and `powershell` text gets the PowerShell reading on every system. Inside `Bash` on Linux and macOS nothing changes.

### C-04 — Commands too large to judge (plan 01)

- For every shell, the guard refuses a command with `E_STATE_WRITE`, with or without a run, when it has more than 10,000 write targets, more than 2,000,000 characters of target paths, a path of more than 32,767 characters, or in PowerShell more than 50 nested levels. The refusal tells the agent to split the command.
- Everything that is built or kept per target counts, also targets that no file rule judges, such as `env:x`. So no command ends the hook process or outlasts its timeout before the rules for state, bundle and publish have answered.

### C-03 — One check for runs (plan 02)

- `findTrees(cwd, env)` moves from `scripts/lib/cmd/update.mjs` to `scripts/lib/worktree.mjs` and is exported there. Its result `{ root, primary, trees }` and its error `E_UPDATE_FAILED` do not change. `d3n-swarm update` and the installer both use it.
- Refusal of the installer: exit code `2`, `ok: false` with `--json`, and an `error` with the path of the worktree and the words `.swarm/current` and `close or abort`.
- The installer runs the check from the nearest existing parent of the project folder, and finds out separately whether git can start: a missing folder and a missing git both give `ENOENT`.
