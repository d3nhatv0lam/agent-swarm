#!/usr/bin/env node
/**
 * Controlled bundle promoter & portable bootstrap installer (`scripts/self-update.mjs`).
 * Promotes the 9 canonical bundle items plus `.installed-meta.json` to `--target global|local`
 * or `--dest <dir>` only when destination is isolated, swarm is not ACTIVE, bundle & symlinks
 * are intact, manifests are valid, and `node --test` passes.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { relativeTo } from "./lib/glob.mjs";
import { resolveRealPath } from "./lib/lanes.mjs";
import { ACTIVE_LINE } from "./lib/state.mjs";

export const BUNDLE_ITEMS = Object.freeze([
  "plugin.json",
  "hooks.json",
  "models.json",
  "agents",
  "presets",
  "rules",
  "scripts",
  "spec",
  "skills"
]);

const RETRYABLE_RENAME_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const COMMIT_40_RE = /^[0-9a-f]{40}$/i;

function isPlainObject(v) {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

function syncSleepMs(ms) {
  if (ms <= 0) return;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function renameWithRetry(fromPath, toPath, maxRetries = 3) {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(fromPath, toPath);
      return;
    } catch (err) {
      if (!RETRYABLE_RENAME_CODES.has(err?.code) || attempt >= maxRetries) {
        throw err;
      }
      syncSleepMs(50 * (attempt + 1));
    }
  }
}

/**
 * In-place tree sync fallback when Windows holds an active file-watcher handle
 * (e.g. Antigravity Language Server watching `~/.gemini/config/plugins/agent-swarm`)
 * that blocks top-level directory `renameSync` with EPERM/EBUSY/EACCES.
 */
