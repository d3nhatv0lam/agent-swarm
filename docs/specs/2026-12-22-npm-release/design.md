# Design: Release to npm from GitHub Actions

> Status: APPROVED (2026-12-22). Plan 01 was implemented directly, without a swarm run, so `spec status` still shows it as READY. The npm connection is unproven until the first release.

## Context

- `@d3nhatv0lam/agent-swarm@0.1.0` is on npm without provenance attestations. The repo has no release workflow.
- `.github/workflows/ci.yml` tests pull requests on Ubuntu with Node 22.
- `tests/release.test.mjs` checks that release metadata agrees, but hard-codes `0.1.0`.
- The registry also lists `0.0.0-stage`, the placeholder npm creates when a new package is staged.

## Goals & Non-Goals

### Goals
- One pushed version tag tests the code and stages that exact commit on npm.
- Nothing becomes public until the maintainer approves it with 2FA.
- No npm token is stored in GitHub.

### Non-Goals
- Publishing on every merge, choosing versions automatically, or creating GitHub Releases.
- Prerelease versions and dist-tags other than `latest`.

## Architecture

```text
version PR merged -> tag vX.Y.Z -> check -> test (ci.yml) -> stage -> maintainer approves with 2FA -> public
```

| Job | Does | Permissions |
|---|---|---|
| `check` | Tag equals `package.json` version; commit is on `main` | `contents: read` |
| `test` | Calls `ci.yml` | `contents: read` |
| `stage` | Runs `npm stage publish` | `contents: read`, `id-token: write` |

`stage` installs no dependencies, so no third-party package code runs beside the publishing identity.

## NFR & Data Scale

- N/A: one small package, released by hand-picked tags.

## Edge-Case Review (6 Dimensions)

- **Functional / Failure:** a failed job stages nothing and can be re-run. npm refuses a version that is already staged or published.
- **Data Scale / NFR:** N/A.
- **Architecture:** the release reuses `ci.yml`, so systems added there also guard releases.
- **Security:** OIDC instead of tokens; `id-token` in one job only; actions pinned to commit SHAs; human 2FA approval.
- **UI / UX:** N/A.
- **Verification Layer:** repository tests guard the workflow text. Only the first real release proves the npm connection.

## ADRs

### ADR-01 — Staged publishing instead of direct publishing
- **Context:** CI cannot provide 2FA. Approval could sit in a GitHub environment or on npm.
- **Decision:** CI runs `npm stage publish`; the maintainer approves on npm.
- **Trade-off:** One manual step per release. A compromised workflow can stage a version but cannot make it public.

### ADR-02 — A version tag starts the release
- **Context:** npm versions cannot be reused, and many merges change only docs.
- **Decision:** Release only on `vX.Y.Z` tags whose commit is on `main`.
- **Trade-off:** The maintainer bumps the version and pushes the tag. The old local `v2.1.0` tag would start nothing, because its commit has no release workflow. The `main` check prevents mistakes; it is not a security boundary, because a tagged commit runs its own copy of the workflow. The 2FA approval is the boundary.

## Maintainer setup

Do this on the day of the first release. npm expires a new trusted publisher that has no successful publish within 2 days, and the docs do not say whether staging alone counts, so approve the release within that time too.

1. On npmjs.com, open the package settings and add a GitHub Actions trusted publisher:
   - Organization or user: `d3nhatv0lam`
   - Repository: `agent-swarm`
   - Workflow filename: `release.yml`
   - Environment: empty
   - Allowed action: `npm stage publish` only
2. Confirm that 2FA is enabled on the npm account.
3. After the first successful release, set publishing access to "Require two-factor authentication and disallow tokens" and revoke unused publish tokens.

## Rollout

1. Merge plan 01. This publishes nothing.
2. Use the next real version as the first release, and do the setup above that day.
3. After approval, check the version, `latest` and provenance on npm, then install it in a clean directory.

## Follow-up

- **macOS and Windows CI:** the repo is public, so the disabled runners in `ci.yml` can be tried. First run them on a branch, then plan the fixes from real failures. Because releases reuse `ci.yml`, do not merge the wider matrix until it is green.

## Sources (read 2026-12-22)

- https://docs.npmjs.com/trusted-publishers
- https://docs.npmjs.com/staged-publishing
- https://docs.npmjs.com/cli/v11/commands/npm-stage

## Out of Scope

- `autonomy` and any change to `publish.mode`.
