# Lessons Learned
## [UI]
## [NFR]
## [Infra]
- Never chain `cd <dir> && …` in agent shell commands; a failed `cd` runs the rest in the wrong repo. Use absolute paths and `git -C <dir>`. — 2026-12-18-agent-swarm-v2.2
- Widening a frozen name list (e.g. `LOOSE_SKILL_NAMES`) also widens every consumer's scope, including recursive deletes; review all consumers, not just the export path. — 2026-12-18-agent-swarm-v2.2
- Long runs can lose a session to quota mid-phase: update `.swarm/CHECKPOINT.md` at every transition, and resume unfinished lanes in VERIFY-AND-REPORT mode instead of redoing work. — 2026-12-18-agent-swarm-v2.2
## [Test]
- When an AC says "`npm test` passes 100%" but a known platform-specific failure predates the plan, state the platform or a baseline-red exception in the AC; otherwise it conflicts with the no-test-edit invariant. — 2026-12-18-agent-swarm-v2.2
- Reviewer verdict files must follow the parsed format exactly (no extra sections); run `check-close.mjs --json` right after each review lands. — 2026-12-18-agent-swarm-v2.2
## [Plan]
- When rewriting a skill or expanding a frozen exported constant under INV-01, grep existing tests for literal regex/array assertions during `[plan-audit]` and list the allowed test edits in `## Contracts` before activating. — 2026-12-18-agent-swarm-v2.2
