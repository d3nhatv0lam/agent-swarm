# 3-Layer Multi-Agent Swarm Specification (`SWARM_SPEC` v2.1)

## 1. Roster Topology, Dynamic Selection & Tier Mapping

All concrete model IDs live exclusively in [`models.json`](../models.json) (overridable per repository in `.swarm/swarm.config.json`). Agents and specs reference capability tiers only, preserving **Layer-1 (`TIER_1_FRONTIER`) ≠ Specialist (`TIER_2_SPECIALIST`) ≠ Reviewer (`TIER_2_REVIEWER`)** diversity across every harness (`E7`; user overrides that collide between reviewer and specialist emit a non-blocking warning, and `roleOverrides` per role are supported, `R2`).

| Layer & Role | Spawn Policy (`D11` · `E5` · `E6`) | Capability Tier | Write Scope |
| :--- | :--- | :--- | :--- |
| **L1: Orchestrator** (`orchestrator`) | **Always (`1`)** | `TIER_1_FRONTIER` | `.swarm/{SHARED_MEMORY.md,roles.json,swarm.config.json,inbox.md,artifacts/**}` *(read-only on `.swarm/reviews/**` and `.swarm/.hook-sessions.json`)* |
| **L2.1: Code** (`code-agent`) | **Always (`>=1`)** | `TIER_2_SPECIALIST` | Assigned production/UI `owns` globs *(supports parallel sub-lanes `code-agent#id` / `(lane: id)` and optional `(worktree)` escape hatch)* |
| **L2.2: Test** (`test-agent`) | **Always (`1`)** | `TIER_2_SPECIALIST` | `tests/**`, `**/*.test.*`, `**/*.spec.*` |
| **L2.3: Security** (`security-agent`) | **Conditional:** input boundaries, auth, I/O, or deps | `TIER_2_SPECIALIST` | `READ_ONLY` (`.swarm/{artifacts/**,inbox.md}`) |
| **L2.4: Docs** (`docs-agent`) | **Conditional:** docs scope, CLI flags, or public API changes *(runs before Phase 2.5 reviews, `E14`)* | `TIER_2_SPECIALIST` | `README.md`, `CHANGELOG.md`, `docs/**` (No shell; extra doc/spec paths via `.swarm/roles.json` `owns`) |
| **L2.5: UI/UX** (`ui-agent`) | **Conditional:** diff/plan matches active preset `uiGlobs` | `TIER_2_SPECIALIST` | `.swarm/{artifacts/**,inbox.md,reviews/ui.md}` (`readOnly: true` on repo; native file tools only) |
| **L2.6: Spec Reviewer** (`spec-reviewer`) | **Always (`1`, Phase-0 `[plan-audit]` on multi-agent plans + Phase 2.5 Stage 1 — never skipped)** | `TIER_2_REVIEWER` | `.swarm/reviews/spec.md` (Phase 2.5) & `.swarm/reviews/plan.md` (Phase 0) only (+ `.swarm/{artifacts/**,inbox.md}`; `readOnly: true` on repo) |
| **L2.7: Quality Reviewer** (`quality-reviewer`) | **Phase 2.5 Stage 2 after `spec = PASS`** *(skipped below `E6` diff threshold)* | `TIER_2_REVIEWER` | `.swarm/reviews/quality.md` only (+ `.swarm/{artifacts/**,inbox.md}`; `readOnly: true` on repo) |
| **L3: Executor** (`fast-executor`) | **Always (`1–2`)** | `TIER_3_FAST_CHEAP` | `READ_ONLY` (`--check` / `run-locked` lint & build) |

