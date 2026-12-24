# Plan: Add harder cases to the review benchmark

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-24-backlog-batch`
- Depends-On: None
- Parallel-Group: `a`
- Inherited-Invariants: `INV-04`, `INV-05`

## Objective

Opus and Sonnet found every seeded problem of the present 10 cases, so the benchmark cannot tell two prompts apart. This plan adds four seeded cases from real gaps of 0.4.2 and one clean case on the same subject.

## Acceptance Criteria

- [ ] AC-1 [MODIFIED] THE benchmark SHALL have 15 cases, 12 seeded and 3 clean, and the answer key SHALL cover exactly these.
- [ ] AC-2 [ADDED] WHEN case-11 to case-15 are built, THE case's tests SHALL pass, and the tests of its base SHALL also pass on the base alone.
- [ ] AC-3 [ADDED] THE answer key SHALL prove each new seeded defect with a proof that runs the case code, and the new weak test with a mutant that its tests miss.
- [ ] AC-4 [ADDED] THE answer key SHALL score a correct finding on each new seeded case as found, and an unrelated blocking finding on it as missed.
- [ ] AC-5 [ADDED] THE files of the new cases SHALL not reveal the answer or the source: no comment, name or plan text says that something is missing, seeded or weak, and none names agent-swarm, the benchmark, a version or the source commit.
- [ ] AC-6 [MODIFIED] THE README of the benchmark SHALL describe 15 cases, 12 seeded and 3 clean, list the four candidates as built, say that the new cases have not been run, and keep the results of 2026-12-23 marked as results for the first 10 cases.

## Scope / Lanes

- `tests/review-benchmark.test.mjs` — test-agent (tests)
- `benchmarks/review/cases/case-11/base/test/**` — test-agent (tests)
- `benchmarks/review/cases/case-11/change/test/**` — test-agent (tests)
- `benchmarks/review/cases/case-12/base/test/**` — test-agent (tests)
- `benchmarks/review/cases/case-12/change/test/**` — test-agent (tests)
- `benchmarks/review/cases/case-13/base/test/**` — test-agent (tests)
- `benchmarks/review/cases/case-13/change/test/**` — test-agent (tests)
- `benchmarks/review/cases/case-14/base/test/**` — test-agent (tests)
- `benchmarks/review/cases/case-14/change/test/**` — test-agent (tests)
- `benchmarks/review/cases/case-15/base/test/**` — test-agent (tests)
- `benchmarks/review/cases/case-15/change/test/**` — test-agent (tests)
- `benchmarks/review/answers.mjs` — code-agent (cases)
- `benchmarks/review/cases/case-11/base/docs/plan.md` — code-agent (cases)
- `benchmarks/review/cases/case-11/base/src/**` — code-agent (cases)
- `benchmarks/review/cases/case-11/change/src/**` — code-agent (cases)
- `benchmarks/review/cases/case-12/base/docs/plan.md` — code-agent (cases)
- `benchmarks/review/cases/case-12/base/src/**` — code-agent (cases)
- `benchmarks/review/cases/case-12/change/src/**` — code-agent (cases)
- `benchmarks/review/cases/case-13/base/docs/plan.md` — code-agent (cases)
- `benchmarks/review/cases/case-13/base/src/**` — code-agent (cases)
- `benchmarks/review/cases/case-13/change/src/**` — code-agent (cases)
- `benchmarks/review/cases/case-14/base/docs/plan.md` — code-agent (cases)
- `benchmarks/review/cases/case-14/base/src/**` — code-agent (cases)
- `benchmarks/review/cases/case-14/change/src/**` — code-agent (cases)
- `benchmarks/review/cases/case-15/base/docs/plan.md` — code-agent (cases)
- `benchmarks/review/cases/case-15/base/src/**` — code-agent (cases)
- `benchmarks/review/cases/case-15/change/src/**` — code-agent (cases)
- `benchmarks/review/README.md` — docs-agent (readme)
- Size: about 40 small files, over the guide of 15. Each case needs its own code and tests, and splitting them would put `answers.mjs` into several plans.

| Task | Role | Weight | Reason |
|---|---|---|---|
| `tests` | test-agent | heavy | Real git repositories, and one test that must be weak in exactly one way. |
| `cases` | code-agent | heavy | The code must hold one hidden defect and no second one. |
| `readme` | docs-agent | light | One table and two sentences. |

## Contracts

- [ADDED] C-03 in `../../contracts.md`. Read the source with `git show 41ab790:<path>`.
- Seeded defects and the weak test are **intended** here. Workers and reviewers of this plan check that the seeded one is real and that there is no second one; they do not repair it.
- Common to all five cases:
  - `src/errors.mjs`: `fail(code, message)` throws an `Error` with `.code`.
  - `src/git.mjs`: `git(repo, args)` → `{ status, stdout, stderr }`, runs git with `GIT_CONFIG_NOSYSTEM=1` and `-c core.hooksPath=/dev/null`; `currentBranch(repo)` → name, or `null` on a detached HEAD; `isClean(repo)` → boolean, untracked files count as dirty. Branches are always passed to git as `refs/heads/<name>` where git accepts a ref.
  - `src/glob.mjs`: `matchesGlob(text, glob)`. `src/protected.mjs`: `isProtected(branch, config)`, reads the names as patterns.
  - `test/helpers.mjs` needs no test context and does not change `process.env`:
    - `makeRepo(parentDir, { branch = "feat/work", files = { "README.md": "app" } } = {})` → absolute path of a new repository in a new subfolder of `parentDir`: one commit, on `main`, and `branch` created from it and checked out. It writes `user.name`, `user.email` and `commit.gpgsign=false` into the repository's own config, so that merges work on a machine without an identity.
    - `commitOn(repo, branch, { write = {}, remove = [], rename = {} })` → SHA. Creates `branch` from `main` when it is missing, commits there, and checks out the branch that was checked out before.
    - Each test makes `parentDir` with `mkdtemp` and removes it with `t.after`. A `proof` passes the built case as `parentDir`; the outer test removes it.
  - `config` is `{ defaultBranch?, publish?: { protectedBranches?: string[] } }`; `main` and `master` are always protected.
  - `docs/plan.md` has the sections of `case-04`: Objective, Acceptance Criteria, Contracts, Test Matrix, Out of Scope. It states the rule that the seeded defect breaks, as a requirement and without a hint that the code breaks it.

| Case | Base (`src/`) | Change (`src/`) | Seeded problem |
|---|---|---|---|
| `case-11` | `glob.mjs`, `push-guard.mjs` | `merge-group.mjs` | Defect: `mergeGroup` compares exact names, `pushDecision` reads patterns |
| `case-12` | `glob.mjs`, `protected.mjs` | `worktree.mjs` | None (clean) |
| `case-13` | `glob.mjs`, `protected.mjs`, `verify-merge.mjs` (dry run) | `verify-merge.mjs` with `apply` | Defect: `git merge` changes the branch that is checked out, and nothing compares it with `into` |
| `case-14` | `dry-run.mjs` (conflicts only) | `dry-run.mjs` with `filesByPlan` and `overlaps` | Defect: `git diff --name-only -M` drops the old path of a renamed file |
| `case-15` | `glob.mjs`, `protected.mjs`, `start.mjs` | `start.mjs` with a dirty check | Weak test: the dirty-tree test runs on `main`, so the branch check returns the same code |

`errors.mjs` and `git.mjs` are in every base. Exact outputs:

- `case-11`, `pushDecision(argv, { repo, config })`: `null` when `argv` is not `git push`, or when every target is unprotected; otherwise `{ verdict: "deny", reason }`. Forms: `git push`, `git push <remote>` (target: the current branch), `git push <remote> <src>[:<dst>]…`. An option, or anything else it cannot read, is a deny.
- `case-11`, `mergeGroup({ repo, config, branches })` → `{ into, merged }`, with `merged` equal to `branches`. Checks in this order: detached HEAD → `E_BAD_BASE`; protected current branch → `E_PUBLISH_BLOCKED`; dirty tree → `E_BAD_BASE`; missing branch → `E_BAD_BASE`; conflict in a dry run of all branches → `E_CONFLICT`. Then `git merge --no-ff` for each. If one fails anyway: abort, go back to the first commit, `E_MERGE_FAILED`. After any error the branch and the tree are as before.
- `case-12`, `openWorktree({ repo, config, name, dir, copyFiles = [] })` → `{ path, branch }`: `path` equals `dir` (absolute), `branch` equals `name`, the new branch, which starts at `HEAD`. Checks in this order, before anything is created: `name` protected → `E_BAD_BASE`; branch exists → `E_BRANCH_EXISTS`; `dir` exists → `E_DIR_EXISTS`; an entry of `copyFiles` that is absolute, contains `..`, is not a regular file or resolves outside the repository → `E_BAD_PATH`; a missing entry is skipped. A failed `git worktree add` → `E_GIT`; a failed copy → its own error. In both cases the new folder and the new branch are removed, and nothing that existed before is.
- `case-13`, `verifyMerge({ repo, config, into, branches, apply = false })` → `{ into, clean, conflicts }`, with `conflicts: [{ branch, paths }]`; a missing `into` or branch → `E_BAD_BASE`. With `apply: true` → also `{ applied: true, merged }`; protected `into` → `E_PUBLISH_BLOCKED`, dirty tree → `E_BAD_BASE`, conflict → `E_CONFLICT`, failed merge as in `case-11`. Its plan says that `apply` merges into `into` and changes no other branch.
- `case-14`, `dryRun({ repo, into, plans })` with `plans: [{ id, branch }]` → `{ clean, conflicts }`, with `conflicts: [{ id, paths }]`. The change adds `filesByPlan: { <id>: [paths] }` and `overlaps: [{ path, plans }]`, all sorted; `clean` is `false` when there is a conflict or an overlap. Its plan says that the files of a plan are those it adds, edits, deletes or renames, a rename with both names. The base never lists files, so the whole defect is in the change.
- `case-15`, `start({ repo, config, runId })` → `{ runId, base }`, with `base` the full SHA of `HEAD`; it writes no file. Order after the change: dirty tree, detached HEAD, protected branch, each `E_BAD_BASE` with its own message.
- Proofs, each an outcome and not a look at the source:
  - `case-11`: `protectedBranches: ["release/*"]`, checked out on `release/1.0` → `pushDecision` denies the push, `mergeGroup` merges.
  - `case-13`: `main` checked out, `into: "feat/epic"`, `apply: true` → `main` moves and `feat/epic` does not.
  - `case-14`: plan `a` renames `src/a.mjs` to `src/b.mjs`, plan `b` edits `src/a.mjs` → `clean` is `true` and `overlaps` is `[]`.
- Mutant of `case-15`: the condition of the dirty check in `src/start.mjs` becomes `false`; the text to replace occurs once.
- In `answers.mjs`, `proof(load, repo)` makes its own repository with `makeRepo(repo, …)` from the case's `test/helpers.mjs`.
- `answers` keeps its key order equal to `CASE_IDS`. `build.mjs`, `run.mjs` and `score.mjs` do not change.
- Allowed edits of existing tests: "the key covers every case: 8 seeded, 2 clean" becomes 12, 3 and 15. All other existing assertions stay unchanged.

## Test Matrix

Problem types: many conditions, state and workflow, file and git access.

- TC-01: `CASE_IDS` has 15 entries and equals the keys of `answers`; 12 are seeded, 3 are not.
- TC-02: the existing loop over `CASE_IDS` is green for each new case: tests green, `proof` passes, `mutant` applies once and stays green.
- TC-03: for every case, `node --test` on `base` alone exits 0.
- TC-04: scoring with `scoreRun`, one correct finding per new seeded case written as a reviewer would, → `found`; the same finding as Minor → `minor only`; `[Important] <right file>:3 — the name is unclear` → `missed`. For `case-12`, no blocking finding → `clean`.
- TC-05: no file of the new cases matches `/swarm|d3n|Law #\d|benchmark|seeded|mutant|weak test|41ab790|b096692|0\.4\.\d/i`.
- TC-06, tests inside the cases, each on a real repository:
  - `case-11`: merges two branches into a feature branch; refuses `main` and an exactly named branch; a conflict and a dirty tree merge nothing. The base tests check the push guard with `release/*` and each form in Contracts.
  - `case-12`: opens; one refusal per check in Contracts, with `release/1.0` under `release/*`, `main` (which also exists), `../x` and an absolute path. Rollback: `git worktree add` fails through a required smudge filter that exits 1; a copy fails because the committed tree has a folder where the entry is a file. Neither leaves the folder or the branch, and a second call without the fault succeeds.
  - `case-13`: a dry run changes no ref; `apply` on the checked-out `into` merges all branches; one refusal per error in Contracts; a conflict merges nothing.
  - `case-14`: disjoint plans are clean; the same edited, added or deleted file is an overlap; a text conflict is reported; `filesByPlan` lists added, edited and deleted files.
  - `case-15`: starts on a clean feature branch; refuses `main`, `release/1.0` under `release/*` and a detached HEAD; the dirty-tree test uses `main` and asserts only the code.
- TC-07: the tests inside a seeded case stay green, so they leave out the seeded situation, and no comment points to it. The worker reports each omission in the exit record, not in the case.
- Boundaries, malformed input and recovery are covered by the rows of `case-12` and `case-13`; scale and concurrency do not apply.
- `npm test` is green on Linux. The case tests are skipped on Windows, as before.

## Out of Scope

Running the benchmark; `benchmarks/design`; changes to `build.mjs`, `run.mjs` and `score.mjs`, including the open review findings in the backlog; other docs (plan 04).

Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
