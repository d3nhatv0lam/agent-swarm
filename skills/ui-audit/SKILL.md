---
name: ui-audit
description: Composable UI and UX edge-case audit skill for agent-swarm enforcing runtime latency BLOCKER budgets, large-list UX, accessibility, and zero console errors.
---

# UI & UX Edge-Case Audit (`ui-audit`)

Verify visual rendering, interactive edge cases, accessibility, and runtime latency budgets for changed UI surfaces. Usable standalone or auto-activated by `ui-agent` whenever a diff matches active preset `uiGlobs`.

## 1. Activation & Artifact Hygiene
- **Automatic activation:** Triggered in Phase 2 (`ui-agent`) whenever changed files match preset `uiGlobs` in `.swarm/swarm.config.json`.
- **Read-only on repo:** Never modify UI source files during audit.
- **Artifact hygiene:** Save all temporary screenshots and browser logs strictly under `.swarm/artifacts/` (never in the repository root). Inspect screenshots inside the auditor session and return concise **text-only** findings with `file:line`.

## 2. Runtime Latency `BLOCKER` Gate
- Measure real user-interaction latency (create, edit, delete, filter, search, initial/list render) in the running app/browser against the plan's `Performance Budget` (`## NFR & Performance Budget`, C-04).
- **Fallback budget (when undeclared):** Any local UI interaction taking **`> 1000ms`** is a **`BLOCKER`**.
- **Hard rule:** Any budget overrun MUST be reported as **`BLOCKER`** — **never** report `UI_UX_PASS` when latency exceeds budget.

## 3. Large-List & Scale UX
- Seed or load a dataset matching `Expected Data Scale` (when applicable to the view).
- Verify pagination, cursor loading, or virtualization/windowing is active so scrolling, filtering, and item updates stay responsive without freezing the main thread.
- Flag missing pagination/virtualization or visible frame freezes on large lists as **`BLOCKER`**.

## 4. Mandatory UI Edge-Case Checklist
Audit every changed screen, component, and form against all 7 checks:
1. **Long text:** Test extreme unbroken strings (100+ chars, URLs, long titles) and multi-line content — verify clean wrapping or ellipsis with no container overflow or obscured buttons.
2. **Rapid double-click / duplicate submit:** Trigger rapid double-clicks on submit/create/delete controls — verify button disabling, debouncing, or idempotency prevents duplicate records or corrupt state.
3. **Modal focus trap + Esc/Enter:** Open modals/dialogs via keyboard and mouse — verify focus moves inside, Tab cycles within the modal (focus trap), `Esc` closes cleanly, `Enter` activates the intended action, and focus returns to the trigger element.
4. **Form preservation on error:** Trigger client validation and failed save/network errors — verify user-entered fields remain preserved (not wiped) and inline error guidance is visible and accessible.
5. **Responsive desktop / tablet / mobile:** Inspect desktop (`>= 1280px`), tablet (`~768px`), and mobile (`~375px`) viewports — verify zero horizontal page overflow, readable typography, usable tap targets, and non-overlapping controls.
6. **Empty / loading / error / success states:** Verify each state renders cleanly with actionable messaging (no blank screens, stuck spinners, or raw stack traces).
7. **`0 console errors`:** Enforce **`0 console errors`**, zero uncaught page exceptions, and zero failed network/static-asset requests (including `/favicon.ico` 404s).

## 5. Severity Classification & Output
- **`BLOCKER`:** Latency budget overrun (or fallback `> 1000ms`), broken primary user flow, duplicate mutation on double-click, main-thread freeze on large list, or `> 0` console/uncaught errors.
- **`MAJOR`:** Layout overflow on desktop/tablet/mobile, form reset on error, broken modal focus trap/Esc/Enter, missing error/empty state, or poor contrast/missing labels.
- **`MINOR`:** Small spacing, alignment, or visual polish defects that do not impair usability.
- Report findings with exact `file:line`, measured timings, and reproduction steps (or `UI_UX_PASS` when zero `BLOCKER`/`MAJOR` issues exist) in a **C-06 Output Exit Record** (`GAPS:`, `LESSONS:`, `DOWNSTREAM:`) returned to Orchestrator and appended to `.swarm/inbox.md`.
- **C-08 Verdict File (`.swarm/reviews/ui.md`):** Record `# Review: ui`, `Verdict: PASS | FAIL | INCONCLUSIVE | SKIPPED` (`SKIPPED` only when UI review is not required per C-09), `Reason:` (required for `FAIL`/`INCONCLUSIVE`/`SKIPPED`), `Findings:` (`BLOCKER` → `[Critical]` + `Verdict: FAIL`, `MAJOR` → `[Important]` + `Verdict: FAIL`, `MINOR` → `[Minor]`), `Evidence:` (required for `PASS`: artifact paths under `.swarm/artifacts/`, measured latencies, console-error count), and `Reviewed-Diff: sha256:<hex>`. When required measurement cannot be performed, emit `Verdict: INCONCLUSIVE` with `Reason:` — never `PASS`.
