# Plan: agent-swarm v2.1 — Plan Intake, Two-Stage Review, Multi-Harness Parity

> Status: **COMPLETE (v2.1.0, Antigravity Enforced re-pilot PASS 10/10) — Claude Code / Codex live fixtures UNVERIFIED (E2/E12)** (2026-12-13). Source: `/grill-me` session 2026-12-10..12 (15 decisions, E1–E15).
> Baseline: `main` @ `418e56a` (v2.0.0, Antigravity pilot PASS). Work branch: `feat/v2.1-review-intake`. Target version: **2.1.0**.

## 1. Objective & Acceptance Criteria

Add a portable pre-plan intake and an independent two-stage review loop (borrowed from mattpocock/skills and obra/superpowers), enforced by the existing runtime layer, and ship them to every supported harness — not only Antigravity.

Done when:
- [x] `spec/PLAN.template.md` + `scripts/check-plan.mjs` exist; Orchestrator Phase 0 refuses to start (`PLAN_NOT_READY`) on a non-conforming plan; hook denies writing `Status: ACTIVE` while the referenced plan fails `check-plan` (hooked harnesses).
- [x] `check-plan` prints `SUGGEST_SINGLE_AGENT` for small plans (≤ 2 scope files and ≤ 3 acceptance criteria; configurable).
- [x] Neutral `plan-intake` skill ships in the bundle and is exported to Claude (`.claude/skills/`), Codex (`.agents/skills/`) and generic targets; on Antigravity it delegates to `/grill-me` when available.
- [x] New read-only roles `spec-reviewer` (always) and `quality-reviewer` (skipped below threshold) run after Phase 2, spec first; only Critical/Important findings go back to Phase 3 and count toward `N = 2`.
- [x] Verdicts live in `.swarm/reviews/{spec,quality}.md`, writable only by the matching reviewer role (not even Orchestrator).
- [x] policy-core denies writing `Status: CLOSED` unless `spec = PASS` and `quality ∈ {PASS, SKIPPED}`; same check available as `node scripts/check-close.mjs` for unhooked modes (`/swarm`, generic).
- [x] `models.json` gains `TIER_2_REVIEWER`, mapped to a different model/effort than `TIER_2_SPECIALIST` on every harness; test asserts the difference; user overrides that collide only warn.
- [x] `sync-adapters --target generic` writes a marker-delimited block into repo `AGENTS.md` (merge, never overwrite) plus `.agent-swarm/roles/*.md` and `.agent-swarm/plan-intake.md`.
- [x] `scripts/hook-selftest.mjs --harness claude|codex` lets third parties capture sanitized fixtures; Claude/Codex contract tests cite official doc samples (source + date). Docs keep them labelled **UNVERIFIED** until a live fixture lands.
- [x] `npm test` green on Node 22+, zero runtime deps; Antigravity Enforced re-pilot (Node + .NET) passes the extended scorecard.

## 2. Decisions (grill-me)

