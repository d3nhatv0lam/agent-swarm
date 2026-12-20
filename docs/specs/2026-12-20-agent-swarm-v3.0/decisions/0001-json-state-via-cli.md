# ADR-0001 — Run state in JSON, changed only by the CLI
- **Status:** Accepted (2026-12-20, PLAN-DRAFT §1–2)
- **Context:** v2.2 stores the same fact in 3–6 hand-edited markdown files. Only ACTIVE/CLOSED entry is enforced in code; torn reads fail open.
- **Decision:**
  - One `current/run.json` per run, written by `d3n-swarm` with atomic tmp+rename under a token-checked lock and a `rev` counter.
  - Markdown is narrative only.
  - Breaking change; no migration of v2.2 runs or task folders.
- **Trade-off:** Agents can no longer patch state by hand (by design). Every state transition needs a CLI command and a test.
