---
name: d3n-plan-intake
description: Portable pre-plan intake skill for agent-swarm. Turns design.md or a clear request into contracts.md and validated v3 plans (plan.json + plan.md) with Plan Size Guard and NFR/scale checks.
---

# Plan Intake (`d3n-plan-intake`)

Turn `docs/specs/<spec>/design.md` (from `d3n-brainstorm`) or an already-clear task request into validated v3 plans (`plan.json` + `plan.md`) and frozen contracts before starting an `agent-swarm` run. Works on Antigravity, Claude Code, Codex CLI, and generic `AGENTS.md` setups.

> **Loose-Skill Upgrade Bridge (`npx skills`):** If this skill was invoked as a standalone loose copy from `.agents/skills/` without the full `agent-swarm` plugin bundle installed (hooks, agents, presets, scripts), prompt the user once to upgrade via `npx @d3nhatv0lam/agent-swarm [-g] --harness <current-harness> --clean-loose-skills -y` (which installs the full bundle, safely clears stale loose copies while keeping sibling skills, and exports the harness integration).

## 1. Pre-Interview Codebase & Lessons Check
1. Inspect the repository first (`AGENTS.md`, project manifests, directory layout, `docs/specs/`, `docs/plans/`, and files relevant to the request).
2. Read `docs/LESSONS.md` (if present) and carry relevant Prevention Rules into plan contracts, pitfalls, and test cases.
3. If a `design.md` exists for this work (`docs/specs/<spec>/design.md` or the path you were given), read its status first:
   - **`APPROVED`:** use it as the primary input and skip already-settled decisions.
   - **`DRAFT`:** stop. Write no contracts and no plan, and tell the user that the design is not approved. Continue with `.agents/plugins/agent-swarm/skills/d3n-brainstorm/SKILL.md`, which finishes the challenge and asks for approval. Only when the user explicitly says that they approve this design, settle every decision marked `to settle again` with them and remove its mark, then set its status to `APPROVED` and go on here. A request to write the plans is not an approval.
   - **No status, or any other one:** ask the user once whether they approved this design. If yes, set its status to `APPROVED` and go on. If no, treat it as `DRAFT`. Without an answer, write no plan.

   If the request is a vague Epic/MVP with no `design.md`, run `.agents/plugins/agent-swarm/skills/d3n-brainstorm/SKILL.md` first.
4. **Expansion Discovery Mode:** When asked to plan upgrades on an existing repo, inspect `README.md`, `CHANGELOG.md`, `docs/plans/`, `spec/`, and `tests/` first so plans ground in real architecture and invariants. Never ask questions the codebase already answers.

## 2. Targeted Gap Interview & Plan Size Guard
Only ask follow-up questions for unresolved gaps, walking **one question at a time**:
- Ask one focused question per turn with a **recommended answer** and brief trade-offs when relevant.
- Never guess hidden requirements: mark any unresolved decision with `[NEEDS CLARIFICATION]` while drafting, then resolve every marker and `## Open Questions` item to `None.` before running `plan check` (the CLI rejects unresolved markers).
- **Business questions:** When there is no `design.md`, also ask the business context questions in `.agents/plugins/agent-swarm/skills/d3n-brainstorm/SKILL.md` that matter for this plan.
- **Mandatory NFR / Scale Question (Data Lists & UI):** Whenever the task touches data lists, tables, search/filter views, or UI interactions, explicitly establish `Expected Data Scale`, `Performance Budget`, and `Verification Layer` (fallback when undeclared: local UI `> 1000ms` = `BLOCKER`).
- **Plan Size Guard & Vertical Slices:** Split into a spec folder (`docs/specs/<YYYY-MM-DD>-<slug>/` with `spec.json`, `contracts.md` from `.agents/plugins/agent-swarm/spec/CONTRACTS.template.md`, and sequential **vertical-slice** `plans/<NN-slug>/{plan.json,plan.md}` that each run end-to-end) whenever estimated scope exceeds **any** of:
  - `> 15` files, OR
  - `> 10` acceptance criteria (`<= 10` ACs preferred; `11–15` warns; `> 15` fails schema), OR
  - `> 2` subsystems, OR
  - `> 1` context window.
  Add each plan to `spec.json` `plans[]` (`{ "id", "deps", "group" }`). When defining parallel `group`s, ask the user each group's merge policy for `spec.json` `groups.<name>.merge` (`"manual"` with human TTY confirm, or `"auto"` for non-protected feature branches); when the user chooses no policy, leave `groups.<name>.merge` out, so `autonomy` in `.swarm/config.json` decides (default `"manual"`). Prefer **Deep Modules** (narrow interfaces hiding deep logic) over shallow pass-through wrappers.