### Spawning Modes (`D1` · `D9` · `E1` · `E11` · `E15`)
1. **Enforced Mode (Default — Tier 1 Hooked Harnesses, Mode A):**
   - **Antigravity:** Orchestrator invokes workers and reviewers via `invoke_subagent(TypeName="<role>")` using the tier's `agy.subagentModel` from `models.json`. `PostToolUse(invoke_subagent)` automatically binds `<childConversationId> -> { role: TypeName, parentId, ts }` into hook-managed read-only `.swarm/.hook-sessions.json` (eliminating async registration races), while `conversationId !== rootConversationId` locks unmapped subagents (`research`, `self`, `browser`) to `readOnly` while `ACTIVE`. Orchestrator pre-configures `roles.<role>` (+ optional `"defaultMainRole": "orchestrator"` and per-session `sessions` `owns` overrides) in `.swarm/roles.json` and coordinates via subagent returns + `.swarm/inbox.md`.
   - **Claude Code / Codex CLI:** Export native agents, `plan-intake` skill, and `PreToolUse` hooks with `scripts/sync-adapters.mjs --target claude|codex`; spawn via `Task` (Claude) or native Codex subagents. `normalize` extracts `agentId` (`agent_id` / `subagent_id` / `subagents/agent-*.jsonl` transcript ID) and `agentType` (`agent_type` / `subagent_type`), synthesizing `${rootSessionId}#role:${agentType}` when `agentId` is absent so subagents never collide with `rootSessionId` or deadlock `E15`, while locking host-supplied `agentType` and unknown `isSubagent` turns (`readOnly: true` while `ACTIVE`).
   - **Role-Registry Integrity (`E15`):** `.swarm/roles.json` cannot map the writing session (`sessionId` or `rootSessionId`) to `spec-reviewer`, `quality-reviewer`, or `ui-agent`, cannot set `defaultMainRole` to a reviewer role, cannot map a `#role:<tag>` key to a mismatched `role`, cannot grant a single session both a reviewer role and any write role, and while `Status: ACTIVE` registered sessions are non-removable and role-immutable. `.swarm/.hook-sessions.json` is read-only for all agents 24/7.
2. **Trusted Mode (`/swarm`, Optional on Antigravity):**
   - Activated when the user explicitly requests `/swarm`. Orchestrator validates `agy.swarmPin` entries from `models.json` via `swarm(action="models")` (substituting a same-tier model with a warning if unavailable). Because Antigravity does not run plugin hooks inside `/swarm` worker turns, worker lane compliance is verified by Orchestrator `git diff <baseCommit>` audit while Coordinator `SHARED_MEMORY.md` writes (`ACTIVE`/`CLOSED`), `run-locked.mjs`, `check-plan.mjs`, and `check-close.mjs` remain active.
3. **Generic `AGENTS.md` Mode (Tier 2 Unhooked Harnesses — `E1`, `E11`):**
   - Exported via `scripts/sync-adapters.mjs --target generic`: merges a `<!-- agent-swarm:start -->…<!-- agent-swarm:end -->` block into repo `AGENTS.md` (preserving user content outside markers) and writes `.agent-swarm/roles/*.md` plus `.agent-swarm/plan-intake.md`. No runtime hooks are installed; every gate (`check-plan.mjs`, `run-locked.mjs`, `check-close.mjs --fingerprint`, `check-close.mjs`) is executed manually via CLI.
4. **Cross-Harness Protocol (Mode B):**
   - Exactly 1 Orchestrator owns `.swarm/SHARED_MEMORY.md` and `.swarm/roles.json`. External harness workers export `SWARM_ROLE=<role>`, read `.swarm/SHARED_MEMORY.md`, append reports to `.swarm/inbox.md`, and serialize builds through `scripts/run-locked.mjs`.

---

## 2. Phase-Barrier Execution Protocol (`0-Worktree` Default)

