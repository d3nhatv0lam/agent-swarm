# Plan: v2.2 Plan 02 — Code Gates: UI Verdict, INCONCLUSIVE + Evidence, Plan Metadata & `check-task.mjs`

> Status: READY. Validate via `node <bundle>/scripts/check-plan.mjs --plan docs/tasks/2026-12-18-agent-swarm-v2.2/plans/02-code-gates.md --json`.
> Read first: `../design.md` §6 (ADR-03..06), `../contracts.md` (C-03, C-08, C-09, C-10, C-11), and `../handovers/01-prompts-docs-skills-close.md` (written after Plan 01 closes).

## Plan Metadata

- Task-Folder: `docs/tasks/2026-12-18-agent-swarm-v2.2`
- Depends-On: `01-prompts-docs-skills`
- Parallel-Group: None
- Inherited-Invariants: `INV-01`, `INV-02`, `INV-03`, `INV-04`, `INV-05`, `INV-06`, `INV-07`

## Objective

Turn the v2.2 review and multi-plan rules into mechanical gates: (1) `parseVerdict` accepts `# Review: ui`, `Verdict: INCONCLUSIVE`, and an `Evidence:` block that is mandatory for `PASS` (C-08); (2) `ui-agent` becomes the sole writer of `.swarm/reviews/ui.md` (lanes, policy-core E15 reviewer sets, plan lane validation, agent frontmatter, adapters); (3) `checkClose` enforces the Hard UI Gate in `auto` mode (C-09) and blocks `INCONCLUSIVE`; (4) `check-plan` validates the optional `## Plan Metadata` format (C-03) without changing its 7-key JSON; (5) new read-only `scripts/check-task.mjs` validates a task folder (lifecycle, plan readiness, `Depends-On` DAG, `Parallel-Group` lane disjointness, `nextRunnable`); (6) `.swarm/CHECKPOINT.md`, `.swarm/lessons.draft.md`, and `.swarm/handovers/**` become Orchestrator-only runtime files (C-10). Prompts/spec/docs are updated in the same run so the new verdict format and the parser ship together.

## Acceptance Criteria

