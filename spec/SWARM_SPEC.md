# Agent Swarm Specification (`SWARM_SPEC`)

## 1. Roles & Permissions

Per-task model routing lives in [`models.json`](../models.json) (`weights.heavy|normal|light`, `reviewer`, `orchestrator`), can be replaced per list by `models` in `.swarm/config.json` or `plan.json` (the plan wins), and is selected at dispatch time by `d3n-swarm task start` / `d3n-swarm review start` (reviewers prefer a distinct model from builders within the owner harness pool, degrading to a warning when the harness pool is exhausted; on Antigravity, models missing from `agy models` do not count). `*` in an entry stands for a version; `run.json` and `dispatch` hold the real name.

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

Before a run, `d3n-brainstorm` may write `design.md` and have a subagent with an empty context challenge it ([`CHALLENGE.md`](CHALLENGE.md)); the human approves, and the challenge never blocks. When a `design.md` exists, `d3n-plan-intake` writes plans from it only if its status is `APPROVED`; this is an instruction, and `plan check` does not read `design.md`. A `spec-reviewer` audit of a plan before start also lists broken Goal → AC links.

1. **Validate:** `d3n-swarm plan check <planDir>` (and `d3n-swarm spec check <specDir>` / `spec status <specDir>`). An `ac-untested` warning names acceptance criteria that no `test-agent` task lists; it does not refuse the plan.
2. **Start:** `d3n-swarm start <planDir> --as <harness> --json` creates `.swarm/current/` (`run.json`, `plan.snapshot.json`, `tasks/`, `reviews/`, `orchestrator/`, `scratch/`) and returns a one-time `--token` (stored hashed in `run.json`).
3. **Tasks & Verify:**
   - `d3n-swarm task start <id> --model <m> --token <t>`
   - `d3n-swarm task brief <id>` (injects `contractNotes` from `## Contracts` and `testFiles` from done `test-agent` tasks)
   - `d3n-swarm task done <id> --token <t>` / `d3n-swarm task fail <id> ...` / `d3n-swarm task reopen <id> [--reason <text>] --token <t>`. A reopened or failed task keeps its files while it waits; other tasks can finish as long as the content of those files is not edited. If `task fail` cannot record those files, it still succeeds with a `leftover-not-recorded` warning, and other tasks are refused until that task runs again. `task done` refuses a file list that would leave less than 64 KB free in `run.json` (1 MB limit).
   - `d3n-swarm verify --token <t>` (records single green evidence object `run.verify`)
4. **Human Controls (interactive TTY):** `d3n-swarm pause`, `d3n-swarm resume`, `d3n-swarm abort`, `d3n-swarm takeover`, and risky `d3n-swarm plan amend`.
5. **Reviews (after all tasks are `done`):** `d3n-swarm review start <kind> --model <m> --token <t>` enforces `E_TASKS_OPEN` and binds `planFp` + `contentFp`; the matching reviewer writes `.swarm/current/reviews/<kind>.md` (`Verdict: PASS | FAIL | INCONCLUSIVE | SKIPPED`, with an `Evidence:` list required for `PASS`; `close` refuses a bare `PASS` with reason `MISSING_EVIDENCE`).
   - `review start` returns `dispatch` and `effort` (also stored in `run.json`), and `scope`. `scope` is `{mode: "delta", changed, previous}` when the last review of that kind finished (`FAIL` or `PASS`, with evidence) and files changed since. Otherwise it is `{mode: "full", reason}`, with reason `requested` (`--full`), `first`, `inconclusive`, `no-evidence`, `no-snapshot` or `no-changes`.
   - The CLI keeps the file hashes in `reviews/<kind>.files.json` and, for a delta review, the last verdict in `reviews/<kind>.prev.md`. Reviewers cannot write either file. A repository whose hash list exceeds 1 MB (about 8,000 files) always gets full reviews.
   - A delta review still produces a complete verdict bound to the current `contentFp`. Reviewers finish their whole scope before `PASS` or `FAIL`, and write `INCONCLUSIVE` otherwise.