### Phase 0 — Two-Stage Plan Gate, Pre-Flight, Presets & Spec-First Test Matrix (`Orchestrator`)
1. **Two-Stage Plan Gate (`E3`, `E4`, `E10`):**
   - If no conforming plan exists yet, run the portable `plan-intake` skill (when proposing repo improvements, run **Expansion Discovery** over `README.md`, `CHANGELOG.md`, `docs/plans/`, `spec/`, and `tests/` first; on Antigravity, delegate the requirements interview to `/grill-me` when available, then normalize output into `spec/PLAN.template.md`; otherwise interview one question at a time with a recommended answer).
   - **Stage 1 — Structural Gate (`check-plan.mjs`):** Run `node <bundle>/scripts/check-plan.mjs --plan <repo-relative-plan> --json` (exact 7-key schema: `criteria`, `missing`, `openQuestions`, `plan`, `ready`, `scopeFiles`, `suggestSingleAgent`; default human stdout prints `STRUCTURAL_GATE_PASSED` on multi-agent plans; `--fingerprint` prints LF-normalized `sha256:<64-hex>` and is mutually exclusive with `--json`). Required sections: `Objective`, `Acceptance Criteria` (markdown checkboxes), `Scope / Lanes`, `Contracts`, `Test Matrix`, `Out of Scope`, and `Open Questions` (must be empty/`None`). Optional `## Plan Metadata` errors are appended to `missing[]` prefixed `plan metadata: `. `validateScopeLanes` validates `## Scope / Lanes` against canonical roles (`agents/*.md`), enforcing bidirectional glob overlap detection (`globsOverlap`) across roles and parallel sub-lanes (`code-agent#id`, `code-agent (lane: id)` / `(lane id)`), permitting overlapping `code-agent` sub-lanes **only** when annotated with `(worktree)`, `(isolated worktree)`, or `(workspace: branch)`, while always rejecting unknown `-agent`/`-reviewer`/`orchestrator` roles, `.swarm/.hook-sessions.json` claims, non-Orchestrator claims on `.swarm/{SHARED_MEMORY.md,roles.json,swarm.config.json,state.json,CHECKPOINT.md,lessons.draft.md,handovers/**}`, non-matching claims on `.swarm/reviews/{spec,quality,ui,plan}.md`, `readOnly` ownership outside `owns`, `mustNotTouch` collisions, and outside-default-`owns` assignments lacking `(roles.json owns)` / `owns override`.
   - Exit `2` (`PLAN_NOT_READY`) → **refuse to activate** (`Status: ACTIVE` is also blocked mechanically by `PreToolUse` hooks when `Source Plan` is missing, escapes the repo via path or symlink, or fails `check-plan` / `validateScopeLanes`).
   - **Stage 2 — Default Phase-0 Semantic `[plan-audit]` & Optional Mechanical Hook Gate:** For multi-agent plans (`!suggestSingleAgent`), dispatch `spec-reviewer` (`TIER_2_REVIEWER`, read-only on repo) by default in Phase 0 to audit the draft plan against actual repo files and return `[plan-audit] PLAN: <path> | VERDICT: PASS | NEEDS_REVISION` (`spec-reviewer` **never** writes `.swarm/reviews/spec.md` during Phase 0). When `.swarm/swarm.config.json` enables `plan.requireAudit: true`, `PreToolUse` mechanically blocks `Status: ACTIVE` (`[PLAN_AUDIT_REQUIRED]`) on multi-agent plans until `spec-reviewer` writes `.swarm/reviews/plan.md` with `Verdict: PASS` and `Reviewed-Plan: sha256:<64-hex>` matching `node <bundle>/scripts/check-plan.mjs --plan <path> --fingerprint` (`suggestSingleAgent` plans remain exempt).
   - **Soft Size Gate (`E10`):** If `check-plan.mjs` reports `SUGGEST_SINGLE_AGENT` (`suggestSingleAgent: true`, default `<= 2` scope files and `<= 3` acceptance criteria; configurable in `.swarm/swarm.config.json` → `plan.singleAgent.{maxScopeFiles,maxCriteria}`), **ask the user** whether to complete the task with a single agent or proceed with a swarm.
2. **Git Check & `Base Commit` (`E14`):** Run `git status --short`, verify a non-`main`/`master` working branch (ask the user if uncommitted changes exist), and capture the immutable hex commit SHA from `git rev-parse HEAD`.
3. **Self-Host Isolation & Preset Detection (`D5`):** When orchestrating on the `agent-swarm` repository itself, ensure the active hook/plugin `bundleRoot` is isolated outside `repoRoot` (e.g. `~/.gemini/config/plugins/agent-swarm`) or at `<repoRoot>/.agents/plugins/agent-swarm` via `scripts/self-update.mjs` before activation (`PreToolUse` hooks deny `Status: ACTIVE` with `[SELF_HOST_ISOLATION_REQUIRED]` if `bundleRoot` equals or contains `repoRoot`). During the run, the installed `bundleRoot` stays read-only while `repoRoot` files remain editable within assigned `owns` lanes. Run `node <bundle>/scripts/detect-presets.mjs --repo <repoRoot> --write` to detect ecosystem presets (`dotnet`, `node`, `python`, `rust`, `go`, `jvm`) and write `.swarm/swarm.config.json`.
4. **State & Role Registry Init (`D3`, `D6`, `E14`, `E15`):** Create `.swarm/SHARED_MEMORY.md` with `- **Status:** \`ACTIVE\``, `- **Source Plan:** \`<repo-relative-plan>\``, and `- **Base Commit:** \`<sha>\`` (hooks deny `ACTIVE` without a resolvable hex `Base Commit` and keep `Base Commit` immutable throughout the run), record the **Dynamic Roster Rationale**, create `.swarm/inbox.md` and `.swarm/artifacts/`, and write `.swarm/roles.json` (prefer `roles.<role>` + optional `"defaultMainRole": "orchestrator"` + per-session `sessions` entries).
5. **Spine-First & Spec-First Test Matrix:** Freeze shared interfaces/DTOs first if `>= 2` coders are needed, and author the mandatory `Spec-First Test Matrix` (`null`, empty, boundary, duplicate, malformed/untrusted inputs) in `.swarm/SHARED_MEMORY.md`. *Orchestrator never edits production, test, doc, or review verdict files.*