- [ ] `scripts/lib/review.mjs` `parseVerdict(text, expectedKind)` accepts kinds `spec | quality | ui`, verdicts `PASS | FAIL | INCONCLUSIVE | SKIPPED`, parses an `Evidence:` section (bullet items, same mode mechanics as `Findings:`), returns `evidence: string[]` in addition to all v2.1 keys, and adds errors: `"Evidence is required when Verdict is PASS"` (PASS with zero non-placeholder evidence items), `"Reason is required when Verdict is INCONCLUSIVE"`, `"spec review cannot be SKIPPED"` (unchanged); `PASS`/`SKIPPED` with Critical/Important findings still invalid; `INCONCLUSIVE` may contain any findings.
- [ ] `scripts/lib/review.mjs` exports `readReviewFile(repoRoot, kind)` (kind `spec | quality | ui`, same symlink/hardlink/realpath protections as today) and `listChangedPaths(repoRoot, { base })` → `{ available: boolean, paths: string[] }` (C-09 definition: `git diff --name-only <base>` ∪ untracked, excluding `.swarm/**`, repo-relative POSIX, sorted, deduped).
- [ ] `checkClose()` returns `{ ok, spec, quality, qualityRequired, ui, uiRequired, reasons }`: `uiRequired` per C-09 (reading `uiGlobs` and `review.requireUiReview` from the loaded config); when `uiRequired`, missing `ui.md` → reason `missing verdict file: .swarm/reviews/ui.md`, `ui` verdict other than `PASS` → reason, stale `Reviewed-Diff` → `ui: "STALE"` + reason; when not required, `ui.md` is optional and, if present, only checked for validity and freshness (a valid `SKIPPED` is accepted); `INCONCLUSIVE` in `spec`, `quality`, or `ui` always blocks with reason `<rel>: verdict is INCONCLUSIVE (<reason>)`; if `listChangedPaths` is unavailable, `uiRequired` is `true` whenever `uiGlobs` is non-empty and requireUiReview is not `false` (fail-closed).
- [ ] `scripts/check-close.mjs` human output becomes `CLOSE_OK (spec: S, quality: Q, qualityRequired: B, ui: U, uiRequired: R)` / `CLOSE_BLOCKED (...same fields...)` with `ui` printed as `NOT_REQUIRED` when not required and absent; `--fingerprint` unchanged.
- [ ] `scripts/lib/lanes.mjs`: `REVIEW_ROLE_OWNERS` adds `".swarm/reviews/ui.md": "ui-agent"`; `ORCHESTRATOR_STATE_FILES` adds `.swarm/checkpoint.md` and `.swarm/lessons.draft.md`; a new exported `ORCHESTRATOR_STATE_DIRS = [".swarm/handovers/"]` is enforced with the same Law #2 message as state files (case-insensitive prefix match on file tools and shell write inspection).
- [ ] `scripts/lib/policy-core.mjs` `EXPECTED_REVIEWER_OWNS` adds `"ui-agent": new Set([".swarm/reviews/ui.md"])`; E15 rules automatically treat `ui-agent` as a reviewer role (cannot be combined with a write role in one session, `defaultMainRole` cannot be `ui-agent`); `ui-agent` can write `ui.md` via native file tools but not via shell; no other role (including orchestrator) can write `ui.md`.
- [ ] `scripts/lib/plan.mjs`: `validateScopeLanes` rejects non-`ui-agent` claims on `.swarm/reviews/ui.md` and non-orchestrator claims on `.swarm/CHECKPOINT.md`, `.swarm/lessons.draft.md`, `.swarm/handovers/**`; new export `parsePlanMetadata(text)` → `{ present, taskFolder, dependsOn: string[], parallelGroup: string|null, inheritedInvariants: string[], errors: string[] }` per C-03; `analyzePlan` appends `errors` to `missing[]` as `plan metadata: <error>`; plans without the section produce identical results to v2.1 (INV-03).
- [ ] `scripts/check-plan.mjs --json` still emits exactly the 7 keys (INV-02); metadata errors only appear inside `missing[]`.
- [ ] New `scripts/check-task.mjs` implements C-11 (`--task`, `--repo`, `--json`; exits `0/2/1`) and exports `checkTask(repoRoot, taskRel)` returning the C-11 JSON shape; it validates: folder name matches C-01; `TASK.md` exists with valid `Task-Id` (= folder name) and `Lifecycle` (C-02 enum); every `## Plans` table row path exists inside the folder, has a valid C-01 plan id, a valid status enum, and `analyzePlan(...).ready === true` (with roles loaded like `check-plan`); each plan's `Plan Metadata` `Task-Folder` equals the folder (if present); every `Depends-On` id refers to a plan listed in the table; no dependency cycle (report the cycle ids); plans sharing a `Parallel-Group` do not depend on each other and have pairwise non-overlapping `Scope / Lanes` globs (`globsOverlap`); `nextRunnable` = ids with status `READY` whose dependencies are all `CLOSED`, in table order. It is read-only (never writes files).
- [ ] `agents/ui-agent.md` frontmatter gains `owns: ['.swarm/reviews/ui.md']` (keeping `readOnly: true`) and its body documents writing C-08 `ui.md` with Evidence (artifact paths, measured latencies); `agents/spec-reviewer.md` and `agents/quality-reviewer.md` document C-08 (`Evidence:` for PASS, `INCONCLUSIVE` when measurements are impossible); `agents/orchestrator.md` adds `check-task.mjs` before activating a task-folder plan and the UI gate in Phase 4; `skills/agent-swarm/SKILL.md` adds `check-task.mjs` in task-folder routing and `ui.md` in Phase 2.5; `skills/ui-audit/SKILL.md` and `skills/nfr-audit/SKILL.md` reference C-08 output; `rules/AGENTS.md` lists `ui.md` as reviewer-only.
- [ ] `scripts/sync-adapters.mjs` generic/claude/codex law text names `.swarm/reviews/ui.md` as `ui-agent`-owned, and exported `ui-agent` definitions carry the new owns.
- [ ] `spec/SWARM_SPEC.md` `### Verdict File` matches C-08 exactly, Phase 2.5 adds `ui-agent` → `ui.md` (when `uiRequired`), Phase 4 Hard Close Gate lists `ui`/`uiRequired` and INCONCLUSIVE blocking; `spec/TOOL_POLICY.md` and `spec/HARNESS_MATRIX.md` reflect `ui.md` ownership and Orchestrator-only runtime files; `README.md` documents `review.requireUiReview` (default auto), `check-task.mjs`, Plan Metadata; `CHANGELOG.md` `[Unreleased]` updated.
- [ ] `npm test` passes 100% with new tests TC-01..TC-14; the only edited existing assertion is `tests/review.test.mjs` exact-key check for `check-close --json`, extended from 5 to 7 keys (strengthened, not weakened); existing spec/quality PASS fixtures gain an `Evidence:` block (data only).

