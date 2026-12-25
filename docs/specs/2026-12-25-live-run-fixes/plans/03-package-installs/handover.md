Outcome: closed
Run: 03-package-installs-20261225T082615Z
Base: 2998e5971cfe5a154e7cbb806076d57c571da923

# Handover: 2026-12-25-live-run-fixes / 03-package-installs

## Summary

- **Spec-Id:** `2026-12-25-live-run-fixes`
- **Plan-Id:** `03-package-installs`
- **Branch:** `feat/live-run-fixes`
- **Status:** done. During a run a worker can install exactly the `packages` of its task with npm, pnpm, yarn or bun. Every other dependency change stays refused.

## Completed (with proof)

- C-04 in `scripts/lib/guard-v3.mjs` (`installRefusal`) and `scripts/lib/hook-rules.mjs`; 53 tests in `tests/v3/package-installs.test.mjs`; the texts of AC-6 and AC-7 in `agents/` and `skills/d3n-plan-intake/SKILL.md`.
- `npm test`: 3215 pass, 0 fail, 1 skipped (Windows only). Reviews: `spec`, `quality` and `security` PASS in the first round.
- Its author broke each of the eight conditions in a copy; a test failed each time.
- Docs: `README.md`, `CHANGELOG.md`, `spec/TOOL_POLICY.md`, `rules/AGENTS.md`.

## Frozen Contracts & Invariants

- C-03, C-04 and D-1 to D-4 of `contracts.md`.
- Chosen in the run: an unquoted `*` in an entry is refused, and condition 6 compares the text of the command with the forms that are allowed.

## Known Gaps & Deferred

- Codex CLI may send a command as an array (`["bash","-lc",…]`). Then a planned install is refused with condition 6. Which form it sends is not known; check it in a live run.
- Not tried on Windows or in a real PowerShell. After the close, npm, pnpm, yarn and bun and two live Claude sessions were tried in throwaway repos and worked.
- For the backlog, all unlikely for a normal agent: a slow pattern on dozens of joined redirects, no size limit when reading `package.json`, a `Cwd` argument of Antigravity, `npm install <name> --frozen-lockfile`.
- The refusal of an unquoted range such as `a@>=1` does not mention quotes.

## Pitfalls & Lessons

- Agents kept looking for rarer ways around the hook → an older lesson told them to look for more, and no brief named a stopping point → rate likelihood and loss first, and put that rule and the end of the search into each brief.
- The first `json` block of the README is a test fixture → a new example above it broke a test that no one had listed → mark other examples as `jsonc`.

## Next Exact Action

Try a real install in a throwaway repo, then push and open the draft PR.
