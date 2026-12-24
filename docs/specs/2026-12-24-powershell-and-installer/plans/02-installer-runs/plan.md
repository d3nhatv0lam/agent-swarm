# Plan: Keep the installer away from active runs and out of the repository

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-24-powershell-and-installer`
- Depends-On: None
- Parallel-Group: `a`
- Inherited-Invariants: `INV-04`, `INV-05`

## Objective

`agent-swarm` can replace the bundle under a running swarm, and it can put a bundle where `d3n-swarm start` refuses it. After this plan it refuses both, with the check that `d3n-swarm update` already has.

## Acceptance Criteria

- [ ] AC-1 [MODIFIED] A run in any worktree of the repository stops local and global installs and updates.
- [ ] AC-2 [ADDED] A git error that may hide a run stops them too.
- [ ] AC-3 Without a repository or without git, installs work as before.
- [ ] AC-4 [MODIFIED] `--dest` inside the repository is refused for global installs and for a project in a subfolder; the default global folders are accepted.
- [ ] AC-5 [REMOVED] `self-update --target local` without `--dest`: it exits with 1 and names the replacement.
- [ ] AC-6 `d3n-swarm update` does not change.

## Scope / Lanes

- `tests/v3/installer-runs.test.mjs`, `tests/install.test.mjs`, `tests/self-update.test.mjs`, `tests/v3/update.test.mjs` — test-agent
- `scripts/install.mjs`, `scripts/self-update.mjs`, `scripts/lib/cmd/update.mjs`, `scripts/lib/worktree.mjs` — code-agent
- Order: tests first (default)

## Contracts

- C-03 in `contracts.md`.
- The project folder is `--project`, or the current folder without it, also for `--global`.
- `d3n-swarm update` calls the published installer with `--global --dest <default folder>`, so AC-4 must accept that folder, also when the home folder is a git repository.
- `installBundle` and `promoteBundle` keep their signatures and result fields. `resolveInstallDest({ target: "local" })` without `dest` throws; with `dest` it works as before. Code that this makes unreachable goes away, and the usage text no longer offers `local`.
- `installBundle` makes the check for the folder it installs for. `runInstallCli` makes it earlier too, after the options are parsed and before it looks for an install or a harness; with the wizard, only the folder chosen there counts. Usage errors keep exit 1.
- The run check of `self-update` itself does not change.

## Test Matrix

- TC-01 (AC-1): a run in the project, in the primary worktree, in a linked worktree, and seen from a subfolder; and with `--project <repo>/new-folder` that does not exist; each with a fresh `--local`, a fresh `--global`, `--update --local`, `--update --global` and `--dry-run` → exit 2, the path of the worktree in the message, and the home and project folders byte for byte the same.
- TC-02 (AC-1): a run in an unrelated repository → the install works.
- TC-03 (AC-2): a repository with a broken `.git/config`, and a `.git` file that points to a missing folder → exit 2 and the message of git.
- TC-04 (AC-3): a folder outside any repository, and a `PATH` without git → the install works; with `.swarm/current` in that folder → refused.
- TC-05 (AC-4): `--global --dest <repo>/x`, `--local --project <repo>/pkg --dest <repo>/x`, a `--dest` in a linked worktree, the root itself, and a symlink that leads into the repository → refused. A sibling whose name begins like the repository (`repo-tools`) → accepted.
- TC-06 (AC-4): the home folder is a git repository and `--dest` is a default global folder → accepted.
- TC-07 (AC-5): `--target local` with and without `--json` → exit 1 and no `.agents` folder; `--target global` and `--dest` as before.
- TC-08 (AC-6): the existing tests of `update.test.mjs` pass unchanged.
- TC-09 (INV-05): every test that runs the installer passes its own project folder; the suite passes with `.swarm/current` in this repository.

## Out of Scope

- Runs in other projects that use the same global bundle: the installer does not know them.
- Damage that git itself reports as "not a git repository", such as a missing `HEAD`: `findTrees` does not change.
- `git init --separate-git-dir`, and writing Claude hooks to `.claude/settings.local.json`: they stay in the backlog.
- `README.md`, `CHANGELOG.md` and `docs/BACKLOG.md`: plan `03-docs`.
- Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
