# Frozen Contracts & Invariant Registry — Line endings, exit records, review cases

Sources: `docs/BACKLOG.md` ("A fresh checkout can look changed to the CLI", "Workers try to write `exit.md` with the shell") and `benchmarks/review/README.md` ("Candidates for harder cases").

## Invariants

- **INV-01** — Every git call of `scripts/lib/git.mjs` keeps `GIT_CONFIG_NOSYSTEM=1`, `core.fsmonitor=false`, `core.hooksPath=<null device>`, the removal of `GIT_DIR` and its siblings, and `--no-textconv --no-ext-diff` on `diff`, `log` and `show`. This includes any new call that reads the config.
- **INV-02** — `contentFp`, `hashFiles` and `planFp` return the same values as before for the same bytes on disk, so an active run survives an upgrade.
- **INV-03** — The hook's rules do not change. A shell write to `.swarm/current/tasks/<id>/exit.md` stays denied.
- **INV-04** — Plans 01, 02 and 03 change no common file. `README.md`, `CHANGELOG.md`, `spec/SWARM_SPEC.md` and `docs/BACKLOG.md` belong to plan 04. Lessons of plans 01 to 03 stay in their `handover.md`.
- **INV-05** — Nobody runs `benchmarks/review/run.mjs` in this spec; it spends quota. The human runs it.

## Contracts

### C-01 — Line-ending config of the system (plan 01)

- `git(repoRoot, args, opts)` keeps its signature. When the command is `status`, `diff`, `merge`, `worktree add` or `worktree remove`, it adds `-c core.autocrlf=<value>` and `-c core.eol=<value>` after the two existing `-c` pairs, each only when the system config sets that key and no other config that applies to `repoRoot` does.
- `-c` beats every config file, so a value set by the user (global, repository, worktree, or `GIT_CONFIG_COUNT`) must win by leaving the flag out.
- Any other command starts exactly one git process, as today. That includes `worktree list`, which the hook runs before it asks about an edit of `.swarm/config.json`.
- Two lookups, both with `cwd: repoRoot`, through `spawn` from `opts`, with the same cleaned environment and `GIT_CONFIG_NOSYSTEM=1`:
  1. `git config --system --includes -z --get-regexp '^core\.(autocrlf|eol)$'`. `--system` reads the file also when `GIT_CONFIG_NOSYSTEM=1` is set (checked with git 2.56.1).
  2. Only when the first one printed something: `git config -z --get-regexp '^core\.(autocrlf|eol)$'` in `repoRoot`. Its keys are left out.
- Output format with `-z`: `core.autocrlf\n<value>\0`. A key without a value prints `core.autocrlf\0` and is passed as `-c core.autocrlf`. The last entry of a key wins.
- When the caller's own environment already sets `GIT_CONFIG_NOSYSTEM` to a true value (`1`, `true`, `yes`, `on`, any case, or a non-zero integer), there is no lookup. This is checked before the kept result. There is also no flag: the user's git ignores the system config too.
- A lookup that fails adds no flag. For the second one, exit code 1 is not a failure: it means that no other config sets either key, so the flags stay. The CLI then behaves as before this plan, which refuses more, not less.
- The result, also an empty or failed one, is kept for the life of the process, per `repoRoot` and `GIT_CONFIG_SYSTEM`. A later change of the config is not seen in that process.

### C-02 — Exit record text (plan 02)

- One sentence, the same in `agents/code-agent.md`, `agents/test-agent.md`, `agents/docs-agent.md` and the plain-text brief:

  ```text
  Create it with your file-writing or file-editing tool, never with a shell command (no `cat >`, `tee`, `touch` or heredoc), because a shell write there can be refused. Without such a tool, put the record in your final reply.
  ```

- It names no tool of a single harness (`Write`, `write_file`, `apply_patch`), because the brief is the same on all of them.
- In the plain-text brief, the path stays alone on the line after `## exitRecord`; the sentence is on the next line.
- `task brief --json` does not change: `exitRecord` is only the path.

### C-03 — Review cases (plan 03)

- New cases are `case-11` to `case-15`, in the format of the existing ones (`base/`, `change/`, `docs/plan.md`, `test/`). The benchmark then has 12 seeded cases and 3 clean ones.
- The code comes from commit `41ab790` (`case-12`, the clean one: `b096692`, which has the fixes), cut down to the functions involved and the ones they call, about 100 to 250 lines per case without tests. The tests use real git repositories in temporary folders.
- Every defect that `CHANGELOG.md` lists as fixed in 0.4.3 is fixed in the case code too, except the one that the case is about.
