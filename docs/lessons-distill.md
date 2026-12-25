# Distilling `docs/LESSONS.md`: approved table

Approved by the maintainer on 2026-12-25. Numbers follow the order of `docs/LESSONS.md` at fd2d901 (50 lessons). Procedure: [`spec/DISTILL.md`](../spec/DISTILL.md).

**Condition for every `prompt` row:** try the old and the new prompt on the same input first. A line that makes no difference is not added, and its lesson stays (34 and 49 then merge into 44, 42 into 41, 35 into 29).

| # | Lesson | Action | Target | Reason | Status |
|---|---|---|---|---|---|
| 1 | Wall-clock p95 tests flake on a loaded machine | keep | - | Still holds | done |
| 2 | Test hook changes live on each harness | keep | - | Unit tests cannot replace it | done |
| 3 | Headless CLI workers, `bwrap` | keep | - | Takes in 15 | done |
| 4 | When an installed file moves, list what points at it | keep | - | Needed for every upgrade | done |
| 5 | Print new fields in plain output too | keep | - | It repeated | done |
| 6 | "Nothing there" against "could not answer" | keep | - | Takes in 11 and 13 | done |
| 7 | Give git `refs/heads/<branch>` | keep | - | Tests do not catch a new call | done |
| 8 | A guard must know every spelling of a path | keep | - | Safety rule | done |
| 9 | Merge stacked PRs from the bottom up | keep | - | Written nowhere else | done |
| 10 | Compare paths through `resolveRealPath` | keep | - | Takes the root-loop rule of 13 | done |
| 11 | Tell apart the exit codes of an outside tool | merge | 6 | Same rule | done |
| 12 | A hook that crashes or times out does not block | keep | - | Safety rule | done |
| 13 | Do not read "git is not installed" from an exit code | merge | 6, 10 | Same rule as 6; the loop part goes to 10 | done |
| 14 | Look for changed paths above a folder too | check | `tests/v3/role-skills.test.mjs` (exists) | Breaking the code in two ways turned it red; a submodule has no test of its own | done |
| 15 | Run a role through headless `agy` | merge | 3 | Same subject | done |
| 16 | Test a review prompt on real documents | merge | 17 | Same subject: benchmark design | done |
| 17 | Pilot a benchmark first | keep | - | Takes in 16 | done |
| 18 | Run read-only commands from every place | keep | - | Takes in 31 | done |
| 19 | Test the options of "read-only" commands | merge | 46 | Known cases have tests; the rule for new commands stays | done |
| 20 | A negative fixture must not hold the token | merge | 21 | Same subject: text scans | done |
| 21 | Word-bounded scans, denies through `decide()` | keep | - | Takes in 20 | done |
| 22 | Independent review of direct edits | keep | - | Still holds | done |
| 23 | How to get a real review FAIL | keep | - | Takes in 25 and 36 | done |
| 24 | Run the old prompt on the same input | keep | - | Takes in 37 | done |
| 25 | Check what an agent says against the log | merge | 23 | Same subject: live trials | done |
| 26 | Assert the sentences that link steps | keep | - | Still holds | done |
| 27 | No personal paths in the public repo | keep | - | A test catches only a part | done |
| 28 | Fake only what is outside the repo | `prompt`, now keep | - | Trial: no difference, so no prompt line | done |
| 29 | See a new test fail before the fix | keep | - | Still holds | done |
| 30 | `git status` refreshes the index | keep | - | Still holds | done |
| 31 | Test a hook rule with each worker role | merge | 18 | Same idea: try it from every caller | done |
| 32 | How to write a benchmark case | keep | - | Needed for the next benchmark | done |
| 33 | Look for siblings of a hole, and fuzz | keep | - | Still holds | done |
| 34 | Fixing a false refusal can open a hole | `prompt`, now merge | 44 | Trial: no difference, so no prompt line | done |
| 35 | Break the rule of each new refusal once | `prompt`, now merge | 29 | Trial: no difference, so no prompt line | done |
| 36 | Prepare packages of a trial project before `start` | merge | 23 | Same subject: live trials | done |
| 37 | Run the old prompt before telling a reviewer how to rate | merge | 24 | Same rule, one more example | done |
| 38 | Try the finished change for real before a PR | keep | - | The user had to ask for it | done |
| 39 | Rate each way around the hook before fixing it | keep | - | The user had to ask about four times | done |
| 40 | Walk through a resumable flow as a new session | keep | - | Still holds | done |
| 41 | "Missing" must mean valid and absent | `prompt`, now keep | - | Trial: no difference, so no prompt line; takes in 42 | done |
| 42 | Two readers of a setting use the same rule | `prompt`, now merge | 41 | Trial: no difference, so no prompt line | done |
| 43 | Audit approved plans against the code | keep | - | Takes in 48 | done |
| 44 | List what else a skipped check protected | `prompt`, now keep | - | Trial: no difference, so no prompt line; takes in 34 and 49 | done |
| 45 | Bind evidence to everything it proves | keep | - | Safety rule | done |
| 46 | Guards allow exact shapes and fail closed | keep | - | Takes in 19 | done |
| 47 | Search the whole repo when renaming, expanding or deleting | keep | - | Still holds | done |
| 48 | Dry-run new validators on the live task folder | merge | 43 | Same subject | done |
| 49 | A relaxation must say which checks it skips | `prompt`, now merge | 44 | Trial: no difference, so no prompt line | done |
| 50 | Do not let one agent carry data to another | keep | - | Still holds | done |
