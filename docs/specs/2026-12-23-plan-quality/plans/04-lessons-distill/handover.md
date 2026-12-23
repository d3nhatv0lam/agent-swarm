Outcome: closed
Run: 04-lessons-distill-20261223T093705Z
Base: b8b5d110d721205b36b778d413d7f05d99aab195

# Handover: 2026-12-23-plan-quality / 04-lessons-distill

## Summary

- **Spec-Id:** `2026-12-23-plan-quality`
- **Plan-Id:** `04-lessons-distill`
- **Branch:** `feat/plan-quality`
- **Result:** `close` returns the number of lessons. From 40 up it also returns and prints the path of `spec/DISTILL.md`, the procedure for distilling them. This is the last plan of the spec; the first distilling is still to do.

## Completed (with proof)

- AC-1 to AC-3: `countLessons` and `DISTILL_THRESHOLD` in `scripts/lib/cmd/close.mjs`; the reminder line in `scripts/swarm.mjs`.
- AC-4: `spec/DISTILL.md`. AC-5: the close step in `agents/orchestrator.md` and `skills/agent-swarm/SKILL.md`.
- AC-6: "Next Exact Action" below.
- Tests: `tests/v3/lessons-reminder.test.mjs`, 18 tests. Each rule and each sentence they cover was broken once in a temporary copy, and a test went red every time.
- `d3n-swarm verify` ran the full suite after the last change. Reviews: `spec` and `quality`.
- Docs: `README.md`, `CHANGELOG.md`, `spec/SWARM_SPEC.md`, `docs/BACKLOG.md`. README and CHANGELOG now also say that a change by the user at the approval starts the design challenge again (left over from plan 02).

**Check of the `quality` finding**, run live with Sonnet on a small list, one run per version: the session was stopped after the first approved row. With the old text, the next session did not know the approved table and proposed again. With the new text it continued from `docs/lessons-distill.md`. The steps from the commit to the PR were not reached, because the test session had no permission for git.

## Frozen Contracts & Invariants

- C-08 and C-09 are unchanged. The threshold is fixed at 40; a new number is a separate change to `close.mjs`, C-08, the tests and the docs.

## Known Gaps & Deferred

- The installed `d3n-swarm` is an older build, so the reminder appears only after the bundle is updated.
- `skills/d3n-plan-intake/SKILL.md` accepts a `design.md` that is still `DRAFT` (from plan 02). It is not in the backlog yet; the user decides.
- `spec/DISTILL.md`, two Minor review findings, not fixed:
  - The saved table is on the work branch, so a session that starts on another branch does not see it and proposes again.
  - It tells the agent to commit, but does not say that approving the table covers those commits. Ask for both approvals together.
- Whether a distilled lesson stops the mistake from coming back is untested.

## Pitfalls & Lessons

- The orchestrator passed on review findings and worker reports without checking them, until the user asked how anyone knows that they are right. New `[Test]` lesson in `docs/LESSONS.md`. The finding of plan 04 was then reproduced; the one of plan 02 was only shown to be fixed, not reproduced on the old text.
- The first `quality` review failed because `spec/DISTILL.md` did not save the approved table, so a stopped session lost it. That is the `[Plan]` lesson about resumable flows. It was in `docs/LESSONS.md`, but not in the brief of the worker who wrote the file.
- An acceptance criterion about the handover can only be reviewed when the handover exists. It was written before the reviews.

## Next Exact Action

1. The user approves the commit of this plan.
2. **First distilling**, outside a run, on `feat/plan-quality`, following `spec/DISTILL.md`: propose one row for each lesson in `docs/LESSONS.md` (53 today; the spec counted 50) and wait for the user's approval, also with `autonomy: "auto"`.
3. Save the approved table as `docs/lessons-distill.md` and commit it. If that file already exists, continue with it and do not propose again. Then apply the approved rows in separate commits. `check` rows that need more than a small test go to `docs/BACKLOG.md`, and their lessons stay.
4. Run `npm test`, then get an independent review of the diff: every removed lesson must have an approved row.
5. If 40 or more lessons remain, ask the user whether to raise the threshold.
6. Add the table and the result to this handover, and delete `docs/lessons-distill.md`.

**Done when** (C-09): every lesson has a row in the approved table, the approved rows are applied and committed, and `npm test` passes.

## First distilling (2026-12-23)

