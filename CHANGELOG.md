# Changelog

All notable changes to `agent-swarm` are documented in this file.

## [2.0.0] - 2026-12-07

### Added
- **Multi-Harness Policy Core (`scripts/lib/`):** Unified zero-dependency policy engine (`policy-core.mjs`, `normalize.mjs`, `state.mjs`, `glob.mjs`, `shell.mjs`, `lanes.mjs`, `agents.mjs`, `run-hook.mjs`) driving thin `PreToolUse` adapters for Antigravity (`hook-agy.mjs`), Claude Code (`hook-claude.mjs`), and OpenAI Codex CLI (`hook-codex.mjs`), plus opt-in payload probing (`hook-probe.mjs`).
- **PID-Based Single-Flight Lock (`scripts/run-locked.mjs`):** Atomic `wx` `.swarm/.runner.lock` wrapper with cross-platform `process.kill(pid, 0)` dead-PID recovery, race-safe stale reclamation, `--wait <sec>` queueing, signal forwarding, and exact exit-code passthrough.
- **Ecosystem Presets (`presets/*.json` & `scripts/detect-presets.mjs`):** Built-in detection and polyglot merging for `dotnet`, `node`, `python`, `rust`, `go`, and `jvm`, configurable via `.swarm/swarm.config.json`.
- **Role Allowlists & Lane Ownership:** Canonical `readOnly`, `commandAllowlist`, `owns`, and `mustNotTouch` role defaults in `agents/*.md` merged with `.swarm/roles.json` (`sessionId` or `SWARM_ROLE`), `.swarm/artifacts/**` and `.swarm/inbox.md` shared worker exceptions, and Orchestrator-exclusive state file protection.
- **Centralized Model Registry (`models.json`) & Hook Exporters:** Tier × harness model mapping (`TIER_1_FRONTIER`, `TIER_2_SPECIALIST`, `TIER_3_FAST_CHEAP`) with zero hardcoded model names in `agents/*.md` or `spec/*.md`; `sync-adapters.mjs` now non-destructively merges `.claude/settings.json` (`invoke_subagent → Task`) and `.codex/hooks.json` (`sandbox_mode = "read-only"`).
- **Honest Enforcement Matrix (`spec/HARNESS_MATRIX.md`):** Documented real host probe results (including Antigravity `{}` = deny and `/swarm` worker unhooked behavior) alongside Mode A and Mode B cross-harness protocols.

### Changed
- **Minimum Runtime:** Raised Node.js requirement from `>= 18` to **`>= 22`**; migrated embedded self-tests to `node --test`.
- **Pass-Through & Activation Lifecycle:** Hooks never emit `"allow"` (empty stdout pass-through); swarm rules apply only while `.swarm/SHARED_MEMORY.md` has `Status: ACTIVE`, while Law #5 (`git push` / publish / deploy block) remains active at all times.
- **Dynamic Roster:** Conditional spawning for `security-agent`, `ui-agent` (via preset `uiGlobs`), and `docs-agent` with mandatory rationale in `SHARED_MEMORY.md`; gated `--target byok` behind `--experimental`.

### Removed
- Deleted legacy `scripts/enforce-tool-policy.mjs` (180s TTL passive lock and auto-approve output) and removed unsupported `model:` frontmatter from `agents/*.md`.
