# Proposal: Medium-Task Execution Profile (`lite` vs `strict`) & Orchestrator/Reviewer Quota Optimization

- **Date:** 2026-12-21
- **Status:** Replaced on 2027-01-02 by the design of [`2027-01-02-light-mode`](../specs/2027-01-02-light-mode/design.md)
- **Related Prior ADRs:**
  - [`ADR-0009`](../specs/2026-12-20-agent-swarm-v3.0/decisions/0009-drop-fast-executor.md) — Drop `fast-executor`; explicitly **rejected merging `spec-reviewer` and `quality-reviewer`** to preserve the independent second opinion.
  - [`ADR-0012`](../specs/2026-12-20-agent-swarm-v3.0/decisions/0012-models-weights-quota.md) — Task weights (`heavy` / `normal` / `light`), model lists in `models.json`, reactive quota fallback.
- **Related Files:** `models.json`, `rules/AGENTS.md`, `scripts/lib/cmd/review.mjs`, `scripts/lib/cmd/task.mjs`, `scripts/lib/models.mjs`.

---

## 1. Problem Statement

Currently, `agent-swarm` operates in two extremes:

1. **Off (idle):** Q&A or 1–2 file edits run as a single agent with only Law #5 active (`rules/AGENTS.md`).
2. **Full v3 Swarm:** Once a run starts, the orchestrator dispatches separate worker roles (`test-agent`, `code-agent`, `docs-agent`) plus up to **4 independent read-only reviewers** (`spec`, `quality`, and conditional `security`, `ui`).

In practice, this creates noticeable **quota/credit burn** for **medium-sized tasks** (e.g., 3–5 files, single logical flow, no real parallel lanes):

- Every subagent initializes a fresh context and re-reads relevant specs, code, and diffs.
- `models.json` currently routes:
  - `orchestrator`: strong models (`agy:gemini-pro-orchestrator-neon`, `claude:opus`, `codex:gpt-5.4`). Every mechanical routing turn (`task start` → spawn → wait → `task done`) carries the orchestrator context on a top-tier model.
  - `reviewer`: all entries are `effort: "high"` (`claude:opus`, `claude:sonnet`, `agy:gemini-4-carbon`, `codex:gpt-5.4`, `codex:o4-mini`).
- On `FAIL` / `INCONCLUSIVE`, the reopen loop (`maxReopens: 2`, `maxReviewStarts: 3`, `maxAttempts: 2`) multiplies context and high-effort review calls.

At the same time, letting the orchestrator **"play and referee its own work"** (build + self-review in the same context) introduces strong confirmation bias and defeats the core value proposition of `agent-swarm`.

---

## 2. Core Design Principle

> **Separate building from refereeing — even on medium tasks.**
> Do not require full multi-lane decomposition when there is no parallelism to exploit.

Specifically:
- Keep the **orchestrator strong for planning/architecture/decisions** (`brainstorm`, `plan-intake`, glob/lane design, conflict resolution, `reopen` / `plan amend`).
- On **medium tasks**, collapse unnecessary *builder* overhead while preserving **green `d3n-swarm verify` + at least one cross-model, separate-context independent review**.

---

## 3. Proposed Options for Evaluation

### Option A — Add a `lite` Execution Profile (Recommended to evaluate first)

Introduce an explicit run/plan profile (e.g., in `.swarm/config.json` or `plan.json`, defaulting to `strict`/`full` for safety or auto-selected by plan risk):

| Dimension | `lite` (Medium tasks / Low–Med risk) | `strict` / `full` (Current v3 default) |
| :--- | :--- | :--- |
| **Builders** | 1 builder (`code-agent` at `normal`, or orchestrator directly if non-parallel) handles code + tests + docs | Separate `test-agent`, `code-agent`, `docs-agent` lanes |
| **Verification** | Mandatory `d3n-swarm verify` green | Mandatory `d3n-swarm verify` green |
| **Reviewers** | 1 combined independent review (`spec` + `quality`, different model from builder) **plus** conditional `security` (auth/input/shell/crypto/hooks) and `ui` (`uiGlobs`) | Separate `spec-reviewer` + `quality-reviewer` + conditional `security` + `ui` |
| **Core Laws** | Law #1–#5 unchanged (single owner, state seal, test integrity, no commits during run, publish gate) | Law #1–#5 unchanged |
| **Estimated Quota Impact** | ~50–60% lower on 3–5 file single-flow tasks | Baseline (current v3) |

