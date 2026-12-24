Outcome: closed
Run: 04-docs-20261224T064245Z
Base: 790759b075c95c58fd31e606660e949d339790cc

# Handover: 2026-12-24-backlog-batch / 04-docs

## Summary

- `README.md`, `CHANGELOG.md`, `spec/SWARM_SPEC.md` and `docs/BACKLOG.md` describe plans 01 to 03 after their merge.
- `npm test`: 2300 pass, 0 fail, 0 skipped (Linux). No reopen, no amendment.
- Builder: Claude Sonnet. Reviews: Claude Opus, a new agent for each kind. spec PASS (1 Minor), quality PASS (3 Minor).

Docs: README.md, CHANGELOG.md, spec/SWARM_SPEC.md, docs/BACKLOG.md
Lessons: none — the lessons of plans 01 to 03 are already in docs/LESSONS.md, and this plan added no new one

## Open (Minor, to fix with the results of the live checks)

- `spec/SWARM_SPEC.md`: "The CLI's git calls" is too broad. `readGitProvenance` in `scripts/self-update.mjs` runs git without these settings.
- `README.md`: names the problem of 0.4.3 without its workaround, and does not say that real Windows is untested.

## Not proven

- Real Windows, and the old against the new exit record text with live agents. Both checks follow after the draft PR; `docs/BACKLOG.md` then needs their results.

## Pitfalls & Lessons

- Docs that say "not yet proven" go stale as soon as the check has run. When the check follows after the docs plan, update them in the same PR.
