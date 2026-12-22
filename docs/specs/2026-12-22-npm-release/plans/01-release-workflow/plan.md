# Plan: Stage npm releases from version tags

## Plan Metadata

- Spec-Folder: `docs/specs/2026-12-22-npm-release`
- Depends-On: None
- Parallel-Group: None
- Inherited-Invariants: None

## Objective

Let the maintainer release by pushing a version tag and approving the staged package on npm, with no publishing token in GitHub.

## Acceptance Criteria

- [ ] AC-1 [ADDED] Only a pushed `vX.Y.Z` tag starts the release workflow.
- [ ] AC-2 [ADDED] A tag that differs from the `package.json` version, or a commit not on `main`, fails before the test and stage jobs.
- [ ] AC-3 [ADDED] The package is staged only after the existing CI jobs pass.
- [ ] AC-4 [ADDED] Only the stage job has `id-token: write`; it uses no npm token and installs no dependencies. Release actions are pinned to commit SHAs.
- [ ] AC-5 [MODIFIED] The metadata test covers `package.json`, `package-lock.json`, `plugin.json`, `README.md` and `CHANGELOG.md` without a hard-coded version.
- [ ] AC-6 [ADDED] `CONTRIBUTING.md` explains the version bump, tag, approval and failed releases.

## Scope / Lanes

- `.github/workflows/release.yml` — code-agent (workflow)
- `.github/workflows/ci.yml` — code-agent (workflow)
- `CONTRIBUTING.md` — docs-agent (guide)
- `tests/release.test.mjs` — test-agent (tests)

## Contracts

### C-01 — `.github/workflows/release.yml` [ADDED]

```yaml
name: Release

on:
  push:
    tags:
      - "v[0-9]+.[0-9]+.[0-9]+"

permissions:
  contents: read

concurrency:
  group: npm-release
  cancel-in-progress: false

jobs:
  check:
    name: Check tag
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          fetch-depth: 0
          persist-credentials: false
      - name: Tag matches package.json
        run: test "$GITHUB_REF_NAME" = "v$(node -p "require('./package.json').version")"
      - name: Commit is on main
        run: git merge-base --is-ancestor HEAD origin/main

  test:
    needs: check
    uses: ./.github/workflows/ci.yml

  stage:
    name: Stage on npm
    needs: [check, test]
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: "24"
          registry-url: "https://registry.npmjs.org"
          package-manager-cache: false
      - name: Stage package
        run: npm stage publish --ignore-scripts
```

- `npm stage publish` needs npm `>= 11.15.0`. Node 24 currently ships npm 11.21.3; Node 22 ships npm 10 and is too old.

### C-02 — `.github/workflows/ci.yml` [MODIFIED]

- Add `workflow_call:` under `on:`. Change nothing else.
- When called, `github.workflow` is the caller's name, so its concurrency group is `Release-refs/tags/vX.Y.Z`. That must stay different from `npm-release`, or the release would block or cancel itself.

### C-03 — Allowed edits in `tests/release.test.mjs`

- Replace the `0.1.0` literal with a plain `X.Y.Z` check and remove the version from the test title. Keep every other existing assertion.
- Allow entries under `## [Unreleased]`: the first dated heading after it must match the package version. Today the test requires that section to be empty, so no change can be logged between releases.
- Add checks for the two version fields in `package-lock.json` and the pinned install command in `README.md`.
- Compare `release.yml` with its full expected text, so any later edit must be repeated in the test on purpose. Read `ci.yml` as text; do not add a YAML dependency.

### C-04 — Release steps in `CONTRIBUTING.md`

1. In a PR, run `npm version X.Y.Z --no-git-tag-version`, then update `plugin.json`, the README badge and install command, and `CHANGELOG.md`: move the `[Unreleased]` entries into a new dated section and keep the `## [Unreleased]` heading above it. Run `npm test`.
2. After the merge, update local `main`, create tag `vX.Y.Z` and push only that tag. Never use `git push --tags`.
3. When the workflow passes, confirm that the run is for the tag you pushed and that its commit is on `main`. Then inspect the staged version on npmjs.com and approve it with 2FA.
4. If `check` or `test` fails, nothing was staged. If `stage` fails, check the staged versions on npm before re-running, because the upload may have succeeded:
   - `check` failed because the wrong commit or version was tagged: delete that tag locally and on origin, then tag the correct commit.
   - A temporary failure, or a missing or expired npm trusted publisher: fix the cause and re-run the failed job.
   - A code failure: fix it through a PR and release a new patch version. Do not move a tag that passed `check`.
5. If the staged package is wrong, reject it on npm and release a new patch version. If a bad version is already public, deprecate it and release a patch.

## Test Matrix

- TC-01: The only trigger is `push.tags` with the exact pattern; no branch, pull request or manual trigger.
- TC-02: `check` compares the tag with `package.json` and checks ancestry on `origin/main`; `test` needs `check`; `stage` needs both.
- TC-03: `test` calls `./.github/workflows/ci.yml`, which accepts `workflow_call` and keeps its pull request trigger.
- TC-04: `id-token: write` appears once, inside `stage`.
- TC-05: The release workflow contains no `NPM_TOKEN`, `NODE_AUTH_TOKEN`, `secrets.`, `npm ci` or `npm install`, and no direct `npm publish`.
- TC-06: Every external action in `release.yml` uses a 40-character SHA.
- TC-07: The two concurrency groups differ.
- TC-08: All five metadata sources agree. Changing any one of them in a scratch copy makes the test fail. Entries under `[Unreleased]` pass; a missing `[Unreleased]` heading or an older first dated heading fails.
- TC-09: `CONTRIBUTING.md` contains the bump, tag, approval and failure steps.
- Manual check before review: run both `check` commands in a scratch clone with a matching tag, a wrong tag and a commit outside `main`. Expect pass, fail, fail.

## Out of Scope

macOS and Windows runners, GitHub Releases, prereleases, and creating the npm trusted publisher, which is a maintainer step in `../../design.md`.

Closing protocol: the close requires a handover with Pitfalls & Lessons.

## Open Questions

None.
