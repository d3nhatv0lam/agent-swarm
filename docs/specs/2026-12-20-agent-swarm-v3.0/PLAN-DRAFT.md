# agent-swarm v3.0 — Plan Draft (input for step D brainstorm)

> Status: DRAFT, agreed with the user on 2026-12-20. Step D (`/brainstorm`) turns this into `spec.md`, `design.md`, `decisions/` and `contracts/`.
> Sources: `docs/tasks/2026-12-18-agent-swarm-v2.2/REFACTOR-NOTES.md` and a 3-agent read-only audit (plan flow, parallelism, quota/stall) done 2026-12-20.

## 0. Vocabulary (aligned with GitHub Spec Kit and Kiro; verified 2026-12-20)

| Level | v2.2 name | v3 name | Industry equivalent |
|---|---|---|---|
| Project rules, once per repo | laws, rules, `SWARM_SPEC` prose | **Constitution** (the minimal `R-xxx` rule set) | Spec Kit `constitution`, Kiro `steering` |
| Big goal | Task (`docs/tasks/<id>/TASK.md`) | **Spec** (`docs/specs/<id>/`) | Spec Kit feature spec, Kiro spec |
| One run / one branch | Plan | **Plan** | Spec Kit `plan` |
| Unit given to one worker | Lane | **Task** (with `deps`) | Spec Kit / Kiro `tasks` |
| Parallel batch of tasks | Phase 1A / 1B (fixed) | **Wave** (computed from task deps) | Kiro waves |

Hierarchy: **Constitution → Spec ⊃ Plan ⊃ Task**. Requirements and ACs use EARS ("WHEN … THE SYSTEM SHALL …").

**Where the standard comes from:**
- Spec → Plan → Task is the de facto spec-driven-development convention, pushed by GitHub (Spec Kit, which runs on Claude Code, Codex, Copilot, Gemini…) and AWS (Kiro).
- Anthropic and OpenAI have no official spec-folder standard.
- What every harness shares is the project-rules file: `AGENTS.md` (Codex, Cursor, Gemini, Copilot…) and `CLAUDE.md` (Claude Code).

**Constitution export:**
- The constitution source lives in the bundle.
- `sync-adapters` renders the rule summaries, ids and error-code meanings into the managed `<!-- agent-swarm:start -->…<!-- agent-swarm:end -->` block of `AGENTS.md` and `CLAUDE.md`, so every harness loads it natively.
- Agent prompts only reference `R-xxx` and never restate rules.
- Covered by D (write the constitution) and P6 (export plus prompt slimming).

> Note: this draft still lives under `docs/tasks/` because D, P1 and P2 run on the v2.2 tooling, which expects that layout. It moves to `docs/specs/` in P6.

## 1. Why v3 (root cause)

- Run state is scattered across hand-edited markdown: SHARED_MEMORY, CHECKPOINT, TASK.md, roles.json, inbox, handovers. The same fact is stored in 3–6 places and nothing cross-checks the copies.
- Only two transitions are enforced in code: entering ACTIVE and entering CLOSED. Everything else is prompt convention.
- **Consequences:**
  - No abort path. A crash or quota death is never treated as "paused".
  - Torn reads fail open.
  - Plan lanes and enforced roles are disconnected (v2.2 term: lane = v3 task).
  - Verdicts are not bound to the plan, so Source Plan can be swapped before close.
  - docs-agent can edit the running plan.
  - Pause is self-granted.
  - The fingerprint depends on the git index.
  - About 19 manual steps per plan boundary.
- **Breaking changes are accepted.** The project is still evolving and needs a strong base. No migration of old runs or old task folders: they stay archived as-is.

## 2. Principles

1. **Machines own state, humans/LLMs own prose.** All state lives in JSON and changes only through the `swarm` CLI, with atomic writes. Markdown is narrative only.
2. **Directory = write permission.** Each role writes only to its own folder plus its task globs. The hook rule fits in one sentence.
3. **Minimal rule set, derived top-down.** Every rule must prevent one of 5 failure classes:
   - false green;
   - irreversible action;
   - privilege overreach;
   - state corruption;
   - stuck run with no exit.

   Anything that prevents none of these is ceremony and gets deleted. Each kept rule has an id `R-xxx`, an error code, an enforcement point and a test.
4. **The post-hoc gate is the backbone; hooks are fast feedback.** `swarm done/close` checks `git diff` against task globs and verifies evidence the CLI ran itself. This works on every harness, including unhooked agy workers and Generic mode.
5. **Zero dependencies.** Machine files are JSON (no YAML, no frontmatter parsing).

## 3. Spec / plan folder (committed to git)

