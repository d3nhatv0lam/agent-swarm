# Plan: clear refusals and results for a new project

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-27-project-init`
- Depends-On: None
- Parallel-Group: None
- Inherited-Invariants: `INV-01`, `INV-02`, `INV-03`, `INV-04`

## Objective

A project without a test command, tests that leave files behind, a hand-written ignore rule and a refused command each tell the user what is wrong and what to do, without `--json` and without opening a log. This helps everyone, also people who never run `init`.

## Acceptance Criteria

- [ ] [ADDED] AC-1: WHEN start finds no usable test command by the rules of C-01, THE SYSTEM SHALL refuse with E_PLAN_INVALID and the text of C-01 and create no run, no baseline and no file.
- [ ] [ADDED] AC-2: WHEN a test command is set and its program can be found, is given as a path, or npm test can work or will be made possible by a task that owns package.json, THE SYSTEM SHALL start as before.
- [ ] [ADDED] AC-3: WHEN plan check finds no usable test command, THE SYSTEM SHALL warn with no-test-command and exit 0, and spec check SHALL not warn about it.
- [ ] [ADDED] AC-4: WHEN the tests change files, verify SHALL name them in the plain output and in changedFiles and changedCount as C-02 states.
- [ ] [ADDED] AC-5: WHEN the test command fails, times out or cannot be started, the plain output of verify SHALL show the reason or the last lines of the log as C-02 states, and the failure SHALL be recorded.
- [ ] [ADDED] AC-6: WHEN verify, close or task done report files, THE SYSTEM SHALL print the hint of C-03 that fits, and following the hint for untracked files SHALL make verify pass and remove these files from the refusal of close, also in a linked worktree.
- [ ] [MODIFIED] AC-7: WHEN any command refuses, the plain output SHALL hold the message of the error, and for close and task done each failure with its files, without control characters, while --json stays as it is.
- [ ] [MODIFIED] AC-8: WHEN .gitignore has a rule for .swarm, the installer SHALL leave the file byte for byte alone and warn as C-04 states when a state folder is not ignored.
- [ ] [MODIFIED] AC-9: The instructions of d3n-plan-intake and AUTONOMY_FULL SHALL hold the sentences of C-05, and an amendment that adds a task for .gitignore SHALL pass plan amend --propose and --reviewed while the other tasks are done.

## Scope / Lanes

- `tests/**` — test-agent (`tests`)
- `scripts/lib/test-command.mjs` — code-agent (`start`)
- `scripts/lib/cmd/start.mjs` — code-agent (`start`)
- `scripts/lib/cmd/check.mjs` — code-agent (`start`)
- `scripts/lib/cmd/auto.mjs` — code-agent (`start`)
- `scripts/lib/explain.mjs` — code-agent (`output`)
- `scripts/lib/cmd/verify.mjs` — code-agent (`output`)
- `scripts/swarm.mjs` — code-agent (`output`)
- `scripts/lib/gitignore.mjs` — code-agent (`installer`)
- `scripts/install.mjs` — code-agent (`installer`)
- `skills/d3n-plan-intake/SKILL.md` — docs-agent (`docs`)
- `spec/AUTONOMY_FULL.md` — docs-agent (`docs`)
- `spec/SWARM_SPEC.md` — docs-agent (`docs`)
- `README.md` — docs-agent (`docs`)
- `CHANGELOG.md` — docs-agent (`docs`)
- Order: tests first. The three code tasks share no file and run in parallel

## Contracts

Read `docs/specs/2026-12-27-project-init/contracts.md` first: it is frozen, and every text, name and order there is meant literally. Existing code and tests are the reference for style. Comment only why, in one line.

This plan implements C-01 to C-05 and nothing of C-06 to C-08.

- Fixture: `makeTempRepo` in `tests/v3/helpers.mjs` writes a committed `package.json` with `{ "private": true, "scripts": { "test": "node --test" } }`. Tried in a copy on 2026-12-27: with this one line, the 62 tests that a refusal at `start` breaks pass again. Existing assertions stay, except those that compare the whole plain text of a refusal (ADR-04), such as `tests/v3/autonomy-full-retries.test.mjs:620`: they get the `reason:` line.
- New test files, one per code task: `tests/v3/test-command.test.mjs` (`start`), `tests/v3/plain-output.test.mjs` (`output`), `tests/v3/gitignore-rules.test.mjs` (`installer`). Tests of C-05 go to `tests/v3/autonomy-full-prompts.test.mjs`, and `tests/fixtures/skills/d3n-plan-intake.expected.md` gets the new sentences.
- Reuse: `matchesGlob` (`scripts/lib/glob.mjs`), `hashFiles`, `fpOfFiles` and `git` (`scripts/lib/git.mjs`), `runArgv` (`scripts/lib/proc.mjs`, unchanged), `makeMockIo` and `runSwarmCli` (test helpers).
- README: the rows of `start`, `verify` and `plan check`, the text about `.gitignore` with the two lines that keep `config.json`, and the way out for generated files. CHANGELOG: under `[Unreleased]`, with an upgrade note that `start` now refuses without a usable test command.

## Test Matrix

- TC-01: no command set, no `package.json` → `start` exits 2 with the C-01 text in the plain output; `.swarm/current` and `.swarm/auto` do not exist, also with `autonomy: "full"`
- TC-02: `package.json` with the npm placeholder, with a blank `test`, with invalid JSON, with `scripts: null` → refused; with a real script → starts
- TC-03: no `package.json`, but a task owns `package.json` or `**` → starts; a task that owns `src/**` → refused
- TC-04: `verify.test` in the plan with a bare name that is missing → refused, the text names `plan.json`; the same in the config names the config; the plan wins over the config
- TC-05: a path that does not exist (`.venv/bin/python`) → starts; a file on `PATH` without the executable bit → refused (POSIX); `win32` through the parameter: `Path` as the name, `x.exe` found, `x.cmd` not found, `npm.cmd` found; an empty `PATH` entry does not find a program in the current folder
- TC-06: `plan check` in the case of TC-01 → exit 0 and one `no-test-command`; `spec check` → none; `start` after a repair → no such warning
- TC-07: a test that adds, changes and deletes one file each → three entries with the right `change`; 25 added files → 20 entries, `changedCount` 25, `+5 more`; exactly 20 → no `more` line; no change → neither field in `--json`
- TC-08: a failing test with 30 log lines → the last 10; a log over 64 KB, one line over 300 characters, an empty log; `verify` from a subfolder; escape sequences in the log do not reach the terminal; a passing run prints exactly today's lines
- TC-09: missing program → `program not found`, exit 127, evidence recorded as failed; a file without the executable bit (POSIX) → exit 126 and `cannot start`; a command that itself ends with 127 and writes a log → no `startError`
- TC-10: the way out for generated files, as a user would do it: `verify` fails and names the exclude file; the pattern is added there; `verify` passes and `close` has no `E_OUT_OF_SCOPE`; once more in a linked worktree; and once with such a file recorded by a `done` task and rewritten by the tests: the pattern alone leaves `done-task-changed`, `task reopen` and finishing again clears it
- TC-11: a changed tracked file → the snapshot hint; tracked files only in `close` → no hint; one untracked among tracked → the ignore hint
- TC-12: `E_BAD_BASE` for a dirty tree and for `main` → two different `reason:` lines; no line twice for `E_SPEC_HALTED`, `E_UNATTENDED_BLOCKED` and a message that the first line holds; an unknown command has a `reason:` line
- TC-13: `close` with every gate failing → one line per failure and per file; a file name with a line break and an escape sequence stays on one line; `task done` with 21 stray files → 20 and `+1 more`
- TC-14: `--json` of the refusals above is one JSON document and equal to that of the version before, field by field
- TC-15: `.gitignore` with `.swarm/*` and `!.swarm/config.json` → two installs leave every byte, and `git check-ignore` still does not ignore the config; CRLF; only `.swarm/current/` → left alone, one warning that names `.swarm/archive/` and `.swarm/auto/`; `# .swarm/`, `.swarm-worktrees/`, `docs/.swarm/` → `.swarm/` is added as today; no repository → no warning
- TC-16: with `full`, all tasks `done`, and a new task that owns `.gitignore` → `--propose` accepts it, `--reviewed` applies it after a PASS, and `task start` of the new task works

## NFR & Performance Budget

- Expected Data Scale: 10,000 files in the repo and 10,000 changed files.
- Performance Budget: `verify` hashes the tree twice as today, never a third time; output stays within the limits of C-02 and C-03.
- Verification Layer: unit and integration, with the real CLI in its own process — TC-07, TC-08, TC-14.

## Out of Scope

- `d3n-swarm init`, the example config and the message that points to `init` (plan 02).
- The fallback to `npm test` in `verify-merge` and `finish`.
- Changes of the hook.
- Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
