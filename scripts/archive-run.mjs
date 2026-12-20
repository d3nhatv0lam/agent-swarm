#!/usr/bin/env node
/**
 * archive-run: moves a CLOSED swarm run into .swarm/runs/ (AC-1, C-11, Contract 2).
 * Usage: node scripts/archive-run.mjs [--repo <dir>] [--json] [--dry-run]
 * Exit: 0 archived · 2 refused (missing/ACTIVE/not CLOSED/symlink/outside runs) · 1 usage or rename failure.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { relativeTo, toPosix } from "./lib/glob.mjs";
import { PLAN_ID_RE, TASK_ID_RE } from "./lib/plan.mjs";
import { ACTIVE_LINE, CLOSED_LINE, extractSourcePlan, resolveSwarmDir } from "./lib/state.mjs";

export const ARCHIVE_ENTRIES = Object.freeze([
  "SHARED_MEMORY.md",
  "roles.json",
  "inbox.md",
  "CHECKPOINT.md",
  "lessons.draft.md",
  ".hook-sessions.json",
  "reviews",
  "artifacts",
  "handovers"
]);

const MAX_CANDIDATES = 99;
const TASK_PLAN_RE = /^docs\/tasks\/([^/]+)\/plans\/([^/]+)\.md$/;

function lstatOrNull(target) {
  try {
    return fs.lstatSync(target);
  } catch (err) {
    if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) {
      return null;
    }
    throw err;
  }
}

function readTextOrNull(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function formatStamp(now) {
  const d = now instanceof Date ? now : new Date(now);
  const pad = (n, len = 2) => String(n).padStart(len, "0");
  return `${pad(d.getFullYear(), 4)}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

function slugifyBasename(posix) {
  const base = path.posix.basename(posix).replace(/\.md$/i, "");
  const slug = base
    .toLowerCase()
    .replace(/[^a-z0-9.-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 64);
  return slug || "run";
}

function computeDestinationBase(memory, now) {
  const stamp = formatStamp(now);
  const sp = extractSourcePlan(memory);
  if (sp === null) {
    return `runs/_adhoc/run-${stamp}`;
  }
  const posix = toPosix(sp);
  const m = posix.match(TASK_PLAN_RE);
  if (m && TASK_ID_RE.test(m[1]) && PLAN_ID_RE.test(m[2])) {
    return `runs/${m[1]}/${m[2]}-${stamp}`;
  }
  return `runs/_adhoc/${slugifyBasename(posix)}-${stamp}`;
}

function candidateRel(baseRel, n) {
  return n === 1 ? baseRel : `${baseRel}-${n}`;
}

function partitionEntries(swarmDir) {
  const present = [];
  const skipped = [];
  for (const entry of ARCHIVE_ENTRIES) {
    if (lstatOrNull(path.join(swarmDir, entry)) !== null) {
      present.push(entry);
    } else {
      skipped.push(entry);
    }
  }
  return { present, skipped };
}

function tryComputeSkipped(swarmDir) {
  try {
    const st = lstatOrNull(swarmDir);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) return [];
    return partitionEntries(swarmDir).skipped;
  } catch {
    return [];
  }
}

function findSymlinkInTree(dirPath, relPrefix) {
  const names = fs.readdirSync(dirPath).sort();
  for (const name of names) {
    const childPath = path.join(dirPath, name);
    const childRel = `${relPrefix}/${name}`;
    const st = fs.lstatSync(childPath);
    if (st.isSymbolicLink()) {
      return `.swarm/${toPosix(childRel)}`;
    }
    if (st.isDirectory()) {
      const hit = findSymlinkInTree(childPath, childRel);
      if (hit !== null) return hit;
    }
  }
  return null;
}

function findSymlink(swarmDir, entries) {
  const swarmStat = lstatOrNull(swarmDir);
  if (swarmStat && swarmStat.isSymbolicLink()) {
    return ".swarm";
  }
  const runsStat = lstatOrNull(path.join(swarmDir, "runs"));
  if (runsStat && runsStat.isSymbolicLink()) {
    return ".swarm/runs";
  }
  for (const entry of entries) {
    const entryPath = path.join(swarmDir, entry);
    const st = lstatOrNull(entryPath);
    if (!st) continue;
    if (st.isSymbolicLink()) {
      return `.swarm/${toPosix(entry)}`;
    }
    if (st.isDirectory()) {
      const hit = findSymlinkInTree(entryPath, entry);
      if (hit !== null) return hit;
    }
  }
  return null;
}

function isParentContained(parentDir, runsDir, { mustExist = false } = {}) {
  if (relativeTo(parentDir, runsDir) === null) return false;
  const runsStat = lstatOrNull(runsDir);
  if (!runsStat) return !mustExist;
  if (runsStat.isSymbolicLink() || !runsStat.isDirectory()) return false;
  let realRuns;
  try {
    realRuns = fs.realpathSync.native(runsDir);
  } catch {
    return false;
  }
  const parentStat = lstatOrNull(parentDir);
  if (!parentStat) return !mustExist;
  let realParent;
  try {
    realParent = fs.realpathSync.native(parentDir);
  } catch {
    return false;
  }
  return relativeTo(realParent, realRuns) !== null;
}

function inspectArchive(repoRoot, now) {
  const swarmDir = resolveSwarmDir(repoRoot);
  const memory = readTextOrNull(path.join(swarmDir, "SHARED_MEMORY.md"));
  if (memory === null) {
    return {
      ok: false,
      swarmDir,
      present: [],
      skipped: tryComputeSkipped(swarmDir),
      baseRel: null,
      reason: "missing .swarm/SHARED_MEMORY.md"
    };
  }
  if (ACTIVE_LINE.test(memory)) {
    return {
      ok: false,
      swarmDir,
      present: [],
      skipped: tryComputeSkipped(swarmDir),
      baseRel: null,
      reason: "run is ACTIVE"
    };
  }
  if (!CLOSED_LINE.test(memory)) {
    return {
      ok: false,
      swarmDir,
      present: [],
      skipped: tryComputeSkipped(swarmDir),
      baseRel: null,
      reason: "run is not CLOSED"
    };
  }

  const swarmStat = lstatOrNull(swarmDir);
  if (swarmStat && swarmStat.isSymbolicLink()) {
    return {
      ok: false,
      swarmDir,
      present: [],
      skipped: [],
      baseRel: null,
      reason: "symlink or junction: .swarm"
    };
  }

  const { present, skipped } = partitionEntries(swarmDir);
  const symlinkHit = findSymlink(swarmDir, present);
  if (symlinkHit !== null) {
    return {
      ok: false,
      swarmDir,
      present: [],
      skipped,
      baseRel: null,
      reason: `symlink or junction: ${symlinkHit}`
    };
  }

  const baseRel = computeDestinationBase(memory, now);
  const runsDir = path.join(swarmDir, "runs");
  const parentDir = path.dirname(path.join(swarmDir, baseRel));
  if (!isParentContained(parentDir, runsDir, { mustExist: false })) {
    return {
      ok: false,
      swarmDir,
      present: [],
      skipped,
      baseRel: null,
      reason: "destination outside .swarm/runs"
    };
  }

  return { ok: true, swarmDir, present, skipped, baseRel, reason: null };
}

function findFreeCandidate(swarmDir, baseRel) {
  for (let n = 1; n <= MAX_CANDIDATES; n++) {
    const rel = candidateRel(baseRel, n);
    if (!fs.existsSync(path.join(swarmDir, rel))) {
      return rel;
    }
  }
  return null;
}

/**
 * Plans an archive without touching the filesystem.
 * @returns {{ ok: boolean, destination: string|null, entries: string[], reason: string|null }}
 */
