# 3-Layer Multi-Agent Swarm Specification (`SWARM_SPEC` v2.1)

## 1. Roster Topology, Dynamic Selection & Tier Mapping

All concrete model IDs live exclusively in [`models.json`](../models.json) (overridable per repository in `.swarm/swarm.config.json`). Agents and specs reference capability tiers only, preserving **Layer-1 (`TIER_1_FRONTIER`) ≠ Specialist (`TIER_2_SPECIALIST`) ≠ Reviewer (`TIER_2_REVIEWER`)** diversity across every harness (`E7`; user overrides that collide between reviewer and specialist emit a non-blocking warning, and `roleOverrides` per role are supported, `R2`).

| Layer & Role | Spawn Policy (`D11` · `E5` · `E6`) | Capability Tier | Write Scope |
| :--- | :--- | :--- | :--- |
| **L1: Orchestrator** (`orchestrator`) | **Always (`1`)** | `TIER_1_FRONTIER` | `.swarm/{SHARED_MEMORY.md,roles.json,swarm.config.json,inbox.md,artifacts/**}` *(read-only on `.swarm/reviews/**`)* |
| **L2.1: Code** (`code-agent`) | **Always (`>=1`)** | `TIER_2_SPECIALIST` | Assigned production/UI `owns` globs |
| **L2.2: Test** (`test-agent`) | **Always (`1`)** | `TIER_2_SPECIALIST` | `tests/**`, `**/*.test.*`, `**/*.spec.*` |
| **L2.3: Security** (`security-agent`) | **Conditional:** input boundaries, auth, I/O, or deps | `TIER_2_SPECIALIST` | `READ_ONLY` (`.swarm/{artifacts/**,inbox.md}`) |
| **L2.4: Docs** (`docs-agent`) | **Conditional:** docs scope, CLI flags, or public API changes *(runs before Phase 2.5 reviews, `E14`)* | `TIER_2_SPECIALIST` | `README.md`, `CHANGELOG.md`, `docs/**` (No shell) |
| **L2.5: UI/UX** (`ui-agent`) | **Conditional:** diff/plan matches active preset `uiGlobs` | `TIER_2_SPECIALIST` | `READ_ONLY` (`.swarm/{artifacts/**,inbox.md}`) |
| **L2.6: Spec Reviewer** (`spec-reviewer`) | **Always (`1`, Phase 2.5 Stage 1 — never skipped)** | `TIER_2_REVIEWER` | `.swarm/reviews/spec.md` only (+ `.swarm/{artifacts/**,inbox.md}`; `readOnly: true` on repo) |
| **L2.7: Quality Reviewer** (`quality-reviewer`) | **Phase 2.5 Stage 2 after `spec = PASS`** *(skipped below `E6` diff threshold)* | `TIER_2_REVIEWER` | `.swarm/reviews/quality.md` only (+ `.swarm/{artifacts/**,inbox.md}`; `readOnly: true` on repo) |
| **L3: Executor** (`fast-executor`) | **Always (`1–2`)** | `TIER_3_FAST_CHEAP` | `READ_ONLY` (`--check` / `run-locked` lint & build) |

### Spawning Modes (`D1` · `D9` · `E1` · `E11` · `E15`)
1. **Enforced Mode (Default — Tier 1 Hooked Harnesses, Mode A):**
   - **Antigravity:** Orchestrator invokes workers and reviewers via `invoke_subagent(TypeName="<role>")` using the tier's `agy.subagentModel` from `models.json`, records `sessions[conversationId] = { role, owns, mustNotTouch }` in `.swarm/roles.json`, and coordinates via subagent returns + `.swarm/inbox.md`.
   - **Claude Code / Codex CLI:** Export native agents, `plan-intake` skill, and `PreToolUse` hooks with `scripts/sync-adapters.mjs --target claude|codex`; spawn via `Task` (Claude) or native Codex subagents.
   - **Role-Registry Integrity (`E15`):** `.swarm/roles.json` cannot map the writing session (`sessionId` or `rootSessionId`) to `spec-reviewer` or `quality-reviewer`, cannot grant a single session both a reviewer role and any write role, and while `Status: ACTIVE` registered sessions are non-removable and role-immutable.
2. **Trusted Mode (`/swarm`, Optional on Antigravity):**
   - Activated when the user explicitly requests `/swarm`. Orchestrator validates `agy.swarmPin` entries from `models.json` via `swarm(action="models")` (substituting a same-tier model with a warning if unavailable). Because Antigravity does not run plugin hooks inside `/swarm` worker turns, worker lane compliance is verified by Orchestrator `git diff <baseCommit>` audit while Coordinator `SHARED_MEMORY.md` writes (`ACTIVE`/`CLOSED`), `run-locked.mjs`, `check-plan.mjs`, and `check-close.mjs` remain active.
