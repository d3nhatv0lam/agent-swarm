# Plan: v2.2 Plan 01 — Task-Folder Templates, Handover Protocol, Composable Skills & Generic Skill Export

> Status: READY. Validate via `node <bundle>/scripts/check-plan.mjs --plan docs/tasks/2026-12-18-agent-swarm-v2.2/plans/01-prompts-docs-skills.md --json`.
> Read first: `../design.md` (§3 requirements, §6 ADR-01..13) and `../contracts.md` (INV-01..09, C-01..C-12). Formats in `contracts.md` are byte-exact.

## Plan Metadata

- Task-Folder: `docs/tasks/2026-12-18-agent-swarm-v2.2`
- Depends-On: None
- Parallel-Group: None
- Inherited-Invariants: `INV-01`, `INV-02`, `INV-03`, `INV-05`, `INV-07`, `INV-08`, `INV-09`

## Objective

Ship the low-risk half of v2.2 entirely through prompts, templates, skills, and a small generic skill-export refactor, so that the *next* runs (Plans 02–03) already use the new workflow: (1) Google-style task folders (`TASK.md`, `design.md`, `contracts.md`, `plans/`, `handovers/`) with templates; (2) the Input Handover Brief / Output Exit Record / `[pivot]` Decision-Change protocol replacing the thin v2.1 Worker Brief and `[done]`; (3) checkpoint + mid-run pause + boundary protocol using Orchestrator-owned `.swarm/CHECKPOINT.md`, `.swarm/handovers/`, `.swarm/lessons.draft.md` and post-close `docs/LESSONS.md`; (4) five composable skills (`brainstorm`, `plan-intake`, `nfr-audit`, `ui-audit`, `agent-swarm`) with edge-case/NFR/Anti-False-Green checklists wired into `spec-reviewer`, `quality-reviewer`, `ui-agent`, and Phase 3 systematic-debugging rules in `code-agent`; (5) `sync-adapters.mjs` + `install.mjs` exporting every bundled skill to Claude/Codex/generic. **No hook, policy, review-parser, or check-plan/check-close behaviour changes in this plan.**

> [!IMPORTANT]
> Do **not** document `Evidence:`, `INCONCLUSIVE`, `# Review: ui`, or `.swarm/reviews/ui.md` in any prompt/spec in this plan. The v2.1 parser rejects them (`unexpected line`), and after self-update (ADR-12) the Plan 02 run would deadlock at close. Those land in Plan 02 together with the parser. In this plan `ui-agent` reports `BLOCKER` via its Exit Record + `.swarm/inbox.md` only.

## Acceptance Criteria

