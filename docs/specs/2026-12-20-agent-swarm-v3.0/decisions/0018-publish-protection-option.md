# ADR-0018 — Agent publish protection is a per-repo option
- **Status:** Accepted (user decision, 2026-12-20). Rev 2, same day: the hook asks the human instead of denying, and only in repos that use the swarm.
- **Context:**
  - v2.2 and P1 hard-code the publish rule: always denied while a run exists; when idle, allowed only with `AGENT_SWARM_ALLOW_PUBLISH=1` in the hook's environment.
  - The hook is installed for the whole machine, so that rule also blocks `git push`, `npm publish` and `terraform apply` in repos that never use the swarm.
  - A user who asks the agent to push has to set a variable and restart the tool. Rev 1 would have kept pushes to `main` denied even then.
  - The hook sees a command, not the chat. It cannot tell "the user asked for this" from an agent's own idea, so an agent must not be able to unlock itself.
  - Rev 1 dropped an "ask" mode because a hook cannot open a TTY (ADR-0004). The harness can ask in its place.
- **Decision (idle, root session):**

  | Repo | Push to an unprotected branch, open a PR | Push to a protected branch or a tag, merge a PR, publish, deploy |
  |---|---|---|
  | without `.swarm/` | pass | pass |
  | with `.swarm/` | pass | ask |
  | with `.swarm/`, `publish.mode: "allow"` or `AGENT_SWARM_ALLOW_PUBLISH=1` | pass | pass |

  - While a run exists, every agent publish command is denied whatever the mode (R-010).
  - `.swarm/config.json` holds `publish: {mode: "pr-only" | "allow", protectedBranches: [glob…]}`. An absent key means `pr-only`; `git remote` is not consulted. `protectedBranches` defaults to `["main", "master"]`; `config.defaultBranch` is always added.
  - A push target that cannot be read from the command counts as protected. An invalid, symlinked or oversized config makes every push ask.
  - Agents cannot write `config.json` (R-021), and a command that sets `AGENT_SWARM_ALLOW_PUBLISH` is denied everywhere.
- **One verdict, one translation per tool.** The rules return `pass`, `ask` or `deny`. Only `render()` and the `canAsk` flag know the tool. Where asking is not certain, `ask` becomes `deny` with the command for the human to run.

  | Tool | `ask` becomes | Evidence (2026-12-20) |
  |---|---|---|
  | Claude Code, `permission_mode` default, acceptEdits, plan, auto | `permissionDecision: "ask"` | run on 2.1.353 in default mode: an allow rule does not skip it; `claude -p` refuses the command. Documented for auto |
  | Claude Code, any other or missing mode | deny | the docs do not say that bypassPermissions still asks |
  | Antigravity | `decision: "force_ask"` | run on agy 1.6.1: an allow rule does not skip it, `-p` refuses the command. Plain `"ask"` is skipped by an allow rule, so it is not used |
  | Codex | deny | documented: `"ask"` is not supported, the hook run fails and the command continues |
  | Subagents and `SWARM_ROLE` sessions, any tool | deny | they do not speak for the user |

- **Later, not in v3.0:**
  - Codex: a generated `.codex/rules/*.rules` file with `decision = "prompt"`. The format is experimental and Codex is not installed here to test it.
  - OpenCode: generated `permissions` entries with effect `ask`. The project has no hook for OpenCode today, only `AGENTS.md`.
- **Supersedes:** the sentence "When idle, …" of R-010 in `contracts/constitution.json` and the `publish` description in `config.schema.json`. Their text is updated in P6; no code reads it.
- **Trade-off:**
  - In a repo without `.swarm/` this hook no longer stops a push. The tool's own prompts and the host's branch protection remain.
  - Antigravity does not tell the hook its permission mode, so whether `--dangerously-skip-permissions` skips `force_ask` is unknown.
  - Target detection reads the push argv. Aliases, `remote.*.push` mappings and `push.default=upstream` to a differently named branch are not modeled. A push without a branch name asks when the same command changes directory or branch first, even for a feature branch; naming the branch avoids the question. A linked worktree or clone without its own `.swarm/` counts as a repo that does not use the swarm. A tag is recognised by `refs/tags/`, `--tags` or a version-like name.
  - Reading `config.json` at hook time is an INV-02 exception; it is safe because agents cannot write the file.
