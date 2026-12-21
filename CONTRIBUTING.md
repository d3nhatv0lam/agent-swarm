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

## Branches & Commits

- Use descriptive Conventional Branch names without version numbers, such as `feat/<slug>`, `fix/<slug>`, or `docs/<slug>`.
- Use Conventional Commits for commit messages (for example, `feat(cli): ...`, `fix(hooks): ...`, `docs(readme): ...`).
- Keep pull requests focused on one change and include tests for behavior changes.

## Community Translations

`README.md` in English is the canonical documentation. Community translations are welcome:

1. Add translated files under `docs/i18n/README.<lang>.md` using standard BCP 47 language tags (for example, `docs/i18n/README.vi.md` or `docs/i18n/README.ja.md`).
2. Keep CLI commands, flags, file paths, and JSON keys verbatim from the English `README.md`.
3. Add a note at the top of the translated file linking back to the canonical `README.md`.
4. Open a pull request with `docs(i18n): add <lang> README translation`.

## License

By contributing to `agent-swarm`, you agree that your contributions will be licensed under the [Apache License 2.0](LICENSE).