Done as described in "Next Exact Action", steps 2 to 4 and 6. `docs/LESSONS.md` went from 53 lessons to 28, so the reminder no longer appears and the threshold stays at 40. The user approved the whole table. `npm test`: 2144 pass, 0 fail. For the `check` rows, the code was broken in a temporary copy and the named tests went red. The independent review found no lost lesson and one Important problem: the new orchestrator sentence did not say what to do when a finding does not hold. That is fixed and has tests, like the other new prompt sentences. The fix itself was not reviewed again. Left open: the second half of lesson 10 (check an unfinished lane before redoing it) is no longer written anywhere.

Numbers are positions in `docs/LESSONS.md` at commit `f51f27d`.

| # | lesson | action | target | reason | status |
|---|---|---|---|---|---|
| 1 | Wall-clock p95 tests flake when the machine is loaded: compare against base with an … | `keep` | - | still holds | done |
| 2 | A worker's "done" is a claim: a hook may have denied the edit. Open the changed file … | `prompt` | agents/orchestrator.md, skills/agent-swarm/SKILL.md | repeats for the orchestrator | done |
| 3 | Test hook changes in a live session on each harness, with the user's other plugins on: … | `keep` | - | still holds | done |
| 4 | Test a new build next to a global install without touching it: overlay the plugin … | `merge` | lesson 15 | same subject | done |
| 5 | Briefs for cheap builders must quote the real signatures of the helpers to reuse; … | `remove` | - | covered by code-agent rule 1 and Contracts in d3n-plan-intake | done |
| 6 | Headless CLI workers auto-deny permission prompts and `mcp` tools and may abort the run: … | `keep` | - | still holds | done |
| 7 | Reviewers whose allowlist blocks `node` return bypass findings as reasoned-only; the … | `prompt` | agents/orchestrator.md, skills/agent-swarm/SKILL.md | repeats for the orchestrator | done |
| 8 | Never chain `cd <dir> && …` in agent shell commands; a failed `cd` runs the rest in the … | `keep` | - | still holds | done |
| 9 | Widening a frozen name list (e.g. `LOOSE_SKILL_NAMES`) also widens every consumer's … | `merge` | lesson 48 | same subject | done |
| 10 | Long runs can lose a session to quota mid-phase: update `.swarm/CHECKPOINT.md` at every … | `remove` | - | CHECKPOINT.md is not used by any code or prompt; v3 keeps the state in run.json | done |
| 11 | Any tool a restricted role may run on a path it chooses (e.g. `--repo <dir>`) must pin … | `check` | tests/v3/repo-config.test.mjs | exists; seen failing when the guard no longer refuses git outside the repo | done |
| 12 | Mode B `claude -p` reviews must pass `--allowedTools` so non-interactive Claude does not … | `merge` | lesson 6 | same subject | done |
| 13 | When an installed file moves, list everything that points at it before deleting the old … | `keep` | - | still holds | done |
| 14 | When the CLI returns a new field that a prompt tells agents to use, print it in the … | `keep` | - | still holds | done |
| 15 | To test a branch build of a CLI in a live session, bind it over the installed one for … | `keep` | - | still holds | done |
| 16 | A review finding and a worker's "the test goes red" are claims. Before you pass them on, … | `prompt` | agents/orchestrator.md, skills/agent-swarm/SKILL.md | repeats for the orchestrator | done |
| 17 | Before building a benchmark for a prompt, pilot it with a one-sentence prompt on a few … | `keep` | - | still holds | done |
| 18 | When a prompt benchmark hides its answers, run the reviewer in a sandbox without the home … | `keep` | - | still holds | done |
| 19 | Before building a benchmark that compares two prompts, run a few cases with the weaker … | `merge` | lesson 17 | same subject | done |
| 20 | Run each read-only command from every place an agent may call it, such as a linked … | `keep` | - | still holds | done |
| 21 | When a rule limits a role to "read-only" commands, test the options of each allowed … | `keep` | - | still holds | done |
| 22 | Before pinning "allowed existing-test edits" for a new gate, have a test author try them … | `merge` | lesson 48 | same subject | done |
| 23 | A negative-match fixture must not contain the forbidden token anywhere, including its own … | `keep` | - | still holds | done |
| 24 | When a plan changes a rule that fixtures feed (e.g. skill ownership), grep every fixture … | `merge` | lesson 48 | same subject | done |
| 25 | When an AC says "`npm test` passes 100%" but a known platform-specific failure predates … | `keep` | - | still holds | done |
| 26 | Reviewer verdict files must follow the parsed format exactly (no extra sections); run … | `remove` | - | check-close.mjs no longer exists; close checks the format | done |
| 27 | Spec-first tests written in parallel with code guess every output the AC does not pin … | `keep` | - | still holds | done |
| 28 | Policy deny tests should assert the verdict plus a set of acceptable reasons; an earlier … | `keep` | - | still holds | done |
| 29 | Source-scan invariants must use word-bounded regexes (`/\.swarm\b/`), not … | `keep` | - | still holds | done |
| 30 | Installer tests running inside an ACTIVE swarm repo must copy `BUNDLE_ITEMS` into a temp … | `remove` | - | verify runs the installer tests while a run is active, so a violation shows at once | done |
| 31 | Check every TC-xx sentence literally against test assertions (e.g., done `code-agent` vs … | `prompt` | agents/test-agent.md | work of one role; the INV-05 part belonged to an old spec | done |
| 32 | Get an independent review of direct edits too, before asking for a merge: in PR #18 it … | `keep` | - | still holds | done |
| 33 | To get a real review FAIL in a live test, finish the tasks by script with code that … | `keep` | - | still holds | done |
| 34 | When the order of writes is a safety rule, test it by making one write fail and checking … | `keep` | - | still holds | done |
| 35 | Test a hook's `ask` in every approval mode of each harness: Antigravity with … | `merge` | lesson 3 | same subject | done |
| 36 | A question that asks for approval must show the whole change or be refused: cutting long … | `check` | tests/v3/repo-config.test.mjs | exists; seen failing without the length limit | done |
| 37 | When a guard skips a prefix to find the real command, test it with a quoted script, no … | `keep` | - | still holds | done |
| 38 | When testing instruction text, also assert the sentences that lead from one step to the … | `keep` | - | still holds | done |
| 39 | When a prompt describes a flow that can be resumed, walk through it as a new session that … | `keep` | - | still holds | done |
| 40 | When a setting becomes the default for a missing value, "missing" must mean valid and … | `keep` | - | still holds | done |
| 41 | A fixed list of what an account offers goes stale when the user switches accounts, not … | `remove` | - | the orchestrator prompts already look up agy models at use | done |
| 42 | A review of only the changed files is safe only if the previous review read everything: … | `check` | tests/v3/delta-review.test.mjs | exists; seen failing without the INCONCLUSIVE branch | done |
| 43 | Before choosing an install location, check it against the rules that protect it: a bundle … | `check` | tests/v3/local-install.test.mjs | exists; seen failing with the old install location | done |
| 44 | Evidence must be bound to everything it proves (content, command, plan, base): clear or … | `keep` | - | still holds | done |
| 45 | An empty work list must not pass a gate by default: when the schema guarantees at least … | `merge` | lesson 40 | same subject | done |
| 46 | Security guards must list only data-only positions where literals may be stripped, … | `keep` | - | still holds | done |
| 47 | A gate that reads a JSON file must validate it against its schema first; defaulting a … | `merge` | lesson 40 | same subject | done |
| 48 | When rewriting a skill, expanding a frozen constant or deleting a file, search the whole … | `keep` | - | still holds | done |
| 49 | `[plan-audit]` cannot execute new validators; dry-run them against the live task folder … | `keep` | - | still holds | done |
| 50 | Allowlist exemptions must match the command exactly as typed (single line, anchored … | `merge` | lesson 46 | same subject | done |
| 51 | Any relaxation of an enforcement layer (e.g. paused runs) must be specified as "skip … | `keep` | - | still holds; drop the name of a function that no longer exists | done |
| 52 | In shell redirect parsing, `>&word` is fd duplication/close only when `word` is digits or … | `check` | tests/v3/guard.test.mjs, tests/v3/p4/proc-lock.test.mjs, tests/v3/state.test.mjs | exists; seen failing for each of the four rules | done |
| 53 | Treat `ENOTDIR` alongside `ENOENT` as deleted in file hashing/fingerprinting (for … | `check` | tests/v3/tasks-reviews-amend.test.mjs, tests/v3/delta-review.test.mjs | exists; seen failing for both rules | done |
