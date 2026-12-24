# Plan: Judge the PowerShell tool of Claude Code

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-24-powershell-and-installer`
- Depends-On: None
- Parallel-Group: `a`
- Inherited-Invariants: `INV-01`, `INV-02`, `INV-03`, `INV-05`

## Objective

Commands that Claude Code runs through its `PowerShell` tool do not reach the hook today, so nothing protects the run state, the bundle or protected branches there. After this plan the hook judges them like `Bash` commands. Because the tool names the shell, the hook also stops guessing for Claude Code: Git Bash commands are no longer read as PowerShell, and a worker may write `Set-Content src\a.js x` in its own lane.

## Acceptance Criteria

- [ ] AC-1 [MODIFIED] The exported matcher and agent tools include `PowerShell`, also after an update from an older version.
- [ ] AC-2 [ADDED] `normalize` returns the shell of a Claude command, and none for Antigravity and Codex.
- [ ] AC-3 [ADDED] A `PowerShell` command gets the verdict that the same act gets through `Bash`, on every system.
- [ ] AC-4 [ADDED] Backticks, doubled quotes and here-strings neither hide a later command nor count as one.
- [ ] AC-5 [MODIFIED] On Windows, a `Bash` command is not read as PowerShell; path spellings and nested shells stay covered.
- [ ] AC-6 Without a known shell, the result is that of 0.5.1.
- [ ] AC-7 [MODIFIED] Only paths of a cmdlet count as write targets, not its content or other values.
- [ ] AC-8 [ADDED] Aliases such as `ri` count as their cmdlets in PowerShell only.
- [ ] AC-9 [ADDED] Command lists and read-only rules hold for the `PowerShell` tool.

## Scope / Lanes

- `tests/v3/powershell-tool.test.mjs`, `tests/v3/windows-paths.test.mjs`, `tests/normalize.test.mjs`, `tests/sync-adapters.test.mjs`, `tests/claude-contract.test.mjs` — test-agent
- `scripts/lib/normalize.mjs`, `scripts/lib/guard-v3.mjs`, `scripts/lib/hook-rules.mjs`, `scripts/lib/shell-scan.mjs`, `scripts/sync-adapters.mjs` — code-agent
- Order: tests first (default)

## Contracts

- C-01 and C-02 in `contracts.md`.
- `inspect(command, options)` and `withDrivePaths(command)` in `scripts/lib/hook-rules.mjs` keep their names, and without a new option they return what they return now, except for AC-7. A test reaches the shell through `decide` or `normalize`, not through a private option.
- `UNVERIFIED`: the exact value of `tool_name` is taken from the tool name and the documented matcher `Bash|PowerShell`; the docs do not print it. Nobody has a Windows session here, so the final report says so.
- `UNVERIFIED`: that Claude Code ignores `PowerShell` in an agent's `tools` where the tool is off. The export already lists other tools that a session may lack.

## Test Matrix

- TC-01 (AC-1): export over 0.5.1 settings with an own user hook → one matcher of ours with `PowerShell`, the user hook unchanged; exporting twice changes nothing.
- TC-02 (AC-2): `Bash`, `PowerShell`, an empty and a missing `command`, a `command` that is not a string, Antigravity and Codex payloads.
- TC-03 (AC-3): on Linux, through `decide` with `tool_name: "PowerShell"`: `Remove-Item .swarm\archive -Recurse`, `Set-Content .claude\settings.json x`, `git push origin main`, `$env:AGENT_SWARM_ALLOW_PUBLISH=1`, and during a run `git commit -m x`, `npm install x` → each as through `Bash`.
- TC-04 (AC-3): valid commands pass: `Get-Content .swarm\current\run.json`, `git diff HEAD~1 | Out-File out.txt`, `npm test; if ($LASTEXITCODE) { exit 1 }`, `Get-ChildItem src | Select-Object -First 5`.
- TC-05 (AC-4): `` Write-Output "a`n"; Remove-Item .swarm\current `` is refused; a line that ends in a backtick joins the next; `"say ""hi"""` and `@"…"@` that only mention `Remove-Item .swarm\current` pass, and a command after them is judged.
- TC-06 (AC-5, on Windows): `Bash` with `rm src/a,b.txt` in the lane `src/` passes; `/c/…`, `"C:\…"`, `SWARM~1` and `powershell -Command "Remove-Item a,.swarm\current"` are refused.
- TC-07 (AC-6): the tests of `windows-paths.test.mjs` without a shell stay as they are; the hook corpus gives the same verdicts.
- TC-08 (AC-7): in the lane `src/`, `Set-Content src\a.js x`, `Set-Content -Value x -Path src\a.js`, `Out-File -FilePath src\a.js -Encoding utf8`, `New-Item src\a -ItemType Directory` and `Remove-Item src\a -ErrorAction SilentlyContinue` pass; the same with `docs\a.js` as the path is refused. `Set-Content notes.md ".swarm\current"` passes outside a run.
- TC-09 (AC-8): `ri .swarm\current` is refused as PowerShell; `ni react` and `ri String` pass as `Bash`.
- TC-10 (AC-9): `spec-reviewer` may run `git diff` and `git status; git log`, and may not run `Set-Content x y`, `git diff $(Remove-Item x)` or a command outside its list.
- TC-11 (INV-03): 100 KB of backticks, quotes, commas, parentheses and `@"` as PowerShell stays within the budget of `rules.test.mjs`.

## Out of Scope

- A pipe into `Remove-Item`, `(Join-Path …)` as an argument, `[IO.File]::Delete(…)`, `cmd //c`, and `.swarm.\current`: they stay in the backlog.
- Which shell Antigravity and Codex use on Windows.
- How Claude Code starts the hook itself on Windows without Git Bash.
- `README.md`, `CHANGELOG.md`, `docs/BACKLOG.md` and `spec/`: plan `03-docs`.
- Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