### Phase 1 — Spine-First Disjoint Write Phase (`workspace: "inherit"` · Optional `(worktree)` · `Phase Barrier`)
- **Default — Spine-First (`Phase 1A -> Phase 1B`):**
  - **Phase 1A (Sequential Spine):** When `>= 2` coders share contracts/interfaces/DTOs/DI/manifests, land those shared spine files sequentially first.
  - **Phase 1B (Disjoint Leaves):** `code-agent` (single or parallel disjoint sub-lanes `code-agent#id`) edits only its `owns` globs, while `test-agent` authors tests strictly from the `Spec-First Test Matrix` and contracts without reading `code-agent`'s draft implementation. If a leaf worker requires an edit to a shared spine file outside its `owns`, it stops and sends `[escalate] NEED_SPINE_EDIT` (file, reason, proposed delta) to Orchestrator instead of editing out-of-lane.
- **Optional `(worktree)` Escape Hatch (`scripts/worktree.mjs`):** When parallel `code-agent` sub-lanes must touch overlapping files concurrently (explicitly annotated `(worktree)` / `(isolated worktree)` / `(workspace: branch)` in `## Scope / Lanes`), Orchestrator creates isolated worktrees under `<mainRepoRoot>/.swarm/worktrees/<lane>` on branch `swarm/<lane>` via `node <bundle>/scripts/worktree.mjs create --lane <id> [--base <sha>]`. Hooks inside linked worktrees resolve `<mainRepoRoot>/.swarm` in pure `fs` (`resolveSwarmDir`) and enforce 24/7 `.swarm` gates plus worktree-relative `owns`/`mustNotTouch`. Orchestrator merges all worktree branches back and runs `node <bundle>/scripts/worktree.mjs cleanup --lane <id>` **before Phase 2**.
- **Dependency/Lockfile Guard & Phase Barrier:** Dependency/lockfile-mutating package installs are blocked while `ACTIVE` unless frozen (`npm ci`, `--frozen-lockfile`, `--immutable`) or explicitly granted (`config.dependencies.allowInstall: true` or explicit non-catch-all manifest+lockfile `owns`). Heavy preset commands are withheld until Phase-1 writes (and any worktree merges) complete across lanes.

### Phase 2 — Single-Flight Verification, Conditional Audits & Pre-Review Docs Sync (`D4` · `E14`)
1. `fast-executor` runs lint/compile via `node <bundle>/scripts/run-locked.mjs --wait 120 -- <buildCmd>`, followed sequentially by `test-agent` running `node <bundle>/scripts/run-locked.mjs --wait 120 -- <testCmd>` with preset `safeFlags`.
2. In parallel (`0` build lock contention): conditional `security-agent` audits `git diff <baseCommit>` using its read-only `commandAllowlist`; conditional `ui-agent` inspects UI/console (`0 console errors`) and stores screenshots under `.swarm/artifacts/`.
3. **Pre-Review Docs Sync (`E14`):** Once builds and tests are green (after any Phase 3 repair needed to turn tests green), conditional `docs-agent` updates assigned documentation without shell access **before** Phase 2.5 starts so the diff fingerprint covers documentation changes.

### Phase 2.5 — Independent Two-Stage Review (`E5` · `E6` · `E7` · `E9` · `E14`)
1. **Stage 1 — Spec Compliance (`spec-reviewer`, `TIER_2_REVIEWER`, never skipped):**
   - Independently compares all tracked, staged, and untracked workspace changes since `Base Commit` against the plan's Acceptance Criteria, Contracts, Scope/Lanes, and Out-of-Scope, and verifies every worker `[done]` claim against concrete `file:line` and `PROOF`.
   - Captures `node <bundle>/scripts/check-close.mjs --fingerprint` (`sha256:<64-hex>`) and writes `.swarm/reviews/spec.md` (`Verdict: PASS | FAIL | INCONCLUSIVE`, `Evidence:` required for `PASS`, `Reviewed-Diff: sha256:<hex>`).