| # | Decision |
|---|---|
| E1 | **Harness tiers.** Tier 1 (full: agents, hooks, reviewers, plan-intake): Antigravity, Claude Code, Codex. Tier 2 "generic" (Cursor, Gemini CLI, OpenCode…): `AGENTS.md` + scripts only, no hooks, documented best-effort. |
| E2 | **Live verification = Antigravity only** (user has no Claude/Codex access). Claude/Codex stay UNIT-TESTED / UNVERIFIED. |
| E3 | **Plan intake = own neutral skill `plan-intake`** (grill → fill `PLAN.template.md` → run `check-plan`), exported per harness; Antigravity calls `/grill-me` when present, then normalises output. No vendoring of third-party skills. |
| E4 | **`check-plan` is a hard gate.** Required sections: Objective, Acceptance Criteria (checkboxes), Scope/Lanes, Contracts, Test Matrix seeds, Out-of-scope, Open Questions (must be empty/`None`). Fail → `PLAN_NOT_READY`, no `ACTIVE`. Hook also denies the `ACTIVE` write when the plan fails. |
| E5 | **Two reviewer agents, read-only.** `spec-reviewer` always: diff vs acceptance criteria + verify `[done]` claims (`file:line`, PROOF). `quality-reviewer` after spec PASS. Critical/Important → Phase 3 (counts toward N=2); Minor → recorded only. |
| E6 | **Quality skip threshold:** skip when non-test/non-doc diff < 30 changed lines **and** ≤ 2 files; `swarm.config.json` → `review.qualityMinLines`, `review.qualityMinFiles`. spec-reviewer is never skipped. |
| E7 | **`TIER_2_REVIEWER`** ≠ `TIER_2_SPECIALIST` per harness: agy `flash` / distinct `swarmPin`; claude `opus`; codex same model, `effort: high`. Collision on override → warning, not block. |
| E8 | **Hard CLOSED gate** in shared `scripts/lib` (all hooked harnesses) + manual `check-close.mjs`. |
| E9 | **Anti-forgery:** verdicts in `.swarm/reviews/spec.md` / `quality.md`; lane-restricted to the matching reviewer role; Orchestrator read-only on them. |
| E10 | **Size gate is soft:** `SUGGEST_SINGLE_AGENT`; Orchestrator asks the user; thresholds configurable. |
| E11 | **Generic target** = marker block `<!-- agent-swarm:start -->…<!-- agent-swarm:end -->` in `AGENTS.md` + `.agent-swarm/roles/*.md` + `.agent-swarm/plan-intake.md`; all gates via manual scripts. |
| E12 | **Claude/Codex risk reduction:** `hook-selftest.mjs` (built on `hook-probe.mjs`) + doc-sourced contract tests; keep UNVERIFIED labels. |
| E13 | **Release:** 2.1.0 on `feat/v2.1-review-intake`, atomic commit per sub-task after green `npm test`, never push; acceptance = Antigravity re-pilot. |
| E14 | **Verdict freshness (added after review of 1.1–2.4, 2026-12-12).** On activation the Orchestrator records `- **Base Commit:** \`<sha>\`` in SHARED_MEMORY (hook denies `ACTIVE` without a resolvable Base Commit). `check-close.mjs --fingerprint` prints `sha256:<hex>` over `git diff --binary <base>` + untracked non-`.swarm` files (sorted, EOL-normalised). Reviewers put it in `Reviewed-Diff: sha256:<hex>`; check-close recomputes and rejects a mismatch (stale/other-run verdict). Diff-size threshold (E6) is measured against Base Commit, not `HEAD`. Phase order: docs-agent runs **before** reviews so the fingerprint covers docs. |
| E15 | **No self-promotion to reviewer.** policy-core denies a write to `.swarm/roles.json` that maps the writing session (`sessionId` or `rootSessionId`) to `spec-reviewer` / `quality-reviewer`, and denies one session holding both a reviewer role and any write role. Residual risk (Orchestrator registering a *worker* session as reviewer) documented as best-effort in HARNESS_MATRIX. |

### Verdict file format (contract for check-close)

```text
# Review: spec | quality
Verdict: PASS | FAIL | SKIPPED
Reason: <one line; required for SKIPPED/FAIL>
Findings:
- [Critical|Important|Minor] <path:line> — <fact>
Reviewed-Diff: sha256:<hex from `check-close.mjs --fingerprint`>
```

### Plan-to-state link

`SHARED_MEMORY.md` already records `Source Plan:`; hook/`check-close` resolve the plan path from it (repo-relative, must stay inside repo).

### Scope / Lanes

`spec/**`, `skills/**`, `agents/{spec,quality}-reviewer.md`, `agents/orchestrator.md`, `scripts/{check-plan,check-close,hook-selftest,sync-adapters}.mjs`, `scripts/lib/{plan,review,policy-core,state}.mjs`, `models.json`, `tests/**`, `pilot-task/**`, `README.md`, `CHANGELOG.md`, `plugin.json`, `package.json`.

### Contracts

