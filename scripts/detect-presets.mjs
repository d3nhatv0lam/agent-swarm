#!/usr/bin/env node
/**
 * Ecosystem preset loader, repository detector, and multi-preset merger (D5).
 * Scans up to depth 3 (skipping build/vendor/governance dirs) so polyglot repos
 * merge cleanly and an embedded `.agents/plugins/agent-swarm/package.json` never false-triggers Node.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { matchesAny, toPosix } from "./lib/glob.mjs";

const DEFAULT_PRESETS_DIR = fileURLToPath(new URL("../presets", import.meta.url));
const SKIP_DIRS = new Set([
  ".git",
  ".swarm",
  ".agents",
  ".agent",
  ".claude",
  ".codex",
  "node_modules",
  "bin",
  "obj",
  "target",
  "dist",
  "build",
  "vendor",
  ".venv",
  "venv",
  "__pycache__"
]);

const cache = new Map();

export const EMPTY_PRESET_CONFIG = Object.freeze({
  presets: [],
  serialize: false,
  heavyPatterns: [],
  safeFlags: {},
  uiGlobs: []
});

export function loadPresets(presetsDir = DEFAULT_PRESETS_DIR) {
  const dir = path.resolve(presetsDir);
  if (cache.has(dir)) return cache.get(dir);
  const map = new Map();
  let entries = [];
  try {
    entries = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  } catch {
    return map;
  }
  for (const file of entries) {
    try {
      const preset = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
      if (typeof preset?.name === "string") map.set(preset.name, preset);
    } catch {}
  }
  cache.set(dir, map);
  return map;
}

export function scanRepoFiles(repoRoot, maxDepth = 3) {
  const found = [];
  function walk(dir, relPrefix, depth) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (depth < maxDepth) walk(path.join(dir, entry.name), rel, depth + 1);
      } else {
        found.push(toPosix(rel));
      }
    }
  }
  walk(repoRoot, "", 0);
  return found;
}

function matchesPreset(relFiles, preset) {
  const files = new Set((preset.detect?.files ?? []).map((f) => f.toLowerCase()));
  const globs = preset.detect?.globs ?? [];
  return relFiles.some((rel) => {
    const base = path.posix.basename(rel).toLowerCase();
    return files.has(rel.toLowerCase()) || files.has(base) || matchesAny(rel, globs, { caseInsensitive: true });
  });
}

export function detectPresetNames(repoRoot, { presetsDir = DEFAULT_PRESETS_DIR } = {}) {
  const presets = loadPresets(presetsDir);
  const relFiles = scanRepoFiles(repoRoot);
  if (relFiles.length === 0) return [];
  return [...presets.values()].filter((p) => matchesPreset(relFiles, p)).map((p) => p.name);
}

export function resolvePresetConfig(repoRoot, overrides = {}, { presetsDir = DEFAULT_PRESETS_DIR } = {}) {
  const all = loadPresets(presetsDir);
  const names = Array.isArray(overrides?.presets)
    ? overrides.presets.filter((n) => typeof n === "string")
    : detectPresetNames(repoRoot, { presetsDir });
  const selected = names.map((n) => all.get(n)).filter(Boolean);

  const serialize =
    typeof overrides?.serialize === "boolean"
      ? overrides.serialize
      : selected.some((p) => p.serialize !== false);
  const baseHeavy = selected.filter((p) => p.serialize !== false).flatMap((p) => p.heavyPatterns ?? []);
  const heavyPatterns = [
    ...new Set([
      ...(Array.isArray(overrides?.heavyPatterns) ? overrides.heavyPatterns : baseHeavy),
      ...(Array.isArray(overrides?.extraHeavyPatterns) ? overrides.extraHeavyPatterns : [])
    ].filter((x) => typeof x === "string"))
  ];
  const safeFlags = {
    ...Object.fromEntries(selected.map((p) => [p.name, p.safeFlags ?? {}])),
    ...(overrides?.safeFlags && typeof overrides.safeFlags === "object" ? overrides.safeFlags : {})
  };
  const uiGlobs = [
    ...new Set([
      ...selected.flatMap((p) => p.uiGlobs ?? []),
      ...(Array.isArray(overrides?.uiGlobs) ? overrides.uiGlobs.filter((x) => typeof x === "string") : [])
    ])
  ];
  return { presets: names, serialize, heavyPatterns, safeFlags, uiGlobs };
}

export function runCli(argv = process.argv.slice(2)) {
  const repoIdx = argv.indexOf("--repo");
  const repoRoot = path.resolve(repoIdx !== -1 && argv[repoIdx + 1] ? argv[repoIdx + 1] : process.cwd());
  const write = argv.includes("--write");
  const cfgPath = path.join(repoRoot, ".swarm", "swarm.config.json");
  let existing = {};
  try {
    existing = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  } catch {}
  const resolved = resolvePresetConfig(repoRoot, existing);
  const persisted = {
    ...existing,
    presets: resolved.presets,
    serialize: resolved.serialize,
    safeFlags: resolved.safeFlags,
    uiGlobs: resolved.uiGlobs
  };
  if (write) {
    fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
    fs.writeFileSync(cfgPath, `${JSON.stringify(persisted, null, 2)}\n`, "utf8");
  }
  process.stdout.write(`${JSON.stringify({ ...persisted, heavyPatterns: resolved.heavyPatterns }, null, 2)}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  runCli();
}
