# Contracts: reading commands for read-only roles

Taken from the approved plan `01-reading-commands` (2026-12-25), which is done.

## Contracts

- **Reading commands** [ADDED], in every shell: `cat`, `ls`, `grep`, `rg`, `git grep` (also `git -C <dir> grep`), `head`, `tail`, `wc`, `cut`, `echo`, `Get-Content`, `Get-ChildItem`, `Select-String`; `read` only behind `rtk`, which rewrites `cat` to `rtk read`. In the `PowerShell` tool also the aliases `gc`, `type`, `gci`, `dir`, `sls`. The name must be the exact program name: `./cat` is another program. Case counts, except for cmdlets and in PowerShell.
- **Where the rule lives:** the list and the choice of path words go into `scripts/lib/readonly-rules.mjs`; `checkRoleCommands` in `guard-v3.mjs` resolves the paths. `commandAllowlist` in `agents/*.md` does not change. The rule applies only to a command that neither the role's own list nor `commands.readOnly` allows, so what `security-agent`, `ui-agent` and a repo config allow today stays allowed, also outside the repo. A command that only the new rule allows, such as `wc` for `ui-agent`, follows the path rule for every role. The limits of a declared wrapper stay: `abc grep "a|b" src` is still denied.
- **Paths:** each path is resolved from the folder that `cd` or `git -C` leads to, with symlinks followed, and must be in the repo or in the bundle folder. That folder itself must be in the repo, also for a command that names no path. Once a `cd` left the repo, or led to a folder that does not exist, reading commands are denied for the rest of the command. The run state (`.swarm/current/**`) may be read, also after `cd .swarm/current`, so the "left the repo" flag of `git` and declared commands (`gitDirEscapes`, which also counts the state folder) does not fit here. `git` itself stays refused there.
- **Verdicts stay separate:** under the new rule, a path inside `.swarm/current/reviews/` is denied, except the role's own `<kind>.prev.md`. The folder itself may be listed. The message is the one of AC-2 with the path.
- **Cannot be resolved, so denied:** a path with `$` (other than `$HOME`, `$PWD` at the start) or a backtick, `~name`, a brace list with an absolute, `~` or `..` part, and in PowerShell a path with a drive name longer than one letter, such as `Env:` or `FileSystem::`. Each path of a PowerShell list is checked.
- **What counts as a path:** every argument that is not an option, also after `--`. Not a path: the arguments of `echo`; the search pattern of `grep`, `rg`, `git grep` and `Select-String`. The pattern is the first argument that is neither an option nor the value of one, and there is none when `-e`, `-f`, `--regexp`, `--file`, `rg --files` or `-Pattern` is given. These options count in every spelling: attached or in a cluster (`-eX`, `-ne X`, `--regexp=X`). A path attached to an option is checked like a separate one: `--file=<path>`, `-Path:<path>`. When it is unclear which word is the pattern, the word is checked: a wrong refusal is accepted, a wrong pass is not.
- **Input redirects:** `cat < file` counts `file` as a path. `scan()` drops it today; a segment gets `inputs: string[]` only when it has one, so other results of `scan()` stay equal.
- **Windows:** `C:\a`, `/c/a` and `..\a` are read as paths, as `inspectEntry` does with `withDrivePaths`, also when the harness does not name the shell.
- **Message** for AC-2: starts with `[E_OUT_OF_SCOPE] [Law #2]` and contains `only inside the repo` and the path as the scanner reads it (without quotes; `/` for `\` in PowerShell), or the command when the folder is the reason and no path is named.

## Out of Scope

- `sed`, `find`, `for` loops, `git config` and `git --version`: still refused for `spec-reviewer` and `quality-reviewer`.
- Limiting `security-agent` and `ui-agent` to the repo: a separate decision.
- File tools such as `Read`: the hook does not judge reads through them.
- Deliberate evasion. The rule reads plain spellings and is not a sandbox.
- Known limits, to be listed in `docs/BACKLOG.md`: a `cd` in parentheses or in a pipe is taken for a move of the shell, so `(cd src); cat ../x` passes; a recursive or globbed read can reach another verdict without naming it (`grep -r x .swarm/current/reviews`); `link/../x` through a symlink is judged without following the link first.
- Not done here: live runs, fuzzing, and a real Codex CLI or Windows session.
