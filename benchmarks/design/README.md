# Design benchmark

Asks whether a longer set of challenge questions finds more seeded design problems than the one-sentence prompt in [`baseline.md`](baseline.md). It is the pilot of [`2026-12-23-plan-quality`](../../docs/specs/2026-12-23-plan-quality/): 4 cases, 3 with one seeded problem and 1 clean. The questions were never written, so only the baseline ran.

**A human starts it or sets a cost limit, because it spends quota. Never run it in CI.** One run per case is a signal, not proof.

```bash
node benchmarks/design/run.mjs --case case-01      # one case
node benchmarks/design/run.mjs --all               # everything not done yet, 10 reviews at a time
node benchmarks/design/score.mjs benchmarks/design/results/opus-high
```

Needs Linux, `bwrap` and a logged-in `claude`. Options: `--case` (repeatable), `--mode` (only `baseline`, the default), `--model` (default `opus`), `--effort` (`high`), `--budget` (dollars per review, `3`), `--repeat` (`1`), `--out` (`benchmarks/design/results/<model>-<effort>`). An unknown case or mode, no case, or a `--repeat` that is not a positive integer exits 2 before any review starts.

A review is saved as `<case>.<mode>.<n>.json`. A valid one is skipped on the next run. It is invalid when it did not end with `success`, has no `Findings:` line, looked outside the case, or is a design review that never read the prompt. An unreadable file is invalid too. The next run renames an invalid one to `<case>.<mode>.<n>.invalid-<k>.json` and repeats it. After two invalid runs of one review, it is not started again: a human decides. A review that was killed or cut off stays in the folder as an invalid run with an unknown cost, and the scorer then says that the total is incomplete. Do not start two runners on the same `--out` folder: both would pay for the same review, and one result would overwrite the other.

The scorer costs no quota. It marks a seeded case `found` (a matching `Critical` or `Important` finding), `minor only` or `missed`, and the clean case `false alarm` (any `Critical`) or `clean`. Invalid runs are not counted as missed, but their cost is in the total. It matches patterns, so read "Check by hand" first. If it misjudges a finding, fix the pattern in `answers.mjs` and score again. When the scorer cannot read some finding bullets of a reply, it says how many; read that reply by hand.

## Files

- `cases/<id>/` is committed to a new repo for each review. A case with `contracts.md` is a contract case, the others are design cases.
- `answers.mjs` is the key. Do not name a case after its defect. After you edit a case, older results cannot be scored with the new key: run it again into a new `--out`.
- `results/` holds the full logs and is not committed.

## What the reviewer sees

The case and a bundle folder, in a sandbox without this repo, the home folder, transcripts or memory. Files directly in `~/.claude`, such as `CLAUDE.md`, stay readable, as in level 1. The reviewer runs as the main agent and returns its findings in the reply.

- **Design case:** a neutral agent with `Read`, `Glob` and `Grep`. Its message gives only the paths of the prompt (`bundle/spec/CHALLENGE.md`, a copy of `baseline.md`) and of `design.md`.
- **Contract case:** the exported `spec-reviewer` role, as a plan audit before start, with `Read`, `Glob`, `Grep`, `Write` and `Bash`, and the read-only git commands of level 1 allowed. The bundle holds `skills/d3n-nfr-audit`. It gets no `CHALLENGE.md`.

## Results, 2026-12-23

Effort `high`, one run per case and model, so 8 reviews per round.

| Round | Model | Seeded found | `Critical` on the clean case | Cost |
|---|---|---|---|---|
| 1 | Sonnet 5.6 | 3/3 | 1 | $0.42 |
| 1 | Opus 5.6 | 3/3 | 0 | $0.67 |
| 2 | Sonnet 5.6 | 3/3 | 0 | $0.44 |
| 2 | Opus 5.6 | 3/3 | 0 | $0.66 |
| 3 | Sonnet 5.6 | 3/3 | 0 | $0.49 |
| 3 | Opus 5.6 | 3/3 | 0 | $0.70 |

Total: 24 reviews, $3.38. Every seeded problem was found, with the right reasoning, read by hand, and as `Critical` except in round 1 `case-02`, where both models rated the event stream and the second location only `Important` (the 24 days for 20 booked were `Critical`). In round 3 this included the half of each defect that the text does not say.

The seeded cases got new defects before rounds 2 and 3. Only the round 3 versions are in the repo.

| Round | `case-01` | `case-02` | `case-03` |
|---|---|---|---|
| 1 | The import of 2.1 million links takes 66 minutes, and 45 are available. | An event stream and a second location that no goal needs; 24 days of work for 20 booked. | A missing exchange rate gives `null`, so a large invoice needs one approval. |
| 2 | A retry creates new link codes while the provider keeps the first upload. | Every change needs a second editor, and one of the two is on leave for eight of ten weeks. | `a.berg` and `A.Berg` count as two approvers. |
| 3 | One-time codes wait behind the campaign at the provider's rate limit and expire. | A 200-character address makes the QR code too fine on a 1 cm bookmark. | The bank account is checked at submit and read again at export. |

- In round 1 the clean case had a real gap, which Sonnet reported. It was fixed. In rounds 2 and 3 it got no `Critical` finding.
- Side findings on seeded cases were often real gaps of the case too. "Other blocking" is not a false-alarm rate.

## Decision

The stop rule applies: no seeded case was missed after the second and last hardening. The question set is not written or measured, and the one-sentence prompt ships.

What this does not show:

- There are only three seeded cases, with one run each.
- It does not show that the questions are useless. They were not tested.
- It says nothing about weaker models, other harnesses or longer designs.
- It says nothing about the value of a fresh reader compared with the author reading again.
- The seeded problems were written by the same model family that reviewed them, so they may suit it.

To continue: when a real design defect slips past the challenge, add it as a case and run the baseline on it first. `tests/design-benchmark.test.mjs` checks the cases and the key.
