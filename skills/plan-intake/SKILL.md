---
name: plan-intake
description: Portable pre-plan intake skill for agent-swarm. Interviews the user one question at a time with a recommended answer, fills spec/PLAN.template.md, and loops with check-plan.mjs until the plan is READY.
---

# Plan Intake (`plan-intake`)

Turn a rough task request into a validated, `check-plan`-ready plan before starting an `agent-swarm` run. Works on any harness (Antigravity, Claude Code, Codex CLI, and generic `AGENTS.md` setups).

## 1. Pre-Interview Codebase Check
1. Inspect the repository first (`AGENTS.md`, project manifests, directory layout, and files relevant to the request).
2. Never ask the user questions the codebase already answers.
3. **Antigravity shortcut:** If running inside Antigravity and `/grill-me` is available, delegate the requirements interview to `/grill-me` first, then normalize the agreed decisions into `spec/PLAN.template.md` and proceed directly to Step 3.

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

## 4. Validate & Loop Until `READY`
Run the readiness gate against the saved plan:

```bash
node <bundle>/scripts/check-plan.mjs --plan <repo-relative-plan-path> --json
```

Handle the exit code strictly:
- **Exit `0` (`READY`):** All required sections pass and `openQuestions === 0`.
- **Exit `2` (`PLAN_NOT_READY`):** Read `missing[]` and `openQuestions` from the output. Ask the user (one question at a time, with a recommended answer) to resolve each gap, update the plan file, and re-run `check-plan.mjs`. Repeat until exit `0`.
- **Exit `1` (usage / unreadable file):** Fix the `--plan` path or CLI flags and re-run.

Never set `Status: ACTIVE` in `.swarm/SHARED_MEMORY.md` or spawn swarm workers while the plan is `PLAN_NOT_READY`.

## 5. Soft Size Gate & Hand-off
1. If `check-plan.mjs` prints `SUGGEST_SINGLE_AGENT` (`suggestSingleAgent: true`, default `<= 2` scope files and `<= 3` acceptance criteria; configurable via `.swarm/swarm.config.json` -> `plan.singleAgent.{maxScopeFiles,maxCriteria}`), **ask the user** whether to run a single agent directly or proceed with a multi-agent swarm. Never auto-block on size.
2. Once `check-plan.mjs` exits `0` (`READY`) and the user confirms, record the repo-relative plan path under `Source Plan:` in `.swarm/SHARED_MEMORY.md` before starting the swarm.
