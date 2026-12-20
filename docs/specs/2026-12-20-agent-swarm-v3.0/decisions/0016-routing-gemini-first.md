# ADR-0016 — Route v3 work to agy Neon first; Carbon only when needed
- **Status:** Accepted (user request, 2026-12-20; revised the same day: Carbon is too quota-expensive)
- **Context:**
  - The Gemini quota is shared with other people, so spend it first.
  - Carbon uses quota fast, so Neon is the default workhorse.
  - The Claude/GPT weekly quota is at 50% and is not shared, so use it for review diversity.
  - This replaces the PLAN-DRAFT §7 split.
- **Decision:** Routing for every plan P1–P6:

  | Role | Primary | Fallback |
  |---|---|---|
  | Orchestrator, including plan-intake | `agy:gemini-pro-orchestrator-neon` | Claude Opus |
  | `heavy` tasks (tests, contracts) | Neon high | Carbon, then Claude Opus |
  | `normal` tasks | Neon medium | Hydrogen high, then Claude Sonnet |
  | `light` tasks | Hydrogen | Neon low, then Claude Sonnet |
  | Spec review | Claude Opus | Carbon |
  | Quality review | Claude Sonnet | Carbon |

  - Builders are Neon or Hydrogen and reviewers are Claude, so R-024 diversity holds without spending Carbon.
  - **Carbon is used only when one of these holds:**
    1. a `heavy` task failed once on Neon with `exit: error` and is retried;
    2. Neon is down to quota or `model-unavailable`;
    3. the user asks for it.

    The orchestrator says which one applies when it picks Carbon.
- **Trade-off:**
  - Neon writes the red-first tests (the "model inversion" of PLAN-DRAFT §5b is weakened); test quality relies more on Claude spec review.
  - Claude handles every review plus design and plan-intake (the user confirmed spare Claude quota, 2026-12-20). If it runs low, Carbon takes over review as the last fallback.