- **Single Weight Table:** Present one table (`task | role | weight | one-line reason`) and confirm it in one step. Defaults: tests and contracts `heavy`, core logic and docs `normal`, mechanical work and docs edits of a few lines `light`.
- Resolve every required section so zero ambiguities remain:
  1. **Objective** — what changes, why, and the user-visible outcome. Keep the request word for word: here, or in `docs/specs/<spec>/request.md` when it is long.
  2. **Acceptance Criteria** — verifiable EARS criteria (`SHALL`) in `plan.json` `acs[]` and markdown checkboxes (`- [ ] ...`) in `plan.md`. For brownfield changes, tag items with **Delta Specs** (`[ADDED]` / `[MODIFIED]` / `[REMOVED]`). Before freezing them, ask the requirement questions in `.agents/plugins/agent-swarm/skills/d3n-test-audit/SKILL.md`: is each one measurable, are error, recovery and rollback behaviors stated, and does one week of normal use hold? Fix or ask about each "no". Write that the user accepts an effect only when the user said so. End each criterion and each contract rule that neither the user nor `design.md` asked for with `(added by the plan)`, drop it when the request works without it, and list the rest when you ask for approval. Never let such a rule block something that the request asks for. Name every output that a test will check (such as `null` or an error, a name or a path), because the tests are written before the code and guess what is left open. When a criterion says that the whole suite passes, name the platform and any failure that exists before the plan, and set `verify.test` to a command that passes without that failure, because `close` needs a green run.
  3. **Scope / Lanes** — exact repo-relative backticked paths/globs per role, keeping parallel lanes disjoint. Builder globs (any role other than `test-agent`) may use wildcards (`src/**`) but must not be test-shaped (`tests/**`, `**/*.test.*`, `**/*.spec.*`); test files belong to `test-agent` tasks. When the change is visible to users (behavior, commands, options, config, public API), search the docs for it and add a `docs-agent` task that owns those files and depends on the code tasks. In a parallel `group`, two plans cannot own the same file, so put shared docs such as `CHANGELOG.md` in one later plan.
     **Tests first:** a `code-agent` task lists in `deps` the `test-agent` task that covers the same acceptance criteria. With several code tasks, prefer one test file per code task, so that each worker can run its own. For a refactor, the test task pins the current behavior before the code changes; these tests pass from the start. Let code and tests run in parallel only when `## Contracts` fixes every output that the tests check, and write that reason in `## Scope / Lanes`.
     **New packages:** a worker can install only what its task lists in `packages` (npm, pnpm, yarn or bun, in the repo root), for example `"packages": ["react", "vite@^7"]`. Use one small first task for all new packages of the plan, without `acs`: it owns `package.json` and the lockfile, and every task that needs the packages depends on it, the test tasks too. Check that git ignores `node_modules` and everything else that the test command generates, such as `__pycache__/`, before `start`. Workspaces, other tools, and removing or updating packages need the human, before `start`.
  4. **Contracts (Source-Grounded)** — frozen interfaces shared across lanes (signatures, DTOs, CLI flags, exit codes, file formats), or `None`. Verify every existing internal/library signature directly in source/types (tag unverified APIs `UNVERIFIED` until checked); `d3n-swarm task brief` automatically injects `## Contracts` into worker briefs. For each part that is not trivial, name the helper of the repo, the standard function or the installed library to use, or say that it is own code. Propose a new package only when it saves much more than a few lines: look up its maintenance, licence, size, known vulnerabilities and the needed function in that version, never from memory, and list it in `packages`.
     **Screens:** When the plan adds or changes a screen, add `ui` to `reviews` (not for a placeholder that a later plan replaces) and copy its screen map from `design.md` word for word into `## Contracts`, under `### Screens`. No copied line may start with `## `, because the brief ends there. Without a map in the design, write it as in section 2 of `.agents/plugins/agent-swarm/skills/d3n-ui-design/SKILL.md` and show it with the weight table. Mark each element that another plan builds with the id of that plan.
  5. **Test Matrix** — concrete `TC-xx` seeds with independent expected oracles covering all 6 edge-case groups (`null/empty`, `inclusive/exclusive boundaries`, `concurrency / duplicate submit`, `scale / large dataset`, `malformed / untrusted input`, `I/O / error recovery`) plus Anti-False-Green NFR verification. Choose 1–3 problem types from `.agents/plugins/agent-swarm/skills/d3n-test-audit/SKILL.md` and add the cases they call for.
  6. **Out of Scope** — explicit exclusions so agents do not drift, plus the closing-protocol line: `Closing protocol: the close requires a handover with Pitfalls & Lessons.`
  7. **Open Questions** — resolve every decision and remove all `[NEEDS CLARIFICATION]` markers so this section is `None.`.