export function planArchive(repoRoot, { now = new Date() } = {}) {
  const info = inspectArchive(repoRoot, now);
  if (!info.ok) {
    return { ok: false, destination: null, entries: [], reason: info.reason };
  }
  const cand = findFreeCandidate(info.swarmDir, info.baseRel);
  if (cand === null) {
    return {
      ok: false,
      destination: null,
      entries: [],
      reason: `rename failed: ${info.baseRel} (EEXIST)`
    };
  }
  return {
    ok: true,
    destination: `.swarm/${toPosix(cand)}`,
    entries: info.present,
    reason: null
  };
}

/**
 * Moves a CLOSED run's ARCHIVE_ENTRIES into .swarm/runs/ with symlink scan and rollback.
 * @returns {{ ok: boolean, destination: string|null, moved: string[], skipped: string[], reason: string|null }}
 */
export function archiveRun(repoRoot, { now = new Date(), dryRun = false, renameSync = fs.renameSync } = {}) {
  const info = inspectArchive(repoRoot, now);
  if (!info.ok) {
    return { ok: false, destination: null, moved: [], skipped: info.skipped, reason: info.reason };
  }

  if (dryRun) {
    const cand = findFreeCandidate(info.swarmDir, info.baseRel);
    if (cand === null) {
      return {
        ok: false,
        destination: null,
        moved: [],
        skipped: info.skipped,
        reason: `rename failed: ${info.baseRel} (EEXIST)`
      };
    }
    return {
      ok: true,
      destination: `.swarm/${toPosix(cand)}`,
      moved: info.present,
      skipped: info.skipped,
      reason: null
    };
  }

  const runsDir = path.join(info.swarmDir, "runs");
  const parentDir = path.dirname(path.join(info.swarmDir, info.baseRel));
  fs.mkdirSync(parentDir, { recursive: true });
  if (!isParentContained(parentDir, runsDir, { mustExist: true })) {
    return {
      ok: false,
      destination: null,
      moved: [],
      skipped: info.skipped,
      reason: "destination outside .swarm/runs"
    };
  }

  let chosenRel = null;
  let leaf = null;
  for (let n = 1; n <= MAX_CANDIDATES; n++) {
    const rel = candidateRel(info.baseRel, n);
    const dir = path.join(info.swarmDir, rel);
    try {
      fs.mkdirSync(dir);
      chosenRel = rel;
      leaf = dir;
      break;
    } catch (err) {
      if (err && err.code === "EEXIST") continue;
      throw err;
    }
  }
  if (chosenRel === null) {
    return {
      ok: false,
      destination: null,
      moved: [],
      skipped: info.skipped,
      reason: `rename failed: ${info.baseRel} (EEXIST)`
    };
  }

  const moved = [];
  for (const entry of info.present) {
    try {
      renameSync(path.join(info.swarmDir, entry), path.join(leaf, entry));
      moved.push(entry);
    } catch (err) {
      let rollbackIncomplete = false;
      const stillInLeaf = [];
      for (let i = moved.length - 1; i >= 0; i--) {
        const prev = moved[i];
        try {
          renameSync(path.join(leaf, prev), path.join(info.swarmDir, prev));
        } catch {
          rollbackIncomplete = true;
          stillInLeaf.push(prev);
        }
      }
      stillInLeaf.reverse();
      try {
        fs.rmdirSync(leaf);
      } catch {}
      const code = err?.code ?? "ERR";
      const suffix = rollbackIncomplete ? "; rollback incomplete" : "";
      return {
        ok: false,
        destination: null,
        moved: stillInLeaf,
        skipped: info.skipped,
        reason: `rename failed: ${entry} (${code})${suffix}`
      };
    }
  }

  return {
    ok: true,
    destination: `.swarm/${toPosix(chosenRel)}`,
    moved,
    skipped: info.skipped,
    reason: null
  };
}

