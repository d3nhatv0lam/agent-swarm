Outcome: closed
Run: 07-finish-20261226T094657Z
Base: 60faf271f416005157c2df85f74b41c2e81a74f5

# Handover: 07-finish

## What was built (only with `autonomy: "full"`)
- `d3n-swarm finish <specDir|planDir>`: final test, push of the feature branch, one draft PR whose title and body fit the plans. For an agent it ends there.
- With `finish.level` `merge` or `release` and `publish.mode: "allow"`: it waits for the named checks on the pushed commit, merges, and runs the release commands at most once per spec. A human types the spec folder name in a terminal, or the watcher (plan 08) calls it with `ctx.watcher: true`.
- Every condition that is not met lowers the result to the draft PR and is named in `lowered`.
- Hook: commands of `finish.release` and `gh workflow run` count as a release; `git stash -u`/`-a` are denied; removing or moving `.swarm` of any checkout is denied in every mode.
- `spec/AUTONOMY_FULL.md` section 6 replaces four manual steps with one call.

## Evidence
- `d3n-swarm verify`: 4251 tests, 0 failures, 1 skipped (Windows only).
- The test authors planted 84 faults in throwaway implementations; 82 were caught, one changes no behavior, one is caught by a later check with the same result.
- Live, on a private GitHub repo with GitHub Actions (Linux, gh as installed):

| Case | Result |
|---|---|
| Called like an agent, level `release` configured | draft PR, `no-confirmation`, `main` untouched |
| Check red | PR stays a draft, `checks-failed: Test` |
| Check green, called as the watcher | merged, two harmless release commands ran once at the merge commit, 17 s |
| The same call again, twice | nothing ran again |
| Base branch moved, no CI on it | merged, `tree-changed` after 5 minutes, no release |
| PR with a merge conflict | `merge-failed`, PR is a draft again |

- A live `"full"` session (Haiku) ended with a correct `[incomplete]` draft PR in the same repo, with the text of plan 06. A second session (Haiku, once) started on that settled spec with the new section 6: it called `finish` once, pushed nothing by hand, and the draft was updated with title, reasons and blocked plans.
- Review round 1 found four real defects: a PR left ready after a lowered call; a release of a hand-merged PR with a red check; guarded files that an earlier spec on the same branch had changed; outdated text in TOOL_POLICY.md. Each code fix has a test that failed before. The merge and release were tried live again on the fixed code; the four cases themselves only in tests.
- The quality review found no wrong behavior, but four guards after the final test and the question that no test protected: removing them left 218 tests green. Each has its own test now.

Docs: README.md, spec/SWARM_SPEC.md, spec/TOOL_POLICY.md, CHANGELOG.md, spec/AUTONOMY_FULL.md.

## Decided where the contract is silent
- The push also has `--no-follow-tags --recurse-submodules=no`: a tag can start a release.
- A confirmation covers one base branch. The watcher merges only into `defaultBranch`, or GitHub's default branch when the config names none. A base that changes gives `no-confirmation`.
- HEAD on GitHub's default branch is `E_BAD_BASE`, whatever `defaultBranch` says. This needs one more call, `gh api repos/{owner}/{repo}`.
- Above `draft-pr`, guarded files also count from the merge base with the freshly fetched base branch.
- A release needs green checks on the tested commit, or on the merge commit when the files differ, also when a human merged the PR.
- A human who fast-forwards the base to `HEAD` gets no release from `finish` (`fast-forwarded`): git cannot tell then what the PR brought.
- A lost `gh` login ends the wait for checks at once.
- When the merged tree differs from the tested one, `finish` waits for the checks on the merge commit, but only 5 minutes when none of them appears.
- A failed bootstrap is `release-failed: 0` without a release record, so a later call may try again.
- TC-13 says "deny" for release commands, C-09 "like a release": a main session that can ask asks.

- Review round 3: HEAD on GitHub's default branch was not refused when the config named another one. Fixed, with tests that failed before. The merge and release were then repeated on GitHub with the final code: merged, released once (51 s), nothing on the next call.

## Known Gaps & Deferred
- After a PR was merged with another commit, the next call opens a new PR for the same `HEAD` (as C-10 says) and may release it, with checks but without the final test on the merged result (very unlikely).
- README.md does not mention `fast-forwarded`; spec/SWARM_SPEC.md does.
- Without a test: a lost login while waiting for the checks of a merge commit, and somebody else's commit merged during the merge command.
- The final test may leave changed files behind; `finish` checks only that HEAD did not move.
- The push names the branch, as C-10 says, not the tested commit. A commit in that moment reaches the draft PR, not the merge.
- When GitHub does not answer after the merge command, `finish` tries to turn the PR back into a draft (real `gh` refuses that for a merged PR). `finish` may say then that someone could still merge a PR that is merged already.
- When `ready --undo` fails, the result still says `draft-pr`; only a sentence says that the PR is ready.
- A refusal before the push (failed test, dirty tree) leaves a PR ready that a killed call had made ready.
- A check that starts only through "ready" may not be listed yet when `finish` looks again.
- GitHub may take closing keywords from the PR title into a merge commit. Somebody else's draft PR on the same branch is taken over.
- Reused branch, unlikely: unknown commits count only since the start of the present spec, so unguarded work of an earlier spec that stopped at its draft PR is merged with the next one (final test and checks cover it; the question and the PR do not name it).
- Whoever deletes `finish.json` after a release removes the only protection against a second one. The hook protects the file; a human can still delete it.
- After a `SIGKILL` the temporary worktree stays in the temp folder, and a running release command goes on.
- The PR body names escalations only for parked plans.
- Indirect ways to start a release pass the hook (`npm run -s release`, `gh api .../dispatches`). Unlikely for an honest agent.
- With `--json` in a real terminal, the prompt line itself still goes to stdout.
- Not tried: a typed confirmation in a real terminal, merge queue, auto-merge, commit statuses of other CI systems, Windows (tests run there in CI), macOS, a PR of a fork.

## For plan 08
A lost `gh` login ends the 60-minute wait at once (`checks-timeout: <name>`); C-10 does not say so.
`GIT_TERMINAL_PROMPT=0` does not stop ssh from asking for a passphrase or a host key: for the watcher, also set `GIT_SSH_COMMAND` with `-o BatchMode=yes`, unless the user has set their own, or give the network calls of git a time limit.
Call `run(args, { watcher: true, deadline, now, sleep, io })` of `scripts/lib/cmd/finish.mjs` in the same process, and name the base branch in the start summary. `finish` can wait for more than an hour. A `SIGINT` while it waits leaves the PR ready; the next call repairs that.

## Pitfalls & Lessons
- An injected `io` in every test hid that the real CLI printed text before its JSON. Added to `docs/LESSONS.md`.
- Two reviewers with different questions found different defects: the spec review the state that a later call leaves behind, the security review the paths where a human acts between two calls.
- The live trial found nothing wrong in `finish`, but three mistakes in the trial itself: ssh refuses its config inside `bwrap`, a baseline needs `settled` too, and `node --test tests/` fails on Node 24.