```
docs/specs/<id>/
  spec.json                # machine: id, plan order, deps (status is DERIVED, never hand-edited)
  spec.md                  # goals, non-goals, EARS requirements / ACs with ids
  design.md                # Google-design-doc style: context, design, alternatives
  decisions/NNNN-*.md      # ADRs, one per decision, immutable
  contracts/               # *.schema.json + CLI signatures
  plans/<NN-slug>/
    plan.json              # tasks[{id, globs, role, weight, deps}], AC ids, plan deps, group, invariants
    plan.md                # prose: approach, test matrix
    handover.md            # close handover lives with its plan
```

- Inspired by GitHub Spec Kit (spec/plan split, `contracts/`), Kubernetes KEP (separate machine metadata file), Google design docs and ADRs. **Verify the current Spec Kit and KEP layouts in step D.**
- Roles are generated from `plan.json` tasks. Hand-written roles.json goes away.
- Waves are computed from task `deps`, replacing the fixed Phase 1A/1B split.
- Legacy `docs/plans/` moves to `docs/archive/plans/`. `pilot-task/` moves to `docs/pilot/`.

## 4. Runtime folder (`.swarm/`, gitignored)

```
.swarm/
  config.json
  current/                 # exists  <=>  a run is ACTIVE or PAUSED
    run.json               # CLI-only: status, phase, base, planId, planFp, owner, tasks[{id, state, attempts, quotaRetries, model}], verdict refs
    orchestrator/          # orchestrator only: notes.md, briefs
    tasks/<task-id>/       # that task's worker only: exit.md, artifacts/
    reviews/<kind>.md      # matching reviewer only: spec | quality | ui | plan
  archive/<spec>/<plan>-<timestamp>/   # whole current/ moved here on close/abort
```

**Lifecycle:**
1. `swarm start <plan>` creates `current/` (snapshots planFp, generates roles, records the owner).
2. Work happens.
3. On quota death or crash, `current/` stays; the next session runs `swarm resume`, or `swarm takeover` for another harness.
4. `swarm close` (gate pass) or `swarm abort` moves `current/` into `archive/`, and the repo is idle again.

All paths go through a single `resolveRun()`; there must be no literal `.swarm/...` paths in the gates. Parallel plans later will put `current/` inside each plan's worktree, with no interface change.

## 5. CLI `swarm`

`start | status | task start --model|brief|done|fail | verify [--red] | pause | resume | takeover | abort | close | spec status`

- `verify` runs the tests itself and records the exit code (anti false-green).
- A `quota` failure does not count toward the N=2 escalation limit.
- `close` runs the gate, generates the handover skeleton and archives.
- Human-only actions are done from the user's own terminal (`! swarm abort`). There is no `override` command.
- Verdicts are bound to `{planId, planFp, contentFp}`. contentFp is computed from a temporary index, so it does not depend on staging.

## 5a. Model selection per task (orchestrator chooses, CLI validates)

- **Today:** `models.json` is global and fixed per role, read only at install time. Every plan and lane uses the same model.
- **Task weight:** every task in `plan.json` has `"weight": "light" | "normal" | "heavy"`, set by plan-intake. No model names appear in plans. A plan may optionally override the list for a weight.
- **New `models.json` shape:** ordered lists per weight across harnesses, plus a reviewer list. Example: `heavy: [agy:carbon, claude:opus]`, `normal: [agy:neon, claude:sonnet]`, `light: [agy:flash, claude:haiku]`.
- **Choosing:** the orchestrator picks from the task's list when dispatching: `swarm task start <task> --model <harness:model>`.
  - The CLI rejects a model that is not in the allowed list.
  - It also rejects a model that breaks diversity: the reviewer must differ from that task's builder model, and from the orchestrator's model where possible.
  - The model actually used is recorded in `run.json`.
- **Quota is reactive:** no harness reliably exposes the remaining quota in advance. A worker ending with `exit: quota` means the orchestrator moves to the next model in the list. This does not count toward the N=2 limit.
- **Who decides what:**
  - **Model lists** (`models.json`): the installer proposes defaults per detected harness; the user edits that one file whenever they want. It is not asked per plan.
  - **Task weights:** plan-intake proposes one weight per task, with a one-line reason, as a single table. The user accepts or edits them in ONE confirmation step, never one question per task. Defaults: tests/contracts `heavy`, core logic `normal`, mechanical work and docs `light`. The plan-level override is offered only when the user asks.
  - **Runtime pick within the list:** the orchestrator decides automatically, without asking. It tells the user only when it switches model because of `quota` or `model-unavailable`.
