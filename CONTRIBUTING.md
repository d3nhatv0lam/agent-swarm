# Contributing to agent-swarm

Thanks for taking the time to contribute.

## Prerequisites

- Node.js `>= 22` (the `d3n-swarm` runtime CLI and hooks have zero dependencies; the interactive installer uses `@clack/prompts`)
- Git

## Local Setup & Tests

```bash
git clone https://github.com/d3nhatv0lam/agent-swarm.git
cd agent-swarm
npm install
npm test
```

Run the full test suite before opening a pull request. Existing tests check architectural invariants (including `scripts/lib/hook-rules.mjs` line budget, seam isolation in `tests/v3/seams.test.mjs`, and README contracts in `tests/doc-contracts.test.mjs`).

## Testing Codex CLI and Generic

The maintainer can run only Antigravity and Claude Code, so reports from Codex CLI and other agents are very welcome, also when something fails. Use a scratch repository without private code.

1. Install for the harness: `npx @d3nhatv0lam/agent-swarm --local --harness codex --shim-dir ~/.local/bin -y` (or `--harness generic`).
2. **Codex CLI only:** from a clone of this repository, run `node scripts/hook-selftest.mjs --harness codex --repo <scratch repo> --action enable` and follow the guide it prints. It records real hook data, cleans it, and restores your hook config. Read the cleaned file before you share it.
3. Ask the agent to run a small plan with `agent-swarm`. Check that:
   - the agent uses `d3n-swarm` for every step and reaches `close`;
   - with Codex CLI, an edit outside a task's files and a `git push` to `main` are refused during the run (use a local bare repository as the remote);
   - the reviewers write their verdicts, and a failed review is handled as `agents/orchestrator.md` says.
4. Open an issue with the agent's name and version, your operating system, the model, what worked, and what did not. Remove paths, names and tokens first.

## Branches & Commits

- Use descriptive Conventional Branch names without version numbers, such as `feat/<slug>`, `fix/<slug>`, or `docs/<slug>`.
- Use Conventional Commits for commit messages (for example, `feat(cli): ...`, `fix(hooks): ...`, `docs(readme): ...`).
- Keep pull requests focused on one change and include tests for behavior changes.

## Releasing (maintainers)

Pushing a version tag runs `.github/workflows/release.yml`, which tests the commit and stages the package on npm. Nothing is public until a maintainer approves it with 2FA. The workflow needs an npm trusted publisher for `release.yml` that allows only `npm stage publish`. npm expires a new trusted publisher that has no successful publish within 2 days, so create it on the day of the first release.

1. In a pull request, run `npm version X.Y.Z --no-git-tag-version`. Then update `plugin.json`, the `README.md` badge and pinned install command, and `CHANGELOG.md`: move the `[Unreleased]` entries into a new dated section and keep the `## [Unreleased]` heading above it. Run `npm test`.
2. After the merge, tag the updated `main` and push only that tag. Never use `git push --tags`.

   ```bash
   git switch main && git pull --ff-only
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```

3. When the workflow passes, confirm that the run is for the tag you pushed and that its commit is on `main`. Then inspect the staged version on npmjs.com and approve it with 2FA.

If `Check tag` or the tests fail, nothing was staged. If `Stage on npm` fails, check the package's staged versions on npm before re-running, because the upload may have succeeded.

- **`Check tag` failed because the wrong commit or version was tagged:** delete the tag with `git tag -d vX.Y.Z` and `git push origin :refs/tags/vX.Y.Z`, then tag the correct commit.
- **Temporary failure, or a missing or expired trusted publisher, with nothing staged:** fix the cause and re-run the failed job.
- **Code failure:** fix it in a pull request and release a new patch version. Do not move a tag that passed `Check tag`.

If the staged package is wrong, reject it on npm and release a new patch version. If a bad version is already public, run `npm deprecate` on it and release a patch.

## Finished Specs

Commit `docs/specs/<spec-id>/` while its plans run, because `spec worktree` and `verify-merge` read the committed files. Before a release, remove `plans/` and `spec.json` of finished specs and keep `design.md` and `contracts.md`. First move every open point from the handovers to `docs/BACKLOG.md`. The `2026-12-20-agent-swarm-v3.0` spec stays, because tests read it.

## Community Translations

`README.md` in English is the canonical documentation. Community translations are welcome:

1. Add translated files under `docs/i18n/README.<lang>.md` using standard BCP 47 language tags (for example, `docs/i18n/README.vi.md` or `docs/i18n/README.ja.md`).
2. Keep CLI commands, flags, file paths, and JSON keys verbatim from the English `README.md`.
3. Add a note at the top of the translated file linking back to the canonical `README.md`.
4. Open a pull request with `docs(i18n): add <lang> README translation`.

## License

By contributing to `agent-swarm`, you agree that your contributions will be licensed under the [Apache License 2.0](LICENSE).
