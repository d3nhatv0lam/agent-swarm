# ADR-0014 — Plan status derived from the committed handover
- **Status:** Accepted
- **Context:** `.swarm/archive/` is gitignored, so status derived from it would differ per machine. A stored status field drifts.
- **Decision:**
  - A plan is CLOSED iff `plans/<id>/handover.md` exists with first line `Outcome: closed`. `close` writes that skeleton and the human commits it with the code.
  - ACTIVE comes from `resolveRun()`.
  - READY, BLOCKED and INVALID come from `plan check` and deps.
  - `spec.json` stores no status.
- **Trade-off:** Hand-writing `Outcome: closed` would fake a CLOSED status; it is caught in review of the commit and accepted as a low risk.
