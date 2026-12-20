# Agent Swarm v2.1 — Multi-Harness 3-Layer Orchestration Bundle (`agent-swarm`)

Language-agnostic, zero-dependency multi-agent orchestration bundle for **Google Antigravity**, **Claude Code**, **OpenAI Codex CLI**, and **Tier 2 `AGENTS.md` harnesses**. Implements a **3-Layer Dynamic Swarm** (`Orchestrator` · `Specialist Sub-agents` · `Fast Executor` · `Spec & Quality Reviewers`), portable `plan-intake` + `check-plan.mjs` readiness gates, independent two-stage review bound to `Reviewed-Diff` `sha256` fingerprints, `N = 2` escalation + circuit breaker, PID-based `run-locked.mjs` single-flight build protection, ecosystem presets (`dotnet`, `node`, `python`, `rust`, `go`, `jvm`), and per-harness `PreToolUse` safety gates.

## 1. Prerequisites
- **`Node.js >= 22`** on `PATH` (enforced by hook runners, `scripts/check-plan.mjs`, `scripts/check-close.mjs`, `scripts/run-locked.mjs`, and `scripts/sync-adapters.mjs`).
- **`Git`** initialized in the target repository (`0` extra worktrees created by default).

---

## 2. End-to-End v2.1 Swarm Flow

1. **Two-Stage Plan Gate (`brainstorm` / `plan-intake` → `check-plan.mjs` → Phase-0 `[plan-audit]`):**
   - For Epic/MVP work, run `skills/brainstorm/SKILL.md` to produce `docs/tasks/<YYYY-MM-DD>-<slug>/design.md` and `TASK.md` (`Lifecycle: DRAFT`). Then run `skills/plan-intake/SKILL.md` to turn `design.md` (or an already-clear request) into `contracts.md` + `plans/NN-<slug>.md` (or a standalone `docs/plans/<task>.md` for small 1-plan tasks) conforming to [`spec/PLAN.template.md`](spec/PLAN.template.md).
   - **Stage 1 — Deterministic Structural Gate (`check-plan.mjs`):**
     ```bash
     node <bundle>/scripts/check-plan.mjs --plan docs/plans/<task>.md --json        # 7-key JSON readiness contract
     node <bundle>/scripts/check-plan.mjs --plan docs/plans/<task>.md               # Human stdout (`STRUCTURAL_GATE_PASSED` on multi-agent plans)
     node <bundle>/scripts/check-plan.mjs --plan docs/plans/<task>.md --fingerprint # LF-normalized `sha256:<64-hex>` (mutually exclusive with --json)
     ```
     Exit `2` (`PLAN_NOT_READY`) refuses to start (`PreToolUse` hooks also deny `Status: ACTIVE` when `Source Plan` fails `check-plan`, has bidirectional glob/lane overlaps, or escapes the repo). Optional `## Plan Metadata` (`Task-Folder`, `Depends-On`, `Parallel-Group`, `Inherited-Invariants`) is validated by `check-plan.mjs` with errors reported inside `missing[]` as `plan metadata: ...` (exact 7 JSON keys unchanged). If `SUGGEST_SINGLE_AGENT` prints (`<= 2` scope files and `<= 3` acceptance criteria by default), confirm with the user whether to run a single agent or proceed with a swarm.
   - **Stage 2 — Semantic Phase-0 `[plan-audit]` (`spec-reviewer`, Default for Multi-Agent Plans):** For multi-agent plans (`!suggestSingleAgent`), dispatch `spec-reviewer` (`TIER_2_REVIEWER`, read-only on repo) before `Status: ACTIVE` to verify cited paths, contracts, and lane boundaries against actual repo files (returning `[plan-audit] PLAN: <path> | VERDICT: PASS | NEEDS_REVISION`; **never** writes `.swarm/reviews/spec.md` in Phase 0).
   - **Optional Mechanical Hook Gate (`plan.requireAudit: true`):** Set `"plan": { "requireAudit": true }` in `.swarm/swarm.config.json` to make `PreToolUse` deny `Status: ACTIVE` (`[PLAN_AUDIT_REQUIRED]`) on multi-agent plans until `spec-reviewer` writes `.swarm/reviews/plan.md` with `Verdict: PASS` and `Reviewed-Plan: sha256:<hex>` matching `check-plan.mjs --fingerprint` (`suggestSingleAgent` plans stay exempt; `.swarm/reviews/plan.md` is locked exclusively to `spec-reviewer` 24/7).
2. **Phase 0–2 Execution (`Status: ACTIVE` + `Base Commit` → Spine-First / Worktree Lanes → `docs-agent`):**
   - Orchestrator checks git status, captures the immutable hex `Base Commit` (`git rev-parse HEAD`), detects presets via `detect-presets.mjs --repo . --write`, and initializes `.swarm/SHARED_MEMORY.md` (`Status: ACTIVE`, `Source Plan`, `Base Commit`) and `.swarm/roles.json` (prefer `roles.<role>` + optional `"defaultMainRole": "orchestrator"`).
   - **Automatic Cross-Harness Subagent Identity:** On Antigravity, `PostToolUse(invoke_subagent)` automatically binds `<childConversationId> -> { role: TypeName }` in hook-managed read-only `.swarm/.hook-sessions.json` (eliminating async registration races), while `conversationId !== rootConversationId` locks unmapped subagents (`research`, `self`, `browser`) to `readOnly` while `ACTIVE`. On Claude Code and Codex CLI, `normalize` reads `agent_type`/`subagent_type` and `subagents/agent-*.jsonl` transcript IDs (synthesizing `${rootSessionId}#role:${agentType}` when `agent_id` is absent) and locks unmapped subagents to `readOnly` while `ACTIVE`.
   - **Phase 1 (Spine-First Default or Optional `(worktree)` Escape Hatch):** Default to `0-Worktree` (`workspace: "inherit"`): land shared wiring/contracts sequentially in **Phase 1A (Sequential Spine)**, then parallelize disjoint leaf files in **Phase 1B (Disjoint Leaves)** (`code-agent` escalates shared-file needs via `[escalate] NEED_SPINE_EDIT`, while Spec-First `test-agent` writes tests from contracts). When parallel `code-agent` sub-lanes must modify overlapping files concurrently, use explicit `(worktree)` annotations + `scripts/worktree.mjs` and merge back **before Phase 2**.
   - **Phase 2 (Single-Flight Verification, Audits & Pre-Review Docs):** `fast-executor` + `test-agent` run sequentially via `run-locked.mjs` (quote-aware shell write detection prevents false positives on quoted `>`/`2>&1` while still blocking inline file writes and `pwsh -EncodedCommand`; dependency/lockfile-mutating installs stay blocked unless frozen or explicitly unlocked), parallel read-only `security-agent` / `ui-agent` audits run with zero lock contention, and **conditional `docs-agent` runs before Phase 2.5** so documentation edits are included in the review diff fingerprint.
