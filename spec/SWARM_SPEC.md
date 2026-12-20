# Agent Swarm Specification (`SWARM_SPEC` v3)

## 1. Roles & Permissions

Per-task model routing lives in [`models.json`](../models.json) (`weights.heavy|normal|light`, `reviewer`, `orchestrator`) and is selected at dispatch time by `d3n-swarm task start` / `d3n-swarm review start` (reviewers must use a distinct model from builders).

| Role | Read-Only on Repo | Write Scope During Active Run |
| :--- | :--- | :--- |
| `orchestrator` | No (state/spec only) | `<specDir>/**`, `.swarm/current/orchestrator/**`, `docs/LESSONS.md` |
| `code-agent` | No | Active task globs + `.swarm/current/tasks/<id>/**` |
| `test-agent` | No | Active test globs + `.swarm/current/tasks/<id>/**` |
| `docs-agent` | No (`commandAllowlist: []`) | Active doc globs + `.swarm/current/tasks/<id>/**` |
| `spec-reviewer` | Yes | `.swarm/current/reviews/spec.md`, `.swarm/current/scratch/spec/**` |
| `quality-reviewer` | Yes | `.swarm/current/reviews/quality.md`, `.swarm/current/scratch/quality/**` |
| `security-agent` | Yes | `.swarm/current/reviews/security.md`, `.swarm/current/scratch/security/**` |
| `ui-agent` | Yes | `.swarm/current/reviews/ui.md`, `.swarm/current/scratch/ui/**` |

## 2. Run Lifecycle (`d3n-swarm`)

1. **Validate:** `d3n-swarm plan check <planDir>` (and `d3n-swarm spec check <specDir>` / `spec status <specDir>`).
2. **Start:** `d3n-swarm start <planDir> --as <harness> --json` creates `.swarm/current/` (`run.json`, `plan.snapshot.json`, `tasks/`, `reviews/`, `orchestrator/`, `scratch/`) and returns a one-time `--token` (stored hashed in `run.json`).
3. **Tasks & Verify:**
   - `d3n-swarm task start <id> --model <m> --token <t>`
   - `d3n-swarm task brief <id>`
   - `d3n-swarm verify --red --token <t>` (red-first evidence on a temporary worktree)
   - `d3n-swarm verify --token <t>` (green evidence)
   - `d3n-swarm task done <id> --token <t>` / `d3n-swarm task fail <id> ...`
4. **Human Controls (interactive TTY):** `d3n-swarm pause`, `d3n-swarm resume`, `d3n-swarm abort`, `d3n-swarm takeover`, and risky `d3n-swarm plan amend`.
5. **Reviews:** `d3n-swarm review start <kind> --model <m> --token <t>` binds `planFp` + `contentFp`; the matching reviewer writes `.swarm/current/reviews/<kind>.md` (`Verdict: PASS | FAIL | INCONCLUSIVE | SKIPPED`, with `Evidence:` required for `PASS`).
6. **Close:** Write `<planDir>/handover.md` with `## Pitfalls & Lessons`, update `docs/LESSONS.md`, and run `d3n-swarm close --token <t>`, which verifies all gates and archives `.swarm/current/` to `.swarm/archive/<specId>/<runId>/`.
