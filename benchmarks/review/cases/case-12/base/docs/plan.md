# Plan: Open a worktree for a new branch

## Objective

Add `openWorktree`, which opens a new branch in a linked worktree, so that two pieces of work do not share one folder. It can take along files that are not committed, such as local settings.

## Acceptance Criteria

- [ ] AC-1 [ADDED] WHEN openWorktree is called, THE SYSTEM SHALL create the branch `name` at `HEAD` and check it out in the new folder `dir`.
- [ ] AC-2 [ADDED] IF `name` is protected, the branch exists or `dir` exists, THEN openWorktree SHALL refuse before it creates anything.
- [ ] AC-3 [ADDED] WHEN `copyFiles` names files, openWorktree SHALL copy them from `repo` to the same place in `dir`, and SHALL skip the ones that do not exist.
- [ ] AC-4 [ADDED] IF an entry of `copyFiles` is not a regular file inside the repository, THEN openWorktree SHALL refuse before it creates anything.
- [ ] AC-5 [ADDED] IF git or a copy fails, THEN openWorktree SHALL remove the new folder and the new branch, and nothing that existed before.

## Contracts

- `config` is `{ defaultBranch?, publish?: { protectedBranches?: string[] } }`. `isProtected(branch, config)` is true for `main`, `master`, the `defaultBranch` and every branch that matches an entry of `protectedBranches`. An entry is a name or a pattern such as `release/*`: `*` and `?` stay within one segment, `**` crosses segments.
- `openWorktree({ repo, config, name, dir, copyFiles = [] })` returns `{ path, branch }`: `dir`, which is an absolute path, and `name`.
- It checks in this order, before it creates anything. The first problem decides the error:
  1. `name` is protected → `E_BAD_BASE`.
  2. The branch exists → `E_BRANCH_EXISTS`. A tag with that name is not a branch.
  3. Something exists at `dir`, also an empty folder → `E_DIR_EXISTS`.
  4. An entry of `copyFiles` is absolute, contains `..`, is `.git` or lies in it, is not a regular file (a folder or a link) or resolves outside the repository → `E_BAD_PATH`.
- Git refuses the name or cannot create the branch or the worktree → `E_GIT`.
- A failed copy throws its own error, none of the codes above. It fails when the place in the new worktree is taken by something that is not a regular file, or lies behind a link. A committed regular file is overwritten by the copy.
- Missing parent folders of `dir` are created. They stay after an error.
- Git runs without hooks.

## Test Matrix

- TC-01: a new branch and folder → at `HEAD`, clean; the branch that was checked out stays.
- TC-02: copies in the root and in a folder; missing entries are skipped; missing parent folders of `dir` are created.
- TC-03: one refusal for each check, nothing changed; protected by name, by pattern and as default branch.
- TC-04: two problems at once → the error of the earlier check.
- TC-05: a name that git refuses → `E_GIT`, nothing changed.
- TC-06: the checkout fails; a copy fails, also because its place is taken by a link or lies behind one → folder and branch are gone, other worktrees stay, and the next call works.

## Out of Scope

Removing or listing worktrees; installing dependencies in the new folder; which error is thrown when the folder `dir` or its parents cannot be created.