3. **Generic `AGENTS.md` Mode (Tier 2 Unhooked Harnesses — `E1`, `E11`):**
   - Exported via `scripts/sync-adapters.mjs --target generic`: merges a `<!-- agent-swarm:start -->…<!-- agent-swarm:end -->` block into repo `AGENTS.md` (preserving user content outside markers) and writes `.agent-swarm/roles/*.md` plus `.agent-swarm/plan-intake.md`. No runtime hooks are installed; every gate (`check-plan.mjs`, `run-locked.mjs`, `check-close.mjs --fingerprint`, `check-close.mjs`) is executed manually via CLI.
4. **Cross-Harness Protocol (Mode B):**
   - Exactly 1 Orchestrator owns `.swarm/SHARED_MEMORY.md` and `.swarm/roles.json`. External harness workers export `SWARM_ROLE=<role>`, read `.swarm/SHARED_MEMORY.md`, append reports to `.swarm/inbox.md`, and serialize builds through `scripts/run-locked.mjs`.

---

## 2. Phase-Barrier Execution Protocol (`0-Worktree` Default)

### Phase 0 — Plan Intake Gate, Pre-Flight, Presets & Spec-First Test Matrix (`Orchestrator`)
1. **Plan Intake & Hard Readiness Gate (`E3`, `E4`, `E10`):**
   - If no conforming plan exists yet, run the portable `plan-intake` skill (when proposing repo improvements, run **Expansion Discovery** over `README.md`, `CHANGELOG.md`, `docs/plans/`, `spec/`, and `tests/` first; on Antigravity, delegate the requirements interview to `/grill-me` when available, then normalize output into `spec/PLAN.template.md`; otherwise interview one question at a time with a recommended answer).
   - Run `node <bundle>/scripts/check-plan.mjs --plan <repo-relative-plan> --json`. Required sections: `Objective`, `Acceptance Criteria` (markdown checkboxes), `Scope / Lanes`, `Contracts`, `Test Matrix`, `Out of Scope`, and `Open Questions` (must be empty/`None`). `validateScopeLanes` also validates `## Scope / Lanes` against canonical roles (`agents/*.md`), rejecting unknown `-agent`/`-reviewer`/`orchestrator` roles, duplicate lane owners, non-Orchestrator claims on `.swarm/{SHARED_MEMORY.md,roles.json,swarm.config.json,state.json}`, non-matching claims on `.swarm/reviews/{spec,quality}.md`, `readOnly` ownership outside `owns`, `mustNotTouch` collisions, and outside-default-`owns` assignments lacking `(roles.json owns)` / `owns override`.
   - Exit `2` (`PLAN_NOT_READY`) → **refuse to activate** (`Status: ACTIVE` is also blocked mechanically by `PreToolUse` hooks when `Source Plan` is missing, escapes the repo via path or symlink, or fails `check-plan` / `validateScopeLanes`).
   - **Optional Phase-0 `[plan-audit]` (Read-Only):** For complex, security-sensitive, or self-hosting plans, optionally dispatch `spec-reviewer` (`TIER_2_REVIEWER`) in Phase 0 to audit the draft plan against actual repo files and return `[plan-audit] PLAN: <path> | VERDICT: PASS | NEEDS_REVISION`. `spec-reviewer` **never** writes `.swarm/reviews/spec.md` during Phase 0 (that file is reserved for Phase 2.5).
   - **Soft Size Gate (`E10`):** If `check-plan.mjs` reports `SUGGEST_SINGLE_AGENT` (`suggestSingleAgent: true`, default `<= 2` scope files and `<= 3` acceptance criteria; configurable in `.swarm/swarm.config.json` → `plan.singleAgent.{maxScopeFiles,maxCriteria}`), **ask the user** whether to complete the task with a single agent or proceed with a swarm.
