# Design benchmark

Asks whether a longer set of challenge questions finds more seeded design problems than the one-sentence prompt in [`baseline.md`](baseline.md). Cases 01-04 are the pilot of [`2026-12-23-plan-quality`](../../docs/specs/2026-12-23-plan-quality/): 3 with one seeded problem and 1 clean. Cases 05-08 are real defects of this repo, and cases 09-10 have the same two kinds of defect in other domains. [`candidate.md`](candidate.md) is a longer prompt and [`table.md`](table.md) a table to fill; both were tried and **not** shipped.

**A human starts it or sets a cost limit, because it spends quota. Never run it in CI.** One run per case is a signal, not proof.

```bash
node benchmarks/design/run.mjs --case case-01      # one case
node benchmarks/design/run.mjs --all               # everything not done yet, 10 reviews at a time
node benchmarks/design/score.mjs benchmarks/design/results/opus-high
```

Needs Linux, `bwrap` and a logged-in `claude`. Options: `--case` (repeatable), `--mode` (`baseline`, the default, or `candidate`, which needs `--design`), `--model` (default `opus`), `--effort` (`high`), `--budget` (dollars per review, `3`), `--repeat` (`1`), `--design` (review only `design.md`, also when the case has contracts), `--out` (`benchmarks/design/results/<model>-<effort>`, with `-design` added for `--design`). An unknown case or mode, no case, or a `--repeat` that is not a positive integer exits 2 before any review starts.

A review is saved as `<case>.<mode>.<n>.json`. A valid one is skipped on the next run. It is invalid when it did not end with `success`, has no `Findings:` line, looked outside the case, or is a design review that never read the prompt. An unreadable file is invalid too. The next run renames an invalid one to `<case>.<mode>.<n>.invalid-<k>.json` and repeats it. After two invalid runs of one review, it is not started again: a human decides. A review that was killed or cut off stays in the folder as an invalid run with an unknown cost, and the scorer then says that the total is incomplete. Do not start two runners on the same `--out` folder: both would pay for the same review, and one result would overwrite the other.

The scorer costs no quota. It marks a seeded case `found` (a matching `Critical` or `Important` finding), `minor only` or `missed`, and the clean case `false alarm` (any `Critical`) or `clean`. Invalid runs are not counted as missed, but their cost is in the total. It matches patterns, so read "Check by hand" first. If it misjudges a finding, fix the pattern in `answers.mjs` and score again. When the scorer cannot read some finding bullets of a reply, it says how many; read that reply by hand.

## Files

- `cases/<id>/` is committed to a new repo for each review. A case with `contracts.md` is a contract case, the others are design cases. A contract case audits the first plan without a `handover.md`.
- `answers.mjs` is the key. Do not name a case after its defect. After you edit a case, older results cannot be scored with the new key: run it again into a new `--out`.
- `results/` holds the full logs and is not committed.

## What the reviewer sees

The case and a bundle folder, in a sandbox without this repo, the home folder, transcripts or memory. Files directly in `~/.claude`, such as `CLAUDE.md`, stay readable, as in level 1. The reviewer runs as the main agent and returns its findings in the reply.

- **Design case:** a neutral agent with `Read`, `Glob` and `Grep`. Its message gives only the paths of the prompt (`bundle/spec/CHALLENGE.md`, a copy of the file named after the mode) and of `design.md`.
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

## Real defects, 2026-12-23

Cases 05-08 hold this repo's own documents from the commit just before the run in which a `quality` review of the code found the defect. Only the handovers of closed plans were replaced, by one line, so that they give no hints.

| Case | Defect that the documents left open | Plan audit | Design challenge |
|---|---|---|---|
| `case-05` | A misspelled or malformed `"manual"` counts as "not set", so `auto` merges without asking | 0/2 | 0/2 |
| `case-06` | A session that dies before a group merge has no way on | 0/2 | 0/2 |
| `case-07` | A restart loses the decisions that must be settled again | 0/2 | 0/2 |
| `case-08` | The approved distilling table is not saved, so a restart loses it | 0/2 | 0/2 |

