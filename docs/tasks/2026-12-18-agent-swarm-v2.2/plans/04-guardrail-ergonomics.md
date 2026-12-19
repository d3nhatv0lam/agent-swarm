# Plan: v2.2 Plan 04 — Guardrail Ergonomics & Plan 01 Review Follow-ups

> Status: READY. Validate via `node <bundle>/scripts/check-plan.mjs --plan docs/tasks/2026-12-18-agent-swarm-v2.2/plans/04-guardrail-ergonomics.md --json`.
> Read first: `../design.md` §6 ADR-14, `../contracts.md`, `../handovers/01-prompts-docs-skills-close.md`, `../handovers/02-code-gates-close.md`, `.swarm/reviews/{spec,quality}.md` of Plan 01 (archived run). Origin: change request CR-01 (2026-12-19), split out of Plan 02 by the Plan Size Guard (> 10 acceptance criteria).

## Plan Metadata

- Task-Folder: `docs/tasks/2026-12-18-agent-swarm-v2.2`
- Depends-On: `02-code-gates`
- Parallel-Group: None
- Inherited-Invariants: `INV-01`, `INV-02`, `INV-03`, `INV-04`, `INV-05`, `INV-06`, `INV-07`, `INV-09`

## Objective

Remove false positives and dead ends that live Claude Code use exposed, without weakening any guard for agents: (1) every guard that pattern-matches command text (Law #5 publish/push/deploy, installer/package-runner block, state-file shell writes) inspects only *executed* text, not quoted literals or heredoc bodies; (2) the human can opt out of Law #5 outside an ACTIVE run by launching the harness with `AGENT_SWARM_ALLOW_PUBLISH=1`; (3) the agy `normalize` test suite passes on POSIX; (4) exported skills/agents stop referencing bundle paths that do not exist in target repos; (5) the generic export and `--clean-loose-skills` become precise; (6) Plan 01 test-strength gaps are closed.

## Acceptance Criteria

- [ ] AC-1 — `scripts/lib/policy-core.mjs` evaluates every text-matching command guard (Law #5 patterns `git push`, `gh pr merge|release create`, package publish, infra deploy; the bundle-installer / package-runner block; shell writes to `.swarm/` state and reviewer files) on the *executed* command text: single/double-quoted literals and heredoc bodies are removed with `scripts/lib/shell.mjs` helpers, **except** content that is executed — the argument of `-c` / `-Command` / `/c` for `sh|bash|zsh|dash|ksh|fish|pwsh|powershell|cmd`, `eval` arguments, `$(…)` and backtick substitutions (including inside double quotes), heredocs or text piped into a shell interpreter (`| sh`, `| bash`, `bash <<EOF`), and `run-locked.mjs -- …` inner commands, which stay inspected. Unbalanced quotes or unparseable input → inspect the raw text (fail-closed). Redirect targets (`> "<path>"`, `>> '<path>'`, `2> "<path>"`) and path arguments of write/delete/move commands (those `scripts/lib/shell.mjs` already classifies as writes, e.g. `rm`, `mv`, `cp`, `tee`, `touch`, `Set-Content`, `Out-File`, `Remove-Item`; `mkdir` is not a write today and stays out of scope) are never removed as "non-executed literals": write-path guards (reviewer files, `.swarm/` state files and `ORCHESTRATOR_STATE_DIRS`) keep seeing their unquoted values, so Plan 02 TC-09/TC-10 quoted-target cases stay denied. Applies identically on agy, claude and codex.
- [ ] AC-2 — When the swarm is **not** ACTIVE, Law #5 denials are skipped iff the hook process env has `AGENT_SWARM_ALLOW_PUBLISH` exactly `"1"`; while ACTIVE (including a paused run, Plan 03) Law #5 is always enforced. Every Law #5 deny message ends with `(human: launch the harness with AGENT_SWARM_ALLOW_PUBLISH=1 outside an ACTIVE run to allow)`. No other guard reads this variable.
- [ ] AC-3 — `scripts/lib/normalize.mjs` treats a Windows drive-absolute path (`/^[A-Za-z]:[\\/]/`) and a UNC path (`/^\\\\/`) as absolute on every platform (never joined onto `cwd`); `tests/normalize.test.mjs` "agy: real write_file payload gives absolute edit path" passes on Linux/macOS and Windows (this assertion is an explicit INV-01 exception, see Contract 4).
- [ ] AC-4 — Exported skills and agents reference bundle files only through `<bundle>/…` tokens that the exporter rewrites: `skills/plan-intake/SKILL.md` (`spec/TASK.template.md`, `spec/CONTRACTS.template.md`), `skills/brainstorm/SKILL.md`, `agents/quality-reviewer.md`, `agents/ui-agent.md`, `agents/spec-reviewer.md` (`skills/<name>/SKILL.md`). `renderSkill` and the agent exporters rewrite `<bundle>/skills/<name>/SKILL.md` and `<bundle>/spec/<file>` to the installed bundle path (relative or `--prefer-absolute`). The plan-intake export changes only by these rewritten refs (INV-09 updated by Contract 4).
- [ ] AC-5 — `scripts/sync-adapters.mjs`: the generic export reuses `exportSkills` (no duplicated loop); `renderGenericAgentsBlock` lists only skills actually written (skipped sources are omitted); `formatNodeScriptCommand` also escapes `\` inside double quotes.
- [ ] AC-6 — `scripts/install.mjs` `--clean-loose-skills` removes `.agents/skills/<name>` (or a symlink entry) only when it is an agent-swarm skill: `SKILL.md` frontmatter `name:` equals `<name>` **and** its body contains the Loose-Skill Upgrade Bridge marker `npx github:d3nhatv0lam/agent-swarm`; otherwise it keeps the entry and prints `kept user skill .agents/skills/<name> (not an agent-swarm skill)`. Symlink entries keep today's behavior (unlink, never follow).
- [ ] AC-7 — `skills/nfr-audit/SKILL.md` uses the reviewer severity vocabulary (`[Important]` → `Verdict: FAIL`) for static audits and reserves `BLOCKER` for measured runtime overruns reported by `ui-agent`; no other wording changes.
- [ ] AC-8 — Docs: `spec/TOOL_POLICY.md` documents executed-text inspection and the `AGENT_SWARM_ALLOW_PUBLISH=1` opt-in (idle only) with the ADR-14 residual risk; `README.md` documents the opt-in in each Tier 1 harness section and the `--clean-loose-skills` ownership check; `CHANGELOG.md` `[Unreleased]` updated. `npm test` passes 100% on Linux and Windows with new tests TC-01..TC-08.

## Scope / Lanes

- `scripts/lib/policy-core.mjs` — code-agent (lane: guards)
- `scripts/lib/shell.mjs` — code-agent (lane: guards)
- `scripts/lib/normalize.mjs` — code-agent (lane: guards)
- `scripts/sync-adapters.mjs` — code-agent (lane: export)
- `scripts/install.mjs` — code-agent (lane: export)
- `skills/**` — code-agent (lane: export)
- `agents/**` — code-agent (lane: export)
- `tests/**` — test-agent
- `spec/**` — docs-agent (roles.json owns)
- `README.md` — docs-agent
- `CHANGELOG.md` — docs-agent

## Contracts

1. **`scripts/lib/shell.mjs`:** `export function executedText(command)` → `{ text: string, parsed: boolean }`; `text` is the command with non-executed quoted literals and heredoc bodies removed and executed payloads (shell `-c` args, `eval` args, substitutions, shell-piped heredocs) inlined; `parsed: false` means the caller must inspect the raw command. Reuses `stripQuotedStrings`, `extractCommandSubstitutions`, `splitShellSegments`, `unwrapRunLocked`.
2. **`scripts/lib/policy-core.mjs`:** all text-matching command guards call `executedText` once per command and match against `parsed ? text : rawCommand`; `export const PUBLISH_OPT_IN_ENV = "AGENT_SWARM_ALLOW_PUBLISH";`; the opt-in is read from the hook process env passed into `evaluate` (no new global state).
3. **`scripts/lib/normalize.mjs`:** `export function isAbsoluteAnyPlatform(p)` (POSIX absolute, Windows drive-absolute, UNC) used wherever payload paths are resolved against `cwd`.
4. **Allowed test edits (INV-01 exceptions, explicit):** `tests/normalize.test.mjs` "agy: real write_file payload gives absolute edit path" expectation becomes the platform-neutral drive path; `tests/sync-adapters.test.mjs` TC-06 drops the `< 200ms` wall-clock assertion (replaced by a single-call smoke) and TC-07 compares the plan-intake export against a committed golden file `tests/fixtures/skills/plan-intake.expected.md`; `tests/install.test.mjs` TC-09 symlink block asserts the rejection message and emits an explicit `t.skip("symlinks unavailable")` instead of silently passing. Nothing else in existing tests changes; any other conflict → `[escalate] NEED_SPINE_EDIT`.
5. **Spine order:** lane `guards` lands `executedText` and `isAbsoluteAnyPlatform` first; lane `export` does not touch `scripts/lib/**`.

## Test Matrix

- TC-01: Executed-text guards (untrusted input) → pass: `git commit -m "docs: explain git push flow"`, `grep -n "git push" README.md`, `printf '%s' '{"command":"git push"}' | node x.mjs`, `cat <<'EOF'` heredoc containing `git push` and `node scripts/install.mjs` text, `echo "run npm publish later"`; deny: `git push`, `cd x && git push origin main`, `bash -c "git push"`, `sh -c 'git push'`, `pwsh -Command "git push"`, `eval "git push"`, `echo "$(git push)"`, backtick `git push` substitution, `echo git push | sh`, `bash <<EOF` heredoc running `git push`, `run-locked.mjs -- git push`, unbalanced `git commit -m "x && git push` (fail-closed), `gh pr merge 3`, `npm publish`.
- TC-02: Installer block precision → while ACTIVE, `node scripts/install.mjs` and `npx github:d3nhatv0lam/agent-swarm` denied; a heredoc or `-m` message that only names `install.mjs` passes.
- TC-03: Law #5 opt-in → idle + env `"1"` → `git push` passes; idle + unset / `"0"` / `"true"` → denied, message contains `AGENT_SWARM_ALLOW_PUBLISH=1`; ACTIVE + `"1"` → denied.
- TC-04: Cross-platform paths (boundary) → `isAbsoluteAnyPlatform` true for `/a`, `D:\a`, `d:/a`, `\\srv\share\a`; false for `a`, `./a`, `D:a`; agy fixture `write_file` normalizes to the drive path on POSIX.
- TC-05: Exported refs → claude/codex/generic exports of plan-intake, brainstorm and agents contain no bare `spec/*.template.md` or `skills/<name>/SKILL.md` refs; every `<bundle>/` token is rewritten to an existing installed path; plan-intake export equals the golden fixture.
- TC-06: Generic block → with `skills/ui-audit/` missing, `AGENTS.md` block lists exactly the 3 written skills; a bundle path containing `\` is escaped in generated commands.
- TC-07: Clean-loose ownership (untrusted input) → `.agents/skills/brainstorm` with agent-swarm frontmatter + bridge marker removed; same-named user skill without the marker kept with the `kept user skill` message; symlink entry unlinked, target untouched.
- TC-08: Symlink refusal matrix → table-driven over the 4 exported skills × {claude, codex, codex + `--clean-loose-skills`, generic} × {symlinked dir, symlinked `SKILL.md`/`.md` file} escaping the project → rejected with the containment message; explicit skip when links cannot be created.

## Out of Scope

- Paused-run unlock (`Run-State: PAUSED_HANDOFF`) — Plan 03 AC-8.
- Any relaxation of Law #5 while a run is ACTIVE, or a per-repo/agent-writable opt-in file.
- Changing verdict formats, `check-close` / `check-plan` JSON keys, or `computeReviewFingerprint`.
- `git push`, publish, release (Law #5).

## Open Questions

None.
