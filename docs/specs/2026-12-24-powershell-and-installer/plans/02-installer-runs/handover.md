Outcome: closed
Run: 02-installer-runs-20261224T132816Z
Base: ea13c40b6456f54b4cf2e5e2d7a255133658af49

# Handover: 02-installer-runs

## Result

- `agent-swarm` refuses every install and update, local or global, while a run exists in any worktree of the project's repository (exit 2, nothing written).
- It also refuses when git is there but cannot list the worktrees, and when `--dest` lies in the project's repository. The two default global bundle folders stay accepted.
- `self-update --target local` without `--dest` exits with 1 and names `agent-swarm --local`.
- `findTrees` moved unchanged to `scripts/lib/worktree.mjs`; `d3n-swarm update` and the installer share it.

## Verification

- `d3n-swarm verify`: 2424 pass, 0 fail, with a run in the worktree (INV-05).
- Reviews: `spec` PASS, `quality` PASS after one FAIL. The FAIL found an endless loop for a project on a missing Windows drive, and a test that passed only with git 2.56 or newer. Both are fixed.
- Not run: Windows and macOS. The missing-drive case is simulated on Linux; the Windows job of CI is its first real check.

## Open points for the backlog

- From a linked worktree of a submodule, git lists `.git/modules/<name>` instead of the submodule's checkout, so a run there is missed and `--dest` into that checkout is accepted. `d3n-swarm update` has the same gap (`findTrees`).
- A repository trusted only through `safe.directory` in the system git config is refused, because `lib/git.mjs` sets `GIT_CONFIG_NOSYSTEM`. Way around: set it in the global config.
- A `git` that starts but only prints an error blocks installs outside a repository too. The stub of macOS without the command line tools may do this (not checked).
- Damage that git reports as "not a git repository" is read as no repository. Older git also says this for a `.git` file with a missing target.
- A project folder without access gives "spawnSync git EACCES" without the path.
- The test for a missing root accepts exit 0 or 2, so it does not prove that git is skipped there.

## Docs

Docs: none — plan `03-docs` owns README, CHANGELOG and the backlog.

## Pitfalls & Lessons

- A loop that climbs to an existing parent folder must also stop at the file system root: on Windows the root itself can be missing, and on Linux no test shows it.
- `git --version` exits with 128 on a broken `~/.gitconfig`, so its exit code does not say whether git is installed. Only `ENOENT` of a call without a `cwd` does.
- The wording of git's errors changes between versions. A test that expects one wording must read what the local git says first.

Lessons: none — collected after the group merge
