# Plan: Let reviewers run plain reading commands inside the repo

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-25-reviewer-reading`
- Depends-On: None
- Parallel-Group: None

## Objective

Most hook refusals in real work hit a reviewer that only wanted to read a file. After this plan the four read-only roles can use plain reading commands inside the repo, on every harness.

The backlog asked to try `commands.readOnly` first. Instead of new live runs, the 122 different commands that the hook refused to `spec-reviewer` and `quality-reviewer` on 2026-12-23 and 24 were judged again in a scratch repo:

| Hook | Commands that pass |
| :--- | :--- |
| today | 0 of 122 |
| with `cat`, `read`, `ls`, `grep`, `rg`, `git grep`, `head`, `tail`, `wc` in `commands.readOnly` | 99 of 122 |
| the same plus `echo` and `cut` | 108 of 122 |

`echo` (as in `echo ---` between two files) and `cut` were not in the backlog; this plan adds them because of that count. Config alone is not enough, because `commands.readOnly` does not look at paths: `cat ~/.ssh/id_rsa` would pass.

## Acceptance Criteria

- [ ] AC-1 [ADDED] Reading commands pass for the read-only roles inside the repo and the installed bundle.
- [ ] AC-2 [ADDED] For `spec-reviewer` and `quality-reviewer`, a path outside, or one that the hook cannot resolve, is denied with a message that says why.
- [ ] AC-3 Redirects, command substitution and options that write or run a program stay denied.
- [ ] AC-4 Everything else gets the same verdict as before.
- [ ] AC-5 [MODIFIED] Prompts and docs describe the new rule.

## Scope / Lanes

- `tests/v3/reviewer-reading.test.mjs`, `tests/v3/readonly-rules.test.mjs`, `tests/v3/powershell-tool.test.mjs`, `tests/v3/delta-review.test.mjs` — test-agent
- `scripts/lib/readonly-rules.mjs`, `scripts/lib/guard-v3.mjs`, `scripts/lib/shell-scan.mjs`, `agents/spec-reviewer.md`, `agents/quality-reviewer.md` — code-agent
- `README.md`, `CHANGELOG.md`, `docs/BACKLOG.md`, `spec/TOOL_POLICY.md` — docs-agent
- Order: tests first (default)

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
- **Tests that must change**, because they pin the old refusal: in `readonly-rules.test.mjs` `cat .swarm/current/run.json` and `rtk read .swarm/current/run.json` now pass; in `powershell-tool.test.mjs` `git status; Get-ChildItem src` now passes for `spec-reviewer`. In `delta-review.test.mjs` `cat .swarm/current/run.json` and `cat <own>.prev.md .swarm/current/run.json` now pass; the other verdict, `<own>.files.json` and `<own>xprev.md` stay denied. No other existing assertion changes.
- **Prompts:** the sentence "only read-only `git` commands (and `cd`) are allowed" in the two reviewer prompts also names the reading commands. The rest of the prompts stays.
- **Backlog:** `docs/BACKLOG.md` marks "Let reviewers run plain reading commands" as done in this plan, with what stays open, and gets two new entries, both ideas that are not built:
  - `commands.readPaths` in `.swarm/config.json`: files and folders outside the repo that `spec-reviewer` and `quality-reviewer` may read through the shell. None of the 122 refused commands needed it, so wait for a real case. Ways around today: the `Read` tool where the harness has one, or a copy of the text in the plan. Codex CLI reviewers may need it first (not tried).
  - `skills` per role in `.swarm/config.json`, such as `{ "code-agent": ["~/.claude/skills/x"] }`, which `d3n-swarm task brief` would name in the brief. Today a skill for one role must be named in `AGENTS.md` or in the `## Contracts` of each plan. Open: reviewers get no brief.

## Test Matrix

Judge every case through `decide()` during an active run.