- **Rename-proofing:**
  - Concrete model names live ONLY in `models.json`. Plans, prompts and skills use weights (INV-08 already bans model names there), so a provider rename means editing one file.
  - Entries prefer the harness's own auto-updating aliases (`claude:opus`, agy `pro`/`flash`) over pinned IDs.
  - Effort is a separate abstract field (`low|medium|high`) that each harness adapter maps to its own knob (Codex `effort`, Claude thinking, agy variant).
  - A model rejected by the harness at dispatch (renamed or retired) exits as `model-unavailable`. It is handled like `quota`: next model in the list, not counted toward N=2.
  - `run.json` stores the model string as history and never re-validates it.
- **Verify in D:** Claude Code's Agent tool takes `model`; check whether agy supports per-worker model selection on dispatch.

## 5b. Test-first and generated briefs (so cheap workers make the fewest mistakes)

1. **Testable spec:**
   - ACs have ids and the form "When X, the system shall Y".
   - Contracts are JSON Schema plus function/CLI signatures plus error codes, never prose only.
2. **Red-first, enforced:**
   - test-agent writes the tests BEFORE the builders start.
   - `swarm verify --red` runs them on the base commit. Any test that already passes is rejected as vacuous.
   - Every AC id must be referenced by at least one test (`// AC-3`).
3. **Generated brief:** `swarm task brief <task>` renders from `plan.json` the task globs, ACs, contracts and the exact list of red tests to turn green.
   - "Done" = those tests are green under `swarm verify`. Worker claims don't count.
   - Test files are outside the builders' globs.
4. **Model inversion:**
   - Tests and contracts = `heavy`.
   - Implementation = `normal` or `light`.
   - Strict tests let cheap builders succeed.
5. **Limit:** whether a test captures the AC's intent is still a reviewer judgment (L4). Mutation testing can come later.

## 6. Cut on purpose (ponytail review)

- **Journal / event-sourcing replay:** hooks can't observe agy workers or Mode B. `run.json` tasks state is the checkpoint. An append-only log can be added later without interface change.
- **Lease / heartbeat / registry:** only needed when two orchestrators run concurrently. Use `owner` plus an explicit `takeover` instead.
- **Runtime auto model-fallback chain:** each harness reports quota errors differently. The orchestrator picks the model; we only record `exit: quota`.
- **`swarm override`.**

## 7. Plans and routing

### Structure: two levels only

- A spec has a DAG of plans, declared in `spec.json` (`deps`, optional `group`).
- A "sub-plan" is simply a plan with `deps`. There is no nesting.
- Each plan is one run with its own `current/`.
- Size guard: about 10 ACs per plan. When a plan grows past that, split it into another plan with a dep.

### Plans (one run at a time; each plan stays ≤ ~10 ACs; exact ACs are set in D)

| # | Plan | Deps | Orchestrator | Workers |
|---|---|---|---|---|
| D | Design only, no code: spec, design, ADRs, JSON Schemas (`run.json`, `spec.json`, `plan.json`, `models.json`), CLI signatures, minimal rule set (top-down, then an agy Flash delete-by-default sweep of ~280 old prose rules) | — | Claude | agy Flash (sweep) |
| P1 | **Core state:** `run.json` and atomic writes, lock lib, `resolveRun`, `.swarm/current`+`archive`, `swarm start/status/pause/resume/takeover/abort/close`, hooks read one file | D | Claude | agy Neon |
| P2 | **Permissions & tasks:** role-dir write permissions, post-hoc `git diff` task-glob gate, `swarm task start/done/fail`, §5a model lists + `--model` validation + diversity, quota exit outside N=2 | P1 | Claude | agy Neon |
| P3 | **Plan schema:** `spec.json`/`plan.json`, check-plan/check-task rewrite, generated roles, derived spec status, verdicts bound to `{planId, planFp, contentFp}` (temp-index fingerprint) | P2 | agy Carbon | agy Neon |
| P4 | **Test-first:** §5b `swarm verify [--red]`, AC↔test mapping, `swarm task brief`, test-agent at `heavy` | P3 | agy Carbon | agy Neon |
| P5 | **Shell matcher:** REFACTOR-NOTES F.1–4, G.2, B.7–8 | P2 | Claude | agy Neon |
| P6 | **Leftovers & release:** remaining REFACTOR-NOTES items, folder moves, prompt slimming (rules referenced by `R-xxx`), constitution export into the `AGENTS.md` / `CLAUDE.md` managed block via `sync-adapters`, CHANGELOG v3.0 and migration guide | P4, P5 | agy Carbon | agy Neon/Flash |

Order: D → P1 → P2 → P3 → P4 → P5 → P6. P5 only needs P2, so it can move earlier if needed.

### Bootstrap

- Develop on branch `v3`. The installed v2.2 bundle is the enforcer during P1 and P2. Do not self-update before P2 closes: core state without the permission layer would enforce less than v2.2.
- After P2 closes, self-update once. P3 onward runs on the v3 core (dogfooding); P3+ use `swarm close`, so plan boundaries get cheap.
- Failure-scenario tests are written first in P1/P2:
  - orchestrator dies mid-phase;
  - worker dies mid-edit;
  - harness takeover;
  - two sessions contend for one run;
  - quota exit followed by a model switch.

