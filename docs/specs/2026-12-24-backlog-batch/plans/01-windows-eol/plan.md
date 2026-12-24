# Plan: Respect the system's line-ending config

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-24-backlog-batch`
- Depends-On: None
- Parallel-Group: `a`
- Inherited-Invariants: `INV-01`, `INV-02`, `INV-04`

## Objective

Git for Windows sets `core.autocrlf=true` in the system config, which the CLI ignores. Right after a checkout, `start` and `verify-merge` then call a clean tree changed. After this plan, the CLI sees the same line endings as the user's git, and the other protections stay.

## Acceptance Criteria

- [ ] AC-1 [MODIFIED] WHEN the system config sets core.autocrlf or core.eol and no other config of the repository does, THE git helper SHALL pass that value to status, diff, merge, worktree add and worktree remove, so that isClean returns true and changedPaths returns an empty list on an unmodified CRLF checkout.
- [ ] AC-2 [ADDED] WHERE the global, repository, worktree or environment config sets one of the two keys, THE git helper SHALL leave that key to git and pass no flag for it.
- [ ] AC-3 [MODIFIED] THE git helper SHALL keep every protection of INV-01 on all of its calls, including the config lookups, and SHALL take no other key from the system config.
- [ ] AC-4 [ADDED] THE git helper SHALL look the config up at most once per process and repository, and SHALL start exactly one git process for any command other than status, diff, merge, worktree add and worktree remove.
- [ ] AC-5 [MODIFIED] WHILE the bytes on disk stay the same, contentFp SHALL return the same value with and without the system setting, and before and after git status refreshes the index; WHEN any byte changes, line endings included, contentFp SHALL change.
- [ ] AC-6 [MODIFIED] WHEN start runs, or verify-merge checks a plan worktree, on a fresh CRLF checkout with core.autocrlf=true only in the system config, THE SYSTEM SHALL not report the tree as dirty; a real edit SHALL still be reported.

## Scope / Lanes

- `tests/v3/windows-eol.test.mjs` — test-agent (tests)
- `tests/v3/seams.test.mjs` — test-agent (tests)
- `tests/v3/cli.test.mjs` — test-agent (tests)
- `tests/v3/p4/perf.test.mjs` — test-agent (tests)
- `scripts/lib/git.mjs` — code-agent (git)

| Task | Role | Weight | Reason |
|---|---|---|---|
| `tests` | test-agent | heavy | Pins the protections and the precedence of the config. |
| `git` | code-agent | normal | One helper, but every command uses it. |

## Contracts

- [MODIFIED] C-01 in `../../contracts.md`. The exported signatures of `scripts/lib/git.mjs` do not change.
- Reproduce on Linux: set `GIT_CONFIG_SYSTEM` to a file with `[core] autocrlf = true` and `GIT_CONFIG_GLOBAL=/dev/null`, `git clone` a repository whose blobs have LF, and set an old `mtime` on the file (`fs.utimesSync`). Without the old `mtime`, the result depends on timing.
- Do not run `git status` with the user's environment before the check: it refreshes the index and hides the bug.
- `isClean(repoRoot, { excludeDirs, spawn })` does not forward `env`, so its tests set `process.env` and restore it, or run the CLI with `runSwarmCli(args, { cwd, env })`.
- The hook runs `rev-parse` (`resolveRun`), `symbolic-ref` (`branch`) and, for an edit of `.swarm/config.json`, `worktree list` (`dependentRun` in `config-edit.mjs`). None of them does a lookup, so the hook keeps its present cost.
- Consequence to keep: with the setting, `git worktree add` and `git merge` started by the CLI write CRLF, as the user's git does.
- `contentFp` hashes raw bytes and stays that way (INV-02). Do not normalize line endings in it.
- Allowed edits of existing tests:
  - `tests/v3/seams.test.mjs`, "INV-03: git() injects hardened flags…" and "regression: git() scrubs GIT_DIR…": they count the calls of a fake `spawn`. They may tell the lookups (`args` contain `config`) apart from the calls under test, and the second one may use another `repoRoot`, because the first one fills the kept result for `/tmp/repo`. Every assertion about flags and environment stays, and also covers the lookups' environment.
  - `tests/v3/cli.test.mjs`, "NFR: non-verify CLI commands each make <= 5 git spawns", and `tests/v3/p4/perf.test.mjs`, "AC-7 / TC-08: git-spawn counts…": a shim on `PATH` counts every git process, and `start` and `close` already use all 5. The shim logs its arguments. The old caps stay for every call that is not a config lookup; the lookups get their own cap of 2 per command, and `task brief` has none. Both tests set `GIT_CONFIG_SYSTEM` themselves, once to an empty file and once to one with `autocrlf=true`, so the count does not depend on the machine.

## Test Matrix

Problem types: many conditions (which config wins), and file, network, database (state on disk, index refresh).

- TC-01: CRLF checkout, `autocrlf=true` in the system file only → `isClean` is `true`, `changedPaths(repo, "HEAD")` is `[]`. The same test without the change to `git.mjs` is red.
- TC-02: precedence, one case per row, each with a new repository, because the result is kept per process:

| System | Other config | Flag passed |
|---|---|---|
| `autocrlf=true` | none | `core.autocrlf=true` |
| `autocrlf=true` | repository `autocrlf=false` | none |
| `autocrlf=true` | global `autocrlf=input` | none |
| `autocrlf=true`, `eol=crlf` | repository `eol=lf` | only `core.autocrlf=true` |
| `autocrlf` without a value | none | `core.autocrlf` |
| `autocrlf=true` twice, last one `false` | none | `core.autocrlf=false` |
| file missing or empty | none | none |
| `autocrlf=true`, caller has `GIT_CONFIG_NOSYSTEM=1` | none | none, no lookup |

- TC-03: repository `autocrlf=false`, system `autocrlf=true`, `git(repo, ["worktree", "add", …])` → the new files have LF. With only the system value, they have CRLF, and `worktree remove` of an unmodified CRLF worktree succeeds.
- TC-04: the system file also sets `core.fsmonitor`, `core.hooksPath`, `core.pager`, `diff.external`, `filter.x.clean` and `alias.status` → none of them reaches a command, and no marker script runs.
- TC-05: counting `spawn`: three `status` calls on one repository start 3 + 2 processes at most, `rev-parse`, `symbolic-ref` and `worktree list` one each, and a second repository gets its own lookup. The caps per CLI command hold as described in Contracts.
- TC-06: a lookup that returns an error object, or exits with 128 → no flag, the command itself still runs.
- TC-07: `contentFp` of the checkout is equal with and without the system setting, and before and after `git status` of the user. One changed byte changes it. Rewriting CRLF to LF changes it although `isClean` stays `true`.
- TC-08: CLI end to end on a fresh CRLF checkout: `start` exits 0; `spec worktree verify-merge` does not list `worktree-dirty`. With one edited line in the checkout, `start` refuses with reason `dirty working tree` and `verify-merge` lists `worktree-dirty`.
- TC-09: 200 files with CRLF → `isClean` is `true`; no time limit is asserted.
- Not applicable: concurrency. The kept result lives in one process.
- `npm test` is green on Linux. On Windows about 200 tests fail before this plan; they are not part of it.

## Out of Scope

The tests that already fail on Windows; adding Windows to the CI matrix; `core.safecrlf` and the system's `gitattributes`; `scripts/self-update.mjs`, which calls git with the user's config; docs (plan 04).

Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
