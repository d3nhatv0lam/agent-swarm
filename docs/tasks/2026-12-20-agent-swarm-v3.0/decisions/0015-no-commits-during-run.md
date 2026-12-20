# ADR-0015 — No commits during a run; the human commits after close
- **Status:** Accepted
- **Decision:**
  - HEAD must equal `run.base` at `task done` and `close` (`E_HEAD_MOVED`, R-011).
  - The diff gate and contentFp compare the working tree to base.
  - Publish stays idle-only with the opt-in (v2.2 Plan 04).
- **Trade-off:** There are no intermediate commits inside a plan. The plan boundary (`close`, then the human commit) is the unit of history, which matches the "one plan = one branch" model for the later parallel work.
