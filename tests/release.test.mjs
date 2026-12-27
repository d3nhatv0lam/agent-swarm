import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), "utf8").replace(/\r\n?/g, "\n");

function checkChangelog(changelog, version) {
  const m = changelog.match(/^## \[Unreleased\]\s*\n(?:(?!## ).*\n)*## \[([^\]]+)\] - \d{4}-\d{2}-\d{2}/m);
  assert.ok(m, "CHANGELOG.md must have a dated release heading as the next section after ## [Unreleased]");
  assert.equal(m[1], version);
}

test("release metadata: package.json, package-lock.json, plugin.json, README.md, and CHANGELOG.md are aligned", () => {
  const pkg = JSON.parse(read("package.json"));
  const plugin = JSON.parse(read("plugin.json"));
  const lock = JSON.parse(read("package-lock.json"));
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.equal(plugin.version, pkg.version);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[""].version, pkg.version);

  checkChangelog(read("CHANGELOG.md"), pkg.version);

  const readme = read("README.md");
  assert.ok(readme.includes(`version-${pkg.version}-`), `README.md badge must match version ${pkg.version}`);
  const pins = [...readme.matchAll(/@d3nhatv0lam\/agent-swarm@(\d+\.\d+\.\d+)/g)].map((m) => m[1]);
  assert.ok(pins.length > 0, "README.md must show a pinned install command");
  assert.deepEqual([...new Set(pins)], [pkg.version]);
});

test("changelog check accepts Unreleased entries and rejects a missing heading or a different version", () => {
  const dated = "## [1.2.3] - 2026-01-02\n";
  checkChangelog(`## [Unreleased]\n\n${dated}`, "1.2.3");
  checkChangelog(`## [Unreleased]\n\n### Fixed\n- A fix.\n\n${dated}`, "1.2.3");
  assert.throws(() => checkChangelog(dated, "1.2.3"));
  assert.throws(() => checkChangelog(`## [Unreleased]\n\n## [1.2.2] - 2026-01-01\n${dated}`, "1.2.3"));
  assert.throws(() => checkChangelog(`## [Unreleased]\n\n## [1.2.3]\n${dated}`, "1.2.3"));
});

// Locked word for word: this file can publish to npm, so any edit must also be made here on purpose.
const RELEASE_WORKFLOW = `name: Release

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
`;

test("release workflow matches the reviewed text exactly", () => {
  assert.equal(read(".github/workflows/release.yml"), RELEASE_WORKFLOW);
});

test("CI can be called by the release workflow and cannot pass without running the tests", () => {
  const ci = read(".github/workflows/ci.yml");
  assert.match(ci, /^  workflow_call:$/m);
  assert.match(ci, /^  pull_request:$/m);
  assert.match(ci, /^permissions:\n  contents: read\n\n/m);
  const ALL = "tests/**/*.test.mjs";
  assert.ok(ci.includes(`\n        run: node --test --test-shard=\${{ matrix.shard }} "${ALL}"\n`), "CI must run every test file");
  // npm test runs the timing tests of powershell-tool alone, so that other files do not slow them down.
  const parts = JSON.parse(read("package.json")).scripts.test.split(" && ").map((part) => /^node --test "?([^"\s]+)"?$/.exec(part)[1]);
  const files = (pattern) => fs.globSync(pattern, { cwd: repoRoot }).map((file) => file.replaceAll("\\", "/"));
  assert.deepEqual(files(parts[1]), ["tests/v3/powershell-tool.test.mjs"]);
  assert.deepEqual(parts.flatMap(files).sort(), files(ALL).sort(), "npm test must run the same files as CI, each one once");
  assert.match(ci, /^    runs-on: \$\{\{ matrix\.os \}\}$/m);
  const shards = {};
  for (const [, os, shard] of ci.matchAll(/^ +- \{ os: (\S+), shard: (\S+) \}$/gm)) (shards[os] ??= []).push(shard);
  assert.deepEqual(Object.keys(shards), ["ubuntu-latest", "windows-latest"]);
  for (const [os, list] of Object.entries(shards)) {
    assert.deepEqual(list, list.map((_, i) => `${i + 1}/${list.length}`), `${os} must run every shard once`);
  }
  assert.doesNotMatch(ci, /continue-on-error|\bif:|: "?'?write/);
  // When called, this group becomes "Release-<ref>"; matching the release group would cancel or block the release.
  assert.match(ci, /^  group: \$\{\{ github\.workflow \}\}-\$\{\{ github\.ref \}\}$/m);
});

test("CONTRIBUTING.md documents the version bump, tag, approval, and failed releases", () => {
  const section = read("CONTRIBUTING.md").match(/^## Releasing \(maintainers\)\n([\s\S]*?)(?=^## )/m)?.[1] ?? "";
  for (const text of ["npm version X.Y.Z --no-git-tag-version", "git push origin vX.Y.Z", "approve it with 2FA", "check the package's staged versions on npm before re-running"]) {
    assert.ok(section.includes(text), `Releasing section must include: ${text}`);
  }
});
