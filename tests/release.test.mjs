import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

test("release metadata: package.json, plugin.json, CHANGELOG.md, and MIGRATION-v3.md are aligned at 3.0.0", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  const plugin = JSON.parse(fs.readFileSync(path.join(repoRoot, "plugin.json"), "utf8"));
  assert.equal(pkg.version, "3.0.0");
  assert.equal(plugin.version, pkg.version);

  const changelog = fs.readFileSync(path.join(repoRoot, "CHANGELOG.md"), "utf8").replace(/\r\n?/g, "\n");
  const m = changelog.match(/## \[Unreleased\]\s*\n+## \[([^\]]+)\] - \d{4}-\d{2}-\d{2}/);
  assert.ok(m, "CHANGELOG.md must have a dated release heading directly under ## [Unreleased]");
  assert.equal(m[1], pkg.version);

  const migration = fs.readFileSync(path.join(repoRoot, "docs", "MIGRATION-v3.md"), "utf8");
  for (const item of ["fast-executor", "SHARED_MEMORY.md", "run-locked.mjs", "detect-presets.mjs", "--profile", "byok"]) {
    assert.ok(migration.includes(item), `docs/MIGRATION-v3.md must mention removed item "${item}"`);
  }
});
