# Review benchmark (level 1)

Measures whether `d3n-test-audit` helps `quality-reviewer`. It follows the "Evaluation" section of [`2026-12-22-review-quality`](../../docs/specs/2026-12-22-review-quality/design.md): 10 small changes, 8 with one seeded problem and 2 clean, each reviewed with and without the skill.

**A human starts it, because it spends quota. Never run it in CI.** One run per case is a signal, not proof.

```bash
node benchmarks/review/run.mjs --case case-04      # one case, both modes
node benchmarks/review/run.mjs --all               # everything not done yet, 6 reviews at a time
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
