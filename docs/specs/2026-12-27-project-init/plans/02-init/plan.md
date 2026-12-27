# Plan: d3n-swarm init

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-27-project-init`
- Depends-On: `01-root-fixes`
- Parallel-Group: None
- Inherited-Invariants: `INV-01`, `INV-03`, `INV-04`

## Objective

A human runs one command in a new project, answers at most three questions, sees what will be written, confirms once, and gets a list of what is still missing with the command for each.

## Acceptance Criteria

- [ ] [ADDED] AC-1: WHEN init cannot work here, THE SYSTEM SHALL refuse with the code and message of the table in C-06 step 1, before any question and without a write.
- [ ] [ADDED] AC-2: WHEN init runs in a terminal, THE SYSTEM SHALL ask only the questions of C-06 step 2 whose condition holds, in that order, take the answers as listed, and ask again after an answer that it refuses.
- [ ] [ADDED] AC-3: WHEN init suggests a test command, THE SYSTEM SHALL use the files and the order of C-06 and never run the command.
- [ ] [ADDED] AC-4: WHEN the human confirms, THE SYSTEM SHALL write the config of C-06 step 3, which the schema accepts, and keep every value that exists; a config with nothing missing SHALL stay byte for byte the same.
- [ ] [ADDED] AC-5: WHEN the human confirms, THE SYSTEM SHALL write .gitignore as C-06 step 4 states, so that git gives the chosen result for the config and for the state folders.
- [ ] [ADDED] AC-6: IF the human does not confirm, input ends, a run starts, or a file changes while init is open, THEN THE SYSTEM SHALL not write over it, and a repeated init SHALL finish a half-done one.
- [ ] [ADDED] AC-7: IF there is no terminal or --json is given, THEN init SHALL write nothing, exit 2 and return and print the proposal as C-06 step 8 states.
- [ ] [ADDED] AC-8: WHEN init ends, THE SYSTEM SHALL report the checks of C-06 step 7 with their commands and exit 0.
- [ ] [ADDED] AC-9: THE SYSTEM SHALL ship spec/config.example.jsonc with every key of the schema as C-07 states, and init SHALL copy it to .swarm/config.example.jsonc after the confirmation.
- [ ] [MODIFIED] AC-10: WHEN a first install succeeds, the installer SHALL name init and a missing git repository as C-08 states, and the refusal of start SHALL name init too.

## Scope / Lanes

- `tests/**` — test-agent (`tests`)
- `scripts/lib/cmd/init.mjs` — code-agent (`init`)
- `scripts/lib/test-command.mjs` — code-agent (`init`)
- `scripts/lib/gitignore.mjs` — code-agent (`init`)
- `scripts/lib/cmd/common.mjs` — code-agent (`init`)
- `scripts/swarm.mjs` — code-agent (`init`)
- `spec/config.example.jsonc` — code-agent (`init`)
- `scripts/install.mjs` — code-agent (`installer`)
- `README.md` — docs-agent (`docs`)
- `CHANGELOG.md` — docs-agent (`docs`)
- `spec/SWARM_SPEC.md` — docs-agent (`docs`)
- `docs/BACKLOG.md` — docs-agent (`docs`)
- Order: tests first. `init` and `installer` share no file and run in parallel

## Contracts

Read `docs/specs/2026-12-27-project-init/contracts.md` first: it is frozen, and every text, name and order there is meant literally. Existing code and tests are the reference for style. Comment only why, in one line.

This plan implements C-06 to C-08. C-01 to C-05 are built and stay as they are, except for the text that C-08 names.

- New test files: `tests/v3/init.test.mjs`, `tests/v3/config-example.test.mjs`, `tests/v3/install-next.test.mjs`.
- Reuse: `resolveRun`, `runDirOf`, `writeFileAtomicSync` (`scripts/lib/run.mjs`), `findTrees`, `isProtectedBranch` (`scripts/lib/worktree.mjs`), `readConfig`, `configErrors`, `loadSchemas` (`scripts/lib/schema.mjs`), `LOCKFILES` (`scripts/lib/plancheck.mjs`), `isOnPath`, `hasSwarmRule`, `clean`, and `detectExistingInstall` (`scripts/install.mjs`).
- `--help`, the list of commands in `scripts/swarm.mjs` and README get `init`.
- BACKLOG: the entry `Set up a new project` is marked done with a link to this spec; the entry of `skill add` gets one sentence that `init` has a place for it after the config is written. No other entry changes.

## Test Matrix

- TC-01: no repository, a linked worktree, a submodule (works), a run in another worktree, `.swarm` as a file, the config as a link, an invalid config → the codes of C-06, no prompt and no write
- TC-02: an empty repository, Enter to everything but `Write` → config without `verify.test`, with `timeoutSec` 900 and `manual`; the prompts came in the order of C-06
- TC-03: suggestions: one fixture per row, both npm and Python together, `pnpm-lock.yaml`, only `python3` on `PATH`, the npm placeholder → none; a marker program proves that no command ran
- TC-04: typed: `python -m unittest`, `["a b","c"]`, `a && b`, `[1]`, `[]`, number 9, `-`; `not on PATH` with Enter and with `n`
- TC-05: an existing config with `retries.maxReopens: 3` and `publish.mode: "allow"` → both stay, the missing keys are added, and the schema accepts the result; a complete config → no `Write` for it and the same bytes
- TC-06: `origin/HEAD` → `develop` writes `defaultBranch`; `main` and no remote do not
- TC-07: `.gitignore`: none, `.swarm/`, the two lines, the two lines with `.swarm/` after them, `.swarm/current/`, CRLF; shared and not; the result is read from `git check-ignore`; patterns that git ignores already are not added
- TC-08: Python typed in an empty repository → `__pycache__/` in `.gitignore`; the first `verify` after a test run then passes
- TC-09: anything but yes at `Write`, end of input at each prompt (own process) → no file changed; a run or a changed config appears during the `Write` prompt → refused, the other content stays; a failure at the third write → the next `init` finishes
- TC-10: a second run → only `Test command` when it was skipped, else no prompt
- TC-11: no terminal, and `--json` in a terminal → exit 2, one JSON document, nothing written; the plain output holds the proposed config
- TC-12: each check once `false` and once `true`; `gh` missing, failing, hanging over 5 seconds; `origin` and `gh` are notes with `manual`; exit 0 in every case
- TC-13: the example without comments is valid for the schema, has every key of it at every depth, a comment before each key, and the defaults equal those of the code; the package and the bundle contain it
- TC-14: installer: first install, the same `--local -y` again (no `Next:`), update, dry run, `--json`, `d3n-swarm` on `PATH` or not, a folder without git, a global install
- TC-15: from an empty folder with the real CLI: install into a fake home, `git init`, `init` through a pseudo terminal or the function with a mock `io`, commit, `start` → a run

## NFR & Performance Budget

- Expected Data Scale: a root folder with 10,000 entries; only the root is read.
- Performance Budget: under 2 seconds without network; `gh auth status` at most 5 seconds.
- Verification Layer: integration with real git repositories and the real CLI — TC-07, TC-09, TC-11, TC-15; a live session after both plans.

## Out of Scope

- `skill add`, favorite skills, or any output about them.
- Running or checking the test command, monorepo subfolders, `uv` and `poetry`.
- A rule of the hook for `init`.
- Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
