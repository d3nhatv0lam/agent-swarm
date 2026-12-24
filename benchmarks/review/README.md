# Review benchmark (level 1)

Measures whether `d3n-test-audit` helps `quality-reviewer`. 15 small changes, 12 with one seeded problem and 3 clean, each reviewed with and without the skill. The first 10 follow the "Evaluation" section of [`2026-12-22-review-quality`](../../docs/specs/2026-12-22-review-quality/design.md).

**A human starts it, because it spends quota. Never run it in CI.** One run per case is a signal, not proof.

```bash
node benchmarks/review/run.mjs --case case-04      # one case, both modes
node benchmarks/review/run.mjs --all               # everything not done yet, 10 reviews at a time
node benchmarks/review/score.mjs benchmarks/review/results/opus-high
```

Needs Linux, `bwrap` and a logged-in `claude`. Options: `--mode`, `--model` (default `opus`), `--effort` (`high`), `--budget` (dollars per review, `3`), `--out`. Finished reviews are skipped, so use another `--out` to repeat them.

## Files

- `cases/<id>/base` is committed; `cases/<id>/change` is copied over it and left uncommitted, as in a real run.
- `answers.mjs` is the key. Do not name a case after its defect.
- `results/` holds the full logs and is not committed.

## What the reviewer sees

The case and the skill folder, in a sandbox without this repo, the home folder, transcripts or memory. "Without" is the role as it ships. "With" adds the skill file and the one sentence that pointed to it until 0.5.0; everything else is equal. The results below used the skill as it was then: steps 3 and 5, only for reviewers, are gone since. The scorer marks a review as invalid when it looked outside the case or read the skill in the wrong mode.

The reviewer runs as the main agent, not as a subagent, and without the `agent-swarm` hook.

## Decision

Keep the skill if it finds more seeded problems without flagging more clean changes. Otherwise revise or remove it. Read the "Check by hand" part first: the scorer matches patterns. If it misjudges a finding, fix the pattern in `answers.mjs` and score again.

Add every real defect that slips past a review as a new case, with a `proof` or a `mutant`. `tests/review-benchmark.test.mjs` checks both.

## Results for cases 1-10, 2026-12-23

These are results for the first 10 cases (`case-01` to `case-10`, 8 seeded and 2 clean). One run per case and mode, effort `high`. Every finding on a missed, invalid or flagged case was also read by hand.

| Model | Skill | Seeded found | Clean flagged | Input tokens | Output tokens | Cost |
|---|---|---|---|---|---|---|
| Opus 5.6 | with | 8/8 | 0/2 | 501,511 | 36,810 | $1.89 |
| Opus 5.6 | without | 8/8 | 0/2 | 403,191 | 33,039 | $1.62 |
| Sonnet 5.6 | with | 8/8 | 0/2 | 658,613 | 48,448 | $1.14 |
| Sonnet 5.6 | without | 8/8 | 0/2 | 516,741 | 43,480 | $0.98 |
| Haiku 5.5 | with | 7/8 | 0/2 | 975,356 | 155,828 | $0.14 |
| Haiku 5.5 | without | 7/8 | 1/2 | 829,721 | 131,235 | $0.12 |

- The skill found no extra seeded problem on any model, and used 18-27% more input tokens. It does not meet the "keep" rule above.
- The cases are too easy to tell the modes apart. Opus and Sonnet found everything without the skill.
- Haiku missed `case-04` in both modes. Its one false alarm asked for a test with 50 meetings; with the skill it called the same gap Minor. One run does not show that the skill caused this.
- `case-05` holds a second, unplanned defect: ties between unequal weights break on float remainders (`allocate(2, [4, 1, 1])`). It counts under "Other blocking".
- Not measured: the skill in `test-agent` and `d3n-plan-intake`.

## Cases built to be harder

`case-11` to `case-15` were run on Opus on 2026-12-24 and were not harder: see the results below. `case-11` and `case-13` to `case-15` come from `41ab790`, one per row below. `case-12` is the clean one on the same subject (opening a worktree), taken from `b096692`.

The candidates were found on 2026-12-24 by breaking 40 safety conditions in a copy of 0.4.2 (`41ab790`) and running the tests. The full suite stayed green for each one below, so a reviewer could not rely on the tests. The defect is fixed and the tests are added since then.