- [ ] New templates exist under `spec/`: `TASK.template.md` (C-02 exact header keys `Task-Id`, `Lifecycle`, `Design`, `Contracts` and headings `## Plans`, `## Checklist`, `## Handovers`), `DESIGN.template.md` (headings `## Context`, `## Goals & Non-Goals`, `## Architecture`, `## NFR & Data Scale`, `## Edge-Case Review (6 Dimensions)`, `## ADRs`, `## Out of Scope`), `CONTRACTS.template.md` (headings `## Invariants`, `## Contracts`), `HANDOVER.template.md` (headings `## Summary`, `## Completed (with proof)`, `## Frozen Contracts & Invariants`, `## Known Gaps & Deferred`, `## Pitfalls & Lessons`, `## Next Exact Action`), `CHECKPOINT.template.md` (C-10 exactly), `LESSONS.template.md` (C-12 exactly).
- [ ] `spec/PLAN.template.md` adds two sections marked `(optional)` in their placeholder text: `## Plan Metadata` (C-03 keys) placed after the title block, and `## NFR & Performance Budget` (C-04 keys) placed after `## Test Matrix`; `## Test Matrix` placeholder lists the 6 edge-case groups (`null/empty`, `inclusive/exclusive boundaries`, `concurrency / duplicate submit`, `scale / large dataset`, `malformed / untrusted input`, `I/O / error recovery`).
- [ ] `spec/SWARM_SPEC.md` §3 replaces `### Worker Brief` with `### Input Handover Brief` (C-05 verbatim) and extends `### `[done]` Entry` into `### Output Exit Record` (C-06 verbatim), adds `### Decision-Change Entry ([pivot])` (C-07 verbatim) listing the 4 pivot points, adds a `### Checkpoint, Pause & Boundary Protocol` subsection (ADR-03: `.swarm/CHECKPOINT.md` per C-10, `.swarm/handovers/<plan-id>-pause.md`, Boundary Commit before `Base Commit`, `TASK.md` `Lifecycle` only at boundaries), and adds `### Lessons Loop` (ADR-11 + C-12). The `### Verdict File` block stays byte-identical to v2.1.
- [ ] `agents/orchestrator.md` instructs: compose every worker brief in C-05 form (embedding relevant `docs/LESSONS.md` rules under `PITFALLS`), update `.swarm/CHECKPOINT.md` at every phase transition, write `.swarm/handovers/<plan-id>-pause.md` + `Run-State: PAUSED_HANDOFF` before `/compact` or at ~150k tokens, apply C-07 at the 4 pivot points, collect C-06 `LESSONS:` into `.swarm/lessons.draft.md` and relay C-06 `DOWNSTREAM:` notes into subsequent briefs, and after `Status: CLOSED` update `TASK.md`, write `docs/tasks/<task-id>/handovers/<plan-id>-close.md`, distil `docs/LESSONS.md` (≤ 80 lines, ≤ 8 per tag), and create the boundary commit.
- [ ] `agents/code-agent.md` adds Phase 3 **Systematic Debugging** (state Root Cause + hypothesis from real log/code before each fix; attempt 2 must use a different hypothesis) and **Receiving Code Review** (verify each finding on real code; rebut wrong findings to Orchestrator with `file:line` evidence instead of applying them).
- [ ] Every role prompt `agents/{code-agent,test-agent,docs-agent,security-agent,fast-executor,ui-agent,spec-reviewer,quality-reviewer}.md` uses the C-06 Exit Record for reports (`[done]` first line unchanged) and `test-agent.md` requires NFR tests at the C-04 `Verification Layer` (no pure-unit evidence for UI/latency NFRs).
- [ ] `agents/spec-reviewer.md` Phase-0 `[plan-audit]` checklist requires the 6 edge-case groups, the Anti-False-Green rule (quantified UI/perf NFR needs a test at the right layer with a seeded dataset), and returns `NEEDS_REVISION` with an `[Important]` finding when a plan with potentially large lists lacks pagination/virtualization or lacks `## NFR & Performance Budget`; it activates `skills/nfr-audit/SKILL.md` when the plan declares NFRs.
- [ ] `agents/quality-reviewer.md` adds **NFR & Scale Static Audit** (unbounded list render, full reload after single CRUD, `O(n²)` in render/filter loops, heavy sync I/O/JSON parse on the main thread → `[Important]` → `Verdict: FAIL`) and activates `skills/nfr-audit/SKILL.md` when the diff touches hot paths or the plan has C-04; `agents/ui-agent.md` activates `skills/ui-audit/SKILL.md` when the diff matches `uiGlobs` and reports a latency overrun of the plan budget (fallback `> 1000ms`) as `BLOCKER` (never `UI_UX_PASS`).
- [ ] New `skills/brainstorm/SKILL.md` (≤ 80 lines; frontmatter `name: brainstorm`) covers: one question at a time with a recommended answer (use `ask_question` or the harness equivalent when available), 2–3 options + trade-offs per major decision, the 6 review dimensions (`Functional/Failure`, `Data Scale/NFR`, `Architecture`, `Security`, `UI/UX`, `Verification Layer`), short ADRs (`Context → Decision → Trade-off`), reading `docs/LESSONS.md`, and writing `docs/tasks/<task-id>/design.md` + `TASK.md` (`Lifecycle: DRAFT`) from the templates; it states it is skipped for small bugfixes.
- [ ] New `skills/nfr-audit/SKILL.md` and `skills/ui-audit/SKILL.md` (each ≤ 120 lines; frontmatter `name:` matching folder) contain: nfr-audit → Anti-False-Green rule, pagination/virtualization, full-reload/DB reload, latency budget, and a reference metric menu (seeded scale tiers, latency p95, query count, render count); ui-audit → runtime latency `BLOCKER` (plan budget, fallback `> 1000ms`), large-list UX, long text, rapid double-click/duplicate submit, modal focus trap + Esc/Enter, form preservation on error, responsive desktop/tablet/mobile, empty/loading/error/success states, `0 console errors`.
- [ ] `skills/plan-intake/SKILL.md` is rewritten for ADR-10: no `/grill-me` delegation sentence; input is `design.md` or an already-clear request; mandatory `Expected Data Scale` + `Performance Budget` question when the task touches data lists/UI; reads `docs/LESSONS.md`; **Plan Size Guard** (split into `docs/tasks/<task-id>/plans/NN-*.md` + `contracts.md` when estimated scope > 15 files, or > 10 acceptance criteria, or > 2 subsystems, or > 1 context window), labels `Parallel-Group` only when dependencies are done and lanes are disjoint (opt-in parallel runs, never auto-spawned); small 1-plan tasks may still use `docs/plans/<date>-<slug>.md`.
- [ ] `skills/agent-swarm/SKILL.md` routes 3 inputs (plan path → existing flow; task folder → read `TASK.md`, pick the next `READY` plan whose `Depends-On` plans are `CLOSED`; raw goal → `brainstorm` for Epic/MVP else `plan-intake`), documents the Resume protocol (read `.swarm/CHECKPOINT.md` + latest `.swarm/handovers/*` or `docs/tasks/<task-id>/handovers/*` and continue from `Next Exact Action`), the Boundary protocol, and the Lessons loop; all 5 skill files contain zero model names (INV-08).
- [ ] `scripts/sync-adapters.mjs` exports a frozen `EXPORTED_SKILLS = ["plan-intake", "brainstorm", "nfr-audit", "ui-audit"]` and writes each existing skill to `.claude/skills/<name>/SKILL.md` (claude), `.agents/skills/<name>/SKILL.md` (codex), and `.agent-swarm/<name>.md` (generic) using the existing bundle-script-ref rewriting; return objects keep `skillsDir` + `skillFile` (plan-intake path) and add `skillFiles: string[]`; plan-intake output bytes are unchanged for unchanged input (INV-09); the generic `AGENTS.md` block lists every exported skill.
- [ ] `scripts/install.mjs` extends `LOOSE_SKILL_NAMES` to include the 3 new skills and validates containment of every exported skill target for the selected harnesses (same `validateContainedTarget` pattern as plan-intake).
- [ ] `README.md` documents the task-folder workflow (with ASCII tree from C-01), the 5 composable skills, Handover/Exit Record/Resume/Lessons, and an `Optional Recommended Companion Skills` table (per phase/subagent; `mattpocock/skills` grill-me/write-a-prd, `obra/superpowers` brainstorming, `UIUXProMax`, `addyosmani/*` performance/debugging/TDD/security/ADRs, `clean-architecture`, `ponytail`, `agy-fast`, `strix`) with one-line install hints and "not bundled" note; `CHANGELOG.md` gains an `## [Unreleased]` entry; `rules/AGENTS.md` mentions the task folder + Exit Record in ≤ 4 added lines.
- [ ] `npm test` passes 100% (INV-01, with only the 2 explicit Contract 7 assertion updates) including new tests for TC-01..TC-10, and `check-plan.mjs --json` returns `ready: true` for the 4 legacy plans that are READY today (`docs/plans/2026-12-12-agent-swarm-v2.1.md`, `2026-12-13-self-host-evolve.md`, `2026-12-14-feedback-hardening-and-docs.md`, `2026-12-14-npx-installer-skills-bridge.md`; `2026-12-06-agent-swarm-v2.md` and the SUPERSEDED `2026-12-13-state-resume-archive.md` were already not READY under v2.1 lane rules and are excluded) and for `docs/tasks/2026-12-18-agent-swarm-v2.2/plans/*.md`.

