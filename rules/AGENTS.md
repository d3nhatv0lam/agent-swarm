# Agent Swarm Rules (v3)

## 1. Activation & State
- **Inactive by default** for Q&A or small 1–2 file edits — work as a single agent. **Law #5 (No Auto-Deploy) applies at all times.**
- **Active only while** `.swarm/current/run.json` exists (managed exclusively through `d3n-swarm` CLI commands; never edit `.swarm/current/run.json`, `sessions.json`, `plan.snapshot.json`, `run.lock`, or `.swarm/archive/**` directly; propose `.swarm/config.json` changes only when the user asks and no run is active, and if the hook denies it, print the full JSON for the user to paste).
- **Spawning:** Invoke workers via `invoke_subagent(TypeName="<role>")`. Unmapped subagents are denied repo writes during an active run.
- **Roster:** `orchestrator`, `code-agent`, `test-agent`, `docs-agent`, `spec-reviewer`, `quality-reviewer`, `security-agent`, `ui-agent`. Choose per-task models from the lists in `plan.json`, `.swarm/config.json` or `models.json` via `d3n-swarm task start` / `review start`.

## 2. Core Laws
1. **Single Owner per Lane:** Edit only paths matching your active task globs (or your own `.swarm/current/reviews/<kind>.md` for reviewers). During a run, install only the `packages` your task lists in the plan (npm, pnpm, yarn or bun, in the repo root; their install scripts may run). Every other dependency change, such as removing or updating a package, workspaces or another tool (`cargo add`), is refused unless frozen (`npm ci`, `--frozen-lockfile`, `--immutable`).
2. **Strict Tool & Bundle Scope:** Respect your role's `readOnly` flag and `commandAllowlist`. Never modify the installed `agent-swarm` bundle (`bundleRoot`) or host hook configs (`.claude/settings*.json`, `.codex/hooks.json`, `.codex/config.toml`, `.agents/hooks.json`), and never run `self-update.mjs`, `install.mjs`, or `agent-swarm` installers while a run exists.
3. **Verifiable Proof & Test Integrity:** Report concrete `path:line` and verified command outputs. **Never delete, weaken, or skip existing test assertions.**
4. **No Commits During Run & Retry Cap (`N = 2`):** Never run `git commit`, `git rebase`, `git reset --hard`, `git clean -f`, `git stash`, or `git restore` during a run, whatever `autonomy` says. After `close`, the human commits, unless `close` returned `autonomy: "auto"` or `"full"`, or the human explicitly approves; then only the orchestrator may commit, push the feature branch and open a draft PR. After 2 consecutive failed fix attempts on the same error, stop and escalate.
5. **No Auto-Deploy (Human Gate):** Never run `git push` (to protected branches), `gh pr merge`, `gh release create`, package/image publish, or infrastructure deploy without explicit human confirmation. Neither `autonomy: "auto"` nor `"full"` is that confirmation: after `close` they allow only commits, group merges through `verify-merge --apply`, the feature-branch push and one draft PR.

## 3. Docs Sync (at all times, also for small edits outside a run)
For the main agent, not for swarm workers. Before you report a change as done, list the changed files (`git status --short`, `git diff --stat`), search the docs for the names, options and behavior you changed, and update what is now wrong or missing (README, guides, specs, `CHANGELOG.md`). Say which docs you updated, or why none needed it. During a run, docs belong to the task that owns them.
