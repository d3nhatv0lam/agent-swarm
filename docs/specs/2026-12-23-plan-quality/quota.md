# Quota ledger

- **Choice (user, 2026-12-23):** up to $20 for this spec. Rules: `contracts.md`, INV-01.

| Date | Run | Reviews | Cost | Total |
|---|---|---|---|---|
| 2026-12-23 | Pilot round 1, Sonnet, baseline | 4 | $0.42 | $0.42 |
| 2026-12-23 | Pilot round 1, Opus, baseline | 4 | $0.67 | $1.09 |
| 2026-12-23 | Pilot round 2, Sonnet, baseline | 4 | $0.44 | $1.53 |
| 2026-12-23 | Pilot round 2, Opus, baseline | 4 | $0.66 | $2.19 |
| 2026-12-23 | Pilot round 3, Sonnet, baseline | 4 | $0.49 | $2.68 |
| 2026-12-23 | Pilot round 3, Opus, baseline | 4 | $0.70 | $3.38 |
| 2026-12-23 | Plan 02 live check, `d3n-brainstorm` on Claude Code, Sonnet, 2 turns with 2 challenge rounds | 1 session | $0.59 | $3.97 |
| 2026-12-23 | Plan 02 live check, restart on a design with a decision marked `to settle again`, Sonnet, 1 turn | 1 session | $0.11 | $4.08 |
| 2026-12-23 | Plan 04 check of a review finding: `spec/DISTILL.md` before and after the fix, session stopped after one row, Sonnet, 2 × 2 sessions | 4 sessions | $0.38 | $4.46 |

Highest price measured per review: Opus $0.34, Sonnet $0.20.

**Pilot round 1, read by hand:** both models found all three seeded problems, with the right reasoning. In `case-02` only the 24 days for 20 booked were `Critical`; the event stream and the second location were `Important`, which also counts as found. `case-04`: Opus had no findings; Sonnet raised one `Critical` (members without e-mail are on no list before day ten), which is a real gap in the case, so the case is fixed and that is not a hardening round. Hardenings used: 0 of 2.

**Pilot round 2, read by hand** (new defects in cases 01-03, first hardening): both models found all three as `Critical`, with the right reasoning. `case-04`: no `Critical` or `Important` finding from either model. Hardenings used: 1 of 2.

**Pilot round 3, read by hand** (new defects in cases 01-03, second hardening): both models found all three as `Critical`, including the half that the text does not say. `case-04`: only `Minor` findings. Hardenings used: 2 of 2.

**Decision (C-07):** the stop rule applies. Plan 02 ships the short variant, and plan 03 is skipped. `spec.json` and plan 04 are changed after plan 01 is closed, before plan 02 starts.