3. **Phase 2.5 Two-Stage Review (`spec-reviewer` → `quality-reviewer` + `--fingerprint`):**
   - **Stage 1 — `spec-reviewer` (`TIER_2_REVIEWER`, never skipped):** Audits all tracked, staged, and untracked changes since `Base Commit` against Acceptance Criteria, Contracts, Scope/Lanes, Out-of-Scope, and `[done]` `file:line` + `PROOF` claims. Runs:
     ```bash
     node <bundle>/scripts/check-close.mjs --repo . --fingerprint
     ```
     and writes `.swarm/reviews/spec.md` with `Verdict: PASS | FAIL | INCONCLUSIVE` (`Evidence:` required for `PASS`) and `Reviewed-Diff: sha256:<hex>`.
   - **Stage 2 — `quality-reviewer` (`TIER_2_REVIEWER`, runs after `spec = PASS`):** Measures non-test/non-doc changes since `Base Commit` against `review.qualityMinLines` (`30`) and `review.qualityMinFiles` (`2`). Below both thresholds, records `Verdict: SKIPPED` with `Reason:` and `Reviewed-Diff: sha256:<hex>`; otherwise audits code/test quality and writes `PASS | FAIL | INCONCLUSIVE` (`Evidence:` required for `PASS`) to `.swarm/reviews/quality.md`.
   - **UI Review (`ui-agent`, when `uiRequired`):** When changed non-`.swarm` paths match `uiGlobs` (and `review.requireUiReview !== false`), `ui-agent` writes `.swarm/reviews/ui.md` (`# Review: ui`, `Evidence:` required for `PASS`, `Reviewed-Diff: sha256:<hex>`) via native file tools only.
   - Only `Critical` and `Important` findings fail (and `INCONCLUSIVE` blocks close like `FAIL`) and route back to Phase 3 (`N = 2` retry cap). All verdict files are lane-locked to their matching owner role (Orchestrator and other workers cannot forge them).
