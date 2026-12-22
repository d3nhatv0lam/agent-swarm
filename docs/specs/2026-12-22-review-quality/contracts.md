# Frozen Contracts & Invariant Registry — Stronger review quality

## Invariants

- **INV-01** — `spec` and `quality` stay separate reviews.
- **INV-02** — No new error codes, dependencies or git processes.
- **INV-03** — Existing assertions are not weakened. Only the fixture edits listed in each plan are allowed.
- **INV-04** — A `run.json` written before this spec remains valid.
- **INV-05** — Skills and prompts contain no concrete model names.

- **INV-06** — `CHANGELOG.md`, the README CLI reference and `spec/*.md` for plans 01–03 are written in plan 04. Their absence is not a finding in plans 01–03 (ADR-05).

## Contracts

### C-01 — Coverage warning (plan 01)
- Shape: `{ "kind": "ac-untested", "acs": ["AC-2"] }`, at most one per plan, ids in `plan.json` order.
- Emitted when the plan has a `code-agent` task and at least one AC is absent from every `test-agent` task's `acs`.
- Follows any `ac-count` warning. Exit codes do not change.

### C-02 — Evidence rule (plan 02)
- A PASS has evidence when a line equal to `Evidence:` (trailing whitespace allowed) is followed, after optional blank lines, by a list of lines starting with `- `, and at least one bullet is real.
- A bullet is real when it has text that does not start with `<`. A leftover template bullet beside a real one is harmless. Inline `Evidence: text` does not count. CRLF is accepted.
- `scripts/lib/evidence.mjs` exports `readReviewVerdict(fsImpl, currentDir, kind)`, moved from `close.mjs` with its symlink, file-type and size checks. It returns `{ verdict: "PASS" | "FAIL" | "INCONCLUSIVE", hasEvidence: boolean }`, or `null` when there is no valid verdict. Plan 04 reuses it.
- Failure: `E_REVIEW_INVALID` with `reason: "MISSING_EVIDENCE"`. Order: `MISSING`, `NOT_PASS`, `STALE`, `MISSING_EVIDENCE`; report only the first per kind.

### C-03 — Review effort (plan 02)
- `review start` adds `effort` (`low | medium | high | null`) and `dispatch` (the `dispatchFor` shape used by `task start`) to its result.
- Effort is `--effort`, else the first matching model entry's effort, else `null`.
- `run.reviews.<kind>.effort` is an optional schema property with the same values as a task's `effort`: `low | medium | high | null`. `review start` always writes it.

### C-04 — Review scope (plan 04)
- `review start` adds `scope`:
  - `{ "mode": "full", "reason": "<reason>" }`
  - `{ "mode": "delta", "changed": ["src/a.js"], "previous": ".swarm/current/reviews/<kind>.prev.md" }`
- Full-scope reasons, first match wins:
  1. `requested`: `--full` was passed.
  2. `first`: `run.json` has no earlier review of this kind, including after an amendment.
  3. `inconclusive`: the earlier verdict is INCONCLUSIVE, absent or invalid.
  4. `no-evidence`: the earlier verdict is PASS or FAIL without C-02 evidence.
  5. `no-snapshot`: the snapshot is missing, malformed, over `MAX_FILE_BYTES`, or bound to a different `contentFp` than the recorded review. The fingerprint is recomputed from `files`, so a missing or edited entry counts too.
  6. `no-changes`: nothing changed since the earlier review.
- Snapshot: `.swarm/current/reviews/<kind>.files.json` = `{ "contentFp": "sha256:<hex>", "files": { "<path>": "<bare hex>" } }`. At about 1 MiB, roughly 8,000 files, reviews stay full.
- `changed` contains added, modified and deleted paths, sorted, using the same exclusions as `contentFp`.
- `spec-reviewer` and `quality-reviewer` may read their own `<kind>.prev.md` through the shell. Today the hook denies it, and Codex has no other way to read files.
- `<kind>.prev.md` exists only while the current review is a delta; a full review removes it.
- Order in `review start`: read the earlier verdict and snapshot, write the new snapshot, clear `<kind>.md`, write `run.json`, then write or remove `<kind>.prev.md`. A start that loses the `rev` check leaves `<kind>.prev.md` alone.

### C-05 — Agent tool names in the Claude export (plan 03)
- In exported `.claude/agents/*.md` bodies: `read_file` → `Read`, `edit_file` → `Edit`, `write_file` → `Write`, `invoke_subagent(TypeName=` → `Agent(subagent_type=`.
- Applied in `scripts/sync-adapters.mjs` to agent bodies only, before bundle paths are rewritten. `agents/*.md`, exported skills, and the Codex and generic exports keep the shared names.