**Tension with ADR-0009:** This explicitly revisits ADR-0009's rejection of merging `spec-reviewer` and `quality-reviewer` — *not* globally, only under an opt-in `lite` profile. The reviewer evaluating this proposal should decide whether conditional opt-in merging is acceptable or whether keeping 2 separate reviewers with lower `effort` is better.

### Option B — Keep 2 Separate Reviewers, Cut Cost via Effort & Per-Role Routing

Keep ADR-0009 untouched (all 8 roles remain separate, no merged reviewer), and reduce quota strictly through `models.json` and role-level effort tuning:

- Differentiate `reviewer` model/effort by role:
  - `spec-reviewer`: `medium` effort (checklist against acceptance criteria).
  - `quality-reviewer`: `medium` (in `lite`) or `high` (in `strict`).
  - `security-agent`: always `high`.
  - `ui-agent`: `medium`.
- Allow single-builder plans (`code-agent` writes code + tests when no parallel lanes exist) without introducing a new merged reviewer role.

### Option C — Split "Planner" vs "Dispatcher" Orchestration

- Use a **strong model** for `brainstorm`, `plan-intake`, `amend`, and failure triage.
- Use a **lighter/cheaper model** (or deterministic script/CLI workflow) for purely mechanical dispatch loops (`task start` → spawn → wait → `task done` → `verify`).
- Note: harness support varies (`agy`/`claude`/`codex`), and switching models mid-session can reset prompt caching (important latency/cost trade-off to verify!).

---

## 4. Open Questions for the Stronger Model to Analyze

1. **ADR-0009 Trade-off:** On medium tasks (3–5 files), how much real defect-detection signal is lost by merging `spec-reviewer` + `quality-reviewer` into 1 cross-model review (Option A) vs keeping them separate at lower `effort` (Option B)?
2. **Test-First Integrity:** When a single `code-agent` writes both production code and tests (in `lite`), does green `verify` + an independent reviewer adequately catch "tests written to match buggy code", or should `test-agent` stay separate whenever ACs are subtle?
3. **Orchestrator Direct Build:** Should the root orchestrator *ever* edit code inside a `lite` run (via a special lease/mode), or is it cleaner to keep root strictly read-only/state-only and always spawn 1 `code-agent` so `hook-agy`/`hook-claude`/`hook-codex` stay simple and fail-closed?
4. **Auto-Classification vs Explicit Opt-In:** Should `lite` be strictly opt-in (`"profile": "lite"` in `plan.json` / `.swarm/config.json`), or heuristically suggested by `plan check` (e.g., based on task count, file count, absence of parallel lanes, and risk globs like `hooks/`, `auth/`, `scripts/lib/publish.mjs`)?
5. **Model/Effort Cache Cost:** In Option C, does switching the orchestrator model mid-session negate savings by breaking prompt caching on `agy` / `claude` / `codex`?
6. **Minimum Schema & CLI Impact:** What is the smallest backward-compatible change to `plan.schema.json`, `config.schema.json`, `models.schema.json`, `d3n-swarm review start`, and `d3n-swarm close` if we adopt Option A or B?
7. **Retry Cap Tuning:** Should `lite` default to tighter caps (e.g., `maxReopens: 1`, `maxReviewStarts: 2`) to put a hard ceiling on quota burn?
8. **Success Metric / Pilot Plan:** How should we benchmark `lite` vs `strict` (e.g., run 3–5 historical medium tasks on both profiles and compare token/quota usage, review findings caught, reopen count, and wall-clock time)?

---

## 5. Non-Goals

- Weakening Law #3 (test integrity / verifiable proof) or Law #5 (publish/deploy human gate).
- Removing `strict` / full v3 mode for large, parallel, or high-risk work.
- Adding complex proactive quota-parsing code tied to a single harness (per ADR-0012).
