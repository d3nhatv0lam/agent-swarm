Outcome: closed
Run: 04-park-settle-20261226T035631Z
Base: 2eb204a328a42a8b4467e593a78ff1f7b558905e

# Handover: 04-park-settle

## What was built
- `d3n-swarm park --reason <text> [--needs-human] --token <t>`: saves every changed file in one commit on the local branch `swarm-parked/<specId>/<runId>`, puts the tree back to `HEAD`, writes a handover with `Outcome: parked` and archives the run. Cut off at any point, `resume` and `park` again finish it. `park <planDir>` does the same for a plan that never ran.
- `d3n-swarm settle <specDir>`: commits a closed or parked plan when the files are provably the reviewed ones, and stores a halt when they are not.
- `spec status` shows `PARKED`, and `BLOCKED` for what depends on it. `spec approve --retry <planId>` makes a parked plan `READY` again; its handover text stays in git.
- `close.mjs` and `amend.mjs` joined the scope of the task `park` through `plan amend`: AC-5 needs the same check there.

## Evidence
- `d3n-swarm verify`: 3790 tests, 0 failures, 1 skipped (Windows only). Spec, quality and security reviews passed.
- Tried with the CLI in temporary repos: park, a `SIGKILL` after the first write, `resume`, a refused `task start`, `park` again, `settle`, `start` of the parked and of the next plan; a moved `.env`; two plans parked in a row.
- Not tried: a live session, Windows, macOS, Git LFS.

Docs: none — README and SWARM_SPEC follow in plan 06.

## Known Gaps & Deferred
Settled where the contract is silent: `settle` accepts what a pre-commit hook of the repo changes, so the commit can differ from the reviewed files.

Can stop an unattended run, nothing is lost:
- The parked run added an entry such as `node_modules/` to `.gitignore`: these files are untracked after the restore, and the next `start` refuses. Let git ignore them before the first plan.
- A tracked symlink became a folder, or a file name starts with pathspec syntax: `git check-ignore` halts the park, and only `abort` ends the run. It should be a warning.
- A changed submodule pointer; a held `index.lock`; a bootstrap that rewrites a lockfile; an ignored file staged with `-f`; a draft handover of another plan.

Can surprise a human:
- Files that the run stopped ignoring, such as `.env`, move to the local parked branch. The warning and the handover name them; do not push that branch.
- `skip-worktree` edits move to the branch; a staged version that differs from the file is dropped; an open merge becomes an ordinary commit.
- A plan parked without a run has no branch check in `settle`. Review findings are copied verbatim into the handover.
- An edit of `handover.md` after `close` died is replaced by the finished handover.

Proof of `settle`: it does not see an executable bit or a new file in the spec folder that no plan names. A commit stays unknown to the ledger when `settle` dies right after it and a hook changed files, or the plan was parked without a run.

Tests: the merge-commit guard of `repairLedger()` and some branches that lose nothing have no test. `park.mjs` and `settle.mjs` share small helpers by copy.

## Pitfalls & Lessons
Lessons: none — the causes are covered by present lessons (kill after each write, rate findings first, evidence bound to what it proves); asking reviewers for the full list in one round, with likelihood and loss, worked and saved reopens.
