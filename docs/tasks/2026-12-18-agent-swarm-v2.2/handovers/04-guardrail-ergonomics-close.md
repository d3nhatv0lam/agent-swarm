# Handover: 2026-12-18-agent-swarm-v2.2 / 04-guardrail-ergonomics (close)

> Written by Orchestrator at a plan boundary after `Status: CLOSED` (`docs/tasks/<task-id>/handovers/<plan-id>-close.md`).

## Summary

- **Task-Id:** `2026-12-18-agent-swarm-v2.2`
- **Plan-Id:** `04-guardrail-ergonomics`
- **Branch / Commit:** `feat/v2.2-04-guardrail-ergonomics` (worktree `tidy-ravine`). Originally stacked on `feat/v2.2-02-code-gates` @ `75f85fc` (Base `0d2c686` → work `6bf0fb8` → boundary `e8bb00c`); after PR #5 was squash-merged as `ee5dc51` (identical tree), rebased onto `main`: Base `8bc3197` (plan rev 5 after `[plan-audit]`) → work commit `1554f7f` → boundary `0e86301` (identical tree to `e8bb00c`). PR #6.
- **Status:** `CLOSED` on 2026-12-20 (human blanket approval "duyệt hết"). Installed and in-repo `check-close.mjs --json` → `ok: true`:
  - spec `PASS` (6 Minor), quality `PASS` (9 Minor), `qualityRequired: true`, `uiRequired: false`;
  - `Reviewed-Diff: sha256:429f5b11d505b6d443dd3d95aaab153cd481040389e47b9f956ddc8d9f687846`;
  - first close under C-08 verdicts (`Evidence:` blocks present).
- **What landed:**
  - `executedText` (`scripts/lib/shell.mjs`): Law #5 and the installer / self-update / package-runner guards ignore quoted text only in pinned data-only positions; everything else is inspected raw (fail-closed).
  - `AGENT_SWARM_ALLOW_PUBLISH=1` idle-only Law #5 opt-in (`state.publishOptIn`), best-effort agent set-variable deny, deny-message suffix.
  - `resolvePayloadPath`: Windows payload paths resolve correctly on POSIX; the long-standing red `tests/normalize.test.mjs:24` is green.
  - Export: `<bundle>/skills/…` and `<bundle>/spec/…` refs rewritten for skills and agents; flat `exportSkills`; generic block lists written skills only; `--clean-loose-skills` ownership rule + `keptLooseSkills`.
  - nfr-audit severity wording; docs (`TOOL_POLICY` §4, README, CHANGELOG).
- **Orchestration:** hybrid. Orchestrator = Claude Code main session; builders = `agy -p` on `gemini-helium-high` (`SWARM_ROLE` Mode B); plan-audit, security and reviewers = Claude subagents.

## Completed (with proof)

- **Pre-run:** self-update of both installed bundles to `75f85fc` (backup `~/.agent-swarm-backups/selfupdate-20261220-0801/pre-update.tgz`); Plan 02 run archived by the human to `~/Projects/agent-swarm/.swarm/runs/2026-12-18-agent-swarm-v2.2/02-code-gates-20261220/`.
- **Phase 0:** `[plan-audit]` rev 1 FAIL (3 Critical) → rev 2 FAIL → rev 3 FAIL → rev 4 FAIL → rev 5 `PASS` (`Reviewed-Plan: sha256:4b0135cf…9b13`). Human decisions: fail-closed data-only AC-1; AC-6 ownership = name AND (agent-swarm description OR npx marker); stack on Plan 02; Linux `npm test` gate.
- **Phase 1A `T-SPINE`:** `executedText`, `resolvePayloadPath`, `publishOptIn`; smoke `.swarm/artifacts/smoke-spine.mjs` 26/26; 800 KB adversarial inputs ≤ 0.31 s.
- **Phase 1B:** `T-GUARDS`, `T-EXPORT`, `T-TEST`, `T-DOCS` in parallel (`T-DOCS` re-run in VERIFY-AND-REPORT after a headless `mcp` auto-deny). Golden rendered by the Orchestrator, written by `T-TEST-GOLDEN`, `cmp` identical.
- **Phase 2:** `npm test` #1 240/242 → `T-TEST-FIX-1` (TC-03 prefix; pivot (a) fixture) → 242/242. `T-SEC`: 2 Critical + 2 Important (all reproduced by the Orchestrator, `.swarm/artifacts/sec-repro.mjs`) → `T-SPINE-FIX-1`, `T-GUARDS-FIX-1`, `T-TEST-FIX-2`, `T-DOCS-FIX-1` → 243/243.
- **Phase 2.5:** spec `PASS`; quality `FAIL` (Critical: partly quoted heredoc delimiter bypass, reproduced 4/8 in `sec-repro2.mjs`) → `T-SPINE-FIX-2` (strict `'WORD'`/`"WORD"` delimiter allowlist) + `T-TEST-FIX-3` → `npm test` 244/244; spec re-review `PASS`, quality re-review `PASS`.

## Decision Changes