## Scope / Lanes

- `agents/**` — code-agent (lane: prompts)
- `skills/**` — code-agent (lane: prompts)
- `rules/AGENTS.md` — code-agent (lane: prompts)
- `scripts/sync-adapters.mjs` — code-agent (lane: export)
- `scripts/install.mjs` — code-agent (lane: export)
- `tests/**` — test-agent
- `spec/**` — docs-agent (roles.json owns)
- `README.md` — docs-agent
- `CHANGELOG.md` — docs-agent

## Contracts

1. **Formats:** `../contracts.md` C-01, C-02, C-03, C-04, C-05, C-06, C-07, C-10, C-12 are byte-exact; prompts/templates copy them verbatim. C-08/C-09/C-11 are **not** documented in this plan.
2. **Skill frontmatter (all 5 skills):**
   ```yaml
   ---
   name: <folder name>
   description: <one sentence: what + when to use>
   ---
   ```
3. **Skill export (`scripts/sync-adapters.mjs`):**
   - `export const EXPORTED_SKILLS = Object.freeze(["plan-intake", "brainstorm", "nfr-audit", "ui-audit"]);`
   - `function exportSkills(outDir, bundleRoot, relSkillsDir, warn, { preferAbsolute = false } = {})` → `{ skillsDir: string, skillFile: string|null /* plan-intake */, skillFiles: string[] }`; missing source skill → existing-style warning, skip, continue.
   - Reuse the current plan-intake renderer for every skill (rename to `renderSkill(text, outDir, bundleRoot, opts)`; keep `renderPlanIntakeSkill` as an alias export if tests import it).
   - Generic target writes `.agent-swarm/<name>.md`; result keeps `planIntakeFile` key if present today and adds `skillFiles`.
