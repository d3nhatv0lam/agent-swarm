# Plan: Merge a group of plan branches

## Objective

The push guard already keeps commands from pushing to a protected branch. Add `mergeGroup`, which merges the branches of several plans into the branch that is checked out: all of them, or none.

## Acceptance Criteria

- [ ] AC-1 [ADDED] WHEN every branch can be merged, mergeGroup SHALL merge them into the current branch in the given order.
- [ ] AC-2 [ADDED] IF the current branch is protected, THEN mergeGroup SHALL refuse with `E_PUBLISH_BLOCKED`.
- [ ] AC-3 [ADDED] IF HEAD is detached, the working tree has changes or a branch is missing, THEN mergeGroup SHALL refuse with `E_BAD_BASE`.
- [ ] AC-4 [ADDED] IF a branch has a conflict, THEN mergeGroup SHALL refuse with `E_CONFLICT` before it merges anything.
- [ ] AC-5 [ADDED] IF a merge fails after that, THEN mergeGroup SHALL undo the earlier ones and fail with `E_MERGE_FAILED`.

## Contracts

- `config` is `{ defaultBranch?, publish?: { protectedBranches?: string[] } }`. Protected are `main`, `master`, the `defaultBranch` and every branch that matches an entry of `protectedBranches`. An entry is a name or a pattern such as `release/*`: `*` and `?` stay within one segment, `**` crosses segments.
- `pushDecision(argv, { repo, config })`, unchanged, judges a command before it runs:
  - `null` lets the command pass: it is not `git push`, or no target is protected. Otherwise `{ verdict: "deny", reason }`.
  - It reads `git push`, `git push <remote>` (the target is the current branch) and `git push <remote> <src>[:<dst>]…`.
  - Everything else is a deny: any option, also one before `push` as in `git -C dir push`, a detached HEAD without a named target, and a target that is not a plain branch name or `refs/heads/<name>`, such as `HEAD`.
- `mergeGroup({ repo, config, branches })` returns `{ into, merged }`: the current branch, and `merged` equal to `branches`.
- It checks in this order: detached HEAD, protected branch, changes in the tree, missing branch, conflict. The first problem decides the error. Untracked files are changes, ignored files are not.
- The conflict check is a dry run of all branches, one after the other. It moves no ref and touches no file.
- Each merge is `git merge --no-ff` without hooks. A branch that is already contained adds no commit.
- After any error the current branch is at the commit where it was, and the tree has the same changes as before.
- `branches` holds names of local branches. A tag with the same name does not count.
- When git itself cannot answer, both functions throw `E_GIT`.

## Test Matrix

- TC-01: two branches with different files, in both orders → both merged, one merge commit each.
- TC-02: a protected current branch → `E_PUBLISH_BLOCKED`, nothing changed.
- TC-03: detached HEAD; edited, staged and untracked file; missing branch → `E_BAD_BASE`, nothing changed.
- TC-04: a conflict between two branches, and one with the current branch → `E_CONFLICT`, nothing changed.
- TC-05: the second merge fails while git writes the files → `E_MERGE_FAILED`, the first merge is undone.
- TC-06: two problems at once → the error of the earlier check.

## Out of Scope

Pushing the result; deleting merged branches; aliases, `git subtree push` and the `push.default` setting in the push guard; ignored files that a branch also tracks (git may overwrite them); a merge that was already in progress; files that something else writes during the call.