## Scope / Lanes

- `scripts/lib/review.mjs` — code-agent (lane: gates)
- `scripts/lib/lanes.mjs` — code-agent (lane: gates)
- `scripts/lib/policy-core.mjs` — code-agent (lane: gates)
- `scripts/check-close.mjs` — code-agent (lane: gates)
- `scripts/sync-adapters.mjs` — code-agent (lane: gates)
- `agents/**` — code-agent (lane: gates)
- `rules/AGENTS.md` — code-agent (lane: gates)
- `scripts/lib/plan.mjs` — code-agent (lane: task)
- `scripts/check-plan.mjs` — code-agent (lane: task)
- `scripts/check-task.mjs` — code-agent (lane: task)
- `skills/**` — code-agent (lane: task)
- `tests/**` — test-agent
- `spec/**` — docs-agent (roles.json owns)
- `README.md` — docs-agent
- `CHANGELOG.md` — docs-agent

## Contracts

1. **Formats:** `../contracts.md` C-03, C-08, C-09, C-10, C-11 are byte-exact.
2. **`scripts/lib/review.mjs`:**
   - `const VALID_VERDICTS = new Set(["PASS", "FAIL", "INCONCLUSIVE", "SKIPPED"]);` `const VALID_KINDS = new Set(["spec", "quality", "ui"]);`
   - `export function parseVerdict(text, expectedKind = null)` → `{ kind, verdict, reason, findings, evidence, reviewedDiff, valid, errors }`.
   - `export function readReviewFile(repoRoot, kind)` → `{ exists, rel, parsed }` (existing private function, now exported; kind validated against `VALID_KINDS`).
   - `export function listChangedPaths(repoRoot, { base = null } = {})` → `{ available, paths }`.
   - `export function isUiReviewRequired(changed, config)` → boolean (pure; C-09; `changed.available === false` → fail-closed rule from AC-3).
   - `checkClose(repoRoot, { base, config, diffStats, changedPaths = null })` — `changedPaths` injectable for tests.
3. **`scripts/lib/lanes.mjs`:** `REVIEW_ROLE_OWNERS` (4 entries), `ORCHESTRATOR_STATE_FILES` (+2), `export const ORCHESTRATOR_STATE_DIRS = Object.freeze([".swarm/handovers/"]);`.
4. **`scripts/lib/policy-core.mjs`:** `EXPECTED_REVIEWER_OWNS` gains `ui-agent`; `REVIEWER_ROLES` stays derived from `REVIEW_ROLE_OWNERS` (so it becomes `{spec-reviewer, quality-reviewer, ui-agent}`).
5. **`scripts/lib/plan.mjs`:** `export function parsePlanMetadata(text)`; metadata heading match `/^plan\s+metadata$/i` on the `splitSections` heading; it is not one of the 7 `SECTIONS` and must not match any of their regexes.
6. **`scripts/check-task.mjs`:** `export function checkTask(repoRoot, taskRel, { roles = null, singleAgent = null } = {})`, `export function runCli(argv, { stdout, stderr })`; `TASK.md` `## Plans` table parsing: markdown pipe rows after the header separator; first cell = backticked plan path relative to the task folder; second cell = backticked status; extra columns ignored.
7. **Spine order (Phase 1A → 1B):** lane `gates` lands `lanes.mjs` constants first (spine); lane `task` reads them (`REVIEW_ROLE_OWNERS`, `ORCHESTRATOR_STATE_DIRS`) instead of re-declaring paths in `plan.mjs` where possible; any extra shared edit → `[escalate] NEED_SPINE_EDIT`.
8. **Allowed test edits (INV-01 exception, explicit):** `tests/review.test.mjs` exact-key assertion for `check-close --json` → `["ok", "quality", "qualityRequired", "reasons", "spec", "ui", "uiRequired"]`; PASS verdict fixtures in `tests/**` gain `Evidence:\n- <proof>` lines. Nothing else in existing tests changes.

## Test Matrix

