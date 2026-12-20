# Lessons Learned
## [UI]
## [NFR]
## [Infra]
- Headless agy also auto-denies `mcp` tools; tell workers "no MCP tools" and re-dispatch a lane that died after writing files in VERIFY-AND-REPORT mode. — 2026-12-18-agent-swarm-v2.2
- Reviewers whose allowlist blocks `node` return bypass findings as reasoned-only; the Orchestrator must reproduce each one with a scratch script before dispatching a fix. — 2026-12-18-agent-swarm-v2.2
- Never chain `cd <dir> && …` in agent shell commands; a failed `cd` runs the rest in the wrong repo. Use absolute paths and `git -C <dir>`. — 2026-12-18-agent-swarm-v2.2
- Widening a frozen name list (e.g. `LOOSE_SKILL_NAMES`) also widens every consumer's scope, including recursive deletes; review all consumers, not just the export path. — 2026-12-18-agent-swarm-v2.2
- Long runs can lose a session to quota mid-phase: update `.swarm/CHECKPOINT.md` at every transition, and resume unfinished lanes in VERIFY-AND-REPORT mode instead of redoing work. — 2026-12-18-agent-swarm-v2.2
- Headless CLI workers auto-deny permission prompts and abort the whole run; pre-allow read-only tools in the worker CLI settings and tell workers to read only inside the repo. — 2026-12-18-agent-swarm-v2.2
- Any tool a restricted role may run on a path it chooses (e.g. `--repo <dir>`) must pin that path: `git` honors repository-local config such as `core.fsmonitor`, so a planted repo turns a read-only command into code execution. — 2026-12-18-agent-swarm-v2.2
## [Test]
- When a plan changes a rule that fixtures feed (e.g. skill ownership), grep every fixture of that rule into the Contract's allowed-test-edits list, not just the tests near the obvious ones. — 2026-12-18-agent-swarm-v2.2
- When an AC says "`npm test` passes 100%" but a known platform-specific failure predates the plan, state the platform or a baseline-red exception in the AC; otherwise it conflicts with the no-test-edit invariant. — 2026-12-18-agent-swarm-v2.2
- Reviewer verdict files must follow the parsed format exactly (no extra sections); run `check-close.mjs --json` right after each review lands. — 2026-12-18-agent-swarm-v2.2
- Spec-first tests written in parallel with code guess every output the AC does not pin (e.g. `null` vs `MISSING`, name vs path); pin each observable output in the AC or budget one test-fix round. — 2026-12-18-agent-swarm-v2.2
- Policy deny tests should assert the verdict plus a set of acceptable reasons; an earlier guard (e.g. governance-file writes) may legitimately deny first with a different message. — 2026-12-18-agent-swarm-v2.2
## [Plan]
- A guard rule that lists only the quoted text that still executes fails open; for security guards, list the data-only positions where literals may be stripped and inspect everything else raw. — 2026-12-18-agent-swarm-v2.2
- A shell tokenizer that decides what is data must fail closed on every construct it does not model (comments, `$'…'`, heredocs/comments inside `$( )`, partly quoted heredoc delimiters); prefer exact-shape allowlists and test every rule against bash's quote removal. — 2026-12-18-agent-swarm-v2.2
- Before accepting a false-positive fix, check it against the harness's own canonical command forms (e.g. `git commit -m "$(cat <<'EOF' … )"`). — 2026-12-18-agent-swarm-v2.2
- When rewriting a skill or expanding a frozen exported constant under INV-01, grep existing tests for literal regex/array assertions during `[plan-audit]` and list the allowed test edits in `## Contracts` before activating. — 2026-12-18-agent-swarm-v2.2
- `[plan-audit]` cannot execute new validators; dry-run them against the live task folder as soon as they land, since a contract regex can reject the very folder it governs. — 2026-12-18-agent-swarm-v2.2
- Allowlist exemptions must match the command exactly as typed (single line, anchored regex); never reuse normalizing helpers (env stripping, `sh -c` unwrapping, segment splits), and test env-prefixed wrapper forms like `NODE_OPTIONS=… sh -c "…"`. — 2026-12-18-agent-swarm-v2.2
- Any relaxation of an enforcement layer (e.g. paused runs) must be specified as "skip exactly these checks" and audited for checks living inside the skipped function (the outside-repo deny lived in `checkLaneEdits`). — 2026-12-18-agent-swarm-v2.2
