# Migrating from agent-swarm v2.x to v3.0.0

v3.0.0 replaces v2.2 markdown runtime state with CLI-managed JSON state (`d3n-swarm` + `.swarm/current/run.json`) and removes legacy scripts, presets, and static model tiers.

> **Active v2.2 runs are not migrated.** Close or archive any v2.2 run before upgrading to v3.0.0.

## Removed Items

| Category | Removed in v3.0.0 | v3.0.0 Replacement |
| :--- | :--- | :--- |
| **Scripts** | `check-plan.mjs`, `check-task.mjs`, `check-close.mjs` | `d3n-swarm plan check`, `spec check`, `close` |
| **Scripts** | `archive-run.mjs`, `resume.mjs` | `d3n-swarm close` / `abort` (auto-archive), `d3n-swarm status` / `resume` |
| **Scripts** | `run-locked.mjs`, `worktree.mjs` | `d3n-swarm verify` (managed lock & temporary red worktree) |
| **Scripts** | `detect-presets.mjs`, `presets/*.json` | Optional `.swarm/config.json` (see example in `README.md`) |
| **State files** | `.swarm/SHARED_MEMORY.md`, `CHECKPOINT.md`, `roles.json`, `.hook-sessions.json`, `swarm.config.json` | `.swarm/current/run.json`, `.swarm/current/sessions.json`, `.swarm/config.json` |
| **Roles & Models** | `agents/fast-executor.md`, `TIER_*` frontmatter, `tiers`/`roleOverrides` in `models.json` | `weights`, `reviewer`, `orchestrator` in `models.json` |
| **Installer / Export** | `--profile`, `--cheap-model`, `--target byok` | `models.json` dynamic dispatch via `d3n-swarm task start` |

## Clean Up Stale 2.x Exports

After re-running `npx github:d3nhatv0lam/agent-swarm` (or `node scripts/install.mjs`), delete any leftover 2.x `fast-executor` exports in your project or home directory:

- `.claude/agents/fast-executor.md`
- `.codex/agents/fast_executor.toml`
- `.agent-swarm/roles/fast-executor.md`

## Updating Safely

`scripts/self-update.mjs` refuses to promote a new bundle while `.swarm/current` exists. Close or abort your run first, then update. To revert to an earlier version, check out the previous commit and run `node scripts/install.mjs`.