2. **Git Check & `Base Commit` (`E14`):** Run `git status --short`, verify a non-`main`/`master` working branch (ask the user if uncommitted changes exist), and capture the immutable hex commit SHA from `git rev-parse HEAD`.
3. **Self-Host Isolation & Preset Detection (`D5`):** When orchestrating on the `agent-swarm` repository itself, ensure the active hook/plugin `bundleRoot` is isolated outside `repoRoot` (e.g. `~/.gemini/config/plugins/agent-swarm`) or at `<repoRoot>/.agents/plugins/agent-swarm` via `scripts/self-update.mjs` before activation (`PreToolUse` hooks deny `Status: ACTIVE` with `[SELF_HOST_ISOLATION_REQUIRED]` if `bundleRoot` equals or contains `repoRoot`). During the run, the installed `bundleRoot` stays read-only while `repoRoot` files remain editable within assigned `owns` lanes. Run `node <bundle>/scripts/detect-presets.mjs --repo <repoRoot> --write` to detect ecosystem presets (`dotnet`, `node`, `python`, `rust`, `go`, `jvm`) and write `.swarm/swarm.config.json`.
4. **State & Role Registry Init (`D3`, `D6`, `E14`, `E15`):** Create `.swarm/SHARED_MEMORY.md` with `- **Status:** \`ACTIVE\``, `- **Source Plan:** \`<repo-relative-plan>\``, and `- **Base Commit:** \`<sha>\`` (hooks deny `ACTIVE` without a resolvable hex `Base Commit` and keep `Base Commit` immutable throughout the run), record the **Dynamic Roster Rationale**, create `.swarm/inbox.md` and `.swarm/artifacts/`, and write `.swarm/roles.json`.
5. **Spine-First & Spec-First Test Matrix:** Freeze shared interfaces/DTOs first if `>= 2` coders are needed, and author the mandatory `Spec-First Test Matrix` (`null`, empty, boundary, duplicate, malformed/untrusted inputs) in `.swarm/SHARED_MEMORY.md`. *Orchestrator never edits production, test, doc, or review verdict files.*

### Phase 1 — Disjoint Write Phase (`workspace: "inherit"` · `Phase Barrier`)
- `code-agent` edits only its `owns` globs.
- `test-agent` authors tests strictly from the `Spec-First Test Matrix` and contracts without reading `code-agent`'s draft implementation.
- **Phase Barrier:** Heavy preset commands are withheld until both write lanes report completion.

### Phase 2 — Single-Flight Verification, Conditional Audits & Pre-Review Docs Sync (`D4` · `E14`)
1. `fast-executor` runs lint/compile via `node <bundle>/scripts/run-locked.mjs --wait 120 -- <buildCmd>`, followed sequentially by `test-agent` running `node <bundle>/scripts/run-locked.mjs --wait 120 -- <testCmd>` with preset `safeFlags`.
2. In parallel (`0` build lock contention): conditional `security-agent` audits `git diff <baseCommit>` using its read-only `commandAllowlist`; conditional `ui-agent` inspects UI/console (`0 console errors`) and stores screenshots under `.swarm/artifacts/`.
3. **Pre-Review Docs Sync (`E14`):** Once builds and tests are green (after any Phase 3 repair needed to turn tests green), conditional `docs-agent` updates assigned documentation without shell access **before** Phase 2.5 starts so the diff fingerprint covers documentation changes.

### Phase 2.5 — Independent Two-Stage Review (`E5` · `E6` · `E7` · `E9` · `E14`)
1. **Stage 1 — Spec Compliance (`spec-reviewer`, `TIER_2_REVIEWER`, never skipped):**
   - Independently compares all tracked, staged, and untracked workspace changes since `Base Commit` against the plan's Acceptance Criteria, Contracts, Scope/Lanes, and Out-of-Scope, and verifies every worker `[done]` claim against concrete `file:line` and `PROOF`.
   - Captures `node <bundle>/scripts/check-close.mjs --fingerprint` (`sha256:<64-hex>`) and writes `.swarm/reviews/spec.md` (`Verdict: PASS | FAIL`, `Reviewed-Diff: sha256:<hex>`).
2. **Stage 2 — Code Quality (`quality-reviewer`, `TIER_2_REVIEWER`, runs only after `spec = PASS`):**
   - **Skip Threshold (`E6`, `E14`):** Measures non-test, non-doc diff since `Base Commit` (tracked + untracked, never `HEAD`) against `review.qualityMinLines` (default `30` lines) and `review.qualityMinFiles` (default `2` files) from `.swarm/swarm.config.json`. When changed lines `< qualityMinLines` **and** changed files `<= qualityMinFiles`, captures `check-close.mjs --fingerprint` and writes `Verdict: SKIPPED` with a one-line `Reason:` to `.swarm/reviews/quality.md`.
   - Otherwise audits edge cases, error handling, maintainability, and test strength, and writes `Verdict: PASS | FAIL` with `Reviewed-Diff: sha256:<hex>` to `.swarm/reviews/quality.md`.
