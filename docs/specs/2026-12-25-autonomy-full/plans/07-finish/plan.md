# Plan: finish: draft PR, merge and release by code

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-25-autonomy-full`
- Depends-On: `06-prompts`
- Parallel-Group: None
- Inherited-Invariants: `INV-01`, `INV-04`, `INV-05`, `INV-06`, `INV-07`

## Objective

`d3n-swarm finish` ends a hands-off spec: final test, push and draft PR, and, where the user configured it, the merge and the release. It is code without a model, and every condition that is not met lowers the result instead of failing.

## Acceptance Criteria

- [ ] [ADDED] AC-1: WHEN the config holds finish, THE SYSTEM SHALL validate it as C-10 states, and the question for a config edit SHALL explain it.
- [ ] [ADDED] AC-2: IF a run exists, a plan is still open, the tree is not clean, HEAD is detached or on a protected branch, or a group merge is unverified, THEN finish SHALL refuse, name the reason and push nothing.
- [ ] [ADDED] AC-3: WHEN finish reaches draft-pr, THE SYSTEM SHALL run the final test on the last commit and only after a pass push the feature branch to the branch of the same name, without force, and create or update one draft PR whose title and body fit the present state of the plans.
- [ ] [ADDED] AC-4: IF the open PR is not a draft and finish did not make it ready, or no plan is closed, THEN finish SHALL push nothing and say why.
- [ ] [ADDED] AC-5: IF publish.mode is not allow, a plan is not closed, a guarded file changed since startCommit, a commit is missing in the ledger, the config differs from the baseline, or checks is empty, THEN finish SHALL stop at the draft PR and name each reason.
- [ ] [ADDED] AC-6: WHEN every check in finish.checks passed for exactly the pushed commit, THE SYSTEM SHALL mark the PR ready and merge it with mergeMethod and that commit; IF one fails, is skipped, or is missing after 60 minutes, THEN the PR SHALL stay a draft.
- [ ] [ADDED] AC-7: IF GitHub does not report the PR as merged afterwards, THEN THE SYSTEM SHALL switch off auto-merge, turn the PR back into a draft and report the reason.
- [ ] [ADDED] AC-8: WHEN level is release and the merged tree equals the tested tree or the checks are green on the merge commit, THE SYSTEM SHALL run each release command once, in order, in a temporary worktree at the merge commit, without input and with a limit of 30 minutes each.
- [ ] [ADDED] AC-9: IF a release was started before, THEN finish SHALL never run a release command again, also with two calls at once or a damaged record, and SHALL report how far it came.
- [ ] [ADDED] AC-10: WHEN an agent calls finish, THE SYSTEM SHALL do at most the draft PR, and the hook SHALL deny agents the commands in finish.release, gh workflow run and the ways to remove the baseline that C-09 names; above it a human SHALL confirm in a terminal, or the watcher SHALL be the caller.

## Scope / Lanes

- `tests/v3/finish-pr.test.mjs` — test-agent (`tests-pr`)
- `tests/v3/fixtures/fake-gh.mjs` — test-agent (`tests-pr`)
- `tests/v3/finish-merge.test.mjs` — test-agent (`tests-merge`)
- `tests/v3/autonomy-full-hook.test.mjs` — test-agent (`tests-merge`)
- `tests/v3/autonomy-full-prompts.test.mjs` — test-agent (`tests-merge`)
- `scripts/lib/cmd/finish.mjs` — code-agent (`draft-pr`)
- `scripts/lib/finish-plan.mjs` — code-agent (`draft-pr`)
- `scripts/lib/github.mjs` — code-agent (`draft-pr`)
- `scripts/lib/config-edit.mjs` — code-agent (`draft-pr`)
- `scripts/schemas/config.schema.json` — code-agent (`draft-pr`)
- `scripts/swarm.mjs` — code-agent (`draft-pr`)
- `scripts/lib/finish-merge.mjs` — code-agent (`merge`)
- `scripts/lib/guard-v3.mjs` — code-agent (`merge`)
- `scripts/lib/publish.mjs` — code-agent (`merge`)
- `scripts/lib/hook-rules.mjs` — code-agent (`merge`)
- `spec/AUTONOMY_FULL.md` — code-agent (`prompts`)
- `README.md` — docs-agent (`docs`)
- `spec/SWARM_SPEC.md` — docs-agent (`docs`)
- `spec/TOOL_POLICY.md` — docs-agent (`docs`)
- `CHANGELOG.md` — docs-agent (`docs`)
- Order: tests first (default). The prompt task has no test task of its own: `tests-merge` updates the prompt tests of plan 06 where they pin the replaced steps

## Contracts

The shared contracts are in `docs/specs/2026-12-25-autonomy-full/contracts.md`; read the ones named here. They win over this section.

- [ADDED] C-10.
- Deep module: `finish-plan.mjs` decides from plain data (`facts` → `{ level, lowered }`) and starts no process, so every condition can be tested alone. `finish.mjs` collects the facts and does everything up to the draft PR. `finish-merge.mjs` exports `mergeAndRelease(ctx, state)`; the task `draft-pr` calls it through a dynamic import that is only reached above `draft-pr`, so that its own tests pass before the file exists.
- Files in `scripts/lib/cmd/` must not import `child_process` (an existing test checks that); processes start in `github.mjs`, `git.mjs` and `proc.mjs`.
- `github.mjs` is the only file that starts `gh`. Check the exit code and parse JSON; "no PR" and "could not ask" are two results (LESSONS, `[Infra]`). `gh pr checks` is not used: its exit codes differ with and without `--json`, and it does not name the commit.
- Guarded files always include `.github/workflows/**`, `.github/actions/**` and a changed `scripts` value in any `package.json`, compared between `startCommit` and `HEAD` with `git show`. Globs use `matchesAny()`.
- Final test: `verify.test` of the config, else each different `verify.test` of the closed plans, else `npm test`, through `runArgv()`, which closes stdin.
- Push with the full refspec of C-10 through `git()` with `hooks: true`. Base of the PR: `defaultBranch` of the config, else the default of GitHub.
- Waiting for checks: ask every 30 seconds; clock and sleep are passed in, so tests do not wait.
- `finish.json` is written before each step that cannot be repeated. The record of a release is written before the first command.
- [MODIFIED] `runArgv()` refuses the program `git`; a release command that starts with `git` therefore lowers the level before the push (`release-git`).
- `scripts/lib/hook-rules.mjs` is at its limit of 300 lines (`tests/v3/p5/rules.test.mjs`): make room by moving code, not by raising the limit.
- The temporary worktree is made with `git worktree add --detach` outside the repo, gets `worktree.bootstrap`, and is removed afterwards, also after a failure.

## Test Matrix

Each oracle comes from `contracts.md`, not from the code. See every new test fail before the code exists.

- TC-01: each key: valid, wrong type, unknown key; `release: ["npm run x"]` instead of a list of lists → invalid (AC-1)
- TC-02: one case for each reason to refuse, also `HEAD` on `main` and detached; the fake `gh` and the bare remote see nothing (AC-2)
- TC-03: closed only; closed and parked → title with `[incomplete]`, body with reason and branch; existing draft → updated, no second PR; after a retry of the parked plan → `[incomplete]` is gone (AC-3)
- TC-04: `push.default=upstream` with `origin/main` as upstream, and `remote.origin.push` to another branch → only the feature branch changes (AC-3)
- TC-05: `finish <planDir>` while other plans are open → draft PR with `single-plan` (AC-2, AC-5)
- TC-06: final test fails → nothing pushed; rejected push → no force, reason (AC-3)
- TC-07: ready PR of a human → nothing pushed; ready PR recorded by `finish` → goes on; all parked, and one parked with the rest blocked → no PR (AC-4)
- TC-08: each lowering condition alone, and all at once → `draft-pr` with every reason; `scripts` in a nested `package.json`, only a version changed there → lowered, not lowered (AC-5)
- TC-09: checks: all pass; one fails; one skipped; one never appears; another check red that is not listed; pass for an older commit; one name twice with pass and fail; an empty list first and all passes later → merged only when all pass, when only an unlisted one is red, and in the last case (AC-6)
- TC-10: merge refused; exit code 0 but the PR is still open (queue, auto-merge) → `--disable-auto` and `ready --undo` were called, no release (AC-7)
- TC-11: stop between create, `ready`, merge and their records, call again → one PR, one merge (AC-3, AC-6)
- TC-12: PR merged by hand, PR closed by hand → goes on to the release, `pr-closed`; PR merged by hand and then newer commits → new PR, the old merge is not released (AC-4, AC-8)
- TC-13: hook with full and `finish.release` of `npm run release`: `npm run release`, `gh workflow run x.yml` → deny; `npm run test` → passed; with `"auto"` → as today (AC-10)
- TC-14: hook with full and no run: `git stash -u`, `-a`, `--all` → deny, `git stash`, `git stash list` → passed; `rm -rf` and `mv` of `.swarm` of another checkout, by an absolute and a `../` path → deny (AC-10)
- TC-15: deadline before `ready`, while waiting, before the merge → draft PR with `deadline`; after the release record → goes on (AC-6, AC-8)
- TC-16: base moved: other tree and no checks on the merge commit → no release; same tree → release (AC-8)
- TC-17: three commands, the second fails → third not started; a command that reads stdin or runs too long → ends, counts as failed (AC-8)
- TC-18: kill after the first release command, call again → no command runs, report says 1 of 3; two calls at once → the second gets exit 73; damaged `finish.json` → `E_STATE_CORRUPT`, no command (AC-9)
- TC-19: level merge without a terminal → draft PR with a reason; `SWARM_UNATTENDED=1` or any flag does not change that (AC-10)
- TC-20: `gh` missing, not logged in, invalid JSON → refused before the push (AC-2)

## NFR & Performance Budget

- Expected Data Scale: specs of 1 to 10 plans, up to some hundred commits since the start.
- Performance Budget: one process per check for changed `package.json` files, none per commit. At most one call of `gh` every 30 seconds while waiting.
- Verification Layer: integration tests with a bare remote and a fake `gh`; before a PR, one live draft PR in a private throwaway repo that the user allows.

## Out of Scope

- Hosts other than GitHub, merge queues, repairing red CI.
- Undoing a release.
- Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
