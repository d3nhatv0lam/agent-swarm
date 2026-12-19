# Handover: 2026-12-18-agent-swarm-v2.2 / 01-prompts-docs-skills (close)

> Written by Orchestrator before a context-window pause (`.swarm/handovers/<plan-id>-pause.md`) or at a plan boundary after `Status: CLOSED` (`docs/tasks/<task-id>/handovers/<plan-id>-close.md`).

## Summary

- **Task-Id:** `2026-12-18-agent-swarm-v2.2`
- **Plan-Id:** `01-prompts-docs-skills`
- **Branch / Commit:** `feat/v2.2-01-prompts` @ Base `97961344dfbbe034d9d72f74896fa930db03a32b` → Plan 01 work commit `4c6dd95` + this boundary commit (local only, not pushed)
- **Status:** `CLOSED` on 2026-12-19 with `check-close.mjs --json` → `ok: true` (spec `PASS` 16/16 AC, quality `PASS`, `qualityRequired: true`, `Reviewed-Diff: sha256:6a7d116447286b9a38c513ab9975fbea1873141ee2d4206788e758cd226eeb98`). Task-folder templates, the Input Handover Brief / Exit Record / pivot / checkpoint / lessons protocols, 3 new composable skills (`brainstorm`, `nfr-audit`, `ui-audit`), upgraded `plan-intake` + `agent-swarm` skills, and generic 4-skill export are in place. The run started on Antigravity (Phase 0–1B) and was resumed and closed with a Claude Code Orchestrator after the Antigravity session ran out of quota mid-Phase-1B.

## Completed (with proof)

- Phase 0 — `check-plan.mjs --json` READY + `spec-reviewer` `[plan-audit]` `PASS` (`.swarm/reviews/plan.md`, `Reviewed-Plan: sha256:b0a58a70…`).
- `T-TEST` (test-agent, Antigravity) — TC-01..TC-10 authored in `tests/templates.test.mjs`, `tests/sync-adapters.test.mjs`, `tests/install.test.mjs`, `tests/doc-contracts.test.mjs`; only the 2 Contract-7 assertion edits (`tests/plan.test.mjs:192`, `tests/install.test.mjs:114`).
- `T-CODE-EXPORT` (code-agent lane export, Antigravity) — `scripts/sync-adapters.mjs` `EXPORTED_SKILLS`, `renderSkill`, `exportSkills`, generic block; `scripts/install.mjs` `LOOSE_SKILL_NAMES` (5) + containment loop over `EXPORTED_SKILLS`.
- `T-CODE-PROMPTS` / `T-DOCS` — files written on Antigravity; Exit Records posted by verify-and-report re-dispatch (`agy -p`, `SWARM_ROLE`, Gemini Helium high), all lane AC PASS, no further edits.
- Phase 2 (Orchestrator) — `run-locked.mjs -- npm test` → 188/189 (see Known Gaps); `check-plan --json` `ready: true` for the 4 legacy READY plans + 3 v2.2 plans; `### Verdict File` block byte-identical to Base; `rules/AGENTS.md` `+2/-2`; reviewer frontmatter/anchors identical to Base.
- `T-SEC` (security-agent) — no exploitable issues in `scripts/install.mjs` / `scripts/sync-adapters.mjs`.
- Phase 2.5 — `.swarm/reviews/spec.md` `PASS` (6 Minor), `.swarm/reviews/quality.md` `PASS` (8 Minor); `check-close.mjs --json` → exit `0`.

## Frozen Contracts & Invariants

- C-01..C-07, C-10, C-12 formats are now documented verbatim in `spec/*.template.md`, `spec/SWARM_SPEC.md` §3, `agents/*.md`; Plans 02/03 must not drift from them.
- `### Verdict File` (v2.1) is still the parsed format until Plan 02 lands C-08; Plan 01 introduced no `Evidence:` / `INCONCLUSIVE` / `ui.md` tokens.
- INV-09: `plan-intake` export bytes unchanged for unchanged input (`renderSkill` keeps the v2.1 rewrite order).
- `EXPORTED_SKILLS = ["plan-intake", "brainstorm", "nfr-audit", "ui-audit"]` and `LOOSE_SKILL_NAMES` (5 names) are frozen exports consumed by tests.

## Known Gaps & Deferred

- `tests/normalize.test.mjs:24` fails on Linux/macOS (Windows-only fixture path); pre-existing on `main` @ `cf74137`; fixing it needs an existing-test edit Plan 01 Contract 7 forbade → Plan 02 AC-16 / TC-17 (CR-01).
- Review Minors deferred to Plan 02 via CR-01: exported skills/agents reference repo-relative `spec/…` / `skills/…` paths that do not exist in target repos (AC-17); generic `AGENTS.md` block lists skipped skills + duplicated export loop (AC-18); `--clean-loose-skills` can delete a user's same-named skill (AC-19); symlink-refusal test only covers one skill/harness, `<200ms` timing assert is flaky, TC-07 is self-referential; `nfr-audit` `BLOCKER` vs `[Important]` wording.
- CR-01 guardrail ergonomics (quote/heredoc-aware text guards incl. Law #5, idle-only `AGENT_SWARM_ALLOW_PUBLISH=1`, paused-run root unlock) applied to `design.md` (ADR-13) and Plans 02/03 in this boundary commit.
- Self-update of installed bundles (Antigravity `~/.gemini/config/plugins/agent-swarm`, Claude `~/.agents/plugins/agent-swarm`) to this version is pending human approval.
- PR #3 (`test/claude-live-fixture`: live Claude Code hook fixture, `Task` → `Agent`) must be merged to `main` and `main` merged into this branch before Plan 02 Phase 0; expect conflicts in `scripts/sync-adapters.mjs`, `tests/sync-adapters.test.mjs`, `README.md`, `CHANGELOG.md`.

## Pitfalls & Lessons

- Quota exhaustion mid-Phase-1B left two lanes with files written but no Exit Record → re-dispatch in VERIFY-AND-REPORT mode instead of redoing work; keep `CHECKPOINT.md` current at every transition.
- A failed `cd` in a chained shell command ran scratch-repo setup inside this repo and created a stray local commit (undone with `git reset --soft`, diff re-verified) → never chain `cd X && …`; use absolute paths and `git -C`.
- Text-matching guards fire on quoted mentions (`git push` in a payload, installer name in a heredoc) → CR-01 AC-14.
- A reviewer added a free-form "Notes" section → `check-close` `INVALID` (`malformed finding line`) → reviewer briefs must demand strict verdict format; Orchestrator runs `check-close --json` right after each review.
- "`npm test` passes 100%" conflicted with a pre-existing platform-specific failure and the no-test-edit rule → state the platform or a baseline-red exception in the AC.

## Next Exact Action

Human merges PR #3 into `main`; then the Orchestrator merges `main` into `feat/v2.2-01-prompts` (resolve conflicts keeping Plan 01 `EXPORTED_SKILLS` plus PR #3's `Agent` tool name), re-runs `npm test` and `check-task`/`check-plan --json` on `plans/02-code-gates.md`, archives `.swarm/` run state, and starts Plan 02 Phase 0 (`[plan-audit]`) after the human approves the self-update.
