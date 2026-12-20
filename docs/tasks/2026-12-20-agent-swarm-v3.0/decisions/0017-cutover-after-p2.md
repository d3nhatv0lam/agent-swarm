# ADR-0017 — Cutover after P2
- **Status:** Accepted (Carbon review, 2026-12-20)
- **Context:**
  - P3 is the first plan run on the v3 core. `start` needs `plan.json`, `spec.json`, and CLOSED deps derived from committed handovers (ADR-0014).
  - P1 and P2 close under v2.2 tooling, which writes neither.
- **Decision:** Right after P2 closes, the human does one cutover commit:
  1. self-update to the v3 bundle;
  2. `git mv docs/tasks/2026-12-20-agent-swarm-v3.0 docs/specs/2026-12-20-agent-swarm-v3.0`;
  3. write `spec.json` with plans 01–06 and their deps;
  4. write `plans/01-core-state/handover.md` and `plans/02-permissions-tasks/handover.md`, each a stub whose first line is `Outcome: closed`, pointing to the v2.2 handovers;
  5. convert the P3 plan to `plan.json` + `plan.md`.

  P6 keeps only the legacy moves (`docs/plans/`, `pilot-task/`).
- **Trade-off:** One manual step at the cutover in exchange for no dual-format support in the v3 code.
