# agent-swarm (v3.0)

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

## v3 Run Lifecycle (`d3n-swarm`)

All run state lives in `.swarm/current/run.json` and is mutated only through `d3n-swarm` commands:

1. **Validate plan / spec:** `d3n-swarm plan check <planDir>` · `d3n-swarm spec check <specDir>` · `d3n-swarm spec status <specDir>`
2. **Start run:** `d3n-swarm start <planDir> --as <agy|claude|codex|generic> --json` (returns a one-time `--token`, never written to disk)
3. **Tasks & red-first verification:**
   - `d3n-swarm task start <id> --model <m> --token <t>`
   - `d3n-swarm task brief <id>`
   - `d3n-swarm verify --red --token <t>` (verifies failing tests in a temporary worktree)
   - `d3n-swarm verify --token <t>` (verifies green suite)
   - `d3n-swarm task done <id> --token <t>` (or `d3n-swarm task fail <id> ...`)
4. **Independent reviews:** `d3n-swarm review start <spec|quality|security|ui> --model <m> --token <t>` → reviewer writes `.swarm/current/reviews/<kind>.md` (`Verdict: PASS | FAIL | INCONCLUSIVE | SKIPPED` with `Evidence:` for `PASS`).
5. **Handover & close:** Write `<planDir>/handover.md` (with `## Pitfalls & Lessons`), distil reusable rules into `docs/LESSONS.md`, and run `d3n-swarm close --token <t>` (archives `.swarm/current/` into `.swarm/archive/`).
6. **Human controls (interactive TTY):** `d3n-swarm pause`, `d3n-swarm resume`, `d3n-swarm abort`, `d3n-swarm takeover`, and risky `d3n-swarm plan amend`.

## Repository Configuration (`.swarm/config.json`)

Optional per-repo configuration (edited only by the human; agents cannot edit `.swarm/config.json`):

```json
{
  "schema": "d3n-swarm/config@1",
  "defaultBranch": "main",
  "verify": {
    "test": ["npm", "test"],
    "testFile": ["node", "--test", "{file}"]
  },
  "uiGlobs": ["src/**/*.css", "src/**/*.tsx", "src/**/*.vue"],
  "publish": {
    "mode": "ask",
    "protectedBranches": ["main", "master"]
  }
}
```

- `publish.mode`: `"ask"` (default — asks human on protected pushes/publish/deploy when idle, denies during a run) or `"allow"` (idle publish passes). Setting `AGENT_SWARM_ALLOW_PUBLISH=1` in the human's shell also allows idle publish.

## Roles, Models & Skills

- **8 canonical roles** in `agents/*.md`: `orchestrator`, `code-agent`, `test-agent`, `docs-agent`, `spec-reviewer`, `quality-reviewer`, `security-agent`, `ui-agent`.
- **Model routing** lives in [`models.json`](models.json) (`weights.heavy|normal|light`, `reviewer`, `orchestrator`), dispatched dynamically by `d3n-swarm task start` / `review start`.
- **Bundled skills** in `skills/*/SKILL.md`: `agent-swarm`, `plan-intake`, `brainstorm`, `nfr-audit`, `ui-audit`.
- **Hooks (`PreToolUse`):** `scripts/hook-{agy,claude,codex}.mjs` backed by `scripts/lib/guard-v3.mjs`, `hook-rules.mjs`, and `publish.mjs`.

## Upgrading from v2.x

See [docs/MIGRATION-v3.md](docs/MIGRATION-v3.md) for breaking changes and removed files.
