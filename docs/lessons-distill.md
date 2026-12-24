# Approved lessons distillation, 2026-12-24

Numbers follow the order of `docs/LESSONS.md` at b52a1df (41 lessons).

| # | Lesson | Action | Target | Reason | Status |
|---|---|---|---|---|---|
| 1 | Wall-clock p95 tests flake | `keep` | - | Seen again on 2026-12-24 | done |
| 2 | Test hook changes live on each harness | `keep` | - | Unit tests cannot replace it | done |
| 3 | Headless CLI workers and permissions | `keep` | - | Takes in 7 | done |
| 4 | Never chain `cd <dir> && …` | `remove` | - | Wrong: after a failed `cd`, `&&` skips the rest (tried in bash and zsh). Only `;` goes on | done |
| 5 | When an installed file moves, list what points at it | `keep` | - | Needed for every upgrade | done |
| 6 | Print new fields and the way out in plain output | `keep` | - | It repeated | done |
| 7 | Bind a branch build over the installed CLI | `merge` | 3 | Same subject: running live sessions | done |
| 8 | "Nothing there" against "could not answer" | `keep` | - | Safety rule | done |
| 9 | Push or open a PR only after the test result | `prompt` | `agents/orchestrator.md`, Stop rules | The line exists: failed tests in the final check stop the push | done |
| 10 | A new command or guard rule also belongs in the policy and "never run" lists | `merge` | 39 | Same rule: search the whole repo | done |
| 11 | Give git `refs/heads/<branch>` | `keep` | - | A test cannot catch every case | done |
| 12 | Test a review prompt on real documents | `keep` | - | Needed for the next benchmark | done |
| 13 | Pilot a benchmark first | `keep` | - | Takes in 14 | done |
| 14 | Run a prompt benchmark in a sandbox | `merge` | 13 | Same subject: building a benchmark | done |
| 15 | Run read-only commands from every place | `keep` | - | Seen again in 0.4.3 | done |
| 16 | Test the options of "read-only" commands | `keep` | - | Needed for each new command | done |
| 17 | A negative-match fixture must not hold the token | `keep` | - | Still holds | done |
| 18 | State the platform or baseline-red exception in the AC | `prompt` | `skills/d3n-plan-intake/SKILL.md` | One line where the ACs are written | done |
| 19 | Pin each observable output in the AC | `prompt` | `skills/d3n-plan-intake/SKILL.md` | Same line as 18 | done |
| 20 | Policy deny tests accept a set of reasons | `prompt` | `skills/d3n-test-audit/SKILL.md` | Can read as the opposite of 32, so both become one rule | done |
| 21 | Word-bounded scans, and denies through `decide()` | `keep` | - | A test covers only the regex half | done |
| 22 | Independent review of direct edits | `keep` | - | Useful in both last reviews | done |
| 23 | How to get a real review FAIL | `keep` | - | Written nowhere else | done |
| 24 | Run the old prompt on the same input | `keep` | - | Just used | done |
| 25 | Check what an agent says against the log | `keep` | - | Just seen | done |
| 26 | Test the order of writes by failing one | `prompt` | `skills/d3n-test-audit/SKILL.md` | Fits "Simulated crashes" | done |
| 27 | Test a guard that skips a prefix | `merge` | 38 | Overlaps with its wrapper tests | done |
| 28 | Assert the sentences that link steps | `keep` | - | Still holds | done |
| 29 | No personal paths in the public repo | `keep` | - | A test catches only a part | done |
| 30 | Fake only what is outside the repo | `keep` | - | Still holds | done |
| 31 | See a new test fail before the fix | `keep` | - | Takes in 33 | done |
| 32 | Same error code: assert the reason too | `prompt` | `skills/d3n-test-audit/SKILL.md` | A false green that any repo can have | done |
| 33 | Break one condition at a time to find weak tests | `merge` | 31 | Same idea: see the test go red | done |
| 34 | Walk through a resumable flow as a new session | `keep` | - | Still holds | done |
| 35 | "Missing" must mean valid and absent | `keep` | - | Safety rule | done |
| 36 | Two readers of a setting use the same matching rule | `keep` | - | Still holds | done |
| 37 | Bind evidence to everything it proves | `keep` | - | The `plan amend` bug is a new example | done |
| 38 | Security guards: allow exact shapes, fail closed | `keep` | - | Takes in 27 | done |
| 39 | Search the whole repo when renaming, expanding or deleting | `keep` | - | Takes in 10 | done |
| 40 | Dry-run new validators on the live task folder | `keep` | - | Still holds | done |
| 41 | A relaxation must say which checks it skips | `keep` | - | Safety rule | done |