function parseArgs(argv) {
  let repo = null;
  let json = false;
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") {
      json = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--repo") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) return { error: "Missing value for --repo" };
      repo = next;
      i++;
    } else {
      return { error: `Unknown argument "${arg}"` };
    }
  }
  return { repo, json, dryRun, error: null };
}

export function runCli(argv = process.argv.slice(2), { stdout = process.stdout, stderr = process.stderr } = {}) {
  const parsed = parseArgs(argv);
  if (parsed.error) {
    stderr.write(`Usage: archive-run [--repo <dir>] [--json] [--dry-run] (${parsed.error})\n`);
    return 1;
  }
  const repoRoot = path.resolve(parsed.repo ?? process.cwd());
  const result = archiveRun(repoRoot, { dryRun: parsed.dryRun });
  if (parsed.json) {
    stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else if (result.ok && parsed.dryRun) {
    const lines = [`would archive ${result.moved.length} entries to ${result.destination}`];
    for (const entry of result.moved) {
      lines.push(`- ${entry}`);
    }
    stdout.write(`${lines.join("\n")}\n`);
  } else if (result.ok) {
    stdout.write(`archived ${result.moved.length} entries to ${result.destination}\n`);
  } else {
    stderr.write(`archive-run: ${result.reason}\n`);
  }
  if (result.ok) return 0;
  if (typeof result.reason === "string" && result.reason.startsWith("rename failed:")) return 1;
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  process.exitCode = runCli();
}
