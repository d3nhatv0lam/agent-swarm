# Plan: Refuse to start on a tree with changes

## Objective

`start` returns the commit that a run starts from. When the working tree has changes, they are not part of that commit and get mixed into the run. Refuse to start then.

## Acceptance Criteria

- [ ] AC-1 [ADDED] IF the working tree has changes, THEN start SHALL refuse with `E_BAD_BASE` and leave the changes alone.
- [ ] AC-2 [MODIFIED] IF HEAD is detached or the current branch is protected, THEN start SHALL refuse with `E_BAD_BASE` as before.
- [ ] AC-3 [MODIFIED] WHEN the tree is clean and the branch is not protected, start SHALL return the run id and the commit as before.

## Contracts

- `config` is `{ defaultBranch?, publish?: { protectedBranches?: string[] } }`. `isProtected(branch, config)` is true for `main`, `master`, the `defaultBranch` and every branch that matches an entry of `protectedBranches`. An entry is a name or a pattern such as `release/*`.
- `start({ repo, config, runId })` returns `{ runId, base }`, with `base` the full SHA of `HEAD`. It writes no file.
- It checks in this order: changes in the tree, detached HEAD, protected branch. Each one throws `E_BAD_BASE` with its own message.
- Edited, staged and untracked files are changes. Ignored files are not.

## Test Matrix

- TC-01: an edited, a staged and an untracked file → `E_BAD_BASE`, the file and the repository stay as they are.
- TC-02: only ignored files → starts.
- TC-03: a clean feature branch → the run id and the commit.
- TC-04: a protected branch by name, by pattern and as default branch, and a detached HEAD → `E_BAD_BASE`.

## Out of Scope

Setting changes aside; validating the run id.
