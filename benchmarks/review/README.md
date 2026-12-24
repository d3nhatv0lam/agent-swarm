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

The case and the skill folder, in a sandbox without this repo, the home folder, transcripts or memory. "Without" removes one sentence from the role prompt and the skill file; everything else is equal. The scorer marks a review as invalid when it looked outside the case or read the skill in the wrong mode.

The reviewer runs as the main agent, not as a subagent, and without the `agent-swarm` hook.

## Decision

Keep the skill if it finds more seeded problems without flagging more clean changes. Otherwise revise or remove it. Read the "Check by hand" part first: the scorer matches patterns. If it misjudges a finding, fix the pattern in `answers.mjs` and score again.

Add every real defect that slips past a review as a new case, with a `proof` or a `mutant`. `tests/review-benchmark.test.mjs` checks both.

## Results, 2026-12-23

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

`case-11` to `case-15` have not been run against any model, so it is unknown whether they are harder. `case-11` and `case-13` to `case-15` come from `41ab790`, one per row below. `case-12` is the clean one on the same subject (opening a worktree), taken from `b096692`.

The candidates were found on 2026-12-24 by breaking 40 safety conditions in a copy of 0.4.2 (`41ab790`) and running the tests. The full suite stayed green for each one below, so a reviewer could not rely on the tests. The defect is fixed and the tests are added since then.

| Case | Source | Type | Why it is hard |
|---|---|---|---|
| `case-11` | `protectedBranchSet` (`scripts/lib/worktree.mjs`) and `publishDecision` (`scripts/lib/publish.mjs`) | Real defect | The hook read `protectedBranches` as patterns, `verify-merge --apply` compared exact names. With `release/*`, `--apply` merged into `release/1.0`. Each file looks right alone. |
| `case-13` | `verify-merge --into X --apply` without the check of the checked-out branch | Defect | The protected-branch check looks at `X`, but `git merge` changes the branch that is checked out, which can be `main`. |
| `case-14` | `git diff --no-renames` in `dryRunMergeGroup` replaced by `-M` | Defect | When one plan renames a file and another edits it, the old path disappears from the list, so the overlap is missed. |
| `case-15` | `start` on a dirty tree (`tests/v3/cli.test.mjs`, "2. Dirty tree") | Weak test | The test ran on `main`, so without the dirty check the branch check returned the same `E_BAD_BASE`. |