- `check-plan.mjs --plan <path> [--json]` → exit `0` READY, `2` NOT_READY, `1` usage error; JSON `{ ready, missing[], openQuestions, criteria, scopeFiles, suggestSingleAgent }`.
- `check-close.mjs --repo <root> [--json]` → exit `0` CLOSE_OK, `2` CLOSE_BLOCKED; JSON `{ ok, spec, quality, qualityRequired, reasons[] }`.
- Verdict file format above; policy-core returns `{ verdict: "deny", reason }` citing the failing gate.

### Test Matrix Seeds

Missing section / empty acceptance criteria / open questions present / plan path escaping repo / verdict file missing, malformed, `FAIL`, `SKIPPED` without reason / `SKIPPED` above threshold / forged verdict write by code-agent and Orchestrator / CLOSED via edit vs full write / generic marker merge re-run idempotent / reviewer model equals specialist (warn).

### Out of Scope

Live Claude/Codex verification (E2); Mode B mixed-harness runs; hook adapters for Tier 2 harnesses; vendoring third-party skills.

## 3. Ordered Atomic Sub-Tasks

### Q1 — Plan intake core
- [x] **1.1** `spec/PLAN.template.md` + `scripts/lib/plan.mjs` (parse sections, count criteria/scope files, open questions) + `scripts/check-plan.mjs` CLI (`--plan`, exit 0 READY / 2 NOT_READY, JSON `--json`, `SUGGEST_SINGLE_AGENT`) + tests on fixture plans. Commit: `feat(plan): add plan template and check-plan gate`
- [x] **1.2** policy-core: deny edit/write of `.swarm/SHARED_MEMORY.md` that sets `Status: ACTIVE` when `Source Plan` fails `check-plan` (file tools: inspect new content where available; else deny-with-reason "run check-plan"). Table tests per harness payload. Commit: `feat(core): gate swarm activation on plan readiness`
- [x] **1.3** `skills/plan-intake/SKILL.md` (neutral; grill one-question-at-a-time with recommended answer → fill template → run `check-plan` → loop until READY). Commit: `feat(skills): add portable plan-intake skill`

### Q2 — Two-stage review
- [x] **2.1** `models.json` `TIER_2_REVIEWER` + `resolveHarnessModel` support + collision warning + tests. Commit: `feat(models): add reviewer tier distinct from specialist`
- [x] **2.2** `agents/spec-reviewer.md`, `agents/quality-reviewer.md` (readOnly, `commandAllowlist`: git diff/log/show, `check-plan`; owns only `.swarm/reviews/<own>.md`). Commit: `feat(agents): add spec and quality reviewer roles`
- [x] **2.3** `scripts/lib/review.mjs` (parse verdict files, diff-size calc honoring `review.*` thresholds via `git diff --numstat`) + `scripts/check-close.mjs`. Tests. Commit: `feat(review): add verdict parser and check-close`
- [x] **2.4** policy-core: (a) `.swarm/reviews/*.md` writable only by matching reviewer role, (b) deny `Status: CLOSED` unless check-close passes. Tests incl. forgery attempts by code-agent / Orchestrator. Commit: `feat(core): enforce review gate before swarm close`

### Q3 — Multi-harness export
- [x] **2.5** (review fix, E14/E15) `Base Commit` gate on activation; `check-close --fingerprint` + fingerprint match in `checkClose`; thresholds vs Base Commit; roles.json self-promotion deny; update both reviewer agents (allowlist `check-close.mjs --fingerprint`, `Reviewed-Diff` format). Tests: stale run-1 verdicts rejected after new commits, edited-after-review rejected, matching fingerprint passes, self-promotion denied. Commit: `fix(review): bind verdicts to diff fingerprint and block reviewer self-assignment`
- [x] **3.1** `sync-adapters --target claude`: export new agents + `plan-intake` → `.claude/skills/plan-intake/SKILL.md` (rewrite `spec/PLAN.template.md` and `check-plan.mjs` references to the installed bundle path); snapshot tests. Commit: `feat(adapters): export reviewers and plan-intake to Claude`
- [x] **3.2** `sync-adapters --target codex`: new agents TOML (read-only sandbox for reviewers) + `.agents/skills/plan-intake/SKILL.md`; snapshot tests. Commit: `feat(adapters): export reviewers and plan-intake to Codex`
- [x] **3.3** `sync-adapters --target generic` (E11), marker-merge idempotency tests (re-run = no diff; user text outside markers preserved). Commit: `feat(adapters): add generic AGENTS.md target`
- [x] **3.4** `scripts/hook-selftest.mjs --harness claude|codex` (enable probe, run scripted tool calls guide, sanitize → `tests/fixtures/<harness>/`); doc-sourced contract fixtures with source/date headers. Commit: `test(adapters): add hook selftest and doc-sourced contracts`

