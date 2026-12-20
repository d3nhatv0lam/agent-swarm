---
name: brainstorm
description: Decision-tree design interview skill for agent-swarm that compares options, audits 6 engineering dimensions, records short ADRs, and writes docs/tasks/<task-id>/design.md and TASK.md (DRAFT).
---

# Brainstorm & Design Intake (`brainstorm`)

Turn a rough idea, Epic, or MVP goal into an approved engineering design document (`design.md`) and task tracker (`TASK.md`) before writing phase plans. Works on Antigravity, Claude Code, Codex CLI, and generic `AGENTS.md` setups.

> **When to skip:** Skip `brainstorm` for small bugfixes, trivial 1–2 file edits, or already-clear single-plan tasks — go straight to `plan-intake` (or single-agent execution).

## 1. Pre-Interview Context Check
1. Inspect the repository layout, manifests, architecture docs, existing `docs/tasks/` or `docs/plans/`, and tests first.
2. Read `docs/LESSONS.md` (if present) and note any relevant Prevention Rules (`[UI]`, `[NFR]`, `[Infra]`, `[Test]`, `[Plan]`) before interviewing.
3. Never ask the user questions the codebase already answers.

## 2. Decision-Tree Interview (One Question at a Time)
Walk through unresolved product and architectural branches **one question at a time**:
- Ask a single focused question per turn — use `ask_question` (or the harness equivalent) when available.
- Always include a **recommended answer** (the simplest, safest option aligned with repo conventions).
- For every major architectural or product decision, present **2–3 concrete options with trade-offs** before locking the choice.

## 3. Mandatory 6-Dimension Engineering Review
Before drafting `design.md`, explicitly resolve every relevant dimension:
1. **Functional/Failure** — core user flows, failure modes, retries, partial failures, and rollback behavior.
2. **Data Scale/NFR** — `Expected Data Scale`, `Performance Budget` (latency/throughput/memory), pagination/virtualization, and hot paths.
3. **Architecture** — module boundaries, state ownership, frozen contracts, invariants, and backward compatibility.
4. **Security** — trust boundaries, untrusted inputs, authn/authz, path containment, secrets, and dependency risk.
5. **UI/UX** — responsive states, empty/loading/error/success states, accessibility, keyboard flows, and interaction budgets (or `N/A` for non-UI tasks).
6. **Verification Layer** — which test layer (`unit`, `integration`, `e2e-browser`, `load`) proves each requirement and NFR without false-green shortcuts.

## 4. Record Short ADRs
Capture every resolved architectural choice inside `design.md` as a concise ADR:
- **ADR-NN — `<title>`:** `Context` → `Decision` → `Trade-off`.

## 5. Write Task Folder Artifacts (`Lifecycle: DRAFT`)
1. Choose a task id matching `YYYY-MM-DD-<slug>` and create `docs/tasks/<task-id>/`.
2. Write `docs/tasks/<task-id>/design.md` following `<bundle>/spec/DESIGN.template.md` (`Context`, `Goals & Non-Goals`, `Architecture`, `NFR & Data Scale`, `Edge-Case Review (6 Dimensions)`, `ADRs`, `Out of Scope`).
3. Write `docs/tasks/<task-id>/TASK.md` following `<bundle>/spec/TASK.template.md` with `- **Lifecycle:** \`DRAFT\``, `- **Design:** \`design.md\``, and `- **Contracts:** \`None\`` (until `plan-intake` splits plans).
4. Present a concise summary of key decisions, trade-offs, and `docs/tasks/<task-id>/design.md` for user approval before handing off to `<bundle>/skills/plan-intake/SKILL.md`.