- TC-01 (AC-1): each command of the list, for each of the four read-only roles, with a file in the repo → pass.
- TC-02 (AC-1): forms from real refusals: `git status --short && git log --oneline | head -5 && cat AGENTS.md 2>/dev/null; echo ---; cat src/app.js`, `cd <repo>/src && cat ../package.json`, `git grep -nE "a|b" -- src tests`, `grep -rn "/api/" src`, `tail -30 .swarm/current/orchestrator/verify-green.log`, `rtk read src/app.js`, a declared wrapper before `cat`, `cat <bundle>/skills/d3n-nfr-audit/SKILL.md`, `cd .swarm/current && cat run.json`, `ls .swarm/current/reviews`, `cat <own>.prev.md src/app.js` → pass.
- TC-03 (AC-2), boundaries: `cat /etc/passwd`, `cat ~/.ssh/id_rsa`, `cat "$HOME/x"`, `cat ../x`, `cat src/../../x`, `ls ..`, `cat <repo>-other/x`, a symlink in the repo that leads outside, `cd .. && cat x`, `cd /tmp; ls`, `git -C .. grep x` → deny. The repo root itself → pass.
- TC-04 (AC-2), pattern or path: `grep x /etc/passwd`, `grep -e x /etc/passwd`, `grep -A 3 x /etc/passwd`, `grep -r x /etc`, `rg --files /etc`, `rg -g '*.js' x /etc`, `git grep --no-index x /etc`, `cat -- /etc/passwd`, `Select-String -Path /etc/passwd -Pattern x`, `Select-String x /etc/passwd`, `grep -eTODO /etc/passwd`, `grep -ne x /etc/passwd`, `grep --regexp=x /etc/passwd`, `grep --file=/etc/passwd src`, `Get-Content -Path:/etc/passwd` → deny.
- TC-05 (AC-2), malformed or unresolvable: `cat $X`, `cat {src/a,/etc/passwd}`, `cat < /etc/passwd`, `cat <(cat /etc/passwd)`, `cat ~root/x`, PowerShell `Get-Content src/a.js,/etc/passwd`, `Get-Content Env:SECRET` → deny.
- TC-06 (AC-3): `cat a > src/b`, `echo x > src/b`, `echo x | tee src/b`, `cat $(rm x)`, `rg --pre ./x b`, `git grep -Ovi x`, `PATH=. cat a`, `cat a; rm b` → deny. `cat a 2>/dev/null` → pass.
- TC-07 (AC-4): `./cat a`, `CAT a` in Bash, `read x` without `rtk`, `sed -n 1p a`, `find .`, `node a.js`, `npm test` for `spec-reviewer` → deny; `ui-agent` with `wc /etc/passwd` and the verdict or `files.json` of another review for both reviewers, also as `cat .swarm/current/reviews/*` → deny; `security-agent` with `cat /etc/hosts` and `code-agent` with `cat /etc/hosts` → pass, as today.
- TC-08 (AC-2): the message of a refused path contains the text of the contract.
- TC-09 (AC-1, AC-2), Windows CI only: `cat C:\Windows\win.ini`, `cat /c/Windows/win.ini`, `Get-Content ..\..\x` → deny; the repo path with a drive in both spellings → pass.
- TC-10, scale: `cat` with 5,000 paths inside the repo → pass in under 5 s on Linux; the hook timeout is 10 s.
- Empty input and concurrency: `cat` and `ls` without arguments → pass inside the repo; the hook keeps no state, so concurrency does not apply.
- After the code: judge the 122 recorded commands again and put the count into the handover. At least 100 must pass (lowered from 105 by the human on 2026-12-25: 8 of the commands read a verdict in `.swarm/current/reviews/`, which stays denied). The recorded commands hold local paths, so they are not committed.

## Out of Scope

- `sed`, `find`, `for` loops, `git config` and `git --version`: still refused for `spec-reviewer` and `quality-reviewer`.
- Limiting `security-agent` and `ui-agent` to the repo: a separate decision.
- File tools such as `Read`: the hook does not judge reads through them.
- Deliberate evasion. The rule reads plain spellings and is not a sandbox.
- Known limits, to be listed in `docs/BACKLOG.md`: a `cd` in parentheses or in a pipe is taken for a move of the shell, so `(cd src); cat ../x` passes; a recursive or globbed read can reach another verdict without naming it (`grep -r x .swarm/current/reviews`); `link/../x` through a symlink is judged without following the link first.
- Not done here: live runs, fuzzing, and a real Codex CLI or Windows session.
- Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
