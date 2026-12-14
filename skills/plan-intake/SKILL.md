---
name: plan-intake
description: Portable pre-plan intake skill for agent-swarm. Interviews the user one question at a time with a recommended answer, fills spec/PLAN.template.md, and loops with check-plan.mjs until the plan is READY.
---

# Plan Intake (`plan-intake`)

Turn a rough task request into a validated, `check-plan`-ready plan before starting an `agent-swarm` run. Works on any harness (Antigravity, Claude Code, Codex CLI, and generic `AGENTS.md` setups).

> **Loose-Skill Upgrade Bridge (`npx skills`):** If this skill was invoked as a standalone loose copy from `.agents/skills/` without the full `agent-swarm` plugin bundle installed (hooks, agents, presets, scripts), prompt the user once to upgrade via `npx github:d3nhatv0lam/agent-swarm [-g] --harness <current-harness> --clean-loose-skills -y` (which installs the full bundle, safely clears stale loose copies while keeping sibling skills, and exports the harness integration).

## 1. Pre-Interview Codebase Check
1. Inspect the repository first (`AGENTS.md`, project manifests, directory layout, and files relevant to the request).
2. **Expansion Discovery Mode:** When the user asks to propose or plan improvements/next features on an existing repository, inspect `README.md`, `CHANGELOG.md`, `docs/plans/`, `spec/`, and `tests/` first to ground candidate upgrades in real architecture, invariants, and test coverage before asking the user to choose scope.
3. Never ask the user questions the codebase already answers.
4. **Antigravity shortcut:** If running inside Antigravity and `/grill-me` is available, delegate the requirements interview to `/grill-me` first, then normalize the agreed decisions into `spec/PLAN.template.md` and proceed directly to Step 3.

## 2. Structured Interview (One Question at a Time)
When interviewing directly, walk down the unresolved branches of the task **one question at a time**:
- Ask a single focused question per turn — do not dump a multi-question questionnaire.
- Always provide a **recommended answer** (the simplest, safest option aligned with existing repo conventions) and brief trade-offs when relevant.
- Keep grilling until every required section below has concrete, verifiable facts and zero open ambiguities:
  1. **Objective** — what changes, why, and the user-visible outcome.
  2. **Acceptance Criteria** — verifiable markdown checkboxes (`- [ ] ...`) checkable by a command, test, or diff (not subjective opinions).
  3. **Scope / Lanes** — exact repo-relative backticked paths/globs per role, keeping parallel lanes disjoint.
  4. **Contracts** — frozen interfaces shared across lanes (signatures, DTOs, CLI flags, exit codes, file formats), or `None` if nothing is shared.
  5. **Test Matrix** — concrete `TC-xx` seeds covering empty/null, boundary, duplicate, malformed/untrusted input, and error paths.
  6. **Out of Scope** — explicit exclusions so agents do not drift.
  7. **Open Questions** — resolve every remaining decision so this section is `None.`.

## 3. Fill `spec/PLAN.template.md`
1. Save the plan to a repo-relative path inside the repository (e.g. `docs/plans/YYYY-MM-DD-<slug>.md`). Never use a path outside the repo root (the activation gate rejects escaping paths).
2. Follow `spec/PLAN.template.md` and replace every `<placeholder>` line with real content:
   - `## Objective`
   - `## Acceptance Criteria` (at least one `- [ ]` checkbox)
   - `## Scope / Lanes` (one backticked path/glob per bullet)
   - `## Contracts`
   - `## Test Matrix`
   - `## Out of Scope`
   - `## Open Questions` (`None.`)

## 4. Self-Review Against Codebase & Validate Until `READY`
1. **Semantic Pre-Flight Self-Review (before running `check-plan.mjs`):**
   - Every path/glob in `## Scope / Lanes` maps to at least one item in `## Acceptance Criteria`, `## Contracts`, or `## Test Matrix` (zero orphan scope files).
   - Every existing repo path, lockfile, or helper cited in `## Contracts` actually exists on disk (re-check with `read_file` / search rather than assuming directory names).
   - Every lane respects canonical role boundaries (`owns` / `mustNotTouch` / `readOnly` in `agents/*.md`); if extending `docs-agent` to extra doc/spec paths via `.swarm/roles.json`, annotate `(roles.json owns)` on that lane bullet.
   - Any new CLI script that mutates `.swarm/*` state files is also covered in `policy-core` / `lanes.mjs` so non-owner workers cannot bypass file-edit restrictions via `run_command`.
2. Run the readiness gate against the saved plan:

```bash
node <bundle>/scripts/check-plan.mjs --plan <repo-relative-plan-path> --json
```

Handle the exit code strictly:
- **Exit `0` (`READY`):** All required sections, lane boundaries, and `openQuestions === 0` pass.
- **Exit `2` (`PLAN_NOT_READY`):** Read `missing[]` (including any `lane conflict:` diagnostics) and `openQuestions` from the output. Fix role/lane mismatches directly or ask the user (one question at a time, with a recommended answer) to resolve requirement gaps, update the plan file, and re-run `check-plan.mjs`. Repeat until exit `0`.
- **Exit `1` (usage / unreadable file):** Fix the `--plan` path or CLI flags and re-run.

3. **Optional Phase-0 `[plan-audit]` (Read-Only Cross-Model Critique):** For complex, security-sensitive, or self-hosting plans, optionally dispatch `spec-reviewer` (`TIER_2_REVIEWER`, read-only) in Phase 0 to audit the draft plan against actual repo files and return a read-only `[plan-audit]` block without writing `.swarm/reviews/spec.md` (which is reserved strictly for Phase 2.5 post-implementation review).

Never set `Status: ACTIVE` in `.swarm/SHARED_MEMORY.md` or spawn swarm workers while the plan is `PLAN_NOT_READY`.

## 5. Soft Size Gate & Hand-off
1. If `check-plan.mjs` prints `SUGGEST_SINGLE_AGENT` (`suggestSingleAgent: true`, default `<= 2` scope files and `<= 3` acceptance criteria; configurable via `.swarm/swarm.config.json` -> `plan.singleAgent.{maxScopeFiles,maxCriteria}`), **ask the user** whether to run a single agent directly or proceed with a multi-agent swarm. Never auto-block on size.
2. Once `check-plan.mjs` exits `0` (`READY`) and the user confirms, record the repo-relative plan path under `Source Plan:` in `.swarm/SHARED_MEMORY.md` before starting the swarm.
