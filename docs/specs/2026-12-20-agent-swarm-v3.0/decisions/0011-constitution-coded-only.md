# ADR-0011 — The constitution holds coded rules only
- **Status:** Accepted
- **Context:** The agy sweep (`rule-sweep.md`) found 36 distinct rules behind ~234 rule-word lines: 27 KEEP (FG 9, IRR 3, PRIV 4, CORR 10, STUCK 1) and 9 DELETE. Most KEEP rows name a v2.2 *mechanism* (hook-sessions, CHECKPOINT, run-locked, check-plan) rather than a failure.
- **Decision:**
  - `contracts/constitution.json` keeps 30 rules (FG 9, IRR 4, PRIV 7, CORR 7, STUCK 3; 24 at first draft, 29 at design rev 2, R-009 added by ADR-0019), each with a failure class, a unique error code, an enforcement point and an owning plan.
  - Judgment checks are not rules; they live as checklists in the reviewer prompts. Examples: tests capture intent, no weakened assertions beyond the glob gate, docs match code, NFR at the right layer, 0 console errors.
  - The 9 DELETE rows and the mechanism-only rows are removed in P6 prompt slimming.
- **Trade-off:** Some v2.2 MUSTs become reviewer judgment instead of hard gates; we accept that for anything we cannot check mechanically without false positives.
