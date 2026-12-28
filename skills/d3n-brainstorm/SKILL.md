---
name: d3n-brainstorm
description: Decision-tree design interview skill for agent-swarm that compares options, audits 6 engineering dimensions, records short ADRs, and writes docs/specs/<spec-id>/design.md.
---

# Brainstorm & Design Intake (`d3n-brainstorm`)

Turn a rough idea, Epic, or MVP goal into an approved engineering design document (`docs/specs/<spec-id>/design.md`) before writing phase plans. Works on Antigravity, Claude Code, Codex CLI, and generic `AGENTS.md` setups.

> **When to skip:** Skip `d3n-brainstorm` for small bugfixes, trivial 1–2 file edits, or already-clear single-plan tasks — go straight to `d3n-plan-intake` (or single-agent execution).

## 1. Pre-Interview Context Check
1. Inspect the repository layout, manifests, architecture docs, existing `docs/specs/` or `docs/plans/`, and tests first.
2. Read `docs/LESSONS.md` (if present) and note any relevant Prevention Rules (`[UI]`, `[NFR]`, `[Infra]`, `[Test]`, `[Plan]`) before interviewing.
3. Never ask the user questions the codebase already answers.
4. **If `design.md` already exists for this work,** keep its spec folder and do not repeat the interview:
   - **Something changed:** ask only what changed. Then, in one edit of `design.md`, set its status to `DRAFT`, update `Business Context` (add the section if it is missing) and mark each decision that relied on the old values `to settle again`. List the marked decisions, settle each one again and remove its mark. Then go to section 7.
   - **Nothing changed, not approved yet:** an earlier session stopped before approval. Settle every decision marked `to settle again` first and fill any unfinished section. Then go to section 7, even if the design was challenged before: the findings of that session are lost.
   - **Nothing changed, approved:** hand off as in section 8.

## 2. Business Context
Ask this before any technical question, one question at a time with a recommended answer. Ask only what can change the design:
- **Goal** — the business result this must bring.
- **Real scale** — users and data today, and what is realistic later.
- **Deadline and budget** — time, money, people, quota.
- **Who operates it** — who runs it and fixes it.
- **Cost of a failure** — what an outage, a wrong result or lost data costs.
- **Hard to change later** — public names, stored data, external contracts.

Mark every answer that no human confirmed as `assumption` in `design.md`.

## 3. Decision-Tree Interview (One Question at a Time)
Walk through unresolved product and architectural branches **one question at a time**:
- Ask a single focused question per turn — use `ask_question` (or the harness equivalent) when available.
- Always include a **recommended answer** (the simplest, safest option aligned with repo conventions).
- For every major architectural or product decision, present **2–3 concrete options with trade-offs** before locking the choice. When the decision is about something to build, one option is an existing solution (code in the repo, the standard library or the platform, an installed dependency, or a maintained library that you looked up), or the ADR says why none fits.

## 4. Mandatory 6-Dimension Engineering Review
Before drafting `design.md`, explicitly resolve every relevant dimension:
1. **Functional/Failure** — core user flows, failure modes, retries, partial failures, and rollback behavior. Play one week of normal use as in section 3 of `<bundle>/skills/d3n-test-audit/SKILL.md`, and settle each surprise with the user.
2. **Data Scale/NFR** — `Expected Data Scale`, `Performance Budget` (latency/throughput/memory), pagination/virtualization, and hot paths.
3. **Architecture** — **Deep Modules** (narrow interfaces hiding deep complexity; avoid shallow pass-through wrappers), **Vertical Slices** (end-to-end runnable plan boundaries), state ownership, frozen contracts, invariants, and backward compatibility.
4. **Security** — trust boundaries, untrusted inputs, authn/authz, path containment, secrets, and dependency risk.
5. **UI/UX** — responsive states, empty/loading/error/success states, accessibility, keyboard flows, and interaction budgets (or `N/A` for non-UI tasks). For a new or changed screen, write a screen map as in sections 1 and 2 of `<bundle>/skills/d3n-ui-design/SKILL.md`, with a simple text mockup of each screen at phone width, into `## Screens` of `design.md`.
6. **Verification Layer** — which test layer (`unit`, `integration`, `e2e-browser`, `load`) proves each requirement and NFR without false-green shortcuts.

## 5. Record Short ADRs
Capture every resolved architectural choice inside `design.md` as a concise ADR:
- **ADR-NN — `<title>`:** `Context` → `Decision` → `Trade-off`.

## 6. Write Spec Folder Artifacts
1. Choose a spec id matching `YYYY-MM-DD-<slug>` and create `docs/specs/<spec-id>/`.
2. Write `docs/specs/<spec-id>/design.md` following `<bundle>/spec/DESIGN.template.md` (`Context`, `Business Context`, `Goals & Non-Goals`, `Architecture`, `Screens` for a new or changed screen, `NFR & Data Scale`, `Edge-Case Review (6 Dimensions)`, `ADRs`, `Out of Scope`). Keep its status `DRAFT` until the user approves it.

## 7. Challenge the Design
Let someone who did not write the design try to disprove it, before you ask for approval:
1. Start a subagent with an empty context. Give it only the paths of `design.md` and `<bundle>/spec/CHALLENGE.md`, and nothing about the interview.
2. For each finding, fix the design or reject the finding with a reason. Never drop a finding silently: keep the open and rejected ones of every round for the approval request.
3. If a `Critical` finding changed the design, start a new subagent for the next round, in the same way. After 3 rounds in this session, stop and ask the human how to go on.
4. If the subagent fails or its reply has no `Findings:` line, the challenge **did not finish**. Never report it as clean.
5. If the harness has no subagents, re-read the design yourself with `<bundle>/spec/CHALLENGE.md`. That challenge is **not independent**.

The challenge never blocks: the human decides.

## 8. Ask for Approval
1. Present a concise summary of key decisions, vertical-slice plan split, trade-offs, and `docs/specs/<spec-id>/design.md` for user approval. List the open findings, and the rejected ones with their reasons. Say so when the challenge did not finish or was not independent. When there is a `## Screens`, show the screen map and the mockup in the request itself; the user approves them with the design.
2. If the user changes something instead of approving, or answers a finding that was written as a question, follow **Something changed** in section 1.
3. After approval, set the status in `design.md` to `APPROVED` and hand off to `<bundle>/skills/d3n-plan-intake/SKILL.md`.