4. **Installer (`scripts/install.mjs`):** `LOOSE_SKILL_NAMES = Object.freeze(["agent-swarm", "plan-intake", "brainstorm", "nfr-audit", "ui-audit"])`; containment checks loop over `EXPORTED_SKILLS` (import from `sync-adapters.mjs`) instead of hardcoding `plan-intake`; `--clean-loose-skills` help text lists the set generically.
5. **Prompt budget:** each `agents/*.md` ≤ 90 lines; detailed checklists live in skills (lazy-loaded) — agents only state the activation condition + `FAIL`/`BLOCKER` thresholds (REQ-4.0).
6. **Unchanged:** `scripts/lib/**`, `scripts/check-*.mjs`, `hooks.json`, `models.json`, `.swarm/reviews/*` formats.
7. **Allowed test edits (INV-01 exception, explicit):** `tests/plan.test.mjs:192` flips `assert.match(body, /\/grill-me/)` to `assert.doesNotMatch(body, /\/grill-me/)` (per ADR-10 / AC-11 / TC-05); `tests/install.test.mjs:114` updates `assert.deepEqual(LOOSE_SKILL_NAMES, ...)` from 2 items to `["agent-swarm", "plan-intake", "brainstorm", "nfr-audit", "ui-audit"]` (strengthened from 2 to 5 items per AC-14 / Contract 4 / TC-09). Nothing else in existing tests is deleted, weakened, or skipped.

## Test Matrix