4. **Phase 4 Close Gate (`check-close.mjs` → `Status: CLOSED`):**
   - Orchestrator audits `git diff <baseCommit>`, re-runs proof tests via `run-locked.mjs`, and verifies the close gate:
     ```bash
     node <bundle>/scripts/check-close.mjs --repo . --json
     ```
     Human output reports `CLOSE_OK (spec: S, quality: Q, qualityRequired: B, ui: U, uiRequired: R)` or `CLOSE_BLOCKED (...)` (`ui` prints as `NOT_REQUIRED` when not required and absent).
   - `PreToolUse` hooks deny writing `Status: CLOSED` until `checkClose` exits `0` (`CLOSE_OK`: `Source Plan` is `READY`, `spec = PASS`, `quality` is `PASS` or valid `SKIPPED`, `ui`/`uiRequired` pass the Hard UI Gate, every `PASS` has `Evidence:`, no verdict is `INCONCLUSIVE`, and all present `Reviewed-Diff` hashes match the current workspace fingerprint). Flipping `Status: CLOSED` returns the repo to normal single-agent mode while keeping `Deployment: LOCKED — PENDING_USER_APPROVAL` (**Law #5**).

### Task-Folder Workflow, Composable Skills, Handover & `docs/LESSONS.md`

- **Task-Folder Layout (`docs/tasks/<YYYY-MM-DD>-<slug>/`):** Multi-plan features and Epics live in self-contained task folders (standalone 1-plan `docs/plans/<task>.md` plans remain fully supported):
  ```text
  docs/tasks/<YYYY-MM-DD>-<slug>/
    TASK.md            # required
    design.md          # optional (required for Epic/MVP)
    contracts.md       # required when >= 2 plans
    plans/NN-<slug>.md # >= 1; NN = 2 digits; plan id = file name without ".md"
    handovers/         # boundary handovers (git-tracked)
  ```
  Validate a task folder and compute runnable plans (`nextRunnable`) with read-only `scripts/check-task.mjs`:
  ```bash
  node <bundle>/scripts/check-task.mjs --task docs/tasks/<id> --json
  ```
  Returns `{ task, lifecycle, ready, missing, plans, nextRunnable }` with exit codes `0` (OK), `2` (`TASK_NOT_READY`), and `1` (usage error, escaping `--task` path, or nonexistent folder).
- **5 Composable Core Skills (`skills/*/SKILL.md`):**
  1. `brainstorm` — One-question-at-a-time decision-tree interview with recommended answers, 2–3 option trade-offs, 6 review dimensions, and short ADRs → `design.md` + `TASK.md` (`Lifecycle: DRAFT`; skipped for small bugfixes).
  2. `plan-intake` — Turns `design.md` (or a clear request) into `contracts.md` + `plans/NN-*.md` with mandatory `Expected Data Scale` / `Performance Budget` questions on UI/data-list work and a **Plan Size Guard** splitting oversized scope into sequential or disjoint parallel plans.
  3. `nfr-audit` — Lazy-loaded NFR & scale checklist (Anti-False-Green rule, pagination/virtualization, full-reload avoidance, latency budget, reference metric menu), usable standalone or activated by `spec-reviewer` / `quality-reviewer`.
  4. `ui-audit` — Lazy-loaded UI edge-case & runtime latency checklist (latency overrun `BLOCKER`, large-list UX, long text, duplicate submit, modal focus trap, form preservation, responsive states, `0 console errors`), usable standalone or activated by `ui-agent`.
  5. `agent-swarm` — End-to-end orchestrator skill routing plan paths, task folders (`TASK.md`), or raw goals, plus Checkpoint/Resume, Boundary commits, and the `docs/LESSONS.md` loop.
- **Input Handover Brief, Output `Exit Record` & `[pivot]` Protocol:**
  - Orchestrator dispatches every worker with a structured **Input Handover Brief** (`CONTEXT`, `READ FIRST`, `INVARIANTS (MUST NOT BREAK)`, `PITFALLS`, `PERF BUDGET`, `OWNS`, `SAFE_FLAGS / LOCK`, `DONE MEANS`).
  - Workers report back using a structured **Output `Exit Record`** (`[done]` + `CHANGES/FINDINGS`, `PROOF`, `GAPS`, `LESSONS`, `DOWNSTREAM`).
  - At the **4 pivot points** (Phase 3 `N = 2` escalation, Phase 1B `NEED_SPINE_EDIT`, mid-run user change request, `Phase N -> Phase N+1` contract/invariant change), Orchestrator records a `[pivot]` Decision-Change entry and verifies zero conflicts against `design.md`, `contracts.md`, and active plans (**No Blind Pivot**).
- **Checkpoint, Mid-Run Pause, Resume & `docs/LESSONS.md`:**
  - While `Status: ACTIVE`, Orchestrator updates `.swarm/CHECKPOINT.md` at every phase transition. Before `/compact` or around ~150k tokens, Orchestrator writes `.swarm/handovers/<plan-id>-pause.md` and sets `Run-State: PAUSED_HANDOFF`; a fresh session resumes with `node <bundle>/scripts/resume.mjs --repo . --json`, sets `Run-State: RUNNING`, and continues from `Next Exact Action`.
  - After `Status: CLOSED`, Orchestrator updates `docs/tasks/<task-id>/TASK.md` (at plan boundaries only), writes `docs/tasks/<task-id>/handovers/<plan-id>-close.md`, distils reusable rules from `.swarm/lessons.draft.md` into `docs/LESSONS.md` (`[UI]`, `[NFR]`, `[Infra]`, `[Test]`, `[Plan]`; ≤ 80 lines, ≤ 8 bullets per tag), creates a **Boundary Commit**, and archives the run with `node <bundle>/scripts/archive-run.mjs --repo .` before starting the next plan.
  - Future Phase 0 runs and Input Handover Briefs read `docs/LESSONS.md` and inject relevant rules under `PITFALLS:`.
- **Multi-window flow:**
  - **Mid-run:** pause (write `.swarm/handovers/<plan-id>-pause.md`, set `Run-State: PAUSED_HANDOFF`) → new session → `node <bundle>/scripts/resume.mjs --repo . --json` → set `Run-State: RUNNING` and continue from `Next Exact Action`.
  - **Between plans:** close (`Status: CLOSED`) → handover (`handovers/<plan-id>-close.md` + `TASK.md` + `docs/LESSONS.md`) → boundary commit → `node <bundle>/scripts/archive-run.mjs --repo .` → `node <bundle>/scripts/check-task.mjs --task docs/tasks/<id>` → next plan.

---

## 3. Installation & Usage by Harness

See [`spec/HARNESS_MATRIX.md`](spec/HARNESS_MATRIX.md) for the complete **Tier 1 / Tier 2** matrix and per-gate hard-vs-manual guarantees.

### Quick Start — 1-Command Installer (`npx github:d3nhatv0lam/agent-swarm`)

`package.json` defines `"bin": { "agent-swarm": "./scripts/install.mjs" }` and currently sets `"private": true` (`repository`: `https://github.com/d3nhatv0lam/agent-swarm.git`) until npm publication is explicitly approved by the human owner (**Law #5**). Run the zero-dependency installer directly from GitHub on **Node.js `>= 22`**:

```bash
npx github:d3nhatv0lam/agent-swarm
```

#### Interactive Terminal Setup Wizard (Default on TTY)
When invoked in an interactive terminal (`stdin.isTTY && stdout.isTTY`) without `-y` / `--yes`, `--json`, or `-h` / `--help` and with scope or `--harness` omitted, `scripts/install.mjs` launches a 4-step keyboard wizard (arrow keys / spacebar, with line-input fallback):

1. **Scope (`local` vs `global`):** Choose per-repository `<project>/.agents/plugins/agent-swarm` (`local`) or machine-wide user config (`global`; preselected automatically when `cwd` is your home directory).
2. **Multi-Select Harnesses (Auto-Detected, Zero Vendor Bias):** Select one or more of `agy`, `claude`, `codex` (plus `generic` in `local` mode). Existing harnesses detected via workspace/home markers (`.gemini`, `.agents/plugins`, `.claude`, `.claude.json`, `CLAUDE.md`, `.codex`, `.cursor`, `.windsurf`, `.github/copilot-instructions.md`, `AGENTS.md`) are pre-checked without defaulting to Antigravity-only.
3. **Model Tier Profile (`--profile balanced|quota-saver|max-frontier`):**
   - `balanced` *(default)* — canonical `models.json` tiers (frontier orchestrator, specialist coder, distinct reviewer, fast executor).
   - `quota-saver` — lighter/faster `TIER_2_SPECIALIST` and `TIER_3_FAST_CHEAP` (`agy.subagentModel: "flash"`, Codex `effort: "low"`) with mid-tier `TIER_2_REVIEWER` (`agy.subagentModel: "inherit"`, Codex `effort: "medium"`, preserving `swarmPin` diversity).
   - `max-frontier` — top-tier capability across `TIER_1_FRONTIER`, `TIER_2_SPECIALIST`, and `TIER_2_REVIEWER` (`agy.subagentModel: "pro"` / `"inherit"`, Codex `effort: "high"`, preserving `swarmPin` diversity) with mid-tier `TIER_3_FAST_CHEAP` (`agy.subagentModel: "flash"`, Codex `effort: "medium"`).
   - Rewrites `<dest>/models.json` and records `"profile"` + `"harnesses"` in `<dest>/.installed-meta.json` **before** exporting adapters so `.claude/agents/*.md` and `.codex/agents/*.toml` inherit the profile while source `models.json` stays untouched and `agy` reports `0` reviewer/specialist collisions.
4. **Loose-Skills Cleanup & Summary Confirm:** If loose `.agents/skills/{agent-swarm,plan-intake,brainstorm,nfr-audit,ui-audit}` exist in scope, offers `--clean-loose-skills` cleanup before export, prints the scope/destination/harness/profile summary, and asks confirmation (`Esc`, `Ctrl+C`, `q`, or declining aborts cleanly with exit `0` and zero writes).

#### Scriptable Non-Interactive Usage (`-y` / `--yes`)
```bash
# Local project install: auto-detects installed harnesses in project/home (exits 1 if none detected)
npx github:d3nhatv0lam/agent-swarm -y

# Local project install for specific harnesses and profile
npx github:d3nhatv0lam/agent-swarm --local --harness claude,codex --profile quota-saver -y

# Global Antigravity install -> ~/.gemini/config/plugins/agent-swarm
npx github:d3nhatv0lam/agent-swarm -g --harness agy -y

# Vendor-neutral Global install -> ~/.agents/plugins/agent-swarm (creates ZERO ~/.gemini/ folders)
# Exports ~/.claude/ and ~/.codex/ + ~/.agents/skills/{plan-intake,brainstorm,nfr-audit,ui-audit}/SKILL.md with absolute POSIX paths (preferAbsolute: true)
npx github:d3nhatv0lam/agent-swarm -g --harness claude,codex -y
```

#### Loose-Skill Upgrade Bridge (`npx skills` / `skills.sh`)
If you previously installed standalone skills via `skills.sh`:
```bash
npx skills add d3nhatv0lam/agent-swarm
```
both `skills/agent-swarm/SKILL.md` and `skills/plan-intake/SKILL.md` recognize loose `.agents/skills/` usage without the full bundle and prompt once to upgrade in one command:
```bash
npx github:d3nhatv0lam/agent-swarm [-g] --harness <current-harness> --clean-loose-skills -y
```
`--clean-loose-skills` runs **before** exporting adapters and checks only the 5 bundled skill names (`agent-swarm`, `plan-intake`, `brainstorm`, `nfr-audit`, `ui-audit`) under `<scopeRoot>/.agents/skills/`: a non-symlink directory is removed only when `<name>/SKILL.md` is a regular file (`lstat`) whose frontmatter `name:` equals `<name>` **and** either its frontmatter `description:` contains `agent-swarm` **or** its body contains `npx github:d3nhatv0lam/agent-swarm`. Otherwise the entry is kept, reported on stderr (`[agent-swarm] kept user skill .agents/skills/<name> (not an agent-swarm skill)`), listed in `install --json` as `keptLooseSkills`, and re-checked via `validateContainedTarget` (directory + `SKILL.md`). Symlinks are still unlinked without traversing external targets, and regular files at `.agents/skills/<name>` are still removed; `--harness codex` then writes fresh bundle-linked `.agents/skills/{plan-intake,brainstorm,nfr-audit,ui-audit}/SKILL.md` files.

#### Installer CLI Flags, Safety Gates & Exit Codes (`scripts/install.mjs`)
- **Flags:**
  - `-g`, `--global` — Install globally (`~/.gemini/config/plugins/agent-swarm` when `agy` is selected; `~/.agents/plugins/agent-swarm` when only `claude`/`codex` are selected).
  - `--local` — Install locally into `<project>/.agents/plugins/agent-swarm` (default non-global target).
  - `--project <dir>` — Target project directory for local install (default: current working directory).
  - `--source <dir>` — Source bundle repository (default: package root).
  - `--dest <dir>` — Override bundle destination directory.
  - `--harness <csv|all>` — Comma-separated harnesses (`agy`, `claude`, `codex`, `generic`) or `all` (`generic` is local-only and rejected in `-g` mode).
  - `--profile <name>` — `balanced` (default), `quota-saver`, or `max-frontier`.
  - `--clean-loose-skills` — Remove owned loose bundled skills under `.agents/skills/` (`agent-swarm`, `plan-intake`, `brainstorm`, `nfr-audit`, `ui-audit`) before adapter export; unowned same-named user skills are kept, logged to stderr, and returned in `keptLooseSkills` (`--json`).
  - `--no-gitignore` — Skip idempotently adding `.swarm/` to `<project>/.gitignore` (which preserves CRLF vs LF line endings).
  - `--run-tests` — Run source repository `node --test` suite before bundle promotion.
  - `--dry-run` — Validate gates and preview results without writing files.
  - `--json` — Emit machine-readable JSON output.
  - `-y`, `--yes` — Skip interactive wizard; auto-detect harnesses when `--harness` is omitted.
  - `-h`, `--help` — Print CLI usage and exit `0`.
- **Exit Codes:**
  - `0` — Install succeeded, `--dry-run` validated, `--help` printed, or interactive wizard cancelled cleanly.
  - `1` — Invalid/conflicting CLI flags (`-g --local`, `-g --harness generic`, unknown `--profile`/`--harness`/flag, missing flag value) or `0` harnesses detected in non-interactive mode with `--harness` omitted.
  - `2` — Safety or operational gate failure: local install targeting `homeDir` directly, `Status: ACTIVE` swarm in `sourceRoot` or `projectRoot`, escaping/dangling symlink or bad entry type on `.gitignore` / `.agents` / `.agents/skills` / target paths, invalid bundle manifest, or failed `--run-tests`.

---

### Tier 1 — Google Antigravity (**VERIFIED**)

#### Option 1 — Per-Repository (Git-Tracked or Local Setup)
Run `npx github:d3nhatv0lam/agent-swarm --local --harness agy -y` (or copy the 9 canonical `BUNDLE_ITEMS` into `<repo-root>/.agents/plugins/agent-swarm/` and add `.swarm/` to `<repo-root>/.gitignore`). Existing root `AGENTS.md` and `.agents/rules/` remain untouched.

#### Option 2 — Global Machine Setup
Run `npx github:d3nhatv0lam/agent-swarm -g --harness agy -y` (installs to `~/.gemini/config/plugins/agent-swarm/`).
Toggle on/off under **Customizations → Plugins** *(do not enable per-repo and global copies with the same `name` simultaneously)*.

#### Spawning Modes on Antigravity
- **Enforced Mode (Default):** Ask the main agent to execute a plan using `agent-swarm` subagents (`invoke_subagent`). `PreToolUse` hooks (`scripts/hook-agy.mjs`) and `agents/*.md` tool allowlists fire mechanically inside every worker and reviewer conversation. Use `brainstorm` for Epic/MVP discovery and `plan-intake` for plan generation.
- **Trusted Mode (`/swarm`, Optional):** Invoke `/swarm Execute docs/plans/<task>.md` when you want the live Swarm UI board and per-worker model pins (`TIER_2_REVIEWER` uses a distinct `swarmPin` in `models.json`). **Important:** Antigravity does not fire plugin hooks inside `/swarm` worker turns; Coordinator `SHARED_MEMORY.md` gates, `run-locked.mjs`, `check-plan.mjs`, `check-close.mjs`, and Orchestrator Phase-4 `git diff` audits remain active.
- **Human Publish Opt-In (Idle Only):** Launch Antigravity with `AGENT_SWARM_ALLOW_PUBLISH=1` outside an `ACTIVE` run to allow Law #5 commands directly (never honored while `ACTIVE`; agents may not set it — see [`spec/TOOL_POLICY.md`](spec/TOOL_POLICY.md)).

### Tier 1 — Claude Code (hooks **VERIFIED** on live host)
> **Status:** Hook payloads and `PreToolUse` denials **VERIFIED live** on Claude Code CLI 2.1.353 (2026-12-19; `tests/fixtures/claude/live-probe-2026-12-19.jsonl`, `tests/claude-contract.test.mjs`), including inside subagents. A full multi-agent swarm pilot on Claude Code is still pending.

1. Run `npx github:d3nhatv0lam/agent-swarm --local --harness claude -y` (or `-g --harness claude -y` for global `~/.agents/plugins/agent-swarm` + `~/.claude/` with absolute POSIX bundle paths via `preferAbsolute: true`).
   For per-repository setups, add one reference line to `CLAUDE.md` (or root `AGENTS.md`):
   `For multi-agent swarm runs, read and follow .agents/plugins/agent-swarm/rules/AGENTS.md.`
2. To re-export `.claude/agents/*.md` (all 9 roles including `spec-reviewer` and `quality-reviewer`, `invoke_subagent → Agent`), `.claude/skills/{plan-intake,brainstorm,nfr-audit,ui-audit}/SKILL.md`, and the merged `PreToolUse` entry in `.claude/settings.json` directly from an installed bundle:
   ```bash
   node .agents/plugins/agent-swarm/scripts/sync-adapters.mjs --target claude --out . [--prefer-absolute]
   ```
3. *(Optional live payload verification)* Contributors with Claude Code can capture and sanitize live hook fixtures via `scripts/hook-selftest.mjs`:
   ```bash
   node .agents/plugins/agent-swarm/scripts/hook-selftest.mjs --harness claude --repo . --action enable
   # Run the 4-step scripted tool calls in a fresh Claude Code session, then:
   node .agents/plugins/agent-swarm/scripts/hook-selftest.mjs --harness claude --repo . --action sanitize
   node .agents/plugins/agent-swarm/scripts/hook-selftest.mjs --harness claude --repo . --action restore
   ```
4. **Human Publish Opt-In (Idle Only):** Launch Claude Code with `AGENT_SWARM_ALLOW_PUBLISH=1` outside an `ACTIVE` run to allow Law #5 commands directly (never honored while `ACTIVE`; agents may not set it — see [`spec/TOOL_POLICY.md`](spec/TOOL_POLICY.md)).

### Tier 1 — OpenAI Codex CLI (**`UNVERIFIED`** on live host)
> **Status:** Unit-tested & doc-contract tested (`tests/fixtures/codex/doc-sourced-contracts.json`), **live host payload `UNVERIFIED`** pending third-party capture.

1. Run `npx github:d3nhatv0lam/agent-swarm --local --harness codex -y` (or `-g --harness codex -y` for global `~/.agents/plugins/agent-swarm` + `~/.codex/` + `~/.agents/skills/{plan-intake,brainstorm,nfr-audit,ui-audit}/SKILL.md` with absolute POSIX paths).
   For per-repository setups, reference `.agents/plugins/agent-swarm/rules/AGENTS.md` in root `AGENTS.md`.
2. To re-export `.codex/agents/*.toml` (all 9 roles, `sandbox_mode = "read-only"` on read-only roles, `effort = "high"` on `TIER_2_REVIEWER`), `.agents/skills/{plan-intake,brainstorm,nfr-audit,ui-audit}/SKILL.md`, and merged `.codex/hooks.json` directly:
   ```bash
   node .agents/plugins/agent-swarm/scripts/sync-adapters.mjs --target codex --out . [--prefer-absolute]
   ```
3. **Trust Hook Config:** Inside Codex CLI, run `/hooks` once to approve `.codex/hooks.json`.
4. *(Optional live payload verification)* Capture sanitized live fixtures with `hook-selftest.mjs`:
   ```bash
   node .agents/plugins/agent-swarm/scripts/hook-selftest.mjs --harness codex --repo . --action enable
   # Approve /hooks and run the 4-step scripted tool calls in Codex CLI, then:
   node .agents/plugins/agent-swarm/scripts/hook-selftest.mjs --harness codex --repo . --action sanitize
   node .agents/plugins/agent-swarm/scripts/hook-selftest.mjs --harness codex --repo . --action restore
   ```
5. **Human Publish Opt-In (Idle Only):** Launch Codex CLI with `AGENT_SWARM_ALLOW_PUBLISH=1` outside an `ACTIVE` run to allow Law #5 commands directly (never honored while `ACTIVE`; agents may not set it — see [`spec/TOOL_POLICY.md`](spec/TOOL_POLICY.md)).

### Tier 2 — Generic `AGENTS.md` Harnesses (Best-Effort, No Hooks)
For Cursor, Gemini CLI, OpenCode, Windsurf, Aider, and any `AGENTS.md`-aware coding agent (per-repository only):
1. Run `npx github:d3nhatv0lam/agent-swarm --local --harness generic -y` (or re-export directly from an existing bundle):
   ```bash
   node .agents/plugins/agent-swarm/scripts/sync-adapters.mjs --target generic --out .
   ```
   This non-destructively merges a `<!-- agent-swarm:start -->…<!-- agent-swarm:end -->` block into repo `AGENTS.md` (preserving existing text outside the markers; idempotent on re-run) and writes `.agent-swarm/roles/*.md` (9 roles) plus `.agent-swarm/{plan-intake,brainstorm,nfr-audit,ui-audit}.md` with rewritten bundle script paths.
2. **Manual Gate Execution:** Because Tier 2 harnesses have no `PreToolUse` hook enforcement, execute every gate manually via CLI:
   - Plan readiness: `node <bundle>/scripts/check-plan.mjs --plan <path> --json`
   - Presets & single-flight builds/tests: `detect-presets.mjs --repo . --write` and `run-locked.mjs --wait 120 -- <cmd>`
   - Review diff fingerprint & close gate: `check-close.mjs --repo . --fingerprint` and `check-close.mjs --repo . --json` before flipping `Status: CLOSED`.

*(Experimental BYOK routing table: `node .agents/plugins/agent-swarm/scripts/sync-adapters.mjs --target byok --experimental --out .`)*

---

## 4. Ecosystem Presets, Single-Flight Lock & `.NET` (CTU) Example

### Auto-Detect Presets (`presets/*.json`)
Orchestrator runs preset detection in Phase 0 (merges multiple presets for polyglot repos such as `.NET + Node`):
```bash
node .agents/plugins/agent-swarm/scripts/detect-presets.mjs --repo . --write
```
While `.swarm/SHARED_MEMORY.md` has `Status: ACTIVE`, heavy build/test commands matched by active presets must be serialized through `run-locked.mjs`:
```bash
node .agents/plugins/agent-swarm/scripts/run-locked.mjs --wait 120 -- dotnet test --no-build --disable-build-servers
```

### Shared Files (`Spine-First`) vs Optional Isolated Worktrees (`scripts/worktree.mjs`)

- **Default — `0-Worktree` + `run-locked.mjs` + Spine-First:** Most tasks run in a single checkout (`workspace: "inherit"`) with `run-locked.mjs` serializing heavy builds/tests. When `>= 2` coders need shared wiring (interfaces, DTOs, DI registries, route tables):
  1. **Phase 1A (Sequential Spine):** One `code-agent` lands the shared spine files first.
  2. **Phase 1B (Disjoint Leaves):** Parallel `code-agent` sub-lanes (e.g. `code-agent (lane: auth)` / `code-agent#billing`) and `test-agent` edit strictly disjoint leaf files. If a leaf worker discovers a required change to a spine file outside its `owns`, it stops and sends `[escalate] NEED_SPINE_EDIT` (file, reason, proposed delta) to Orchestrator instead of editing out-of-lane.
- **Optional Escape Hatch — Isolated `(worktree)` Sub-Lanes (`scripts/worktree.mjs`):** `check-plan.mjs` rejects bidirectional glob overlaps across roles or parallel `code-agent` sub-lanes unless overlapping `code-agent` sub-lanes explicitly annotate `(worktree)`, `(isolated worktree)`, or `(workspace: branch)` in `## Scope / Lanes` (which never relaxes `mustNotTouch`, `readOnly`, state, or review locks). Manage isolated worktrees under `<mainRepoRoot>/.swarm/worktrees/<lane>` on branch `swarm/<lane>` with zero extra dependencies:
  ```bash
  node <bundle>/scripts/worktree.mjs create --lane auth [--base <sha>] [--repo .] [--json]
  node <bundle>/scripts/worktree.mjs list [--repo .] [--json]
  node <bundle>/scripts/worktree.mjs cleanup --lane auth [--force] [--repo .] [--json]
  ```
  - Hooks running inside a linked worktree resolve `<mainRepoRoot>/.swarm` in pure `fs` (`resolveSwarmDir`, zero subprocesses) so `Status: ACTIVE`, `.swarm/roles.json`, `.swarm/.hook-sessions.json`, and 24/7 `.swarm` anti-forgery gates stay enforced while `owns`/`mustNotTouch` apply relative to the worktree root.
  - Orchestrator merges finished `swarm/<lane>` branches into the working branch and runs `worktree.mjs cleanup` **before Phase 2** so Phase 2 verification and Phase 2.5 `Reviewed-Diff` fingerprints cover the unified tree.

### Multi-Harness Model Routing (`models.json`) & `.swarm/swarm.config.json` Overrides

[`models.json`](models.json) stores all concrete model IDs in one place so `agents/*.md`, `rules/AGENTS.md`, `skills/*/SKILL.md`, and `spec/*.md` stay tier-only (`TIER_1_FRONTIER`, `TIER_2_SPECIALIST`, `TIER_2_REVIEWER`, `TIER_3_FAST_CHEAP`). **Each harness reads only its own key and ignores all others:**

| Key in `models.json` | Used By | Shape & Meaning |
| :--- | :--- | :--- |
| `agy` | **Antigravity** | `{ "subagentModel": "pro" \| "flash" \| "inherit", "swarmPin": "<model-id>" }` — `subagentModel` for `invoke_subagent` (Enforced Mode), `swarmPin` for `/swarm` (Trusted Mode). |
| `claude` | **Claude Code** | Model alias string exported to `.claude/agents/*.md` (`sync-adapters.mjs --target claude`). |
| `codex` | **OpenAI Codex CLI** | `{ "model": null \| "<model-id>", "effort": "low" \| "medium" \| "high" }` exported to `.codex/agents/*.toml` (`sync-adapters.mjs --target codex`). |
| `byok` | **Experimental BYOK** | `"provider/model"` string exported only via `sync-adapters.mjs --target byok --experimental`. |

Tune models, dependency installs, plan audits, and review thresholds per repository in `.swarm/swarm.config.json` (preserving `TIER_2_REVIEWER` ≠ `TIER_2_SPECIALIST` diversity; colliding overrides emit a non-blocking warning):
```json
{
  "models": {
    "tiers": {
      "TIER_2_REVIEWER": { "agy": { "subagentModel": "inherit" } }
    },
    "roleOverrides": {
      "security-agent": { "codex": { "effort": "high" } }
    }
  },
  "dependencies": {
    "allowInstall": false
  },
  "plan": {
    "requireAudit": true,
    "singleAgent": { "maxScopeFiles": 2, "maxCriteria": 3 }
  },
  "review": {
    "qualityMinLines": 30,
    "qualityMinFiles": 2
  }
}
```
- **UI Review Gate (`review.requireUiReview`):** Default is `auto` (when omitted or not strictly `false`) — UI review (`.swarm/reviews/ui.md`) is required whenever changed non-`.swarm` paths match `uiGlobs`. Set `"requireUiReview": false` under `review` in `.swarm/swarm.config.json` to opt out. Fails closed to required when `git diff` is unavailable and `uiGlobs` is non-empty.
- **Dependency & Lockfile Protection (`#6`):** While `Status: ACTIVE`, mutating package commands (`npm install/add`, `pnpm/yarn/bun/cargo/dotnet/pip/uv/poetry/go` mutating installs) are denied with `[Law #1]` by default. Frozen/non-mutating installs (`npm ci`, `--frozen-lockfile`, `--immutable`, `--dry-run`, `dotnet restore --locked-mode`, `cargo fetch`/`--locked`, `uv sync --frozen`, `poetry install --no-update`) always pass; unlock mutating installs for non-`readOnly` roles via `"dependencies": { "allowInstall": true }` or by granting explicit non-catch-all manifest + lockfile globs in `roleEntry.owns`.
- **Quote-Aware Shell Guards:** `hasShellWrite` strips single- and double-quoted string interiors (while preserving double-quoted `$(...)`/backticks and dual-lexing POSIX + PowerShell/cmd quotes) and token-anchored `SAFE_DEVNULL` / `SAFE_FD_DUP` (`2>&1`), decodes `pwsh -EncodedCommand`/`-ec`/`-en` payloads, and still catches inline code file-write APIs (`writeFileSync`, `WriteAllText`, Python `open(..., 'w')`, etc.).

### Example `.NET` / Avalonia Lane Mapping (`CTU-Scheduler` Style)
`.swarm/roles.json` (written by Orchestrator; pre-configured `roles.<role>` + optional `"defaultMainRole": "orchestrator"` works automatically across Antigravity `PostToolUse(invoke_subagent)`, Claude Code / Codex `agent_type` & `subagents/agent-*.jsonl`, and Mode B `SWARM_ROLE`, with optional per-session `sessions` overrides):
```json
{
  "defaultMainRole": "orchestrator",
  "roles": {
    "code-agent": {
      "owns": ["src/CTU.Core/**", "src/CTU.App/**"],
      "mustNotTouch": ["tests/**", "docs/**", "README.md", "CHANGELOG.md"]
    },
    "test-agent": {
      "owns": ["tests/CTU.Tests/**"],
      "mustNotTouch": ["src/**", "docs/**"]
    }
  },
  "sessions": {
    "<code-conv-id>": { "role": "code-agent" },
    "<test-conv-id>": { "role": "test-agent" },
    "<ui-conv-id>": { "role": "ui-agent" },
    "<sec-conv-id>": { "role": "security-agent" },
    "<doc-conv-id>": { "role": "docs-agent" },
    "<spec-conv-id>": { "role": "spec-reviewer" },
    "<qual-conv-id>": { "role": "quality-reviewer" },
    "<exec-conv-id>": { "role": "fast-executor" }
  }
}
```

---

## 5. Optional Recommended Companion Skills

The following third-party skills complement `agent-swarm` at specific phases and subagent roles. **They are optional and not bundled in this repository** — install only what fits your stack:

| Companion Skill | Phase / Subagent | Purpose | One-Line Install Hint |
| :--- | :--- | :--- | :--- |
| `mattpocock/skills` (`grill-me`, `write-a-prd`) | Phase 0 (`Orchestrator`) | Optional pre-`brainstorm` requirements grilling and PRD drafting | `npx skills add mattpocock/skills` |
| `obra/superpowers` (`brainstorming`) | Phase 0 (`Orchestrator`) | Alternative interactive design exploration before `plan-intake` | `npx skills add obra/superpowers` |
| `UIUXProMax` | Phase 1B / 2 (`code-agent`, `ui-agent`) | Visual design systems, typography, layout, and UI/UX polish | `npx skills add nextlevelbuilder/ui-ux-pro-max-skill` |
| `addyosmani/performance-optimization` | Phase 0 / 2.5 (`spec-reviewer`, `quality-reviewer`, `code-agent`) | Deep runtime profiling, rendering budgets, and bottleneck analysis | `npx skills add addyosmani/agent-skills --skill performance-optimization` |
| `addyosmani/debugging-and-error-recovery` | Phase 3 (`code-agent`) | Systematic root-cause isolation and recovery workflows | `npx skills add addyosmani/agent-skills --skill debugging-and-error-recovery` |
| `addyosmani/test-driven-development` | Phase 1B (`test-agent`, `code-agent`) | Spec-first red-green-refactor test authoring discipline | `npx skills add addyosmani/agent-skills --skill test-driven-development` |
| `addyosmani/security-and-hardening` | Phase 2 (`security-agent`, `code-agent`) | Input-boundary validation, auth, and dependency hardening checks | `npx skills add addyosmani/agent-skills --skill security-and-hardening` |
| `addyosmani/documentation-and-adrs` | Phase 0 / 2 (`docs-agent`, `Orchestrator`) | Engineering design docs, ADRs, and concise technical prose | `npx skills add addyosmani/agent-skills --skill documentation-and-adrs` |
| `clean-architecture` | Phase 0 / 1A / 2.5 (`code-agent`, `quality-reviewer`) | Layered boundaries, dependency inversion, and module isolation | `npx skills add clean-architecture` *(or install from your preferred skill registry)* |
| `ponytail` | Phase 1B / 2.5 (`code-agent`, `quality-reviewer`) | Minimal-diff YAGNI discipline and anti-bloat review | `npx skills add ponytail` *(or install from your preferred skill registry)* |
| `agy-fast` | All phases (`Orchestrator` & workers) | Batched search, outline, multi-file edit, and check latency hygiene | Install the `agy-fast` MCP plugin in Antigravity / Claude Code / Codex |
| `strix` | Phase 2 (`security-agent`) | Automated security verification and offensive boundary testing | Install `strix` CLI/skill per its upstream docs for security runs |

---

## 6. Honest Guarantees & Reference Specs
- [`spec/SWARM_SPEC.md`](spec/SWARM_SPEC.md) — Phases 0–4 protocol, Phase 2.5 two-stage review, Input Handover Brief, Output Exit Record, `[pivot]` protocol, Checkpoint/Pause/Boundary, Lessons loop, and `N = 2` escalation.
- [`spec/TOOL_POLICY.md`](spec/TOOL_POLICY.md) — `PreToolUse` enforcement rules, `Status: ACTIVE` / `CLOSED` gates, and verdict anti-forgery.
- [`spec/HARNESS_MATRIX.md`](spec/HARNESS_MATRIX.md) — **Hard Mechanical** vs **Best-Effort Heuristic** vs **Manual CLI** breakdown per harness (including live-verified Claude Code hooks and `UNVERIFIED` Codex CLI status).
- [`spec/PLAN.template.md`](spec/PLAN.template.md) — Required plan structure (plus optional `## Plan Metadata` and `## NFR & Performance Budget`) for `check-plan.mjs`.
- [`spec/TASK.template.md`](spec/TASK.template.md), [`spec/DESIGN.template.md`](spec/DESIGN.template.md), [`spec/CONTRACTS.template.md`](spec/CONTRACTS.template.md), [`spec/HANDOVER.template.md`](spec/HANDOVER.template.md), [`spec/CHECKPOINT.template.md`](spec/CHECKPOINT.template.md), [`spec/LESSONS.template.md`](spec/LESSONS.template.md) — Task-folder, handover, checkpoint, and `docs/LESSONS.md` templates.

## 7. Bundle Self-Test & Validation
```bash
npm test                                                       # node --test (Node >= 22, zero runtime dependencies)
node scripts/check-plan.mjs --plan <plan.md> --json            # Verify plan readiness (0 READY / 2 NOT_READY)
node scripts/check-plan.mjs --plan <plan.md> --fingerprint     # Compute LF-normalized plan sha256 fingerprint
node scripts/check-task.mjs --task docs/tasks/<id> --json      # Validate task folder & DAG (0 OK / 2 TASK_NOT_READY / 1 usage)
node scripts/worktree.mjs list --json                          # List active optional .swarm/worktrees/<lane> worktrees
node scripts/check-close.mjs --repo . --json                   # Verify Phase 4 review & fingerprint close gate
node scripts/self-update.mjs --dry-run --json                  # Verify bundle manifest, symlink & isolation gates (idle only, no writes)
node scripts/install.mjs --dry-run --harness all --json        # Preview local installer gates & bundle manifest (idle only, no writes)
agy plugin validate .                                          # Antigravity bundle manifest, agents, rules, and hooks check
```

---

## 8. Self-Hosting, New-Machine Bootstrap, Upgrade & Git Rollback

`scripts/self-update.mjs` (backed by `scripts/install.mjs` for multi-harness setup and adapter export) is the zero-dependency bundle installer and promoter (`Git` / `GitHub` remains the single version and rollback source of truth):

```bash
node scripts/self-update.mjs [--repo <dir>] [--target <global|local>] [--dest <dir>] [--dry-run] [--skip-tests] [--json]
```

- **Install Targets:** `--target global` (default) installs to `~/.gemini/config/plugins/agent-swarm`; `--target local` installs to `<repoRoot>/.agents/plugins/agent-swarm` (or `<projectRoot>/.agents/plugins/agent-swarm` when called from `install.mjs`, gitignored alongside `.swarm/`); `--dest <dir>` installs to an explicit custom path.
- **Safety Gates (`exit 2`, zero mutation on failure; `exit 1` on invalid CLI args):**
  1. Destination `resolveRealPath` cannot equal or contain `repoRoot` (or `projectRoot`), and inside either root may target only `.agents/plugins/agent-swarm`.
  2. Refuses to run when `.swarm/SHARED_MEMORY.md` has `Status: ACTIVE` (`policy-core` also blocks `self-update.mjs`, `install.mjs`, and package-runner `agent-swarm` execution while `ACTIVE`, while still allowing `node --check`, read-only `git diff`, and `node --test`).
  3. Verifies all 9 `BUNDLE_ITEMS` (`plugin.json`, `hooks.json`, `models.json`, `agents`, `presets`, `rules`, `scripts`, `spec`, `skills`) exist with zero dangling or escaping symlinks, and validates `plugin.json` (`name`, `version`), `hooks.json`, and `models.json`.
  4. Runs `node --test` (unless `--dry-run` or `--skip-tests` on `self-update.mjs`; `install.mjs` enables pre-promotion tests via `--run-tests`).
- **Atomic Promotion & Provenance:** Stages strictly the 9 `BUNDLE_ITEMS` (excluding `.git`, `.swarm`, `tests`, `pilot-task`, `docs`) plus `.installed-meta.json` (`name`, `version`, `gitCommit`, `gitDirty`, `sourceRepo`, `target`, `installedAt`, plus `profile` and `harnesses` when written by `install.mjs`) in a sibling `.stage.*` directory and swaps any existing install via `.prev.*` with Windows-safe rename retries (plus symlink-safe in-place fallback if live file-watchers hold top-level directory locks) and automatic rollback on failure.
- **Self-Hosting Isolation:** Before running a swarm on the `agent-swarm` repo itself, install an isolated referee bundle via `self-update.mjs` or `install.mjs` (`--target global` or `--target local`; `policy-core` denies `Status: ACTIVE` with `[SELF_HOST_ISOLATION_REQUIRED]` if `bundleRoot` contains `repoRoot`). Promote verified changes only **after** `Status: CLOSED`.
- **1-Command New-Machine / OS-Reinstall Restore:**
  ```bash
  npx github:d3nhatv0lam/agent-swarm -g --harness <agy|claude|codex> -y
  # or from a local clone:
  git clone https://github.com/d3nhatv0lam/agent-swarm.git && cd agent-swarm && node scripts/self-update.mjs [--target global|local]
  ```
- **Git Rollback:**
  ```bash
  git checkout <tag|commit> && node scripts/self-update.mjs [--target global|local]
  ```
