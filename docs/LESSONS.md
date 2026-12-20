# Lessons Learned
## [UI]
## [NFR]
- Wall-clock p95 tests flake when the machine is loaded: compare against base with an interleaved benchmark before blaming the change. — 2026-12-20-agent-swarm-v3.0
## [Infra]
- Briefs for cheap builders must quote the real signatures of the helpers to reuse; otherwise they guess them. — 2026-12-20-agent-swarm-v3.0
- Headless CLI workers auto-deny permission prompts and `mcp` tools and may abort the run: pre-allow read-only tools, tell workers "no MCP tools, read only inside the repo", and attach agy's prompt to its flag (`agy --model … -p="<brief>"`; `-p --model` takes `--model` as the prompt). — 2026-12-20-agent-swarm-v3.0
- Reviewers whose allowlist blocks `node` return bypass findings as reasoned-only; the Orchestrator must reproduce each one with a scratch script before dispatching a fix. — 2026-12-18-agent-swarm-v2.2
- Never chain `cd <dir> && …` in agent shell commands; a failed `cd` runs the rest in the wrong repo. Use absolute paths and `git -C <dir>`. — 2026-12-18-agent-swarm-v2.2
- Widening a frozen name list (e.g. `LOOSE_SKILL_NAMES`) also widens every consumer's scope, including recursive deletes; review all consumers, not just the export path. — 2026-12-18-agent-swarm-v2.2
- Long runs can lose a session to quota mid-phase: update `.swarm/CHECKPOINT.md` at every transition, and resume unfinished lanes in VERIFY-AND-REPORT mode instead of redoing work. — 2026-12-18-agent-swarm-v2.2
- Keep every task `running` until both reviews PASS (files of a `done` task are frozen; fixing them needs a `plan amend` that moves ownership), and settle pivots before `review start`, because `plan amend` clears reviews. — 2026-12-20-agent-swarm-v3.0
- Any tool a restricted role may run on a path it chooses (e.g. `--repo <dir>`) must pin that path: `git` honors repository-local config such as `core.fsmonitor`, so a planted repo turns a read-only command into code execution. — 2026-12-18-agent-swarm-v2.2
- Mode B `claude -p` reviews must pass `--allowedTools` so non-interactive Claude does not auto-deny `Write`/`git` before the `PreToolUse` hook runs. — 2026-12-20-agent-swarm-v3.0
## [Test]
- Before pinning "allowed existing-test edits" for a new gate, have a test author try them on every affected test and list the exceptions; tests that index `tasks[0]` or hand-build state need their own row. — 2026-12-20-agent-swarm-v3.0
- A negative-match fixture must not contain the forbidden token anywhere, including its own description (an `AC-10` file that says "not AC-1"). — 2026-12-20-agent-swarm-v3.0
- When a plan changes a rule that fixtures feed (e.g. skill ownership), grep every fixture of that rule into the Contract's allowed-test-edits list, not just the tests near the obvious ones. — 2026-12-18-agent-swarm-v2.2
- When an AC says "`npm test` passes 100%" but a known platform-specific failure predates the plan, state the platform or a baseline-red exception in the AC; otherwise it conflicts with the no-test-edit invariant. — 2026-12-18-agent-swarm-v2.2
- Reviewer verdict files must follow the parsed format exactly (no extra sections); run `check-close.mjs --json` right after each review lands. — 2026-12-18-agent-swarm-v2.2
- Spec-first tests written in parallel with code guess every output the AC does not pin (e.g. `null` vs `MISSING`, name vs path); pin each observable output in the AC or budget one test-fix round. — 2026-12-18-agent-swarm-v2.2
- Policy deny tests should assert the verdict plus a set of acceptable reasons; an earlier guard (e.g. governance-file writes) may legitimately deny first with a different message. — 2026-12-18-agent-swarm-v2.2
- Source-scan invariants must use word-bounded regexes (`/\.swarm\b/`), not `.includes(".swarm")`, and hook guard tests must assert denies through `decide()` (not only direct guard helpers) so wiring regressions cannot pass silently. — 2026-12-20-agent-swarm-v3.0
- Installer tests running inside an ACTIVE swarm repo must copy `BUNDLE_ITEMS` into a temp `--source` dir rather than defaulting to the live repo root (`Status: ACTIVE`). — 2026-12-20-agent-swarm-v3.0
- Check every TC-xx sentence literally against test assertions (e.g., done `code-agent` vs `docs-agent` diversity, `{}` vs missing state files) and use synthetic `harness:test-*` names in unit fixtures to preserve INV-05. — 2026-12-20-agent-swarm-v3.0
## [Plan]
- Evidence must be bound to everything it proves (content, command, plan, base): clear or refuse it when any of them changes, and re-check all of them before writing a long-running result. — 2026-12-20-agent-swarm-v3.0
- An empty work list must not pass a gate by default: when the schema guarantees at least one item, an empty list is damaged state and must be refused. — 2026-12-20-agent-swarm-v3.0
- Security guards must list only data-only positions where literals may be stripped, inspect everything else raw, and fail closed on any unmodeled shell construct (comments, `$'…'`, heredocs inside `$( )`, partly quoted delimiters); prefer exact-shape allowlists tested against bash quote removal. — 2026-12-18-agent-swarm-v2.2
- A gate that reads a JSON file must validate it against its schema first; defaulting a malformed field to `[]`, or using `null` for "not parsed", makes the gate fail open. Test `null`, a wrong type, a misspelled key and duplicate ids. — 2026-12-20-agent-swarm-v3.0
- When rewriting a skill, expanding a frozen constant or deleting a file, search the whole repo for its name (tests, prompts, exported references, and files owned by parallel plans) during `[plan-audit]`, and list the allowed test edits in `## Contracts` before activating. — 2026-12-20-agent-swarm-v3.0
- `[plan-audit]` cannot execute new validators; dry-run them against the live task folder as soon as they land, since a contract regex can reject the very folder it governs. — 2026-12-18-agent-swarm-v2.2
- Allowlist exemptions must match the command exactly as typed (single line, anchored regex); never reuse normalizing helpers (env stripping, `sh -c` unwrapping, segment splits), and test both env-prefixed wrappers like `NODE_OPTIONS=… sh -c "…"` and the harness's own canonical forms (e.g. `git commit -m "$(cat <<'EOF' … )"`). — 2026-12-18-agent-swarm-v2.2
- Any relaxation of an enforcement layer (e.g. paused runs) must be specified as "skip exactly these checks" and audited for checks living inside the skipped function (the outside-repo deny lived in `checkLaneEdits`). — 2026-12-18-agent-swarm-v2.2
- In shell redirect parsing, `>&word` is fd duplication/close only when `word` is digits or `-` (else a file target); lock acquisition inside `current/` must never `mkdirSync` its parent (map `ENOENT` to `E_NO_RUN`), and `archiveRun` must CAS `expectedRev`/`runId` under the lock. — 2026-12-20-agent-swarm-v3.0
- Treat `ENOTDIR` alongside `ENOENT` as deleted in file hashing/fingerprinting (for dir→file replacements), and truncate review artifacts before persisting fresh metadata/fingerprints to `run.json`. — 2026-12-20-agent-swarm-v3.0
