# Role-Based Tool Policy & Single-Flight Gate (TOOL_POLICY)

Enforces **Law #2 (Tool Scope)**, **Law #3 (Test Integrity)**, **Hardware Protection (`Single-Flight`)**, and **Law #5 (No Auto-Deploy)** via:
1. **YAML Tool Allowlists** in `agents/*.md` (and generated `.claude/` / `.codex/` configs).
2. **`PreToolUse` / `PostToolUse` Hooks** in `hooks.json` -> `scripts/enforce-tool-policy.mjs`.
3. **Independent `git diff` Audit** by `Orchestrator` (`TIER_1_FRONTIER`).

## 1. Role Permission Matrix

| Role (Tier) | Allowed Native Tools | Max Write Scope (`OWNS`) | Allowed `run_command` | Strictly Forbidden |
| :--- | :--- | :--- | :--- | :--- |
| **Orchestrator** (`L1 · TIER_1_FRONTIER`) | `read_file`, `edit_file`, `write_file`, `run_command`, `manage_task`, `invoke_subagent`, `manage_subagents`, `send_message`, `swarm`, `ask_question`, `update_steps`, `update_focus` | `.swarm/SHARED_MEMORY.md` only | `git status`, `git diff`, Phase-4 proof test re-run | Editing source/tests/docs; `git push` or deploy |
| **Code Agent** (`L2.1 · TIER_2_SPECIALIST`) | `read_file`, `edit_file`, `write_file`, `run_command`, `manage_task` | Assigned source/UI paths (`src/**`, `public/**`) | Lightweight syntax checks; defer full builds to `@exec-1` after Phase Barrier | Touching `tests/**`, `docs/**`, `README.md`, `CHANGELOG.md`, `**/agent-swarm/**`; self-resolving cross-lane conflicts |
| **Test Agent** (`L2.2 · TIER_2_SPECIALIST`) | `read_file`, `edit_file`, `write_file`, `run_command`, `manage_task` | Test files only (`tests/**`, `**/*.test.*`, `**/*.spec.*`) | Test runner in Phase 2–3 (Single-Flight + RAM-safe flags) | Editing production code; deleting/skipping existing assertions; reading `@code-agent` drafts in Phase 1 |
| **Security Agent** (`L2.3 · TIER_2_SPECIALIST`) | `read_file`, `run_command` *(No file write tools)* | **`NONE` (100% Read-Only)** | Non-mutating static/audit checks (`git diff`, `npm audit`, `dotnet list package --vulnerable`) | Mutating files via shell; external network exfiltration |
| **Docs Agent** (`L2.4 · TIER_2_SPECIALIST`) | `read_file`, `edit_file`, `write_file` *(No `run_command`)* | `README.md`, `CHANGELOG.md`, `docs/**` | **`NONE`** — request CLI output checks from `@exec-1` | Touching code/tests/configs; inventing undocumented flags/APIs |
| **UI Agent** (`L2.5 · TIER_2_SPECIALIST`) | `read_file`, `run_command`, `invoke_subagent`, `send_message` *(No file write tools)* | **`NONE` in repo** (temp captures -> `.swarm/artifacts/`) | Local preview / `browser` subagent DOM & console checks | Mutating UI source files; dumping bulk images into main thread |
| **Executor** (`L3 · TIER_3_FAST_CHEAP`) | `read_file`, `run_command` *(No manual edits, no subagents)* | **`NONE`** (`--check` default; CLI format only if explicitly assigned post-write) | `lint`, `build --no-restore`, single smoke test, log filtering | Editing logic/tests; bypassing `.runner.lock` |

## 2. Mechanical Hook Rules (`enforce-tool-policy.mjs`)
1. **Release & Deploy Block (`Law #5`):** Denies `git push`, `gh pr merge`, `gh release create`, `npm/pnpm/yarn/bun publish`, `dotnet nuget push`, `cargo publish`, `twine upload`, `docker push`, `kubectl apply/delete`, `helm install/upgrade`, `terraform apply/destroy`, `vercel`, `netlify deploy`, `firebase deploy`, `gcloud run/app deploy`, `fly deploy`.
2. **History & Test Integrity Block (`Law #2 & #3`):** Denies `git reset --hard`, `git clean -f`, `--no-verify`, `--passWithNoTests`, `-DskipTests`, `maven.test.skip=true`.
3. **Bundle Self-Protection:** Denies writes to any path matching `**/agent-swarm/**`.
4. **Single-Flight `.swarm/.runner.lock`:** Allows only 1 concurrent heavy build/test command (`180s` stale TTL, auto-released on `PostToolUse`). Recommended flags: `.NET` `--no-restore -m:1 --disable-build-servers` / `--no-build`; JS `--maxWorkers=2`.
