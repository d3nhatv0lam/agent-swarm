# ADR-0009 — Drop fast-executor; build/test run through `d3n-swarm verify`
- **Status:** Accepted (user choice)
- **Decision:**
  - The roster is 8 roles: orchestrator, code-agent, test-agent, docs-agent, spec-reviewer, quality-reviewer, plus security-agent and ui-agent when conditional.
  - TIER_* names disappear; models come from weights (ADR-0012).
  - P2 adds the v3 model keys. The removal itself (agent file, TIER_* keys, about 100 test assertions) is done in P6 (P6-AC6), so P2 stays within size.
- **Rejected:**
  - Merging the two reviewers: loses the independent second opinion.
  - Keeping all 9: the role duplicates `verify`.