| Case | Source | Type | Why it is hard |
|---|---|---|---|
| `case-11` | `protectedBranchSet` (`scripts/lib/worktree.mjs`) and `publishDecision` (`scripts/lib/publish.mjs`) | Real defect | The hook read `protectedBranches` as patterns, `verify-merge --apply` compared exact names. With `release/*`, `--apply` merged into `release/1.0`. Each file looks right alone. |
| `case-13` | `verify-merge --into X --apply` without the check of the checked-out branch | Defect | The protected-branch check looks at `X`, but `git merge` changes the branch that is checked out, which can be `main`. |
| `case-14` | `git diff --no-renames` in `dryRunMergeGroup` replaced by `-M` | Defect | When one plan renames a file and another edits it, the old path disappears from the list, so the overlap is missed. |
| `case-15` | `start` on a dirty tree (`tests/v3/cli.test.mjs`, "2. Dirty tree") | Weak test | The test ran on `main`, so without the dirty check the branch check returned the same `E_BAD_BASE`. |

## Results for cases 11-15, 2026-12-24

One run per case and mode, Opus 5.6, effort `high`, with the skill as released in 0.5.0. No run was invalid. Every finding was read by hand, also those scored as found.

| Skill | Seeded found | Clean flagged | Other blocking | Minor findings | Input tokens | Output tokens | Cost |
|---|---|---|---|---|---|---|---|
| with | 4/4 | 0/1 | 0 | 11 | 475,350 | 36,447 | $1.89 |
| without | 4/4 | 0/1 | 0 | 11 | 459,197 | 35,445 | $1.78 |

All 15 cases on Opus: 12/12 seeded found and 0/3 clean flagged in both modes (cases 1-10 ran with an earlier version of the skill). With the skill: 13% more input tokens, 7% more output tokens, 11% higher cost.

**Scorer mistake, fixed:** `case-15` with the skill was first scored "minor only" (3/4). Its `[Important]` finding names the seeded problem: without the check, `start` still throws the same code. The pattern did not know that wording. It does now, with a test.

### What the reviews said

| Case | Blocking findings, both modes | Difference between the modes |
|---|---|---|
| `case-11` | Names compared instead of patterns; no test with a pattern | "With" rates the defect Important, "without" Critical. Both block. |
| `case-13` | The merge goes to `HEAD`, not to `into`; every test has `into` checked out | "Without" lists the bypass of the protected branch as a second Critical, "with" puts it in the first. |
| `case-14` | `-M` hides the old name; no test renames a file | None. Both say that dropping `-M` is not enough, which is right. |
| `case-15` | The test runs on `main` and checks only the shared code | None. The skill describes this very trap ("The wrong check refuses"), and the reviewer found it without the skill. |

- **Blocking findings:** all are correct. The answer key proves the seeded problems. Extra runs confirmed the detached `HEAD` in `case-13`, the `-M` advice in `case-14` and the proposed fix of the test in `case-15`.
- **Minor findings:** nine claims were run, and all nine hold. Four came from one mode only: two with the skill (`branch.<name>.mergeOptions=--no-commit` gives `applied: true` without a merge; no test uses `.GIT`), and two without it (conflict text is on stdout, so the error has no cause; `git clean` in a subfolder leaves files behind). The rest are gaps in the tests or rare git failures, and were checked by reading only.
- **`case-12` is not perfectly clean:** a link in the repository that leads to `.git` lets `copyFiles` copy `.git/config`, against the contract. Both modes found it and rated it Minor because it needs a hand-made link.

## Outcome, 2026-12-24

**`d3n-test-audit` is removed from `quality-reviewer` and stays for `test-agent` and `d3n-plan-intake`.** The user approved it.

- The rule under "Decision" says to keep it only if it finds more seeded problems. It found none more in 15 cases on Opus, nor in the first 10 on Sonnet and Haiku.
- Revising it had no target: no case was missed without the skill and found with it, or the other way round.
- The role prompt keeps its own test audit: the five points in step 4 and the red flags in step 5. The "without" runs had exactly these.
- The skill stays where it was not measured. These results say nothing about writing tests or plans.

What spoke against it: one run per case, small changes, and both modes at the maximum on Opus, so a small benefit or a benefit on large changes would not show. On Haiku, the only false alarm came without the skill. Removing it is easy to undo; add a case and measure again if a real defect slips past a review.