6. **Close:** Write `<planDir>/handover.md` with a `Docs:` line and `## Pitfalls & Lessons` (`close` checks only the lessons; stale docs are caught by the `spec` review), update `docs/LESSONS.md` (or record `Lessons: none — <reason>`; a plan in a parallel group always does this, and its lessons are added after the group merge, because `verify-merge` refuses a file that two plans changed), and run `d3n-swarm close --token <t>`, which verifies all gates and archives `.swarm/current/` to `.swarm/archive/<specId>/<runId>/`. The result includes `autonomy` (`"manual"` or `"auto"` from `.swarm/config.json`, default `"manual"`; plain text prints `autonomy: <value>`). It also includes `lessons`, the number of lines in `docs/LESSONS.md` that start with `- ` (a missing, unreadable or non-regular file counts as 0), and from 40 up `distill`, the absolute path of the bundle's [`spec/DISTILL.md`](DISTILL.md); plain text then adds `lessons: <n>, time to distill them: <path>`. Neither changes the exit code.
7. **After close (`autonomy`):** No agent commits, pushes or changes history in a worktree while a run exists there, whatever the value.
   - `manual`: the human commits, pushes and opens the PR; an agent does so only with explicit approval.
   - `auto`: only the orchestrator acts. It commits everything outside `.swarm/` once per plan, runs the remaining `READY` plans of a given spec directory (a given plan directory runs alone, and stops after the commit if it is in a parallel group), merges parallel groups with `verify-merge --apply` and then adds their lessons to `docs/LESSONS.md`, runs the tests on the last commit, pushes the feature branch to `origin`, and opens a draft PR or updates the open draft one.
   - It stops on an exhausted cap, a lasting `INCONCLUSIVE` or `close` refusal, an amendment that needs a human, a failed commit or dirty tree, a refused merge, failing tests, a ready (non-draft) PR on the branch, a rejected, asked or denied push, or a missing remote, `gh` login or draft support. It never force-pushes, uses `--no-verify` or opens a ready PR. A new session that finds a closed plan never committed, or a dirty group worktree with no run, asks the human, because nothing proves that the files are still the reviewed ones.
   - `publish.mode` alone controls the hook's publish gate. `autonomy` never covers PR merges, releases, publishing, deploys or protected pushes. The full flow is in [`agents/orchestrator.md`](../agents/orchestrator.md).

## 3. Two-Tier Parallel Execution & Configurable Escalation
- **Tier 1 (Intra-Plan):** Subagent sessions pin `sessionId -> taskId` from `# Task Brief: <id>` (Antigravity `PostToolUse`, Claude the worker's transcript or `PostToolUse` on `Agent|Task`, or Codex `SWARM_TASK`). When `>= 2` same-role tasks run concurrently, unpinned sessions fail closed; both file tools and shell writes enforce the pinned task's globs.
- **Tier 2 (Inter-Plan `spec.json` `group`):** `d3n-swarm spec worktree open|list|verify-merge|clean` provisions isolated linked worktrees (default `../.swarm-worktrees/<repo>/<specId>/<planId>`, configurable via `config.worktree`), `spec status` aggregates live runs across all linked worktrees, and `verify-merge` performs read-only `git merge-tree` + cross-plan diff overlap checks (with optional `--apply`, refused into protected branches, followed by the integration `verify.test`). The merge policy comes from the `spec.json` committed on the target branch: it is `manual` (TTY confirmation) when that file is unreadable, does not match `spec.schema.json`, or has a `groups` key that no plan uses; otherwise `groups.<name>.merge` wins, and without it the config's `autonomy` applies (default `manual`). A typo in a plan's own `group` cannot be detected; it makes a separate group without a policy.
- **Escalation Caps (`config.retries`):** Independent per-task (`maxAttempts=2`, `maxReopens=2`, `maxQuotaRetries=6`) and per-review-kind (`maxReviewStarts=3`) caps trigger `E_ATTEMPTS_EXHAUSTED` until human `plan amend` or `abort`.
