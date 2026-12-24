Outcome: closed
Run: 01-powershell-tool-20261224T132812Z
Base: ea13c40b6456f54b4cf2e5e2d7a255133658af49

# Handover: 01-powershell-tool

## Result

- The hook judges Claude Code's `PowerShell` tool like `Bash`, on every system. The exported matcher and the agents' tool lists name it, also after an update from 0.5.1.
- `normalize` returns the shell of a Claude command, so Git Bash commands on Windows are no longer split at commas or stripped of parentheses.
- Only the paths of a cmdlet count as write targets, not its content or other values (every shell).
- A command too large to judge is refused for every shell with `E_STATE_WRITE`, and the text says to split it (C-04): more than 10,000 write targets, 2,000,000 characters of target paths, 32,767 characters in one path, or 50 nested PowerShell levels.

## Amendments during the run

1. By the human: C-04 and TC-12, because the size limit is new behavior. It also reset the retry counters after the caps were reached.
2. Safe: the rule for computed paths. `+` in parentheses joins its operands; after another operator only the left operand is judged.

## Verification

- `d3n-swarm verify`: 2880 pass, 0 fail, 1 skipped (Windows only).
- Reviews: `spec`, `quality` and `security` PASS. Earlier rounds failed on comments that hid later commands, method calls in parentheses, a lost list in `powershell -Command`, and commands that crashed the hook by size.
- Latency of the hook process, old and new measured in turns before the last fixes: p95 48 and 45 ms (Write), 51 and 50 ms (Bash).
- Not run: Windows, and a real PowerShell. The value `PowerShell` of `tool_name` comes from the documented matcher; nobody here has seen a live payload.

## Open points for the backlog

- **Deep folders:** `resolveRealPath` in `glob.mjs` walks the disk level by level. A worker command with hundreds of writes thousands of levels deep outlasts the 10 s hook timeout, and a command that times out is not blocked. The check of a worker's own task folder does the same walk before the publish rules. Only a deliberate command reaches this; 0.5.1 is as slow in the lane check.
- **Hidden commands:** `$(Get-Location)\C#; …` and `$a.b# don't` (a comment without a space before it) hide what follows. Also not judged: a literal piped into `iex`, `powershell "text"` without `-Command`, `\\?\` and `FileSystem::` paths, `` `u{…} ``, `Set-Alias`, `-EncodedCommand`, `Start-Process`, `iex $x`, and paths computed by `-f` or `-replace`.
- **False refusals in a lane:** `Get-Item a | Rename-Item -NewName b`, and splatting (`Set-Content @x`).
- **Limits:** up to about 1,024 characters that a `cd` adds to each path are not counted.
- **Tests:** three branches of the `+` rule have no test: `(@('a') + 'x')`, `('a', 'b' + 'c')`, and a sum continued on the next line. The child timeout of 2 s and the `pipes after --%` budget may flake on a loaded machine without `CI`.
- **Readability:** `isUpdate` is in the scanner only because `hook-rules.mjs` may have 300 lines; the comment of `workLimit` says "before the path is built", but `join` builds first.
- The items under Out of Scope in `plan.md`.

## Docs

Docs: none — plan `03-docs` owns README, CHANGELOG, `spec/` and the backlog. It should name the size limits.

## Pitfalls & Lessons

- A hook that crashes or outlasts its timeout does not block. So a guard needs one limit on the work per command, counted at the one place that every target passes; a limit per case was wrong three times.
- Test size limits with every kind of argument that a rule skips, not only with the ones it judges: the last crash used `env:` names, which no file rule looks at.
- When a review finds one hole in a parser, look for its siblings before fixing it. Fuzzing with the parser's own special tokens in front of a refused command found two holes that written tests had missed. Check the fuzzer's random source first: one run repeated itself and proved nothing.
- Fix a false refusal and check what it opens: judging only the left operand lets a computed path through. Write such a decision into the plan.
- Large fuzz runs load the user's whole machine. Agree on their size first, and never run them next to a test suite.
- An agent said twice that it had updated its record while the write had failed. Read such files back.

Lessons: none — collected after the group merge