Opus 5.6, effort `high`, 16 reviews, $5.82, all read by hand. **No review reported the defect, not even as `Minor`.** The scorer says `minor only` for one audit of `case-08`; that finding is about something else. The reviews did report other problems, which were not checked one by one.

- The audits that ran before the real runs missed these four defects too, with the source code at hand.
- In the first round the audits spent a finding on the missing source files. The second round told them that the checkout holds only documents; the result was the same.
- `case-07` and `case-08` share one `design.md`, so their design challenges are four reviews of the same text.
- The defects are of two kinds: a stopped session loses its state (three cases), and a malformed value falls through to the looser default (one case).
- Whether scenario questions find them is the next section.

## Candidate prompt, 2026-12-23

`candidate.md` adds two walks to the baseline: "the flow stops after this step, what does the next person see?" and "this value is missing or misspelled, which rule applies?". It was fixed before cases 09 and 10 were written, by authors who did not see it. **Keep rule, set before the runs:** at least 3 of the 4 real defects, both new cases, and no `Critical` on the clean case.

Design reviews only, Opus 5.6, effort `high`, read by hand:

| Case | Baseline | Candidate |
|---|---|---|
| `case-05`, misspelled `"manual"` | 0/2 | 2/2 |
| `case-06`, no way on before the group merge | 0/2 | 0/2 |
| `case-07`, decisions to settle again are lost | 0/2 | 0/2 |
| `case-08`, approved table is lost | 0/2 | 1/1 |
| `case-09`, faults are lost at a takeover | 1/1 | 1/1 |
| `case-10`, unreadable hazard code | 1/1 | 1/1 |
| `case-04`, clean | not run here | no `Critical`, 2 `Important` |

12 reviews, $3.64; $9.46 with the 16 reviews above. `case-08` has one run because it shares its `design.md` with `case-07`; both candidate reviews of `case-07` reported its defect too. The scorer says `minor only` for one of them, about another gap.

**Decision:** the keep rule fails with 2 of 4, so `spec/CHALLENGE.md` stays as it is.

- The candidate is better on the real cases, but it was written after reading them. The new cases do not support it: the baseline solved both.
- It misses the same two defects each time, although one of its questions asks for exactly that state. It reports other stops of the same flow instead.
- It raises more blocking findings: 10-13 per real case, against 5-10 for the baseline. Nobody checked how many are right.
- Invented cases were solved by the shortest prompt again, also when a blind author wrote them. Only real documents told the prompts apart.

## Step and value tables, 2026-12-23

`table.md` asks an agent to fill two tables from the documents: one row per step (what is saved, what the next session does) and one row per value that decides something (missing, misspelled, wrong type). `GAP` marks a cell without a rule. The rules below were set before each round. Opus 5.6, effort `high`, read by hand. The runs used a one-off script on top of this runner's sandbox; `run.mjs` has no mode for it.

**Round 1, fill the tables.** Rule: at least 3 of the 4 real defects marked `GAP` in both runs. **Round 2, use the tables.** A fresh reader got the documents, the filled table and the shipped prompt. Rule: at least 3 of 4 as `Critical` or `Important` in both runs, and no `Critical` on the clean case.

| Case | `GAP` in the table | Reported with the table |
|---|---|---|
| `case-05`, misspelled `"manual"` | 2/2 | 1/2 |
| `case-06`, no way on before the group merge | 0/2 | 0/2 |
| `case-07`, decisions to settle again are lost | 2/2 | 0/2 |
| `case-08`, approved table is lost | 2/2 | 2/2 |
| `case-04`, clean | 34 of 48 rows | no finding |

`case-07` and `case-08` have the same documents, so they share their runs. 24 runs, $9.89.

**Decision:** round 1 passes and round 2 fails, so the table is not built.

- The defects are in the table, but among 48-86 rows with a `GAP` per real case. A check that refuses gaps would make every design answer them all, the clean one too.
- With only `design.md` the tables showed the same 3 defects in both runs. The reader then reported `case-05` once and the others never.
- For `case-06` every table says that the next session merges the group, as the contract seems to say. The defect is that nothing leads a new session to that paragraph.
- The table also showed the defects of `case-09` and `case-10`, one run each, which the baseline finds too.
- Not measured: whether an author who fills the table fixes the design while doing so, and how many of the gaps are real.