- TC-01: `parseVerdict` ui kind → `# Review: ui` + `Verdict: PASS` + Evidence + valid diff → valid; `# Review: ui` with `expectedKind: "spec"` → kind mismatch error.
- TC-02: Evidence required (null/empty) → spec/quality/ui `PASS` with no `Evidence:` header, with empty header, or only `- <placeholder>` / `- none` → invalid `Evidence is required when Verdict is PASS`; `FAIL`/`SKIPPED` without Evidence still valid.
- TC-03: INCONCLUSIVE → valid with Reason (findings of any severity allowed); without Reason → invalid; `checkClose` blocks with `verdict is INCONCLUSIVE` for each of spec/quality/ui.
- TC-04: Backward compat → all v2.1 parse cases (header, duplicate Verdict/Reason/Reviewed-Diff, malformed finding, unexpected line, spec SKIPPED) keep their exact error strings.
- TC-05: UI gate auto (boundary) → `uiGlobs: ["**/*.css"]` + changed `src/app.css` + no `ui.md` → blocked `missing verdict file: .swarm/reviews/ui.md`; changed only `scripts/x.mjs` → `uiRequired: false`, `ui: null`, close OK; `uiGlobs: []` → never required.
- TC-06: UI gate opt-out → `review.requireUiReview: false` + UI change → `uiRequired: false`; `listChangedPaths` unavailable + non-empty `uiGlobs` → `uiRequired: true` (fail-closed).
- TC-07: UI stale/invalid → `ui.md` PASS whose `Reviewed-Diff` mismatches → `ui: "STALE"` + reason; `ui.md` symlink or hardlink → `INVALID`; optional `ui.md` SKIPPED when not required → accepted.
- TC-08: check-close output → `--json` has exactly the 7 keys of Contract 8; human line contains `ui: NOT_REQUIRED` when not required.
- TC-09: Ownership (untrusted input) → `ui-agent` native write to `.swarm/reviews/ui.md` passes; `ui-agent` shell `echo x > .swarm/reviews/ui.md` denied; `code-agent`, `spec-reviewer`, `orchestrator` writes to `ui.md` denied; roles.json mapping one session to `ui-agent` + `code-agent` or `defaultMainRole: "ui-agent"` denied (E15); `ui-agent` roles.json `owns: ["src/**"]` denied (reviewer write escalation).
- TC-10: Runtime files → `orchestrator` writes `.swarm/CHECKPOINT.md`, `.swarm/lessons.draft.md`, `.swarm/handovers/01-x-pause.md` pass; `code-agent` / `test-agent` writes (file tool + shell redirect, case variants like `.swarm/Handovers/x.md`) denied with Law #2 while ACTIVE.
- TC-11: `parsePlanMetadata` → valid block parses all 4 keys; unknown key, duplicate key, bad plan id (`1-x`), self-dependency, bad group (`Group A`), bad invariant (`INV-1`) each produce one `plan metadata:` entry in `missing[]`; absent section → `present: false`, `check-plan` output identical to v2.1 for every `docs/plans/2026-*.md` (READY and not-READY alike).
- TC-12: `check-plan --json` → 7 keys exactly for a plan with metadata errors; `ready: false`.
- TC-13: `check-task` happy path & DAG → fixture task with 3 plans (`01` CLOSED, `02` READY depends `01`, `03` READY depends `02`) → exit 0, `nextRunnable: ["02-..."]`; cycle `02↔03` → exit 2 with both ids in `missing`; unknown dependency id → exit 2; `Lifecycle: IN_REVIEW` → exit 2 (invalid enum); missing `TASK.md` → exit 2; bad `--task` path escaping repo → exit 1.
- TC-14: `check-task` parallel group (concurrency) → two plans in group `ui` with disjoint lanes → OK and both runnable; overlapping `src/**` vs `src/a.mjs` → exit 2 naming both plans; same-group plan depending on its sibling → exit 2. Also runs green against `docs/tasks/2026-12-18-agent-swarm-v2.2`.

## Out of Scope

- `archive-run.mjs`, `resume.mjs`, version bump to `2.2.0` (Plan 03).
- Moving active run state out of `.swarm/` root (INV-04).
- Changing `plan.md` audit format, `check-plan --json` keys, or `computeReviewFingerprint` semantics.
- Browser automation inside scripts (ui-agent measures with its own tools; scripts only validate the verdict file).
- `git push`, publish, release (Law #5).

## Open Questions

None.
