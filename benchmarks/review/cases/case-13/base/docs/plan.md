# Plan: Let verifyMerge apply the merge

## Objective

`verifyMerge` says whether a set of branches can be merged into a target branch. Add `apply`, which then also merges them: all of them, or none.

## Acceptance Criteria

- [ ] AC-1 [ADDED] WHEN `apply` is true and there is no conflict, verifyMerge SHALL merge every branch into `into`, in the given order, and SHALL change no other branch.
- [ ] AC-2 [ADDED] IF `apply` is true and `into` is protected, THEN verifyMerge SHALL refuse with `E_PUBLISH_BLOCKED`.
- [ ] AC-3 [ADDED] IF `apply` is true and the working tree has changes, THEN verifyMerge SHALL refuse with `E_BAD_BASE`.
- [ ] AC-4 [ADDED] IF `apply` is true and a branch has a conflict, THEN verifyMerge SHALL refuse with `E_CONFLICT` before it merges anything.
- [ ] AC-5 [ADDED] IF a merge fails after that, THEN verifyMerge SHALL undo the earlier ones and fail with `E_MERGE_FAILED`.
- [ ] AC-6 [MODIFIED] WHEN `apply` is false or not set, verifyMerge SHALL answer as before and change nothing.

## Contracts

- `config` is `{ defaultBranch?, publish?: { protectedBranches?: string[] } }`. `isProtected(branch, config)` is true for `main`, `master`, the `defaultBranch` and every branch that matches an entry of `protectedBranches`. An entry is a name or a pattern such as `release/*`.
- `verifyMerge({ repo, config, into, branches, apply = false })` returns `{ into, clean, conflicts }`, with `conflicts: [{ branch, paths }]` and each path as it is on disk. With `apply` it also returns `applied: true` and `merged`, equal to `branches`.
- `into` and `branches` are names of local branches. A missing one → `E_BAD_BASE`. A tag with the same name does not count.
- The dry run merges the branches one after the other. A branch with a conflict is reported and left out of the later merges. It moves no ref and touches no file, so a protected `into` is allowed.
- With `apply` the checks come in this order: protected `into`, changes in the tree, missing branch, conflict. The first problem decides the error. Untracked files are changes, ignored files are not.
- `apply` merges into `into` and changes no other branch. Each merge is `git merge --no-ff` without hooks. A branch that is already contained adds no commit.
- After any error every branch is at the commit where it was, and the tree has the same changes as before.
- When git itself cannot answer, verifyMerge throws `E_GIT`.

## Test Matrix

- TC-01: dry run without and with a conflict → the answer, nothing changed.
- TC-02: `apply` with two branches → both merged in order, one merge commit each.
- TC-03: `apply` into a protected branch, by name, by pattern and as default branch → `E_PUBLISH_BLOCKED`, nothing changed.
- TC-04: `apply` with an edited, staged or untracked file, and with a missing branch → `E_BAD_BASE`, nothing changed.
- TC-05: `apply` with a conflict → `E_CONFLICT`, nothing changed.
- TC-06: the second merge fails while git writes the files → `E_MERGE_FAILED`, the first merge is undone.

## Out of Scope

Pushing the result; deleting merged branches; resolving conflicts; ignored files that a branch also tracks (git may overwrite them); a merge that was already in progress; files that something else writes during the call.