2. **Stage 2 — Code Quality (`quality-reviewer`, `TIER_2_REVIEWER`, runs only after `spec = PASS`):**
   - **Skip Threshold (`E6`, `E14`):** Measures non-test, non-doc diff since `Base Commit` (tracked + untracked, never `HEAD`) against `review.qualityMinLines` (default `30` lines) and `review.qualityMinFiles` (default `2` files) from `.swarm/swarm.config.json`. When changed lines `< qualityMinLines` **and** changed files `<= qualityMinFiles`, captures `check-close.mjs --fingerprint` and writes `Verdict: SKIPPED` with a one-line `Reason:` to `.swarm/reviews/quality.md`.
   - Otherwise audits edge cases, error handling, maintainability, and test strength, and writes `Verdict: PASS | FAIL | INCONCLUSIVE` (`Evidence:` required for `PASS`) with `Reviewed-Diff: sha256:<hex>` to `.swarm/reviews/quality.md`.
3. **UI Review (`ui-agent`, when `uiRequired`):**
   - Required whenever changed non-`.swarm` paths since `Base Commit` match `config.uiGlobs` and `review.requireUiReview !== false` (fails closed to required when `git diff` is unavailable and `uiGlobs` is non-empty).
   - Writes `.swarm/reviews/ui.md` (`# Review: ui`, `Verdict: PASS | FAIL | INCONCLUSIVE | SKIPPED`, `Evidence:` required for `PASS`, `Reviewed-Diff: sha256:<hex>`) via native file tools only. `SKIPPED` is permitted only when UI review is not required.
4. **Verdict Routing & Anti-Forgery (`E5`, `E9`, `E14`):**
   - `.swarm/reviews/spec.md`, `.swarm/reviews/quality.md`, and `.swarm/reviews/ui.md` are writable **only** by their matching role (`spec-reviewer`, `quality-reviewer`, `ui-agent`) via native file tools (shell writes and Orchestrator writes are denied 24/7).
   - `Critical`/`Important` findings cause `Verdict: FAIL`, and `INCONCLUSIVE` blocks close exactly like `FAIL`; both route back to **Phase 3** (counting toward the `N = 2` retry/re-plan cap). `Minor` findings are recorded without blocking `PASS`. Any post-review edit invalidates `Reviewed-Diff` and requires re-running affected reviews.

### Phase 3 — Bounded Repair (`N = 2` Escalation & Circuit Breaker)
- Route Phase 2 build/test/audit defects or Phase 2.5 `Critical`/`Important` review findings back to the owning write role (`code-agent`, `test-agent`, or `docs-agent`), re-verify under `run-locked.mjs`, re-sync `docs-agent` if documentation is affected, and re-run Phase 2.5 reviews (`spec-reviewer` first, then `quality-reviewer`) so verdict fingerprints match the repaired tree.
- **Local Retry Limit (`N = 2`):** After 2 consecutive failed fix cycles on the same issue (including review `FAIL` rounds), stop and write `[escalate]` to Orchestrator / `.swarm/inbox.md`. Never self-resolve cross-lane git conflicts.
- **Circuit Breaker:** Halt at `BLOCKED_ESCALATED_TO_HUMAN` if unresolved after 2 Orchestrator re-plans.

