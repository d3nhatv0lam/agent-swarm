---
name: d3n-nfr-audit
description: Composable NFR and scale audit skill for agent-swarm covering Anti-False-Green verification layers, pagination/virtualization, hot-path static checks, and project-scoped performance budgets.
---

# NFR & Scale Audit (`d3n-nfr-audit`)

Audit plans and diffs for data-scale, performance-budget, and verification-layer defects. Usable standalone or auto-activated by `spec-reviewer` (Phase-0 `[plan-audit]`) and `quality-reviewer` (Phase 2.5).

## 1. Activation Triggers
- **Phase-0 `[plan-audit]` (`spec-reviewer`):** Activate whenever a plan declares `## NFR & Performance Budget` (C-04) or touches data lists, tables, search/filter views, or batch/storage pipelines.
- **Phase 2.5 (`quality-reviewer`):** Activate whenever the diff touches hot paths (rendering loops, query/filter handlers, serialization/IO loops) or the plan declares C-04.
- **Standalone:** Invoke directly to audit an existing plan, PR diff, or hot-path module.

## 2. Anti-False-Green Rule (Verification Layer Integrity)
- Every quantified performance, scale, or UI-responsiveness NFR **must** declare a test case at the matching `Verification Layer` (`unit`, `integration`, `e2e-browser`, or `load`) with a **seeded dataset** reflecting `Expected Data Scale`.
- **Forbidden shortcut:** Never accept pure-unit tests of isolated JS/backend helpers as sole proof that a UI render, browser filter, or end-to-end CRUD workflow meets a latency or scale NFR.
- **Plan-audit gate:** Missing `## NFR & Performance Budget` on a list/UI/scale plan, or an NFR verified at the wrong layer, is an `[Important]` finding (`NEEDS_REVISION`).

## 3. Pagination, Virtualization & Scale Requirements
- Any UI list, table, feed, or API endpoint that can grow beyond a small bounded count (per `Expected Data Scale`) **must** implement pagination, cursoring, or windowing/virtualization.
- In Phase-0 `[plan-audit]`, flag any plan with potentially large lists lacking pagination/virtualization as `[Important]` (`NEEDS_REVISION`).
- In Phase 2.5 static audit, flag unbounded list renders (e.g., `.map()` mounting thousands of DOM rows without pagination/virtualization) as `[Important]` (`Verdict: FAIL`).

## 4. Hot-Path Static Anti-Patterns (`[Important]` → `Verdict: FAIL`)
Inspect modified hot paths and their immediate callers for:
1. **Unbounded list render:** Rendering an entire collection to DOM/UI without pagination, limit, or windowing.
2. **Full reload / DB reload after single CRUD:** Re-fetching or reloading an entire table, file, or database collection after a single create/update/delete mutation when targeted state/index updates are possible.
3. **`O(n²)` in render/filter loops:** Nested linear scans, `.find()`/`.includes()` inside `.map()`/`.filter()` on collection scale, or repeated sorting/cloning per render frame.
4. **Heavy sync I/O or JSON parse on main thread:** Blocking synchronous filesystem reads/writes, large `JSON.parse`/`JSON.stringify`, or expensive crypto/compression inside UI render paths or request-loop hot paths.

## 5. Project-Scoped Latency Budget
- Always judge against the plan's declared `Expected Data Scale` and `Performance Budget` (`## NFR & Performance Budget`, C-04) — never impose arbitrary unrelated thresholds across different app stacks.
- **Fallback budget (when undeclared):** A measured local UI interaction latency `> 1000ms` reported by `ui-agent` is a **`BLOCKER`**.

## 6. Reference Metric Menu (Choose by Stack & Context)
Select only the metrics relevant to the target repository and C-04 budget:
- **Seeded scale tiers:** Realistic fixture sizes matching `Expected Data Scale` (e.g., `1k`, `10k`, `100k` records; empty `0` and single `1` boundary tiers).
- **Latency p95:** p95/p99 wall-clock timings for critical user actions (filter, search, sort, create/edit), API endpoints, or CLI commands.
- **Query count:** Storage/DB queries executed per view load or single CRUD action (detect N+1 queries and full-table reloads).
- **Render count & DOM budget:** Component re-renders per keystroke/state change and peak mounted DOM nodes during scrolling/filtering.

## 7. Reporting Format
- **Phase-0 `[plan-audit]`:** Emit `[Important]` findings with exact plan section/line references and return `NEEDS_REVISION`.
- **Phase 2.5 (`quality-reviewer`):** Record `[Important]` findings with exact `path:line` and concrete anti-pattern impact, set `Verdict: FAIL` in `.swarm/current/reviews/quality.md`, and include reusable prevention rules in C-06 `LESSONS:`. Under C-08, include an `Evidence:` block (commands, `file:line`, measured timings/counts) whenever `Verdict: PASS`, and emit `Verdict: INCONCLUSIVE` with `Reason:` when required performance or scale evidence cannot be verified.
