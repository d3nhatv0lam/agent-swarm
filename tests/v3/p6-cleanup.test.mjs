import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LOCK_BUSY_EXIT, isPidAlive } from "../../scripts/lib/lock.mjs";
import { getDeadPid } from "./helpers.mjs";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

const ENTRY_POINTS = [
  "scripts/swarm.mjs",
  "scripts/hook-agy.mjs",
  "scripts/hook-claude.mjs",
  "scripts/hook-codex.mjs",
  "scripts/install.mjs",
  "scripts/self-update.mjs",
  "scripts/sync-adapters.mjs",
  "scripts/hook-probe.mjs",
  "scripts/hook-selftest.mjs"
];

function walkMjs(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkMjs(full));
    else if (full.endsWith(".mjs")) out.push(path.relative(REPO_ROOT, full).replace(/\\/g, "/"));
  }
  return out.sort();
}

test("P6a: every scripts/**/*.mjs file is statically reachable from an entry point (no orphans)", () => {
  const seen = new Set();
  const queue = [...ENTRY_POINTS];
  while (queue.length > 0) {
    const rel = queue.shift();
    if (seen.has(rel)) continue;
    const abs = path.join(REPO_ROOT, rel);
    assert.equal(fs.existsSync(abs), true, `missing entry/import: ${rel}`);
    seen.add(rel);
    const src = fs.readFileSync(abs, "utf8");
    for (const m of src.matchAll(/(?:import\s+(?:[\s\S]*?from\s+)?|import\s*\(\s*)["'](\.[^"']+)["']/g)) {
      const next = path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1]));
      if (!seen.has(next)) queue.push(next);
    }
  }
  const allScripts = walkMjs(path.join(REPO_ROOT, "scripts"));
  const orphans = allScripts.filter((f) => !seen.has(f));
  assert.deepEqual(orphans, [], `orphan scripts found: ${orphans.join(", ")}`);
});

test("P6a: isPidAlive and LOCK_BUSY_EXIT live in lock.mjs", () => {
  assert.equal(LOCK_BUSY_EXIT, 73);
  assert.equal(isPidAlive(process.pid), true);
  assert.equal(isPidAlive(0), false);
  assert.equal(isPidAlive(-1), false);
  assert.equal(isPidAlive(null), false);
  assert.equal(isPidAlive(getDeadPid()), false);
});

test("P6a: no TIER_ or fast-executor references remain in active prompts, rules, scripts, or models.json", () => {
  const dirs = ["agents", "rules", "skills", "scripts"];
  const scanned = ["models.json"];
  const walk = (d) => {
    for (const e of fs.readdirSync(path.join(REPO_ROOT, d), { withFileTypes: true })) {
      const rel = path.posix.join(d, e.name);
      if (e.isDirectory()) walk(rel);
      else if (rel !== "scripts/schemas/models.schema.json") scanned.push(rel);
    }
  };
  for (const d of dirs) walk(d);

  for (const rel of scanned) {
    let raw = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
    // The installer must name the retired agent once, to delete it on upgrade.
    if (rel === "scripts/sync-adapters.mjs") raw = raw.replace('const RETIRED_AGENT = "fast-executor";\n', "");
    assert.doesNotMatch(raw, /\bTIER_(?:1_FRONTIER|2_SPECIALIST|2_REVIEWER|3_FAST_CHEAP)\b/, `${rel} contains TIER_`);
    assert.doesNotMatch(raw, /\bfast-executor\b/, `${rel} contains fast-executor`);
  }
});

test("P6a: scripts/lib/*.mjs never imports upward from ./cmd/ (1-way DAG layering)", () => {
  const libDir = path.join(REPO_ROOT, "scripts", "lib");
  const libFiles = fs.readdirSync(libDir).filter((f) => f.endsWith(".mjs")).sort();
  for (const file of libFiles) {
    const src = fs.readFileSync(path.join(libDir, file), "utf8");
    assert.doesNotMatch(src, /from\s+["']\.\/cmd\//, `scripts/lib/${file} must not import from ./cmd/`);
  }
});