- TC-01: Templates → each `spec/*.template.md` from AC-1 exists and contains its required headings/keys verbatim (`tests/templates.test.mjs`).
- TC-02: `spec/PLAN.template.md` → contains `## Plan Metadata`, `## NFR & Performance Budget`, the 4 C-03 keys, 3 C-04 keys, and all 6 edge-case group names; all 7 v2.1 required headings still present.
- TC-03: SWARM_SPEC §3 → contains `### Input Handover Brief`, `### Output Exit Record`, `### Decision-Change Entry`, the C-05/C-06/C-07 field labels (`READ FIRST:`, `INVARIANTS (MUST NOT BREAK):`, `GAPS:`, `LESSONS:`, `DOWNSTREAM:`, `[pivot]`), and does **not** contain `Evidence:`, `INCONCLUSIVE`, or `reviews/ui.md`.
- TC-04: Agents → every `agents/*.md` ≤ 90 lines, contains `LESSONS:` and `DOWNSTREAM:`; `code-agent.md` contains `Root Cause` and `Receiving Code Review`; `quality-reviewer.md` contains `NFR & Scale Static Audit`; `spec-reviewer.md` contains all 6 edge-case group names + `Anti-False-Green`; `ui-agent.md` contains `ui-audit` and `BLOCKER`; no agent file contains `Evidence:` / `INCONCLUSIVE` / `reviews/ui.md`.
- TC-05: Skills → 5 `skills/*/SKILL.md` exist with valid frontmatter (`name` = folder); `brainstorm` ≤ 80 lines, `nfr-audit`/`ui-audit` ≤ 120 lines; none matches `/gemini-|claude-|gpt-|opus|sonnet|haiku|carbon|neon|hydrogen/i` (INV-08); `plan-intake` does not contain `/grill-me`.
- TC-06: Export claude/codex/generic → `exportAdapters` writes `.claude/skills/{plan-intake,brainstorm,nfr-audit,ui-audit}/SKILL.md`, `.agents/skills/<same>/SKILL.md`, `.agent-swarm/<same>.md`; result has `skillFiles.length === 4` and `skillFile` ends with `plan-intake/SKILL.md`.
- TC-07: INV-09 regression → plan-intake export bytes equal `renderSkill(source)` output for each target; existing `sync-adapters.test.mjs` assertions unchanged and green.
- TC-08: Missing skill source (empty/null case) → bundle without `skills/ui-audit/` exports the other 3, emits exactly one warning naming `ui-audit`, does not throw.
- TC-09: Installer → `LOOSE_SKILL_NAMES` contains 5 names; local install containment rejects a symlinked `.claude/skills/brainstorm` escaping the project (malformed/untrusted input); `--clean-loose-skills` removes stale loose copies of all 5 while keeping a sibling unrelated skill.
- TC-10: README + plans → README matches `/docs\/tasks\//`, `/brainstorm/`, `/nfr-audit/`, `/ui-audit/`, `/Companion Skills/i`, `/Exit Record/`, `/LESSONS\.md/`; existing TC-10 README assertions still pass; `check-plan` is `ready` for all plans listed in the last AC.

## NFR & Performance Budget

- Expected Data Scale: 5 skills, 9 agents, ≤ 4 exported skills × 3 harness targets.
- Performance Budget: `exportAdapters` for one target stays < 200ms on the test fixture; prompt files stay within the line budgets above (token cost).
- Verification Layer: unit (`node --test`) — TC-05, TC-06.

## Out of Scope

- Any change to `scripts/lib/**`, `scripts/check-plan.mjs`, `scripts/check-close.mjs`, `hooks.json`, `models.json` (Plan 02/03).
- Verdict format changes (`Evidence:`, `INCONCLUSIVE`, `ui` kind, `.swarm/reviews/ui.md`) and `review.requireUiReview` (Plan 02).
- `check-task.mjs`, `archive-run.mjs`, `resume.mjs`, version bump to `2.2.0` (Plans 02/03).
- Exporting `skills/agent-swarm` through `sync-adapters.mjs` (unchanged install path).
- Copying third-party skills into the repo (README links only).
- Creating `docs/LESSONS.md` in this repo (created by Orchestrator at first post-close distillation).
- `git push`, publish, release (Law #5).

## Open Questions

None.