### Phase 4 — Cross-Model Final Audit, Close Gate & Human Gate (`Orchestrator` · `E8` · `E14`)
1. Audit `git status --short` and `git diff <baseCommit>` against every role's `owns` / `mustNotTouch`, `Test Matrix` coverage, and **0 deleted/weakened assertions**.
2. Re-run the proof test command via `run-locked.mjs` (`exit code = 0`) and spot-check `file:line` citations.
3. **Hard Close Gate (`E8`, `E14`):** Run `node <bundle>/scripts/check-close.mjs --repo <repoRoot> --json` and confirm `exit code = 0` (`CLOSE_OK`: `Source Plan` remains `READY`, `spec = PASS`, `quality ∈ {PASS, SKIPPED}` within `Base Commit` diff thresholds, `ui`/`uiRequired` satisfy the Hard UI Gate — when `uiRequired` is `true`, `ui.md` must exist with a fresh `PASS`; when `false` and `ui.md` is present, only `PASS`/`SKIPPED` pass — every `PASS` has non-placeholder `Evidence:`, `INCONCLUSIVE` in `spec`, `quality`, or `ui` always blocks, and all present verdicts' `Reviewed-Diff: sha256:<hex>` match the recomputed diff + staged + untracked non-`.swarm` fingerprint). Hooked harnesses mechanically deny writing `Status: CLOSED` (or deactivating/removing `SHARED_MEMORY.md`) until `checkClose` passes.
4. Record verified outputs and review verdicts in `Evidence Ledger`, flip `- **Status:** \`CLOSED\`` in `.swarm/SHARED_MEMORY.md` (returning the repo to normal single-agent mode while keeping `Deployment: LOCKED — PENDING_USER_APPROVAL`), and report in the user's language. For self-hosted `agent-swarm` upgrades, controlled bundle promotion via `node scripts/self-update.mjs --target <global|local>` (or Git rollback via `git checkout <ref> && node scripts/self-update.mjs`) is permitted **only after** `Status: CLOSED` and with human approval (`self-update.mjs` execution is blocked while `Status: ACTIVE`).

---

## 3. Compact Brief, Verdict & `.swarm/inbox.md` Templates

### Input Handover Brief
```text
ROLE: <role> | TASK: <id> | TIER: <tier> | WS: inherit
CONTEXT: <what earlier phases/lanes already did, 1–3 lines>
READ FIRST: <context files outside OWNS>
INVARIANTS (MUST NOT BREAK): <INV-xx / contract ids + one-line meaning>
PITFALLS: <known edge cases + relevant docs/LESSONS.md rules>
PERF BUDGET: <C-04 values + required evidence> | N/A
OWNS: <globs or READ_ONLY> | MUST NOT TOUCH: <globs>
SAFE_FLAGS / LOCK: node <bundle>/scripts/run-locked.mjs --wait 120 -- <cmd>
DONE MEANS: <verifiable criteria> | REPORT TO: Orchestrator + .swarm/inbox.md
```

### Verdict File (`.swarm/reviews/spec.md` · `.swarm/reviews/quality.md` · `.swarm/reviews/ui.md`)
```text
# Review: spec | quality | ui
Verdict: PASS | FAIL | INCONCLUSIVE | SKIPPED
Reason: <one line; required for FAIL, INCONCLUSIVE, SKIPPED>
Findings:
- [Critical|Important|Minor] <path:line> — <fact>
Evidence:
- <`cmd` -> exit N | artifact .swarm/artifacts/<file> | path:line>
Reviewed-Diff: sha256:<hex from `check-close.mjs --fingerprint`>
```
- `Evidence:` requires >= 1 non-placeholder item when `Verdict: PASS` (optional otherwise); `spec` cannot be `SKIPPED`; `ui` may be `SKIPPED` only when `uiRequired` is `false`; `INCONCLUSIVE` blocks close like `FAIL`; `plan.md` format is unchanged.

### Phase-0 Plan Audit File (`.swarm/reviews/plan.md`, required when `plan.requireAudit: true`)
```text
# Review: plan
Verdict: PASS | FAIL
Reason: <one line; required for FAIL>
Findings:
- [Critical|Important|Minor] <path:line> — <fact>
Reviewed-Plan: sha256:<hex from `check-plan.mjs --plan <path> --fingerprint`>
```

### Output Exit Record
```text
[done] TASK: <id> | ROLE: <role> | TOUCHED: <paths or NONE>
CHANGES/FINDINGS: <path:line> — <concise fact>
PROOF: `<cmd>` -> exit <code> | <3–8 line snippet>
GAPS: <known gaps / trade-offs / deferred items> | NONE
LESSONS: <Symptom → Root Cause → Prevention Rule>, max 3 | NONE
DOWNSTREAM: <what the next lane/phase/reviewer must know> | NONE
```
*(First 3 lines stay byte-compatible with v2.1 `[done]`. `LESSONS` is mandatory — not `NONE` — after any `FAIL`, `BLOCKER`, or `[escalate]` in Phase 2/2.5/3.)*

### `[escalate]` Entry (`Attempts: 2/2` or `NEED_SPINE_EDIT`)
```text
[escalate] TASK: <id> | ROLE: <role> | FAIL: `<cmd>` (exit <code>) at <path:line>
TRIED: (1) <attempt 1>; (2) <attempt 2>
ERROR: <raw snippet> | SUSPECT: <contract/spec/logic issue>
```
*(For Spine-First shared-file requests in Phase 1B, send `[escalate] NEED_SPINE_EDIT` with target file, reason, and proposed contract delta.)*

### Decision-Change Entry ([pivot])
```text
[pivot] TASK: <id> | TRIGGER: escalate-N2 | NEED_SPINE_EDIT | change-request | phase-transition
IMPACT: <which assumption/decision is no longer valid and why>
CONFLICTS: <design.md ADR / contracts.md INV-C / plan AC|Scope|TC / lanes affected> | NONE
RESOLUTION: <chosen option; Supersedes: ADR-xx | INV-xx | none; check-plan re-run: yes|no>
```
Required at **4 pivot points**: (1) Phase 3 `N = 2` escalation (`escalate-N2`), (2) Phase 1B `NEED_SPINE_EDIT`, (3) mid-run user change request (`change-request`), and (4) `Phase N -> Phase N+1` invariant/contract change (`phase-transition`). Before changing direction (**No Blind Pivot**), state the impact brief, check conflicts against `design.md`, `contracts.md`, `plans/*.md`, and completed/active lanes, resolve any conflict with the user, record `Supersedes:` (re-running `check-plan.mjs` if Scope/AC changed), and send updated Input Handover Briefs to affected lanes.

### Checkpoint, Pause & Boundary Protocol
- **Active Run State (Orchestrator-only while `ACTIVE`):** Maintain `.swarm/CHECKPOINT.md` (matching [`spec/CHECKPOINT.template.md`](CHECKPOINT.template.md), `Run-State: RUNNING | IN_REVIEW | PAUSED_HANDOFF | BLOCKED_ESCALATED_TO_HUMAN`) at every phase transition, keeping runtime continuity outside the review diff fingerprint.
- **Mid-Run Pause & Resume:**
  - **Pause:** Before `/compact` or around ~150k tokens, Orchestrator writes `.swarm/handovers/<plan-id>-pause.md` (from [`spec/HANDOVER.template.md`](HANDOVER.template.md)) and sets `Run-State: PAUSED_HANDOFF` in `.swarm/CHECKPOINT.md`.
  - **Resume:** Set `Run-State: RUNNING` in `.swarm/CHECKPOINT.md` and run `node <bundle>/scripts/resume.mjs --repo . --json` (or omit `--json` for the human brief), continuing directly from `Next Exact Action`.
- **Read-Only Reconciler (`scripts/resume.mjs`):**
  - CLI: `node <bundle>/scripts/resume.mjs [--repo <dir>] [--json]`. Strictly read-only (writes zero files, creates no directories or temp files).
  - Exit codes: `0` resumable/brief printed (`ACTIVE`, `CLOSED`, or neither), `2` missing `.swarm/SHARED_MEMORY.md`, `1` usage error.
  - `--json` returns 11 exact keys: `active`, `paused`, `runState`, `phase`, `taskId`, `planId`, `sourcePlan`, `baseCommit`, `reviews`, `driftWarnings`, `nextAction`. When not `ACTIVE`, `active` and `paused` are `false`, checkpoint fields (`runState`, `phase`, `taskId`, `planId`) are `null`, and `driftWarnings` is `[]`; `sourcePlan`, `baseCommit`, and `reviews` are always computed.
  - `reviews`: `{ spec, quality, ui }`, each `FRESH | STALE | MISSING | INVALID` (`FRESH` = valid verdict file whose `Reviewed-Diff` matches the current `computeReviewFingerprint`; if the fingerprint is not computable, a valid file reports `STALE`).
  - `driftWarnings` (`ACTIVE` only, emitted in this order):
    1. `CHECKPOINT.md missing while ACTIVE`
    2. `Base Commit unresolvable: <value>` (uses `(missing)` if absent)
    3. `Plan-Id mismatch: checkpoint <planId> vs Source Plan <basename>`
    4. `Phase 4 with non-FRESH required review: <kind>=<status>[, <kind>=<status>]` (`spec` always; `quality` iff `qualityRequired`; `ui` iff `uiRequired`)
    5. `PAUSED_HANDOFF without valid .swarm/handovers/<planId>-pause.md`
    6. `Changes outside every lane: <p1>, <p2>, … (+<k> more)` (first 5 sorted repo-relative paths outside every `roles.*.owns`; `(+<k> more)` appended only when more than 5)
  - `nextAction` precedence:
    - Non-`ACTIVE`: missing `SHARED_MEMORY.md` → `No run state. For a task folder run: node <bundle>/scripts/check-task.mjs --task <folder>`; `CLOSED` → `Run is CLOSED: write boundary handover + TASK.md, then node <bundle>/scripts/archive-run.mjs`; neither `ACTIVE` nor `CLOSED` → `Run is not ACTIVE: finish Phase 0, then set Status: ACTIVE after human approval`.
    - `ACTIVE`: missing `CHECKPOINT.md` (`Reconstruct .swarm/CHECKPOINT.md from inbox.md and git diff before continuing`) > Phase 4 non-FRESH required review (`Re-run Phase 2.5 reviews: fingerprint changed`) > checkpoint `Next Exact Action` (falls back to the Reconstruct string when null).
  - Human output: `Resume Brief` followed by labelled lines `Run:`, `Phase:`, `Plan:`, `Base:`, `Reviews:`, `Drift:` (plus indented `- <warning>` lines), and `Next:` in that order.
- **Plan Boundaries & Run Archival (`scripts/archive-run.mjs`):**
  - `docs/tasks/<task-id>/TASK.md` `Lifecycle` (`DRAFT | READY | IN_PROGRESS | COMPLETED | ARCHIVED | CANCELLED`) changes **only at plan boundaries** (before `Status: ACTIVE` or after `Status: CLOSED`, when hooks are inactive). After `Status: CLOSED`, Orchestrator updates `TASK.md`, writes `docs/tasks/<task-id>/handovers/<plan-id>-close.md`, distils `docs/LESSONS.md`, creates a **Boundary Commit**, and runs `node <bundle>/scripts/archive-run.mjs --repo .` as the **last Phase 4 boundary step** before capturing `Base Commit` for the next plan.
  - CLI: `node <bundle>/scripts/archive-run.mjs [--repo <dir>] [--json] [--dry-run]`. Exit codes: `0` archived (or `--dry-run` preview), `2` refused (nothing moved), `1` usage error or rename failure (rolled back).
  - Refusal order (first hit wins, exit `2`, zero moves): `missing .swarm/SHARED_MEMORY.md` · `run is ACTIVE` · `run is not CLOSED` · `symlink or junction: <repo-rel path>` (full `lstatSync` pre-scan of `.swarm`, `.swarm/runs`, every present entry, and recursive directory children before any write) · `destination outside .swarm/runs`.
  - `ARCHIVE_ENTRIES`: `SHARED_MEMORY.md`, `roles.json`, `inbox.md`, `CHECKPOINT.md`, `lessons.draft.md`, `.hook-sessions.json`, `reviews`, `artifacts`, `handovers`. Present entries move in that order; `swarm.config.json`, `runs/`, `worktrees/`, `.runner.lock`, `briefs/`, and any unlisted entries are never touched.
  - Destinations: `Source Plan` matching `docs/tasks/<task-id>/plans/<plan-id>.md` (both IDs matching C-01 regexes) → `.swarm/runs/<task-id>/<plan-id>-<YYYYMMDD-HHmm>/`; any other `Source Plan` → `.swarm/runs/_adhoc/<slug>-<YYYYMMDD-HHmm>/` (lowercased basename minus `.md`, chars outside `[a-z0-9.-]` → `-`, repeated `-` collapsed, trimmed of `-`/`.`, max 64 chars, empty → `run`); missing `Source Plan` → `.swarm/runs/_adhoc/run-<YYYYMMDD-HHmm>/`. `<YYYYMMDD-HHmm>` is local time; the leaf directory is claimed with non-recursive `mkdirSync` (parents recursive), appending collision suffixes `-2`, `-3`, … (up to 99, then exit `1` with `rename failed: <base> (EEXIST)`).
  - Rollback: if a rename fails mid-way, already-moved entries are renamed back in reverse order, empty leaf removal is attempted, and CLI exits `1` with `rename failed: <entry> (<code>)` (appending `; rollback incomplete` if a reverse rename also fails).
  - `--dry-run` performs no writes; `--json` outputs `{ ok, destination, moved, skipped, reason }`. Human output: success `archived <n> entries to <destination>` (stdout); dry-run `would archive <n> entries to <destination>` followed by `- <entry>` lines; refusal/failure `archive-run: <reason>` (stderr).

### Lessons Loop
- **Capture during run:** Workers record reusable `Symptom → Root Cause → Prevention Rule` bullets under `LESSONS:` in their Output Exit Record (mandatory after any `FAIL`, `BLOCKER`, or `[escalate]` in Phase 2/2.5/3). Orchestrator collects candidates into `.swarm/lessons.draft.md` while `ACTIVE`.
- **Post-close distillation:** After `Status: CLOSED`, Orchestrator distils high-reuse prevention rules into `docs/LESSONS.md` using [`spec/LESSONS.template.md`](LESSONS.template.md) (`[UI]`, `[NFR]`, `[Infra]`, `[Test]`, `[Plan]`; **≤ 80 lines total**, **≤ 8 bullets per tag**, duplicates merged; when full, replace the least reusable rule).
- **Pre-run injection:** At Phase 0 (`brainstorm`, `plan-intake`, `[plan-audit]`) and when composing Input Handover Briefs, Orchestrator reads `docs/LESSONS.md` and embeds relevant prevention rules under `PITFALLS:`.