- [pivot] TASK: 04-guardrail-ergonomics | TRIGGER: contract-gap | Supersedes: Contract 4 clean-loose fixture list → also `tests/install.test.mjs` TC-01b fixture (~:169) gains `description: Stale agent-swarm skill` (fixture gains data; no assertion change).
- [pivot] TASK: 04-guardrail-ergonomics | TRIGGER: security-finding | Supersedes:
  - Contract 2 `PUBLISH_OPT_IN_SET_RE` → `/(?<![$\w{])AGENT_SWARM_ALLOW_PUBLISH\s*\+?=(?!=)|\bexport\s+AGENT_SWARM_ALLOW_PUBLISH\b|\bsetx?\s+(?:-[A-Za-z]+\s+)*AGENT_SWARM_ALLOW_PUBLISH\b|\benv:AGENT_SWARM_ALLOW_PUBLISH\b|\benv(?:iron)?\s*(?:\[\s*AGENT_SWARM_ALLOW_PUBLISH\b|\.AGENT_SWARM_ALLOW_PUBLISH\s*=(?!=))|\b(?:SetEnvironmentVariable|putenv|setenv)\s*\(\s*AGENT_SWARM_ALLOW_PUBLISH\b/i`, normalization `/['"\\]/g` → `/\$?['"\\]/g`.
  - AC-1 gains fail-closed `parsed: false` for word-start `#`, `$'`/`$"`, `<<`/`#` inside `$( )`/backticks (except the pinned Claude form), and any heredoc delimiter that is not exactly `'WORD'`/`"WORD"` (WORD = `[A-Za-z_][A-Za-z0-9_]*`) followed by a boundary.
  - Plan file unchanged (fingerprint unchanged). Approval: human blanket "duyệt hết" (2026-12-20).

## Frozen Contracts & Invariants

- `executedText(command)` → `{ text, parsed }`; only Law #5 (`ALWAYS_RULES`), the self-update / installer block and the set-variable deny read it. Lanes write-path guards, `SWARM_RULES`, heavy patterns and `commandAllowlist` read raw commands.
- `PUBLISH_OPT_IN_ENV`, `PUBLISH_OPT_IN_SET_RE` (as superseded above), deny suffix ` (human: launch the harness with AGENT_SWARM_ALLOW_PUBLISH=1 outside an ACTIVE run to allow)`, set-variable message `[Law #5] Agents may not set AGENT_SWARM_ALLOW_PUBLISH; only the human launches the harness with it.`
- `state.publishOptIn` is honored only when not ACTIVE (Plan 03 paused runs count as ACTIVE).
- `resolvePayloadPath(base, p)`, `cleanLooseSkills → { cleaned, removed, kept, skillsDir }`, install `--json` `keptLooseSkills`, `exportSkills(..., { preferAbsolute, flat })`, `renderGenericAgentsBlock(..., { preferAbsolute, skills })`.
- Plan 02 invariants unchanged (`checkClose` keys, `check-plan` 7 keys, `check-task` keys).

## Known Gaps & Deferred

- **Windows (AC-8):** no Windows `npm test` evidence; Linux 244/244 is the gate (human decision). Known Gap.
- **Set-variable deny is best-effort:** `${AGENT_SWARM_ALLOW_PUBLISH=1}` default assignment and write-a-script-then-run-it are not caught (documented in `spec/TOOL_POLICY.md` §4).
- `spec/TOOL_POLICY.md` §4 does not yet mention the strict heredoc delimiter rule.
- 6 spec + 9 quality Minors → `../REFACTOR-NOTES.md` section F (tokenizer fragility/duplication, CRLF over-deny, BOM frontmatter, "kept" message order, codex overwrite of kept skills, env-coupled TC-03, empty generic skills bullet).
- Self-update of the installed bundles to this version is pending human approval; until then the installed hooks still use the pre-Plan-04 guards (quoted mentions of the push command still trip Law #5).

## Pitfalls & Lessons

- A hand-rolled shell tokenizer that decides what is "data" needs explicit fail-closed handling for every construct it does not model; three review rounds each found a new bash divergence. Prefer exact-shape allowlists.
- Security and quality reviewers cannot run `node`; their bypass findings are reasoned-only, so the Orchestrator must reproduce every one (`.swarm/artifacts/sec-repro*.mjs`) before dispatching fixes.
- Headless agy also auto-denies `mcp` tools; tell workers "no MCP tools" and re-dispatch in VERIFY-AND-REPORT mode when a lane dies after writing files.
- Contract test-edit lists miss fixtures: grep every fixture that feeds a changed rule (here: all clean-loose fixtures), not just the ones near the obvious tests.

## Next Exact Action

1. The human pushes `feat/v2.2-02-code-gates` PR and `feat/v2.2-04-guardrail-ergonomics` (stacked; PR base = Plan 02 branch, or rebase onto `main` after Plan 02 merges).
2. The human approves the self-update of the installed bundles (Claude `~/.agents/plugins/agent-swarm`, Antigravity `~/.gemini/config/plugins/agent-swarm`).
3. The Orchestrator archives the `.swarm/` run (human `!` command until Plan 03 `archive-run.mjs`), then runs `check-task` + `check-plan --json` on `plans/03-runtime-continuity.md` and starts Plan 03 Phase 0 `[plan-audit]`.