## 3. Write `plan.json`, `plan.md`, and `spec.json`
1. Save each plan to `docs/specs/<spec>/plans/<NN-slug>/plan.json` and `plan.md` (using `.agents/plugins/agent-swarm/spec/PLAN.template.md` for `plan.md`), and register it in `docs/specs/<spec>/spec.json` `plans[]`. Never write outside the repo root.
2. Ensure `plan.md` includes `## Plan Metadata`, `## Objective`, `## Acceptance Criteria`, `## Scope / Lanes`, `## Contracts`, `## Test Matrix`, `## NFR & Performance Budget` (when applicable), `## Out of Scope` (with the closing-protocol line), and `## Open Questions` (`None.`).
3. Minimal `plan.json` example:

```json
{
  "schema": "d3n-swarm/plan@1",
  "id": "01-core-state",
  "title": "Core state",
  "acs": [
    { "id": "AC-1", "ears": "WHEN start runs THE SYSTEM SHALL create run.json." }
  ],
  "tasks": [
    { "id": "tests", "role": "test-agent", "globs": ["tests/**"], "weight": "heavy", "deps": [], "acs": ["AC-1"] },
    { "id": "core", "role": "code-agent", "globs": ["src/**"], "weight": "normal", "deps": ["tests"], "acs": ["AC-1"] }
  ],
  "reviews": ["spec", "quality"]
}
```

## 4. Validate Until Exit 0 & Closing Protocol
1. Run `plan check` against each saved plan directory and loop until exit `0`:

```bash
node .agents/plugins/agent-swarm/scripts/swarm.mjs plan check <planDir> --json
```

- **Exit `0`:** Schema, cross-checks, disjoint globs, non-test-shaped builder globs, and zero open questions pass. Read `warnings[]` too: for `code-before-tests`, add the missing `deps` entry, or keep the order and write the reason in `## Scope / Lanes`. For `no-test-command`, set `verify.test` in `.swarm/config.json` (the user approves it), or in `plan.json` for one plan only; a plan of a parallel group needs the config, because `verify-merge` reads only that. The warning may stay when an earlier plan creates `package.json`.
- **Exit `2` (`PLAN_NOT_READY` / `E_PLAN_INVALID` / `E_TEST_GLOB_IN_BUILDER`):** Fix `errors[]` (cycles, overlaps, test-shaped builder globs, `open-questions`, missing files) or ask the user (one question at a time, with a recommended answer), update `plan.json`/`plan.md`, and re-run until exit `0`.
- **Exit `64` (`E_USAGE`):** Fix the `<planDir>` path or CLI flags and re-run.
2. **Phase-0 `[plan-audit]`:** For multi-agent plans, dispatch `spec-reviewer` (read-only) to audit repo paths, contracts, edge cases, and NFR layers before `start`. When you ask the user to approve the plan, give the result of the audit: what it found and what you changed. If it did not run, also when the user asked to skip it, say so and name the risk: a mistake in the plan is then built and tested as written.
3. **Draft Handover:** The orchestrator keeps a draft `<planDir>/handover.md` with a non-empty `## Pitfalls & Lessons` section so `close` passes the lessons gate.

## 5. Soft Size Gate & Hand-off
1. If the plan is small (`<= 2` scope files and `<= 3` acceptance criteria, `SUGGEST_SINGLE_AGENT`), or no two of its `code-agent` tasks can run at the same time, **ask the user** whether to use light mode (`.agents/plugins/agent-swarm/skills/d3n-light/SKILL.md`, recommended) or the swarm. In the benchmark, light mode was as good for about a quarter of the price. The swarm is worth it for work that has to go on without the user (`autonomy`), for parallel plans, or when the user needs the evidence of each review. With `autonomy: "full"` do not ask: use the swarm.
2. Once `node .agents/plugins/agent-swarm/scripts/swarm.mjs plan check <planDir> --json` exits `0` and the user confirms, hand off to `node .agents/plugins/agent-swarm/scripts/swarm.mjs start <planDir> --as <harness>`.