function syncTreeInPlace(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  const srcEntries = fs.readdirSync(srcDir, { withFileTypes: true });
  const srcNames = new Set(srcEntries.map((e) => e.name));

  for (const existing of fs.readdirSync(dstDir, { withFileTypes: true })) {
    if (!srcNames.has(existing.name)) {
      fs.rmSync(path.join(dstDir, existing.name), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  }

  for (const entry of srcEntries) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      try {
        const dstStat = fs.lstatSync(dstPath);
        if (!dstStat.isDirectory() || dstStat.isSymbolicLink()) {
          fs.rmSync(dstPath, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
        }
      } catch (err) {
        if (err?.code !== "ENOENT") throw err;
      }
      syncTreeInPlace(srcPath, dstPath);
    } else {
      try {
        const dstStat = fs.lstatSync(dstPath);
        if (dstStat.isDirectory() && !dstStat.isSymbolicLink()) {
          fs.rmSync(dstPath, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
        } else if (dstStat.isSymbolicLink()) {
          try {
            fs.unlinkSync(dstPath);
          } catch (unlinkErr) {
            if (unlinkErr?.code === "EPERM" || unlinkErr?.code === "EISDIR") {
              fs.rmdirSync(dstPath);
            } else {
              throw unlinkErr;
            }
          }
        }
      } catch (err) {
        if (err?.code !== "ENOENT") throw err;
      }
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

export function defaultRunTests(repoRoot) {
  const r = spawnSync(process.execPath, ["--test"], {
    cwd: repoRoot,
    encoding: "utf8",
    windowsHide: true
  });
  return {
    ok: r.status === 0 && !r.error,
    status: r.status ?? 1,
    output: `${r.stdout ?? ""}${r.stderr ?? ""}`
  };
}

export function resolveInstallDest({
  repoRoot,
  projectRoot = null,
  target = "global",
  dest = null,
  homeDir = os.homedir()
} = {}) {
  if (dest !== null && dest !== undefined) {
    const trimmed = String(dest).trim();
    if (!trimmed) {
      throw new Error("Invalid empty --dest value");
    }
    return { target: "custom", dest: path.resolve(trimmed) };
  }
  if (target === "global") {
    return { target: "global", dest: path.join(homeDir, ".gemini", "config", "plugins", "agent-swarm") };
  }
  if (target === "local") {
    return {
      target: "local",
      dest: path.join(path.resolve(projectRoot ?? repoRoot ?? process.cwd()), ".agents", "plugins", "agent-swarm")
    };
  }
  throw new Error(`Invalid --target "${target}" (expected global or local)`);
}

function sameResolvedPath(a, b) {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function violatesRootBoundary(destReal, rootReal) {
  const rootInsideDest = relativeTo(rootReal, destReal);
  const destInsideRoot = relativeTo(destReal, rootReal);
  return (
    sameResolvedPath(destReal, rootReal) ||
    rootInsideDest !== null ||
    (destInsideRoot !== null && destInsideRoot.toLowerCase() !== ".agents/plugins/agent-swarm")
  );
}

function isInsideBundleItems(relTarget) {
  if (!relTarget) return false;
  const norm = process.platform === "win32" ? relTarget.toLowerCase() : relTarget;
  return BUNDLE_ITEMS.some((item) => norm === item || norm.startsWith(`${item}/`));
}

function inspectBundleTree(entryPath, repoReal, visitedDirs) {
  let lst;
  try {
    lst = fs.lstatSync(entryPath);
  } catch (err) {
    return `Missing or unreadable bundle entry "${entryPath}": ${err.code ?? err.message}`;
  }
  if (lst.isSymbolicLink()) {
    let realTarget;
    try {
      realTarget = fs.realpathSync.native(entryPath);
    } catch (err) {
      return `Dangling symlink in bundle "${entryPath}": ${err.code ?? err.message}`;
    }
    const relTarget = relativeTo(realTarget, repoReal);
    if (relTarget === null || !isInsideBundleItems(relTarget)) {
      return `Symlink in bundle escapes repoRoot or BUNDLE_ITEMS ("${entryPath}" -> "${realTarget}")`;
    }
    let targetStat;
    try {
      targetStat = fs.statSync(realTarget);
    } catch (err) {
      return `Broken symlink target in bundle "${entryPath}": ${err.code ?? err.message}`;
    }
    if (targetStat.isDirectory() && !visitedDirs.has(realTarget)) {
      visitedDirs.add(realTarget);
      for (const name of fs.readdirSync(realTarget)) {
        const nestedErr = inspectBundleTree(path.join(realTarget, name), repoReal, visitedDirs);
        if (nestedErr) return nestedErr;
      }
    }
    return null;
  }
  if (lst.isDirectory()) {
    let realDir;
    try {
      realDir = fs.realpathSync.native(entryPath);
    } catch (err) {
      return `Cannot resolve bundle directory "${entryPath}": ${err.code ?? err.message}`;
    }
    const relDir = relativeTo(realDir, repoReal);
    if (relDir === null || !isInsideBundleItems(relDir)) {
      return `Bundle directory resolves outside BUNDLE_ITEMS ("${entryPath}" -> "${realDir}")`;
    }
    if (visitedDirs.has(realDir)) return null;
    visitedDirs.add(realDir);
    for (const name of fs.readdirSync(entryPath)) {
      const nestedErr = inspectBundleTree(path.join(entryPath, name), repoReal, visitedDirs);
      if (nestedErr) return nestedErr;
    }
  }
  return null;
}

function checkNotActive(repoReal) {
  const memoryPath = path.join(repoReal, ".swarm", "SHARED_MEMORY.md");
  try {
    const memory = fs.readFileSync(memoryPath, "utf8");
    if (ACTIVE_LINE.test(memory)) {
      return "Cannot run self-update while .swarm/SHARED_MEMORY.md has Status: ACTIVE; close the swarm run first.";
    }
  } catch (err) {
    if (err?.code !== "ENOENT") {
      return `Cannot inspect .swarm/SHARED_MEMORY.md: ${err.code ?? err.message}`;
    }
  }
  return null;
}

function inspectBundle(repoReal) {
  const visitedDirs = new Set();
  for (const item of BUNDLE_ITEMS) {
    const itemPath = path.join(repoReal, item);
    const treeErr = inspectBundleTree(itemPath, repoReal, visitedDirs);
    if (treeErr) {
      return { ok: false, error: treeErr };
    }
  }
  return validateManifests(repoReal);
}

function validateManifests(repoReal) {
  let pluginObj = null;
  for (const name of ["plugin.json", "hooks.json", "models.json"]) {
    const filePath = path.join(repoReal, name);
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch (err) {
      return { ok: false, error: `Invalid JSON in ${name}: ${err.message}` };
    }
    if (!isPlainObject(parsed)) {
      return { ok: false, error: `${name} must contain a JSON object` };
    }
    if (name === "plugin.json") {
      if (typeof parsed.name !== "string" || !parsed.name.trim()) {
        return { ok: false, error: 'plugin.json must declare a non-empty string "name"' };
      }
      if (typeof parsed.version !== "string" || !parsed.version.trim()) {
        return { ok: false, error: 'plugin.json must declare a non-empty string "version"' };
      }
      pluginObj = parsed;
    }
  }
  return { ok: true, name: pluginObj.name.trim(), version: pluginObj.version.trim() };
}

function readGitProvenance(repoReal) {
  const rev = spawnSync("git", ["rev-parse", "--verify", "HEAD"], {
    cwd: repoReal,
    encoding: "utf8",
    windowsHide: true
  });
  const rawHead = rev.status === 0 && !rev.error ? rev.stdout.trim() : "";
  const gitCommit = COMMIT_40_RE.test(rawHead) ? rawHead.toLowerCase() : null;

  const st = spawnSync("git", ["status", "--porcelain"], {
    cwd: repoReal,
    encoding: "utf8",
    windowsHide: true
  });
  const gitDirty = st.status === 0 && !st.error ? st.stdout.trim().length > 0 : false;
  return { gitCommit, gitDirty };
}

export function promoteBundle({
  repoRoot = process.cwd(),
  projectRoot = null,
  target = "global",
  dest = null,
  dryRun = false,
  skipTests = false,
  homeDir = os.homedir(),
  runTests = defaultRunTests
} = {}) {
  const repoAbs = path.resolve(repoRoot);
  const repoReal = resolveRealPath(repoAbs);
  const hasProject = projectRoot !== null && projectRoot !== undefined;
  const projectReal = hasProject ? resolveRealPath(path.resolve(projectRoot)) : null;

  let resolved;
  try {
    resolved = resolveInstallDest({ repoRoot: repoReal, projectRoot: projectReal, target, dest, homeDir });
  } catch (err) {
    return {
      ok: false,
      dryRun: Boolean(dryRun),
      target: String(target ?? ""),
      repoRoot: repoReal,
      dest: "",
      version: null,
      gitCommit: null,
      gitDirty: false,
      testsRan: false,
      items: [],
      error: err.message
    };
  }

  const fail = (error, extra = {}) => ({
    ok: false,
    dryRun: Boolean(dryRun),
    target: resolved.target,
    repoRoot: repoReal,
    dest: resolved.dest,
    version: null,
    gitCommit: null,
    gitDirty: false,
    testsRan: false,
    items: [],
    error,
    ...extra
  });

  try {
    if (!fs.statSync(repoReal).isDirectory()) {
      return fail(`repoRoot "${repoReal}" is not a directory`);
    }
  } catch (err) {
    return fail(`Cannot access repoRoot "${repoReal}": ${err.code ?? err.message}`);
  }

  // Gate 1: Destination realpath boundary
  const destReal = resolveRealPath(resolved.dest);
  if (resolved.target === "local") {
    const localRootReal = projectReal ?? repoReal;
    if (relativeTo(destReal, localRootReal)?.toLowerCase() !== ".agents/plugins/agent-swarm") {
      return fail(
        `Destination "${resolved.dest}" (resolves to "${destReal}") violates local bundle boundary; expected ".agents/plugins/agent-swarm" inside "${localRootReal}".`
      );
    }
  }
  if (violatesRootBoundary(destReal, repoReal)) {
    return fail(
      `Destination "${resolved.dest}" (resolves to "${destReal}") violates repoRoot boundary; choose an external path or .agents/plugins/agent-swarm.`
    );
  }
  if (projectReal && violatesRootBoundary(destReal, projectReal)) {
    return fail(
      `Destination "${resolved.dest}" (resolves to "${destReal}") violates projectRoot boundary; choose an external path or .agents/plugins/agent-swarm.`
    );
  }

  // Gate 2: Active swarm lock
  const activeErr = checkNotActive(repoReal);
  if (activeErr) {
    return fail(activeErr);
  }
  if (projectReal && !sameResolvedPath(projectReal, repoReal)) {
    const projectActiveErr = checkNotActive(projectReal);
    if (projectActiveErr) {
      return fail(projectActiveErr);
    }
  }

  // Gate 3: Bundle & symlink integrity + manifest validation
  let manifests = inspectBundle(repoReal);
  if (!manifests.ok) {
    return fail(manifests.error);
  }
  let version = manifests.version;
  const { gitCommit, gitDirty } = readGitProvenance(repoReal);

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      target: resolved.target,
      repoRoot: repoReal,
      dest: resolved.dest,
      version,
      gitCommit,
      gitDirty,
      testsRan: false,
      items: [...BUNDLE_ITEMS],
      error: null
    };
  }

  // Gate 4: Full test suite verification (unless --skip-tests)
  let testsRan = false;
  if (!skipTests) {
    testsRan = true;
    const testRes = runTests(repoReal);
    if (!testRes?.ok) {
      return fail(`Test suite failed (exit ${testRes?.status ?? 1}); aborting bundle promotion.`, {
        version,
        gitCommit,
        gitDirty,
        testsRan: true
      });
    }
    const activeAfter = checkNotActive(repoReal);
    if (activeAfter) {
      return fail(activeAfter, { version, gitCommit, gitDirty, testsRan: true });
    }
    if (projectReal && !sameResolvedPath(projectReal, repoReal)) {
      const projectActiveAfter = checkNotActive(projectReal);
      if (projectActiveAfter) {
        return fail(projectActiveAfter, { version, gitCommit, gitDirty, testsRan: true });
      }
    }
    manifests = inspectBundle(repoReal);
    if (!manifests.ok) {
      return fail(manifests.error, { version, gitCommit, gitDirty, testsRan: true });
    }
    version = manifests.version;
  }

  // Atomic sibling staging + .prev rollback swap (with Windows live-watched in-place fallback)
  const destPath = resolved.dest;
  let stageDir = null;
  let backupDir = null;
  const prevDir = `${destPath}.prev.${process.pid}.${Date.now()}`;
  let movedToPrev = false;

  try {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    stageDir = fs.mkdtempSync(`${destPath}.stage.${process.pid}.`);
    for (const item of BUNDLE_ITEMS) {
      fs.cpSync(path.join(repoReal, item), path.join(stageDir, item), { recursive: true, dereference: true });
    }
    const installedMeta = {
      name: manifests.name,
      version,
      gitCommit,
      gitDirty,
      sourceRepo: repoReal,
      target: resolved.target,
      installedAt: new Date().toISOString()
    };
    fs.writeFileSync(path.join(stageDir, ".installed-meta.json"), `${JSON.stringify(installedMeta, null, 2)}\n`, "utf8");

    let destStat = null;
    try {
      destStat = fs.lstatSync(destPath);
    } catch (err) {
      if (err?.code !== "ENOENT") throw err;
    }

    let usedInPlaceFallback = false;
    if (destStat) {
      try {
        renameWithRetry(destPath, prevDir);
        movedToPrev = true;
      } catch (err) {
        if (!RETRYABLE_RENAME_CODES.has(err?.code) || !destStat.isDirectory() || destStat.isSymbolicLink()) {
          throw err;
        }
        usedInPlaceFallback = true;
        backupDir = fs.mkdtempSync(`${destPath}.prev.${process.pid}.`);
        fs.cpSync(destPath, backupDir, { recursive: true });
        try {
          syncTreeInPlace(stageDir, destPath);
        } catch (syncErr) {
          try {
            syncTreeInPlace(backupDir, destPath);
          } catch {}
          throw syncErr;
        }
      }
    }

    if (!usedInPlaceFallback) {
      try {
        renameWithRetry(stageDir, destPath);
      } catch (err) {
        if (movedToPrev) {
          try {
            renameWithRetry(prevDir, destPath);
            movedToPrev = false;
          } catch {}
        }
        throw err;
      }
      if (movedToPrev) {
        fs.rmSync(prevDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
        movedToPrev = false;
      }
    }

    return {
      ok: true,
      dryRun: false,
      target: resolved.target,
      repoRoot: repoReal,
      dest: destPath,
      version,
      gitCommit,
      gitDirty,
      testsRan,
      items: [...BUNDLE_ITEMS],
      error: null
    };
  } catch (err) {
    return fail(`Failed to promote bundle to "${destPath}": ${err.message}`, {
      version,
      gitCommit,
      gitDirty,
      testsRan
    });
  } finally {
    for (const tmp of [stageDir, backupDir]) {
      if (tmp) {
        try {
          fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
        } catch {}
      }
    }
  }
}

function parseCliArgs(argv) {
  let repo = null;
  let target = "global";
  let dest = null;
  let dryRun = false;
  let skipTests = false;
  let json = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--skip-tests") {
      skipTests = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--repo" || arg === "--target" || arg === "--dest") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        return { error: `Missing value for ${arg}` };
      }
      if (arg === "--repo") repo = next;
      else if (arg === "--target") target = next;
      else dest = next;
      i++;
    } else {
      return { error: `Unknown argument "${arg}"` };
    }
  }
  return { repo, target, dest, dryRun, skipTests, json, error: null };
}

export function runCli(
  argv = process.argv.slice(2),
  { stdout = process.stdout, stderr = process.stderr, homeDir = os.homedir(), runTests = defaultRunTests } = {}
) {
  const parsed = parseCliArgs(argv);
  if (parsed.error) {
    stderr.write(
      `Usage: self-update [--repo <dir>] [--target <global|local>] [--dest <dir>] [--dry-run] [--skip-tests] [--json] (${parsed.error})\n`
    );
    return 1;
  }

  const repoRoot = path.resolve(parsed.repo ?? process.cwd());
  try {
    if (!fs.statSync(repoRoot).isDirectory()) {
      stderr.write(`[self-update] "${repoRoot}" is not a directory\n`);
      return 1;
    }
  } catch (err) {
    stderr.write(`[self-update] cannot access repo "${repoRoot}": ${err.code ?? err.message}\n`);
    return 1;
  }

  try {
    resolveInstallDest({ repoRoot, target: parsed.target, dest: parsed.dest, homeDir });
  } catch (err) {
    stderr.write(`[self-update] ${err.message}\n`);
    return 1;
  }

  const res = promoteBundle({
    repoRoot,
    target: parsed.target,
    dest: parsed.dest,
    dryRun: parsed.dryRun,
    skipTests: parsed.skipTests,
    homeDir,
    runTests
  });

  if (parsed.json) {
    stdout.write(`${JSON.stringify(res, null, 2)}\n`);
  } else if (res.ok) {
    stdout.write(
      `${res.dryRun ? "DRY_RUN" : "UPDATED"} ${res.dest} (target: ${res.target}, version: ${res.version}, items: ${res.items.length})\n`
    );
  } else {
    stderr.write(`[self-update] ${res.error}\n`);
  }
  return res.ok ? 0 : 2;
}

if (
  process.argv[1] &&
  resolveRealPath(process.argv[1]).toLowerCase() === resolveRealPath(fileURLToPath(import.meta.url)).toLowerCase()
) {
  process.exitCode = runCli();
}
