Outcome: closed
Run: 02-init-20261227T040317Z
Base: 9cd76fadfd70b8b706072f40c113123ed6b4c883

# Handover: 2026-12-27-project-init / 02-init

## Summary

- **Spec-Id:** `2026-12-27-project-init`
- **Plan-Id:** `02-init`
- **Branch:** `feat/project-init`
- **Status:** `d3n-swarm init` asks for the test command, `autonomy` and sharing, shows a preview, writes three files after one confirmation, and lists what is still missing. The installer and the refusal of `start` name it.

## Completed (with proof)

- AC-1 to AC-8: `scripts/lib/cmd/init.mjs`, `scripts/lib/test-command.mjs`, `scripts/lib/gitignore.mjs`, `scripts/swarm.mjs` — `tests/v3/init.test.mjs`
- AC-9: `spec/config.example.jsonc` — `tests/v3/config-example.test.mjs`
- AC-10: `scripts/install.mjs` — `tests/v3/install-next.test.mjs`
- Whole suite: `npm test` -> exit 0 (Linux, Node 26). By hand in an empty Python project: with a terminal, a second time, and without a terminal.
- Live, after close: one Claude Code session (Sonnet) in a new Python project that was set up only with this installer and `init`. It planned, ran and closed one small plan with both reviews in 4 minutes (1.18 USD). No command was refused; the hook twice stopped a reviewer from reading a verdict, as intended.
- Docs: `README.md`, `CHANGELOG.md`, `spec/SWARM_SPEC.md`, `docs/BACKLOG.md`

## Frozen Contracts & Invariants

- INV-03: `init` never runs a command that it found or that was typed, and writes nothing without a yes at `Write`.
- C-06 to C-08. The place for `skill add` is the comment after the writes in `scripts/lib/cmd/init.mjs`.

## Known Gaps & Deferred

- Windows and macOS were not tried by hand; CI runs the suite there where it is configured.
- A git identity that is set only in the system config is listed as missing, because the git helper ignores that config.
- With a broader own rule such as `*.json`, a shared config stays ignored and `init` does not say so.
- The installer can advise `git init` in a repository that git refuses for its owner. Doing it is harmless.
- A detached HEAD is not listed; `start` refuses it with its own message.
- Timing tests of `tests/v3/powershell-tool.test.mjs` (limit 100 ms) now fail more often in a whole local run: in two alternating pairs of runs the base of plan 01 missed none and this branch missed some each time, by 2 to 50 ms. No module of the hook changed, and the file alone is as fast as at the base, so the likely cause is that the new test files run at the same time. The limits were not raised. Run that file alone when it is red.

## Pitfalls & Lessons

- A preview that is a plain set difference hides a changed order. In `.gitignore` the order decides, so the human confirmed something else than what was written.
- Workers who run only their own tests miss the repo-wide rules (`seams`, `proc-lock`). Name those files in the brief of every new command.

## Next Exact Action

A human reviews the draft PR.