3. **Verdict Routing & Anti-Forgery (`E5`, `E9`, `E14`):**
   - `.swarm/reviews/spec.md` and `.swarm/reviews/quality.md` are writable **only** by their matching reviewer role via native file tools (shell writes and Orchestrator writes are denied 24/7).
   - Only `Critical` and `Important` findings cause `Verdict: FAIL` and route back to **Phase 3** (counting toward the `N = 2` retry/re-plan cap); `Minor` findings are recorded without blocking `PASS`. Any post-review edit invalidates `Reviewed-Diff` and requires re-running affected reviews.

### Phase 3 — Bounded Repair (`N = 2` Escalation & Circuit Breaker)
- Route Phase 2 build/test/audit defects or Phase 2.5 `Critical`/`Important` review findings back to the owning write role (`code-agent`, `test-agent`, or `docs-agent`), re-verify under `run-locked.mjs`, re-sync `docs-agent` if documentation is affected, and re-run Phase 2.5 reviews (`spec-reviewer` first, then `quality-reviewer`) so verdict fingerprints match the repaired tree.
- **Local Retry Limit (`N = 2`):** After 2 consecutive failed fix cycles on the same issue (including review `FAIL` rounds), stop and write `[escalate]` to Orchestrator / `.swarm/inbox.md`. Never self-resolve cross-lane git conflicts.
- **Circuit Breaker:** Halt at `BLOCKED_ESCALATED_TO_HUMAN` if unresolved after 2 Orchestrator re-plans.

### Phase 4 — Cross-Model Final Audit, Close Gate & Human Gate (`Orchestrator` · `E8` · `E14`)
1. Audit `git status --short` and `git diff <baseCommit>` against every role's `owns` / `mustNotTouch`, `Test Matrix` coverage, and **0 deleted/weakened assertions**.
2. Re-run the proof test command via `run-locked.mjs` (`exit code = 0`) and spot-check `file:line` citations.
3. **Hard Close Gate (`E8`, `E14`):** Run `node <bundle>/scripts/check-close.mjs --repo <repoRoot> --json` and confirm `exit code = 0` (`CLOSE_OK`: `Source Plan` remains `READY`, `spec = PASS`, `quality ∈ {PASS, SKIPPED}` within `Base Commit` diff thresholds, and both verdicts' `Reviewed-Diff: sha256:<hex>` match the recomputed diff + staged + untracked non-`.swarm` fingerprint). Hooked harnesses mechanically deny writing `Status: CLOSED` (or deactivating/removing `SHARED_MEMORY.md`) until `checkClose` passes.
4. Record verified outputs and review verdicts in `Evidence Ledger`, flip `- **Status:** \`CLOSED\`` in `.swarm/SHARED_MEMORY.md` (returning the repo to normal single-agent mode while keeping `Deployment: LOCKED — PENDING_USER_APPROVAL`), and report in the user's language. For self-hosted `agent-swarm` upgrades, controlled bundle promotion via `node scripts/self-update.mjs --target <global|local>` (or Git rollback via `git checkout <ref> && node scripts/self-update.mjs`) is permitted **only after** `Status: CLOSED` and with human approval (`self-update.mjs` execution is blocked while `Status: ACTIVE`).

---

## 3. Compact Brief, Verdict & `.swarm/inbox.md` Templates

### Worker Brief
```text
ROLE: <role> | TASK: <id> | TIER: <tier> | WS: inherit
OWNS: <globs or READ_ONLY> | MUST NOT TOUCH: <globs>
SAFE_FLAGS / LOCK: node <bundle>/scripts/run-locked.mjs --wait 120 -- <cmd>
DONE MEANS: <verifiable criteria> | REPORT TO: Orchestrator + .swarm/inbox.md
```

### Verdict File (`.swarm/reviews/spec.md` · `.swarm/reviews/quality.md`)
```text
# Review: spec | quality
Verdict: PASS | FAIL | SKIPPED
Reason: <one line; required for SKIPPED/FAIL>
Findings:
- [Critical|Important|Minor] <path:line> — <fact>
Reviewed-Diff: sha256:<hex from `check-close.mjs --fingerprint`>
```

### `[done]` Entry
```text
[done] TASK: <id> | ROLE: <role> | TOUCHED: <paths or NONE>
CHANGES/FINDINGS: <path:line> — <concise fact>
PROOF: `<cmd>` -> exit <code> | <3–8 line snippet>
```

### `[escalate]` Entry (`Attempts: 2/2`)
```text
[escalate] TASK: <id> | ROLE: <role> | FAIL: `<cmd>` (exit <code>) at <path:line>
TRIED: (1) <attempt 1>; (2) <attempt 2>
ERROR: <raw snippet> | SUSPECT: <contract/spec/logic issue>
```
