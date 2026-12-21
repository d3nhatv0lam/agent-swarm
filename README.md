# agent-swarm (v3.2)

Multi-harness agent swarm for **Antigravity (`agy`)**, **Claude Code (`claude`)**, **OpenAI Codex CLI (`codex`)**, and **Generic `AGENTS.md`** repositories.

## Quick Start

Install locally or globally (Node `>= 22`, zero dependencies):

```bash
# Interactive setup wizard
npx github:d3nhatv0lam/agent-swarm

# Non-interactive local install with CLI shim
npx github:d3nhatv0lam/agent-swarm --local --harness claude,codex --shim-dir ~/.local/bin -y
```

Or run the CLI directly from an installed bundle:

```bash
node <bundle>/scripts/swarm.mjs --help
# or, when installed with --shim-dir:
d3n-swarm --help
```

## v3.2 Run Lifecycle (`d3n-swarm`)

All run state lives in `.swarm/current/run.json` and is mutated only through `d3n-swarm` commands:

1. **Validate plan / spec:** `d3n-swarm plan check <planDir>` · `d3n-swarm spec check <specDir>` · `d3n-swarm spec status <specDir>` (rejects unresolved `[NEEDS CLARIFICATION]` markers and non-`None.` `## Open Questions`)
2. **Start run:** `d3n-swarm start <planDir> --as <agy|claude|codex|generic> --json` (returns a one-time `--token`, never written to disk)
3. **Tasks & green verification:**
   - `d3n-swarm task start <id> --model <m> --token <t>`
   - `d3n-swarm task brief <id>` (injects `contractNotes` from `## Contracts` and `testFiles` from done `test-agent` tasks)
   - `d3n-swarm task done <id> --token <t>` (locks `task.files` and unlocks dependent tasks; or `d3n-swarm task fail <id> ...`)
   - `d3n-swarm verify --token <t>` (verifies green suite and records single `run.verify` evidence object)
4. **Independent reviews (after all tasks are `done`):** `d3n-swarm review start <spec|quality|security|ui> --model <m> --token <t>` (enforces `E_TASKS_OPEN` and smart harness model diversity) → reviewer writes `.swarm/current/reviews/<kind>.md` (`Verdict: PASS | FAIL | INCONCLUSIVE | SKIPPED` with `Evidence:` for `PASS`). On `FAIL`/`INCONCLUSIVE`, run `d3n-swarm task reopen <id> [--reason <text>] --token <t>`, fix the root cause, re-run `task done` + `verify`, and re-review.
5. **Handover & close:** Write `<planDir>/handover.md` (with `## Pitfalls & Lessons`), distil reusable rules into `docs/LESSONS.md` (or record `Lessons: none — <reason>`), and run `d3n-swarm close --token <t>` (archives `.swarm/current/` into `.swarm/archive/`).
6. **Human controls (interactive TTY):** `d3n-swarm pause`, `d3n-swarm resume`, `d3n-swarm abort`, `d3n-swarm takeover`, and risky `d3n-swarm plan amend`.
7. **Two-tier parallel execution:**
   - **Intra-plan (Tier 1):** Parallel same-role workers pin `sessionId -> taskId` from `# Task Brief: <id>` (or `SWARM_TASK`) with hybrid fail-closed file + shell lane guards.
   - **Multi-plan `spec.json` `group` (Tier 2):** `d3n-swarm spec worktree open|list|verify-merge|clean` manages isolated linked worktrees outside the repo, `spec status` aggregates live runs across all linked worktrees, and `verify-merge` checks 0 conflicts + 0 cross-plan overlaps (with optional `--apply` following committed `groups.<name>.merge`: `"manual"` default or `"auto"` on non-protected feature branches + post-merge integration verification).

## Repository Configuration (`.swarm/config.json`)

Optional per-repo configuration (edited only by the human; agents cannot edit `.swarm/config.json`):

```json
{
  "schema": "d3n-swarm/config@1",
  "defaultBranch": "main",
  "verify": {
    "test": ["npm", "test"],
    "timeoutSec": 900
  },
  "uiGlobs": ["src/**/*.css", "src/**/*.tsx", "src/**/*.vue"],
  "publish": {
    "mode": "pr-only",
    "protectedBranches": ["main", "master"]
  },
  "retries": {
    "maxAttempts": 2,
    "maxReopens": 2,
    "maxReviewStarts": 3,
    "maxQuotaRetries": 6
  },
  "worktree": {
    "dir": "../.swarm-worktrees",
    "bootstrap": ["npm", "ci"],
    "copyFiles": [".env.local"]
  }
}
```

- `publish.mode`: `"pr-only"` (default — protects `protectedBranches`, merges, publishes, and deploys by asking human when idle and denying during a run) or `"allow"` (idle publish passes). Setting `AGENT_SWARM_ALLOW_PUBLISH=1` in the human's shell also allows idle publish.

## Roles, Models & Skills

- **8 canonical roles** in `agents/*.md`: `orchestrator`, `code-agent`, `test-agent`, `docs-agent`, `spec-reviewer`, `quality-reviewer`, `security-agent`, `ui-agent`.
- **Model routing** lives in [`models.json`](models.json) (`weights.heavy|normal|light`, `reviewer`, `orchestrator`), dispatched dynamically by `d3n-swarm task start` / `review start`.
- **Bundled skills** in `skills/*/SKILL.md`: `agent-swarm`, `plan-intake`, `brainstorm`, `nfr-audit`, `ui-audit`.
- **Hooks (`PreToolUse`):** `scripts/hook-{agy,claude,codex}.mjs` backed by `scripts/lib/guard-v3.mjs`, `hook-rules.mjs`, and `publish.mjs`.

## Upgrading from v2.x

See [docs/MIGRATION-v3.md](docs/MIGRATION-v3.md) for breaking changes and removed files.