**Prerequisites:** self-update for v2.2 Plans 04 and 03; local tag `v2.2.0` on `e647d5f`.

## 8. Expected outcomes (draft success criteria for `spec.md`)

| Area | v2.2 today | v3.0 target |
|---|---|---|
| Plan boundary | ~19 manual steps, self-update after every plan | `swarm close` + human commit (~3–4 steps); self-update only on release |
| Quota / crash | Not "paused"; no abort; human `rm .swarm`; up to a phase of coordination lost | `current/` survives; `swarm resume`/`takeover` restores per-task state; `swarm abort` archives; quota/model-unavailable → next model, not counted in N=2 |
| State integrity | Same fact in 3–6 markdown files; torn reads fail open; inbox lost updates | One `run.json`, CLI-only atomic writes; per-role dirs, no shared writable file |
| Security holes found by audit | Source Plan swap, docs-agent edits active plan, self-granted pause, null-role root over-power, lock stealing | Closed by identity-bound verdicts, role-dir permissions, owner field, token-checked locks |
| False green | Worker-claimed "tests pass"; vacuous tests possible | CLI-run `verify`; red-first rejects vacuous tests; every AC id has a test |
| Worker accuracy (cheap models) | Hand-written briefs, prose contracts | Generated briefs, JSON Schema contracts, "done = these red tests green" |
| Cost | One fixed model per role for every plan | Task weights → cheap models for light work; strong models only for tests/contracts |
| Model churn | Pinned names in config; rename = stale bundle | Names only in `models.json`, harness aliases, abstract effort |
| Harness coverage | Unhooked agy workers / Generic mode = advisory only | Post-hoc `git diff` task-glob gate at `done/close` works on every harness |
| Rules & prompts | ~280 prose MUST/NEVER, friction from rigid gates | ~20–30 coded rules `R-xxx` with error codes + tests; shorter prompts every run |
| Plan structure | Task ⊃ plan ⊃ lane (inverted vs industry), flat plan files, markdown parsed by regex | Constitution → spec ⊃ plan ⊃ task (Spec Kit/Kiro), plan directory, `plan.json` validated by schema, standard spec/design/ADR layout |
| Extensibility | Single `.swarm` root, ~100 hard-coded paths | `resolveRun()` single seam → parallel plans per worktree later without breaking |

## 9. Parallel plans later: industry pattern to follow (design-ready in v3, built after)

**Converging industry pattern:** one unit of agent work gets one isolated workspace and one branch (in our vocabulary: one **plan** = one worktree); integration goes through checks and a merge queue; coordination state stays outside the shared tree. Examples (from memory, verify in D):
- Claude Code subagents with `isolation: worktree`.
- Cursor parallel/background agents on worktrees.
- OpenAI Codex cloud and GitHub Copilot coding agent: one sandbox plus a branch/PR per assigned job.
- Conductor / container-use: worktree or container per agent.
- Integration: GitHub merge queue, Google TAP presubmit, Meta/Graphite stacked diffs.
- Path ownership: OWNERS/CODEOWNERS files, the same idea as our task globs.

**Mapping to agent-swarm:**
1. **Isolation:** one git worktree per running plan, on branch `swarm/<spec>/<plan>`.
   - Worktrees live outside the repo dir (sibling `../<repo>.wt/<plan>`), never under `.swarm/`, because nesting breaks relative paths.
   - Workers of one plan share that worktree; task globs keep them apart, and tasks within a wave run concurrently.
2. **State:** each worktree has its own `.swarm/current/`, and `resolveRun()` finds it from cwd. The run registry is `git worktree list`, so no `registry.json` is needed.
3. **Admission:** `swarm start` refuses when:
   - the deps are not CLOSED;
   - or the plan's task globs overlap a plan already running in another worktree (an OWNERS-style check).
4. **Integration, as a local merge queue:** `swarm merge <plan>` runs in DAG order:
   - rebase onto the integration branch;
   - re-run `swarm verify`;
   - fast-forward only;
   - on conflict or a red test, stop and hand back to the plan.
   - A remote PR with the GitHub merge queue stays behind the Law #5 human gate.
5. **Ownership:** the `owner` field in `run.json` is per worktree, and `takeover` stays explicit. A lease is added only if two orchestrators ever race for the same plan.

**What v3 must already guarantee:**
- No literal `.swarm/...` paths outside `resolveRun()`.
- `run.json` is self-contained per run.
- Fingerprints are computed per worktree.
- Task globs are machine-readable in `plan.json`, so the overlap check is possible.