### Q4 — Spec, docs, pilot
- [x] **4.1** Update `SWARM_SPEC.md` (Phase 0 intake gate, new Phase 2.5 Review, Phase 4 close gate), `orchestrator.md`, `TOOL_POLICY.md`, `HARNESS_MATRIX.md` (Tier 1/Tier 2 + per-gate hard/manual table), `SHARED_MEMORY.template.md`. Commit: `docs(spec): add intake and review gates`
- [x] **4.2** Make pilot plans (`bootstrap-pilot-repo.ps1`, `bootstrap-pilot-dotnet.ps1`) conform to `PLAN.template.md`; add one non-conforming plan case; extend scorecard rows 8–10 (intake gate, review gate, forgery denied). Commit: `test(pilot): extend scenarios for intake and review gates`
- [x] **4.3** README (flow: plan-intake → check-plan → swarm → reviews → close; per-harness install incl. generic), CHANGELOG 2.1.0, `plugin.json`/`package.json` version. Commit: `docs: add v2.1 guide and changelog`
- [x] **4.4** USER-ASSISTED: Antigravity Enforced re-pilot (Node + .NET + Scenario C negative intake case) PASS 10/10 on fresh dirs (quote `-TargetDir`); recorded in `docs/plans/pilot-results-v2.1.md`.

## 4. Risks & Open Questions

| ID | Risk | Mitigation |
|---|---|---|
| R1 | Hook sees edit diffs, not final file, for some tools (agy `edit_file`, Claude `Edit`) → `ACTIVE`/`CLOSED` detection heuristic. | Match on new-content string containing `Status:** \`ACTIVE\``/`CLOSED`; if content unavailable, deny with instruction to use full write; `check-close` remains final gate. |
| R2 | agy reviewer on `flash` may be too weak for quality review. | Allow `roleOverrides` (e.g. `quality-reviewer.agy.subagentModel = "inherit"`); record in pilot. |
| R3 | Claude/Codex payload shapes unverified → reviewer lane may not apply there. | E12 selftest; UNVERIFIED labels; check-close manual fallback. |
| R4 | Older v2.0 plans now blocked by `PLAN_NOT_READY`. | Clear message + template path; CHANGELOG migration note. |
| R5 | Extra cost: +2 subagent runs per swarm. | E6 skip threshold; E10 single-agent suggestion. |

Open questions: None.

## 5. Verification Commands

```powershell
npm test
node scripts/check-plan.mjs --plan docs/plans/2026-12-12-agent-swarm-v2.1.md --json
node scripts/sync-adapters.mjs --target claude  --out $env:TEMP\swarm-out
node scripts/sync-adapters.mjs --target codex   --out $env:TEMP\swarm-out
node scripts/sync-adapters.mjs --target generic --out $env:TEMP\swarm-out
node scripts/check-close.mjs --repo <pilotRepo>
```

## 6. Live Progress

- [x] Grill-me decisions E1–E13 recorded
- [x] Plan approved by user
- [x] Q1 · [x] Q2 · [x] Q3 · [x] Q4 (4.1–4.4 done; Antigravity re-pilot PASS 10/10 — see `docs/plans/pilot-results-v2.1.md`)

Commit policy: atomic commit per sub-task after `npm test` passes. Never push.
