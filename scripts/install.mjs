#!/usr/bin/env node
/**
 * Multi-harness npx installer & interactive setup wizard (`scripts/install.mjs`).
 * Supports Local (`<project>`) and Global (`-g` / `--global`) installs across
 * Antigravity (`agy`), Claude Code (`claude`), OpenAI Codex CLI (`codex`), and
 * Tier-2 Generic (`generic`), plus `d3n-swarm` CLI shim setup and loose-skill cleanup.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { SwarmError } from "./lib/errors.mjs";
import { git } from "./lib/git.mjs";
import { hasSwarmRule } from "./lib/gitignore.mjs";
import { relativeTo, resolveRealPath } from "./lib/glob.mjs";
import { runDirOf } from "./lib/run.mjs";
import { repointShim, writeShim } from "./lib/shim.mjs";
import { PACKAGE_NAME, checkForUpdate, formatUpdateNotice } from "./lib/update-check.mjs";
import { findTrees } from "./lib/worktree.mjs";
import { BUNDLE_ITEMS, defaultRunTests, promoteBundle, resolveInstallDest } from "./self-update.mjs";
import { EXPORTED_SKILLS, exportAdapters, isAgentSwarmSkill, RETIRED_SKILLS } from "./sync-adapters.mjs";

export const BUNDLE_SOURCE_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
export const LOCAL_HARNESSES = Object.freeze(["claude", "codex", "generic"]);
export const GLOBAL_HARNESSES = Object.freeze(["agy", "claude", "codex"]);
export const LOOSE_SKILL_NAMES = Object.freeze([...EXPORTED_SKILLS, ...RETIRED_SKILLS]);

const HARNESS_META = Object.freeze({
  agy: { label: "Antigravity", hint: "native plugin bundle + PreToolUse hooks" },
  claude: { label: "Claude Code", hint: ".claude/agents/*.md, skills, settings.json hooks" },
  codex: { label: "OpenAI Codex CLI", hint: ".codex/agents/*.toml, .agents/skills, hooks.json" },
  generic: { label: "Generic / Best-Effort", hint: "AGENTS.md block + .agent-swarm/roles" }
});

const failureExitCodes = new WeakMap();
const foreignShimFailures = new WeakSet();

function sameResolvedPath(a, b) {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** Outside the project, because `start` refuses a bundle that workers could edit. */
export function localBundleDir(homeReal, projReal) {
  const key = process.platform === "win32" ? projReal.toLowerCase() : projReal;
  const hash = createHash("sha256").update(key).digest("hex").slice(0, 12);
  return path.join(homeReal, ".agent-swarm", `${path.basename(projReal).replace(/[^\w.-]/g, "_")}-${hash}`);
}

/** Where local installs put the bundle up to 0.1.x. */
const oldLocalBundleDir = (projReal) => path.join(projReal, ".agents", "plugins", "agent-swarm");

function lstatOrNull(targetPath) {
  try {
    return fs.lstatSync(targetPath);
  } catch (err) {
    if (err?.code === "ENOENT") return null;
    throw err;
  }
}

function existsPath(targetPath) {
  return fs.existsSync(targetPath);
}

function makeSafetyError(message) {
  const err = new Error(message);
  err.exitCode = 2;
  return err;
}

export function parseHarnessList(raw, { target = "local" } = {}) {
  if (target !== "local" && target !== "global") {
    throw new Error(`Invalid install target "${target}". Expected: local or global.`);
  }
  const canonical = target === "global" ? GLOBAL_HARNESSES : LOCAL_HARNESSES;
  if (raw === null || raw === undefined) {
    throw new Error("Harness list cannot be empty.");
  }

  let parts;
  if (Array.isArray(raw)) {
    if (raw.length === 0) {
      throw new Error("Harness list cannot be empty.");
    }
    parts = raw.flatMap((entry) => String(entry ?? "").split(","));
  } else {
    const text = String(raw).trim();
    if (!text) {
      throw new Error("Harness list cannot be empty.");
    }
    parts = text.split(",");
  }

  const selected = new Set();
  for (const part of parts) {
    const token = part.trim().toLowerCase();
    if (!token) {
      throw new Error("Harness list contains an empty entry.");
    }
    if (token === "all") {
      for (const h of canonical) selected.add(h);
      continue;
    }
    if (token === "generic" && target === "global") {
      throw new Error('Harness "generic" is only supported for local installs (per-repository AGENTS.md); omit -g/--global.');
    }
    if (token === "agy" && target === "local") {
      throw new Error('Harness "agy" is only supported for global installs (Antigravity loads plugins from the repository or the global directory, and a run needs the bundle outside the repository); use -g/--global --harness agy.');
    }
    if (!canonical.includes(token)) {
      throw new Error(`Unknown harness "${token}". Expected: ${canonical.join(", ")}, or all.`);
    }
    selected.add(token);
  }

  if (selected.size === 0) {
    throw new Error("Harness list cannot be empty.");
  }
  return canonical.filter((h) => selected.has(h));
}

export function detectInstalledHarnesses({ projectRoot = null, homeDir = os.homedir(), target = "local" } = {}) {
  if (target !== "local" && target !== "global") {
    throw new Error(`Invalid install target "${target}". Expected: local or global.`);
  }
  const home = homeDir ? path.resolve(homeDir) : null;
  const proj = target === "local" && projectRoot ? path.resolve(projectRoot) : null;

  const detected = [];
  if (target === "global" && home && existsPath(path.join(home, ".gemini"))) detected.push("agy");

  const hasClaude =
    Boolean(home && (existsPath(path.join(home, ".claude")) || existsPath(path.join(home, ".claude.json")))) ||
    Boolean(proj && (existsPath(path.join(proj, ".claude")) || existsPath(path.join(proj, "CLAUDE.md"))));
  if (hasClaude) detected.push("claude");

  const hasCodex =
    Boolean(home && existsPath(path.join(home, ".codex"))) ||
    Boolean(proj && existsPath(path.join(proj, ".codex")));
  if (hasCodex) detected.push("codex");

  if (target === "local" && proj) {
    const hasGeneric =
      existsPath(path.join(proj, ".cursor")) ||
      existsPath(path.join(proj, ".windsurf")) ||
      existsPath(path.join(proj, ".github", "copilot-instructions.md")) ||
      existsPath(path.join(proj, "AGENTS.md"));
    if (hasGeneric) detected.push("generic");
  }

  return detected;
}

function validateDirectoryEntry(entryPath, rootReal, label) {
  const lst = lstatOrNull(entryPath);
  if (!lst) return null;
  if (lst.isSymbolicLink()) {
    const resolved = resolveRealPath(entryPath);
    const rel = relativeTo(resolved, rootReal);
    if (rel === null || rel === "") {
      throw makeSafetyError(
        `Refusing operation: ${label} symlink resolves outside root or to root itself ("${resolved}").`
      );
    }
    let st;
    try {
      st = fs.statSync(resolved);
    } catch (err) {
      throw makeSafetyError(`Refusing operation: ${label} symlink is dangling (${err?.code ?? err?.message}).`);
    }
    if (!st.isDirectory()) {
      throw makeSafetyError(`Refusing operation: ${label} is not a directory.`);
    }
  } else if (!lst.isDirectory()) {
    throw makeSafetyError(`Refusing operation: ${label} is not a directory.`);
  }
  return lst;
}

function validateContainedTarget(absPath, rootReal, label, { expectType = "any" } = {}) {
  const lst = lstatOrNull(absPath);
  const resolved = resolveRealPath(absPath);
  const rel = relativeTo(resolved, rootReal);
  if (rel === null || rel === "") {
    throw makeSafetyError(
      `Refusing local install: "${label}" resolves outside projectRoot or to projectRoot itself ("${resolved}").`
    );
  }
  if (!lst) return;
  if (lst.isSymbolicLink()) {
    let st;
    try {
      st = fs.statSync(resolved);
    } catch (err) {
      throw makeSafetyError(`Refusing local install: "${label}" symlink is dangling (${err?.code ?? err?.message}).`);
    }
    if (expectType === "dir" && !st.isDirectory()) {
      throw makeSafetyError(`Refusing local install: "${label}" symlink target is not a directory.`);
    }
    if (expectType === "file" && !st.isFile()) {
      throw makeSafetyError(`Refusing local install: "${label}" symlink target is not a regular file.`);
    }
  } else {
    if (expectType === "dir" && !lst.isDirectory()) {
      throw makeSafetyError(`Refusing local install: "${label}" is not a directory.`);
    }
    if (expectType === "file" && !lst.isFile()) {
      throw makeSafetyError(`Refusing local install: "${label}" is not a regular file.`);
    }
  }
}

function validateLocalInstallTargets(projReal, selectedHarnesses, { cleanLoose = false } = {}) {
  validateContainedTarget(path.join(projReal, ".agents"), projReal, ".agents", { expectType: "dir" });
  validateContainedTarget(path.join(projReal, ".agents", "plugins"), projReal, ".agents/plugins", { expectType: "dir" });
  if (selectedHarnesses.includes("claude")) {
    validateContainedTarget(path.join(projReal, ".claude"), projReal, ".claude", { expectType: "dir" });
    validateContainedTarget(path.join(projReal, ".claude", "agents"), projReal, ".claude/agents", { expectType: "dir" });
    validateContainedTarget(path.join(projReal, ".claude", "skills"), projReal, ".claude/skills", { expectType: "dir" });
    for (const skillName of EXPORTED_SKILLS) {
      validateContainedTarget(
        path.join(projReal, ".claude", "skills", skillName),
        projReal,
        `.claude/skills/${skillName}`,
        { expectType: "dir" }
      );
      validateContainedTarget(
        path.join(projReal, ".claude", "skills", skillName, "SKILL.md"),
        projReal,
        `.claude/skills/${skillName}/SKILL.md`,
        { expectType: "file" }
      );
    }
    validateContainedTarget(path.join(projReal, ".claude", "settings.json"), projReal, ".claude/settings.json", {
      expectType: "file"
    });
  }
  if (selectedHarnesses.includes("codex")) {
    validateContainedTarget(path.join(projReal, ".codex"), projReal, ".codex", { expectType: "dir" });
    validateContainedTarget(path.join(projReal, ".codex", "agents"), projReal, ".codex/agents", { expectType: "dir" });
    validateContainedTarget(path.join(projReal, ".codex", "hooks.json"), projReal, ".codex/hooks.json", {
      expectType: "file"
    });
    validateContainedTarget(path.join(projReal, ".agents", "skills"), projReal, ".agents/skills", { expectType: "dir" });
    if (!cleanLoose) {
      for (const skillName of EXPORTED_SKILLS) {
        validateContainedTarget(
          path.join(projReal, ".agents", "skills", skillName),
          projReal,
          `.agents/skills/${skillName}`,
          { expectType: "dir" }
        );
        validateContainedTarget(
          path.join(projReal, ".agents", "skills", skillName, "SKILL.md"),
          projReal,
          `.agents/skills/${skillName}/SKILL.md`,
          { expectType: "file" }
        );
      }
    }
  }
  if (selectedHarnesses.includes("generic")) {
    validateContainedTarget(path.join(projReal, "AGENTS.md"), projReal, "AGENTS.md", { expectType: "file" });
    validateContainedTarget(path.join(projReal, ".agent-swarm"), projReal, ".agent-swarm", { expectType: "dir" });
    validateContainedTarget(path.join(projReal, ".agent-swarm", "roles"), projReal, ".agent-swarm/roles", { expectType: "dir" });
    for (const skillName of EXPORTED_SKILLS) {
      validateContainedTarget(
        path.join(projReal, ".agent-swarm", `${skillName}.md`),
        projReal,
        `.agent-swarm/${skillName}.md`,
        { expectType: "file" }
      );
    }
  }
}

function unignoredSwarmDirs(projectRoot) {
  // Exit 1 is "not ignored"; no git, no repository or any failure names nothing.
  return [".swarm/current/", ".swarm/archive/", ".swarm/auto/"].filter(
    (dir) => git(projectRoot, ["check-ignore", "--no-index", "-q", `${dir}run.json`]).status === 1
  );
}

export function ensureGitignoreSwarmEntry(projectRoot, { dryRun = false } = {}) {
  const projAbs = path.resolve(projectRoot);
  const projReal = resolveRealPath(projAbs);
  const gitignorePath = path.join(projAbs, ".gitignore");

  const lst = lstatOrNull(gitignorePath);
  if (lst) {
    if (lst.isDirectory()) {
      throw makeSafetyError(`Refusing to update .gitignore: "${gitignorePath}" is a directory.`);
    }
    if (lst.isSymbolicLink()) {
      const targetReal = resolveRealPath(gitignorePath);
      if (relativeTo(targetReal, projReal) === null) {
        throw makeSafetyError(
          `Refusing to update .gitignore: symlink "${gitignorePath}" escapes projectRoot ("${targetReal}").`
        );
      }
      let targetStat;
      try {
        targetStat = fs.statSync(targetReal);
      } catch (err) {
        throw makeSafetyError(
          `Refusing to update .gitignore: symlink "${gitignorePath}" target is unreadable (${err?.code ?? err?.message}).`
        );
      }
      if (!targetStat.isFile()) {
        throw makeSafetyError(`Refusing to update .gitignore: symlink target "${targetReal}" is not a regular file.`);
      }
    } else if (!lst.isFile()) {
      throw makeSafetyError(`Refusing to update .gitignore: "${gitignorePath}" is not a regular file.`);
    }

    const raw = fs.readFileSync(gitignorePath, "utf8");
    // A user who wrote their own rules (to keep config.json, say) must not be overridden.
    if (hasSwarmRule(raw)) {
      return { updated: false, gitignoreUpdated: false, path: gitignorePath };
    }

    const eol = raw.includes("\r\n") ? "\r\n" : "\n";
    let next;
    if (raw.length === 0) {
      next = `.swarm/${eol}`;
    } else if (raw.endsWith("\n")) {
      next = `${raw}.swarm/${eol}`;
    } else {
      next = `${raw}${eol}.swarm/${eol}`;
    }
    if (!dryRun) {
      fs.writeFileSync(gitignorePath, next, "utf8");
    }
    return { updated: true, gitignoreUpdated: true, path: gitignorePath };
  }

  const resolvedTarget = resolveRealPath(gitignorePath);
  if (relativeTo(resolvedTarget, projReal) === null) {
    throw makeSafetyError(`Refusing to create .gitignore outside projectRoot ("${resolvedTarget}").`);
  }
  if (!dryRun) {
    fs.mkdirSync(projAbs, { recursive: true });
    fs.writeFileSync(gitignorePath, ".swarm/\n", "utf8");
  }
  return { updated: true, gitignoreUpdated: true, path: gitignorePath };
}

function unlinkSymlinkEntry(entryPath) {
  try {
    fs.unlinkSync(entryPath);
  } catch (err) {
    if (err?.code === "EPERM" || err?.code === "EISDIR") {
      fs.rmdirSync(entryPath);
    } else {
      throw err;
    }
  }
}

function isAgentSwarmLooseSkillDir(skillName, skillMdPath) {
  const lst = lstatOrNull(skillMdPath);
  if (!lst || !lst.isFile()) return false;
  let raw;
  try {
    raw = fs.readFileSync(skillMdPath, "utf8");
  } catch {
    return false;
  }
  return isAgentSwarmSkill(skillName, raw);
}

export function cleanLooseSkills(scopeRoot, { dryRun = false, stderr = process.stderr } = {}) {
  const scopeAbs = path.resolve(scopeRoot);
  const scopeReal = resolveRealPath(scopeAbs);
  const agentsDir = path.join(scopeAbs, ".agents");
  const skillsDir = path.join(agentsDir, "skills");

  validateDirectoryEntry(agentsDir, scopeReal, ".agents");
  const skillsStat = validateDirectoryEntry(skillsDir, scopeReal, ".agents/skills");
  if (!skillsStat) {
    return { cleaned: [], removed: [], kept: [], skillsDir };
  }

  const cleaned = [];
  const kept = [];
  for (const skillName of LOOSE_SKILL_NAMES) {
    const entryPath = path.join(skillsDir, skillName);
    const lst = lstatOrNull(entryPath);
    if (!lst) continue;
    if (lst.isSymbolicLink()) {
      if (!dryRun) {
        unlinkSymlinkEntry(entryPath);
      }
      cleaned.push(skillName);
    } else if (!lst.isDirectory()) {
      if (!dryRun) {
        fs.rmSync(entryPath, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      }
      cleaned.push(skillName);
    } else {
      const skillMdPath = path.join(entryPath, "SKILL.md");
      if (isAgentSwarmLooseSkillDir(skillName, skillMdPath)) {
        if (!dryRun) {
          fs.rmSync(entryPath, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
        }
        cleaned.push(skillName);
      } else {
        kept.push(skillName);
        if (stderr) {
          stderr.write(`[agent-swarm] kept user skill .agents/skills/${skillName} (not an agent-swarm skill)\n`);
        }
        validateContainedTarget(entryPath, scopeReal, `.agents/skills/${skillName}`, { expectType: "dir" });
        validateContainedTarget(skillMdPath, scopeReal, `.agents/skills/${skillName}/SKILL.md`, { expectType: "file" });
      }
    }
  }

  return { cleaned, removed: cleaned, kept, skillsDir };
}

function hasAnyLooseSkill(scopeRoot) {
  const skillsDir = path.join(path.resolve(scopeRoot), ".agents", "skills");
  return LOOSE_SKILL_NAMES.some((name) => lstatOrNull(path.join(skillsDir, name)) !== null);
}

export function expandHomePath(rawPath, homeDir = os.homedir(), baseDir = process.cwd()) {
  const str = String(rawPath ?? "").trim();
  if (!str) return str;
  const home = path.resolve(homeDir);
  if (str === "~") return home;
  if (str.startsWith("~/") || str.startsWith("~\\")) {
    const rest = str.slice(2).split(/[\\/]+/).filter(Boolean);
    return path.resolve(home, ...rest);
  }
  return path.resolve(baseDir, str);
}

export function defaultShimDir(
  homeDir = os.homedir(),
  { platform = process.platform, env = process.env, envPath = env?.PATH } = {}
) {
  const home = path.resolve(homeDir);
  if (platform === "win32" && env?.APPDATA) {
    const npmBin = path.join(env.APPDATA, "npm");
    if (isDirOnPath(npmBin, { envPath, platform, homeDir: home })) {
      return npmBin;
    }
  }
  return path.join(home, ".local", "bin");
}

export function isDirOnPath(
  dir,
  { envPath = process.env.PATH, platform = process.platform, homeDir = os.homedir() } = {}
) {
  if (!dir || !envPath) return false;
  const targetReal = resolveRealPath(path.resolve(dir));
  const sep = platform === "win32" ? ";" : ":";
  for (const rawEntry of String(envPath).split(sep)) {
    const trimmed = rawEntry.trim().replace(/^"(.*)"$/, "$1");
    if (!trimmed) continue;
    const expanded = expandHomePath(trimmed, homeDir);
    if (sameResolvedPath(resolveRealPath(expanded), targetReal)) {
      return true;
    }
  }
  return false;
}

export function findCommandOnPath(
  cmdName,
  { envPath = process.env.PATH, platform = process.platform, homeDir = os.homedir() } = {}
) {
  if (!cmdName || !envPath) return null;
  const sep = platform === "win32" ? ";" : ":";
  const candidates = platform === "win32" ? [`${cmdName}.cmd`, `${cmdName}.exe`, `${cmdName}.ps1`, cmdName] : [cmdName];
  for (const rawEntry of String(envPath).split(sep)) {
    const trimmed = rawEntry.trim().replace(/^"(.*)"$/, "$1");
    if (!trimmed) continue;
    const dir = expandHomePath(trimmed, homeDir);
    for (const file of candidates) {
      const full = path.join(dir, file);
      try {
        const st = fs.statSync(full);
        if (st.isFile()) return full;
      } catch {
        // Not in this PATH entry
      }
    }
  }
  return null;
}

function readSourceVersion(sourceRoot = BUNDLE_SOURCE_ROOT) {
  for (const manifest of ["plugin.json", "package.json"]) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(sourceRoot, manifest), "utf8"));
      if (typeof data?.version === "string" && data.version.trim()) {
        return data.version.trim();
      }
    } catch {
      // Try next manifest
    }
  }
  return "0.0.0";
}

function readInstalledMeta(destDir, target) {
  const metaPath = path.join(destDir, ".installed-meta.json");
  try {
    const parsed = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const validHarnesses = Array.isArray(parsed.harnesses)
      ? parsed.harnesses.filter((h) => (target === "global" ? GLOBAL_HARNESSES : LOCAL_HARNESSES).includes(h))
      : [];
    if (validHarnesses.length === 0) return null;
    return {
      target,
      dest: destDir,
      version: typeof parsed.version === "string" && parsed.version.trim() ? parsed.version.trim() : "0.0.0",
      harnesses: validHarnesses,
      metaPath
    };
  } catch {
    return null;
  }
}

/** The default global bundle folders: with Antigravity, and without it. */
const globalBundleDirs = (homeReal) => [
  path.join(homeReal, ".gemini", "config", "plugins", "agent-swarm"),
  path.join(homeReal, ".agents", "plugins", "agent-swarm")
];

/** Why nothing may be installed for this project folder (into `dest`, when --dest gave one), or null. */
function installRefusal(projReal, homeReal, dest) {
  let from = projReal;
  // The nearest folder, not a file: git runs in it. The root may be missing too (a Windows drive).
  while (path.dirname(from) !== from && !(fs.existsSync(from) && fs.statSync(from).isDirectory())) from = path.dirname(from);
  let trees = [];
  // ENOENT here can only mean that there is no git, so no repository to look at.
  if (fs.existsSync(from) && spawnSync("git", ["--version"], { windowsHide: true }).error?.code !== "ENOENT") {
    try {
      ({ trees } = findTrees(from, process.env));
    } catch (err) {
      return err.message;
    }
  }
  const busy = [projReal, ...trees].find((dir) => fs.existsSync(runDirOf(dir)));
  if (busy) return `A run exists in ${busy} (.swarm/current); close or abort it before installing`;
  if (!dest) return null;
  const destReal = resolveRealPath(dest);
  if (globalBundleDirs(homeReal).some((dir) => relativeTo(destReal, resolveRealPath(dir)) === "")) return null;
  const tree = trees.find((dir) => relativeTo(destReal, dir) !== null);
  return tree ? `Refusing --dest "${dest}": it is in the git repository of the project (${tree}), and \`d3n-swarm start\` needs the bundle outside it.` : null;
}

/** Two can exist: the bundle's folder depends on whether Antigravity was chosen. */
export function detectGlobalInstalls(homeDir = os.homedir()) {
  return globalBundleDirs(resolveRealPath(path.resolve(homeDir)))
    .map((dest) => readInstalledMeta(dest, "global"))
    .filter(Boolean);
}

export function detectExistingInstall({ projectRoot = process.cwd(), homeDir = os.homedir(), preferredTarget = null } = {}) {
  const homeReal = resolveRealPath(path.resolve(homeDir));
  const projReal = projectRoot ? resolveRealPath(path.resolve(projectRoot)) : null;
  const isHome = Boolean(projReal && sameResolvedPath(projReal, homeReal));

  const checkLocal = () => {
    if (!projReal || isHome) return null;
    return readInstalledMeta(localBundleDir(homeReal, projReal), "local") ?? readInstalledMeta(oldLocalBundleDir(projReal), "local");
  };
  const checkGlobal = () => detectGlobalInstalls(homeReal)[0] ?? null;

  if (preferredTarget === "local") return checkLocal();
  if (preferredTarget === "global") return checkGlobal();
  return checkLocal() ?? checkGlobal();
}

function verifyInstalledCli(bundleDest) {
  const swarmPath = path.join(bundleDest, "scripts", "swarm.mjs");
  const r = spawnSync(process.execPath, [swarmPath, "--version"], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 5000,
    env: { ...process.env, AGENT_SWARM_NO_UPDATE_CHECK: "1" }
  });
  const versionOut = (r.stdout ?? "").trim();
  return {
    ok: r.status === 0 && !r.error && versionOut.length > 0,
    version: versionOut || null
  };
}

function wrapOutputStream(stdout, stdin) {
  if (stdout instanceof Writable) return stdout;
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      stdout.write(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
      callback();
    }
  });
  stream.isTTY = Boolean(stdout?.isTTY ?? stdin?.isTTY);
  stream.columns = stdout?.columns ?? 80;
  stream.rows = stdout?.rows ?? 24;
  return stream;
}

async function loadClackPrompts() {
  try {
    return await import("@clack/prompts");
  } catch (err) {
    if (err?.code === "ERR_MODULE_NOT_FOUND") {
      throw new Error(
        'Interactive setup requires "@clack/prompts". Run `npm install` in the repository first, or run non-interactively with `-y --harness <agy|claude|codex|all>`.'
      );
    }
    throw err;
  }
}

export async function runInteractiveWizard(
  initial = {},
  {
    stdin = process.stdin,
    stdout = process.stdout,
    projectRoot = process.cwd(),
    homeDir = os.homedir(),
    sourceRoot = BUNDLE_SOURCE_ROOT,
    env = process.env,
    envPath = env?.PATH,
    platform = process.platform,
    checkUpdateImpl = checkForUpdate
  } = {}
) {
  const clack = await loadClackPrompts();
  const projReal = resolveRealPath(path.resolve(projectRoot));
  const homeReal = resolveRealPath(path.resolve(homeDir));
  const isHome = sameResolvedPath(projReal, homeReal);
  const io = { input: stdin, output: wrapOutputStream(stdout, stdin) };
  const sourceVersion = readSourceVersion(sourceRoot);

  const abortWizard = () => {
    clack.cancel("Cancelled. No files were written.", io);
    return { aborted: true, alreadyPrintedCancel: true };
  };

  clack.intro(`agent-swarm Setup (v${sourceVersion})`, io);

  if (typeof checkUpdateImpl === "function") {
    const update = await checkUpdateImpl({
      currentVersion: sourceVersion,
      env,
      isTTY: Boolean(stdin?.isTTY && stdout?.isTTY)
    });
    if (update) {
      clack.log.info(formatUpdateNotice({ ...update, command: `npx ${PACKAGE_NAME}@latest` }), io);
    }
  }

  // Fast 1-step Quick Update branch when an existing installation is found
  const existingAny = detectExistingInstall({
    projectRoot: projReal,
    homeDir: homeReal,
    preferredTarget: initial?.explicitTarget ? initial.target : null
  });
  let reconfigureFrom = null;

  if (existingAny && !initial?.explicitTarget && !initial?.explicitHarness) {
    clack.log.info(
      `Found existing ${existingAny.target} install (v${existingAny.version} — harnesses: ${existingAny.harnesses.join(", ")})`,
      io
    );
    const versionDelta =
      existingAny.version === sourceVersion
        ? `v${sourceVersion}`
        : `${existingAny.version} → ${sourceVersion}`;
    const actionChoice = await clack.select({
      message: "What would you like to do?",
      initialValue: "quick",
      options: [
        {
          value: "quick",
          label: `Quick update (${versionDelta} with existing config)`,
          hint: "1-step sync"
        },
        {
          value: "reconfigure",
          label: "Reconfigure",
          hint: "change scope, harnesses, or CLI shim"
        }
      ],
      ...io
    });
    if (clack.isCancel(actionChoice)) return abortWizard();
    if (actionChoice === "quick") {
      return {
        aborted: false,
        quickUpdate: true,
        target: existingAny.target,
        projectRoot: projReal,
        harnesses: existingAny.harnesses,
        cleanLoose: Boolean(initial?.cleanLoose),
        shimDir: initial?.shimDir ? expandHomePath(initial.shimDir, homeReal, projReal) : null,
        existingVersion: existingAny.version
      };
    }
    reconfigureFrom = existingAny;
  }

  // Step 1: Install scope (never lock Local or Global)
  let target =
    reconfigureFrom?.target ??
    (initial?.target === "global" || initial?.target === "local" ? initial.target : isHome ? "global" : "local");
  let chosenProjectRoot = projReal;

  if (!initial?.explicitTarget) {
    const pickedTarget = await clack.select({
      message: "Select installation scope:",
      initialValue: target,
      options: [
        { value: "local", label: "Local project", hint: projReal },
        { value: "global", label: "Global user config", hint: homeReal }
      ],
      ...io
    });
    if (clack.isCancel(pickedTarget)) return abortWizard();
    target = pickedTarget;
  }

  if (target === "local" && sameResolvedPath(chosenProjectRoot, homeReal)) {
    const pickedProj = await clack.text({
      message: "Target project directory (current directory is $HOME):",
      placeholder: path.join(homeReal, "my-project"),
      validate(value) {
        const trimmed = String(value ?? "").trim();
        if (!trimmed) return "Please enter a project directory path.";
        const resolved = resolveRealPath(expandHomePath(trimmed, homeReal, projReal));
        if (sameResolvedPath(resolved, homeReal)) {
          return "Choose a project subdirectory inside your workspace (not your home directory).";
        }
        return undefined;
      },
      ...io
    });
    if (clack.isCancel(pickedProj)) return abortWizard();
    chosenProjectRoot = resolveRealPath(expandHomePath(pickedProj, homeReal, projReal));
  }

  // Step 2: Multi-select harnesses (pre-checked by existing install or detection only — no hardcoded bias)
  const existingForTarget = detectExistingInstall({
    projectRoot: chosenProjectRoot,
    homeDir: homeReal,
    preferredTarget: target
  });
  const available = target === "global" ? GLOBAL_HARNESSES : LOCAL_HARNESSES;
  const detected = detectInstalledHarnesses({ projectRoot: chosenProjectRoot, homeDir: homeReal, target });
  const initialHarnesses =
    reconfigureFrom && reconfigureFrom.target === target
      ? reconfigureFrom.harnesses.filter((h) => available.includes(h))
      : Array.isArray(initial?.harnesses) && initial.harnesses.length > 0
        ? initial.harnesses.filter((h) => available.includes(h))
        : existingForTarget?.harnesses?.length
          ? existingForTarget.harnesses.filter((h) => available.includes(h))
          : detected;

  const harnesses = await clack.multiselect({
    message: "Select harnesses to configure:",
    options: available.map((id) => ({
      value: id,
      label: `${HARNESS_META[id].label}${detected.includes(id) ? " [detected]" : ""}`,
      hint: HARNESS_META[id].hint
    })),
    initialValues: initialHarnesses,
    required: true,
    ...io
  });
  if (clack.isCancel(harnesses) || !Array.isArray(harnesses) || harnesses.length === 0) {
    return abortWizard();
  }

  // Step 3: CLI `d3n-swarm` shim setup (auto-detects existing d3n-swarm on PATH)
  let shimDir = initial?.shimDir ? expandHomePath(initial.shimDir, homeReal, chosenProjectRoot) : null;
  const existingCliOnPath = findCommandOnPath("d3n-swarm", { envPath, platform, homeDir: homeReal });

  if (!initial?.explicitShimDir) {
    const suggestedDir = defaultShimDir(homeReal, { platform, env, envPath });
    const onPath = isDirOnPath(suggestedDir, { envPath, platform, homeDir: homeReal });
    const shimOptions = existingCliOnPath
      ? [
          {
            value: "skip",
            label: "Skip CLI shim",
            hint: `d3n-swarm already available on PATH (${existingCliOnPath})`
          },
          {
            value: "default",
            label: `Install into ${suggestedDir}`,
            hint: onPath ? "already on PATH" : "add to PATH after install"
          },
          {
            value: "custom",
            label: "Custom directory...",
            hint: "choose a directory on your PATH"
          }
        ]
      : [
          {
            value: "default",
            label: `Install into ${suggestedDir}`,
            hint: onPath ? "already on PATH (recommended)" : "recommended (add to PATH after install)"
          },
          {
            value: "custom",
            label: "Custom directory...",
            hint: "choose a directory on your PATH"
          },
          {
            value: "skip",
            label: "Skip CLI shim",
            hint: "run via node <bundle>/scripts/swarm.mjs"
          }
        ];

    const shimChoice = await clack.select({
      message: "Install `d3n-swarm` CLI shim?",
      initialValue: existingCliOnPath ? "skip" : "default",
      options: shimOptions,
      ...io
    });
    if (clack.isCancel(shimChoice)) return abortWizard();
    if (shimChoice === "default") {
      shimDir = suggestedDir;
    } else if (shimChoice === "custom") {
      const customDir = await clack.text({
        message: "Directory for `d3n-swarm` CLI shim:",
        placeholder: suggestedDir,
        initialValue: suggestedDir,
        validate(value) {
          if (!String(value ?? "").trim()) return "Please enter a directory path.";
          return undefined;
        },
        ...io
      });
      if (clack.isCancel(customDir)) return abortWizard();
      shimDir = expandHomePath(customDir, homeReal, chosenProjectRoot);
    } else {
      shimDir = null;
    }
  }

  // Step 4: Loose-skills cleanup (when detected)
  const scopeRoot = target === "global" ? homeReal : chosenProjectRoot;
  const looseExist = hasAnyLooseSkill(scopeRoot);
  let cleanLoose = Boolean(initial?.cleanLoose);
  if (looseExist && !initial?.cleanLoose) {
    const cleanChoice = await clack.confirm({
      message: `Found loose skills under ${path.join(scopeRoot, ".agents", "skills")}. Clean {${LOOSE_SKILL_NAMES.join(", ")}} before installing?`,
      initialValue: true,
      ...io
    });
    if (clack.isCancel(cleanChoice)) return abortWizard();
    cleanLoose = Boolean(cleanChoice);
  }

  // Step 5: Summary & confirmation
  const previewDest =
    target === "global"
      ? harnesses.includes("agy")
        ? path.join(homeReal, ".gemini", "config", "plugins", "agent-swarm")
        : path.join(homeReal, ".agents", "plugins", "agent-swarm")
      : localBundleDir(homeReal, chosenProjectRoot);

  const actionLabel = existingForTarget
    ? existingForTarget.version === sourceVersion
      ? `Reinstall (v${sourceVersion})`
      : `Upgrade (${existingForTarget.version} → ${sourceVersion})`
    : `Fresh install (v${sourceVersion})`;

  const shimPreview = shimDir
    ? path.join(shimDir, platform === "win32" ? "d3n-swarm.cmd" : "d3n-swarm")
    : existingCliOnPath
      ? "skipped (d3n-swarm already on PATH)"
      : "skipped";

  clack.note(
    [
      `Action:       ${actionLabel}`,
      `Scope:        ${target}`,
      `Bundle dest:  ${previewDest}`,
      `Harnesses:    ${harnesses.join(", ")}`,
      `CLI shim:     ${shimPreview}`,
      `Clean loose:  ${cleanLoose ? "yes" : "no"}`
    ].join("\n"),
    "Install Summary",
    io
  );

  const confirmed = await clack.confirm({
    message: "Proceed with installation?",
    initialValue: true,
    ...io
  });
  if (clack.isCancel(confirmed) || !confirmed) return abortWizard();

  return {
    aborted: false,
    target,
    projectRoot: chosenProjectRoot,
    harnesses,
    cleanLoose,
    shimDir,
    existingVersion: existingForTarget?.version ?? null
  };
}

function isOwnBundleOrEmpty(dir) {
  try {
    if (fs.readdirSync(dir).length === 0) return true;
  } catch (err) {
    return err?.code === "ENOENT";
  }
  return [".installed-meta.json", "plugin.json"].some((file) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"))?.name === "agent-swarm";
    } catch {
      return false;
    }
  });
}

/** Deletes the bundle an older local install left in the project. Keeps it while a harness outside this install still runs it. */
function removeOldLocalBundle(projReal, selectedHarnesses, warn) {
  const dir = oldLocalBundleDir(projReal);
  let meta;
  try {
    if (fs.realpathSync.native(dir) !== dir) return false; // reached through a symlink
    meta = JSON.parse(fs.readFileSync(path.join(dir, ".installed-meta.json"), "utf8"));
  } catch {
    return false;
  }
  if (meta?.name !== "agent-swarm") return false;
  if (meta.harnesses?.includes?.("agy")) {
    warn(`kept the old bundle "${dir}" because Antigravity loads it, but it cannot start runs; install with --global --harness agy, then delete it.`);
    return false;
  }
  const left = (Array.isArray(meta.harnesses) ? meta.harnesses : []).filter((h) => !selectedHarnesses.includes(h));
  if (left.length > 0) {
    warn(`kept the old bundle "${dir}" because ${left.join(", ")} still uses it; reinstall with --harness ${[...selectedHarnesses, ...left].join(",")} to move everything.`);
    return false;
  }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  return true;
}

export function installBundle({
  sourceRoot = BUNDLE_SOURCE_ROOT,
  projectRoot = process.cwd(),
  target = "local",
  dest = null,
  harnesses = [],
  cleanLoose = false,
  gitignore = true,
  dryRun = false,
  skipTests = true,
  homeDir = os.homedir(),
  runTests = defaultRunTests,
  stderr = process.stderr,
  shimDir = null
} = {}) {
  const srcReal = resolveRealPath(path.resolve(sourceRoot));
  const homeReal = resolveRealPath(path.resolve(homeDir));
  const projReal = resolveRealPath(path.resolve(projectRoot));

  const buildResult = (ok, exitCode, overrides = {}) => {
    const res = {
      ok,
      dryRun: Boolean(dryRun),
      target: String(target ?? ""),
      harnesses: [],
      sourceRoot: srcReal,
      projectRoot: projReal,
      dest: "",
      version: null,
      gitCommit: null,
      gitDirty: false,
      testsRan: false,
      items: [],
      adaptersExported: [],
      cleanedLooseSkills: [],
      keptLooseSkills: [],
      gitignoreUpdated: false,
      error: null,
      ...overrides
    };
    if (!ok) {
      failureExitCodes.set(res, exitCode);
    }
    return res;
  };

  if (target !== "local" && target !== "global") {
    return buildResult(false, 1, { error: `Invalid install target "${target}". Expected: local or global.` });
  }

  let selectedHarnesses;
  try {
    selectedHarnesses = parseHarnessList(harnesses, { target });
  } catch (err) {
    return buildResult(false, 1, { error: err.message });
  }

  if (target === "local" && sameResolvedPath(projReal, homeReal)) {
    return buildResult(false, 2, {
      harnesses: selectedHarnesses,
      error: `Refusing local install inside your home directory ("${projReal}"); use -g / --global or pass --project <dir>.`
    });
  }

  let bundleDest;
  let bundleTargetLabel;
  if (dest !== null && dest !== undefined) {
    try {
      const customResolved = resolveInstallDest({ target, dest, homeDir: homeReal });
      bundleDest = customResolved.dest;
      bundleTargetLabel = customResolved.target;
    } catch (err) {
      return buildResult(false, 1, { harnesses: selectedHarnesses, error: err.message });
    }
  } else if (target === "global") {
    if (selectedHarnesses.includes("agy")) {
      bundleDest = path.join(homeReal, ".gemini", "config", "plugins", "agent-swarm");
      bundleTargetLabel = "global";
    } else {
      bundleDest = path.join(homeReal, ".agents", "plugins", "agent-swarm");
      bundleTargetLabel = "global-neutral";
    }
  } else {
    bundleDest = localBundleDir(homeReal, projReal);
    bundleTargetLabel = "local";
  }
  const refusal = installRefusal(projReal, homeReal, bundleTargetLabel === "custom" ? bundleDest : null);
  if (refusal) {
    return buildResult(false, 2, { harnesses: selectedHarnesses, dest: bundleDest, error: refusal });
  }
  if (target === "local" && relativeTo(resolveRealPath(bundleDest), projReal) !== null) {
    return buildResult(false, 2, {
      harnesses: selectedHarnesses,
      dest: bundleDest,
      error: `Refusing bundle destination "${bundleDest}" inside the project: \`d3n-swarm start\` needs the bundle outside the repository. Omit --dest or choose a directory outside "${projReal}".`
    });
  }

  // The promotion replaces the whole folder.
  if (bundleTargetLabel === "custom" && !isOwnBundleOrEmpty(resolveRealPath(bundleDest))) {
    return buildResult(false, 2, {
      harnesses: selectedHarnesses,
      dest: bundleDest,
      error: `Destination "${bundleDest}" exists and is not an agent-swarm bundle; its content would be deleted. Choose a new or empty folder.`
    });
  }

  const scopeRoot = target === "global" ? homeReal : projReal;

  // Pre-flight safety checks before any disk mutation
  if (target === "local") {
    try {
      validateLocalInstallTargets(projReal, selectedHarnesses, {
        cleanLoose: Boolean(cleanLoose)
      });
    } catch (err) {
      return buildResult(false, err?.exitCode ?? 2, { harnesses: selectedHarnesses, dest: bundleDest, error: err.message });
    }
  }

  let dryGitignoreUpdated = false;
  if (target === "local" && gitignore) {
    try {
      dryGitignoreUpdated = ensureGitignoreSwarmEntry(projReal, { dryRun: true }).updated;
    } catch (err) {
      return buildResult(false, err?.exitCode ?? 2, { harnesses: selectedHarnesses, dest: bundleDest, error: err.message });
    }
  }

  let dryCleanedSkills = [];
  let dryKeptSkills = [];
  if (cleanLoose) {
    try {
      const previewClean = cleanLooseSkills(scopeRoot, { dryRun: true, stderr: dryRun ? stderr : null });
      dryCleanedSkills = previewClean.cleaned;
      dryKeptSkills = previewClean.kept;
    } catch (err) {
      return buildResult(false, err?.exitCode ?? 2, { harnesses: selectedHarnesses, dest: bundleDest, error: err.message });
    }
  }

  const promo = promoteBundle({
    repoRoot: srcReal,
    projectRoot: target === "local" ? projReal : null,
    target: "global",
    dest: bundleDest,
    dryRun,
    skipTests,
    homeDir: homeReal,
    runTests
  });

  if (!promo.ok) {
    return buildResult(false, 2, {
      harnesses: selectedHarnesses,
      dest: promo.dest || bundleDest,
      version: promo.version,
      gitCommit: promo.gitCommit,
      gitDirty: promo.gitDirty,
      testsRan: promo.testsRan,
      error: promo.error
    });
  }

  if (dryRun) {
    return buildResult(true, 0, {
      harnesses: selectedHarnesses,
      dest: promo.dest,
      version: promo.version,
      gitCommit: promo.gitCommit,
      gitDirty: promo.gitDirty,
      testsRan: promo.testsRan,
      items: promo.items,
      adaptersExported: [],
      cleanedLooseSkills: dryCleanedSkills,
      keptLooseSkills: dryKeptSkills,
      gitignoreUpdated: dryGitignoreUpdated
    });
  }

  try {
    // 1. Update .installed-meta.json BEFORE exportAdapters
    const metaPath = path.join(promo.dest, ".installed-meta.json");
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    meta.target = bundleTargetLabel;
    meta.harnesses = selectedHarnesses;
    fs.writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`, "utf8");

    // 2. Clean loose skills BEFORE exportAdapters so codex writes fresh bundle-linked skill
    const cleanRes = cleanLoose ? cleanLooseSkills(scopeRoot, { dryRun: false, stderr }) : { cleaned: [], kept: [] };
    const cleanedLooseSkills = cleanRes.cleaned;
    const keptLooseSkills = cleanRes.kept;

    // 3. Ensure .swarm/ in .gitignore for local installs
    const gitignoreUpdated =
      target === "local" && gitignore ? ensureGitignoreSwarmEntry(projReal, { dryRun: false }).updated : false;

    // 4. Export non-Antigravity harness adapters
    const adaptersExported = [];
    const preferAbsolute = target === "global";
    const warnings = [];
    const unignored = target === "local" && gitignore && !gitignoreUpdated ? unignoredSwarmDirs(projReal) : [];
    if (unignored.length > 0) {
      warnings.push(`.gitignore has its own rules for .swarm and was left alone, but git does not ignore ${unignored.join(", ")}`);
    }
    for (const harness of selectedHarnesses) {
      if (harness === "agy") continue;
      exportAdapters({
        target: harness,
        outDir: scopeRoot,
        bundleRoot: promo.dest,
        preferAbsolute,
        onWarn: (msg) => warnings.push(msg)
      });
      adaptersExported.push(harness);
    }

    const extra = {};
    if (target === "local") {
      // Before the old bundle goes: a CLI shim that runs it would break in every project.
      for (const dir of new Set([defaultShimDir(homeReal), ...(process.env.PATH ?? "").split(path.delimiter)].filter(Boolean))) {
        const shim = repointShim({ binDir: dir, oldRoot: oldLocalBundleDir(projReal), newRoot: promo.dest });
        if (shim) extra.shim = shim;
      }
      if (removeOldLocalBundle(projReal, selectedHarnesses, (msg) => warnings.push(msg))) extra.removedOldBundle = oldLocalBundleDir(projReal);
    }
    if (warnings.length > 0) {
      extra.warnings = warnings;
    }
    if (shimDir) {
      extra.shim = writeShim({ binDir: expandHomePath(shimDir, homeReal), bundleRoot: promo.dest });
    }

    return buildResult(true, 0, {
      harnesses: selectedHarnesses,
      dest: promo.dest,
      version: promo.version,
      gitCommit: promo.gitCommit,
      gitDirty: promo.gitDirty,
      testsRan: promo.testsRan,
      items: promo.items ?? [...BUNDLE_ITEMS],
      adaptersExported,
      cleanedLooseSkills,
      keptLooseSkills,
      gitignoreUpdated,
      ...extra
    });
  } catch (err) {
    if (err instanceof SwarmError && err.code === "E_SHIM_FOREIGN") {
      const foreignPath = err.details?.path ?? path.resolve(shimDir);
      const res = buildResult(false, 2, {
        harnesses: selectedHarnesses,
        dest: promo.dest,
        version: promo.version,
        gitCommit: promo.gitCommit,
        gitDirty: promo.gitDirty,
        testsRan: promo.testsRan,
        error: `shim: refusing to overwrite foreign ${foreignPath}`
      });
      foreignShimFailures.add(res);
      return res;
    }
    return buildResult(false, err?.exitCode ?? 2, {
      harnesses: selectedHarnesses,
      dest: promo.dest,
      version: promo.version,
      gitCommit: promo.gitCommit,
      gitDirty: promo.gitDirty,
      testsRan: promo.testsRan,
      error: err.message
    });
  }
}

function printHelp(stdout) {
  stdout.write(
    [
      "Usage: agent-swarm [options]",
      "",
      "Options:",
      "  -g, --global                  Install globally (~/.gemini/config/plugins/agent-swarm or ~/.agents/plugins/agent-swarm)",
      "  --local                       Install for one project (config in the project, bundle in ~/.agent-swarm/)",
      "  --update                      Re-apply existing installation using saved .installed-meta.json",
      "  --project <dir>               Target project directory for local install (default: cwd)",
      "  --source <dir>                Source bundle repository (default: package root)",
      "  --dest <dir>                  Override bundle destination directory",
      "  --shim-dir <dir>              Write opt-in d3n-swarm CLI shim into <dir>",
      "  --harness <csv|all>           Harnesses: agy (global only), claude, codex, generic (local only), or all",
      "  --clean-loose-skills          Remove loose bundled agent-swarm skills under .agents/skills/ before export",
      "  --no-gitignore                Skip adding .swarm/ to <project>/.gitignore",
      "  --run-tests                   Run source repository tests before bundle promotion",
      "  --dry-run                     Validate and preview changes without writing files",
      "  --json                        Emit machine-readable JSON output",
      "  -y, --yes                     Non-interactive mode (auto-detect harnesses if --harness omitted)",
      "  -h, --help                    Show this help message"
    ].join("\n") + "\n"
  );
}

function parseCliArgs(argv) {
  const opts = {
    explicitGlobal: false,
    explicitLocal: false,
    update: false,
    project: null,
    source: null,
    dest: null,
    shimDir: null,
    harness: null,
    cleanLoose: false,
    gitignore: true,
    skipTests: true,
    dryRun: false,
    json: argv.includes("--json"),
    yes: false,
    help: false,
    error: null
  };

  const valueFlags = new Set(["--project", "--source", "--dest", "--shim-dir", "--harness"]);

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-g" || arg === "--global") {
      opts.explicitGlobal = true;
    } else if (arg === "--local") {
      opts.explicitLocal = true;
    } else if (arg === "--update") {
      opts.update = true;
    } else if (arg === "--clean-loose-skills") {
      opts.cleanLoose = true;
    } else if (arg === "--no-gitignore") {
      opts.gitignore = false;
    } else if (arg === "--run-tests") {
      opts.skipTests = false;
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--json") {
      opts.json = true;
    } else if (arg === "-y" || arg === "--yes") {
      opts.yes = true;
    } else if (arg === "-h" || arg === "--help") {
      opts.help = true;
    } else {
      const eqIdx = arg.indexOf("=");
      const flag = eqIdx !== -1 ? arg.slice(0, eqIdx) : arg;
      if (valueFlags.has(flag)) {
        let val;
        if (eqIdx !== -1) {
          val = arg.slice(eqIdx + 1);
        } else {
          val = argv[i + 1];
          if (val === undefined || val.startsWith("--")) {
            return { ...opts, error: `Missing value for ${flag}` };
          }
          i++;
        }
        if (flag === "--project") opts.project = val;
        else if (flag === "--source") opts.source = val;
        else if (flag === "--dest") opts.dest = val;
        else if (flag === "--shim-dir") opts.shimDir = val;
        else if (flag === "--harness") opts.harness = val;
      } else {
        return { ...opts, error: `Unknown argument "${arg}"` };
      }
    }
  }

  if (opts.explicitGlobal && opts.explicitLocal) {
    return { ...opts, error: "Conflicting flags: cannot pass both -g/--global and --local." };
  }
  return opts;
}

export async function runInstallCli(argv = process.argv.slice(2), ioOpts = {}) {
  const {
    stdin = process.stdin,
    stdout = process.stdout,
    stderr = process.stderr,
    cwd = process.cwd(),
    homeDir = os.homedir(),
    env = process.env,
    envPath = env?.PATH,
    platform = process.platform,
    isTTY = undefined,
    wizardRunner = null,
    runTests = defaultRunTests,
    checkUpdateImpl = checkForUpdate
  } = ioOpts;

  const opts = parseCliArgs(argv);
  if (opts.help) {
    printHelp(stdout);
    return 0;
  }

  const emitFailure = (exitCode, message, extra = {}) => {
    if (opts.json) {
      stdout.write(`${JSON.stringify({ ok: false, error: message, ...extra }, null, 2)}\n`);
    } else {
      stderr.write(`[agent-swarm] ${message}\n`);
    }
    return exitCode;
  };

  if (opts.error) {
    return emitFailure(1, opts.error);
  }

  const homeReal = resolveRealPath(path.resolve(homeDir));
  const projectRoot = opts.project !== null ? expandHomePath(opts.project, homeReal, cwd) : path.resolve(cwd);
  const sourceRoot = opts.source !== null ? expandHomePath(opts.source, homeReal, cwd) : path.resolve(BUNDLE_SOURCE_ROOT);
  const resolvedDestOpt = opts.dest !== null ? expandHomePath(opts.dest, homeReal, cwd) : null;
  const projReal = resolveRealPath(projectRoot);
  const hasExplicitScope = opts.explicitGlobal || opts.explicitLocal;
  const hasExplicitHarness = opts.harness !== null;
  const hasExplicitShimDir = opts.shimDir !== null;

  if (hasExplicitScope || hasExplicitHarness) {
    const tentativeTarget = opts.explicitGlobal ? "global" : "local";
    if (hasExplicitHarness) {
      try {
        parseHarnessList(opts.harness, { target: tentativeTarget });
      } catch (err) {
        return emitFailure(1, err.message);
      }
    }
  }

  const isInteractiveTty = isTTY !== undefined ? Boolean(isTTY) : Boolean(stdin?.isTTY && stdout?.isTTY);
  let target = opts.explicitGlobal ? "global" : "local";
  let effectiveProjReal = projReal;
  let harnesses = [];
  let cleanLoose = opts.cleanLoose;
  let resolvedShimDir = hasExplicitShimDir ? expandHomePath(opts.shimDir, homeReal, cwd) : null;
  let usedClackWizard = false;
  let wizardQuickUpdate = false;
  let existingVersion = null;
  const useWizard = !opts.update && !opts.yes && !opts.json && isInteractiveTty && (!hasExplicitHarness || !hasExplicitScope);

  // Before any install or harness is looked up. The wizard chooses the folder, so installBundle checks that one.
  if (!useWizard) {
    const refusal = installRefusal(projReal, homeReal, resolvedDestOpt);
    if (refusal) return emitFailure(2, refusal);
  }

  if (opts.update) {
    const existing = detectExistingInstall({
      projectRoot: projReal,
      homeDir: homeReal,
      preferredTarget: opts.explicitGlobal ? "global" : opts.explicitLocal ? "local" : null
    });
    if (!existing) {
      return emitFailure(
        1,
        "No existing agent-swarm installation found to update. Run `agent-swarm` to install first, also when you moved the project folder (use --global for Antigravity)."
      );
    }
    target = existing.target;
    existingVersion = existing.version;
    if (hasExplicitHarness) {
      try {
        harnesses = parseHarnessList(opts.harness, { target });
      } catch (err) {
        return emitFailure(1, err.message);
      }
    } else {
      harnesses = existing.harnesses;
    }
  } else if (useWizard) {
    const isHome = sameResolvedPath(projReal, homeReal);
    const initialTarget = opts.explicitGlobal ? "global" : opts.explicitLocal ? "local" : isHome ? "global" : "local";
    const detected = detectInstalledHarnesses({ projectRoot: projReal, homeDir: homeReal, target: initialTarget });
    let initialHarnesses = detected;
    if (hasExplicitHarness) {
      try {
        initialHarnesses = parseHarnessList(opts.harness, { target: initialTarget });
      } catch {
        initialHarnesses = [];
      }
    }
    const runner = wizardRunner ?? runInteractiveWizard;
    usedClackWizard = !wizardRunner;
    let wizardRes;
    try {
      wizardRes = await runner(
        {
          target: initialTarget,
          explicitTarget: hasExplicitScope,
          harnesses: initialHarnesses,
          detectedHarnesses: detected,
          cleanLoose,
          shimDir: resolvedShimDir,
          explicitShimDir: hasExplicitShimDir
        },
        {
          stdin,
          stdout,
          projectRoot: projReal,
          homeDir: homeReal,
          sourceRoot,
          env,
          envPath,
          platform,
          checkUpdateImpl
        }
      );
    } catch (err) {
      return emitFailure(1, err.message);
    }
    if (!wizardRes || wizardRes.aborted) {
      if (!wizardRes?.alreadyPrintedCancel) {
        stdout.write("Cancelled. No files were written.\n");
      }
      return 0;
    }
    target = wizardRes.target ?? initialTarget;
    if (wizardRes.projectRoot) {
      effectiveProjReal = resolveRealPath(path.resolve(wizardRes.projectRoot));
    }
    cleanLoose = wizardRes.cleanLoose ?? cleanLoose;
    wizardQuickUpdate = Boolean(wizardRes.quickUpdate);
    existingVersion = wizardRes.existingVersion ?? null;
    if (!hasExplicitShimDir && wizardRes.shimDir) {
      resolvedShimDir = expandHomePath(wizardRes.shimDir, homeReal, cwd);
    }
    try {
      harnesses = parseHarnessList(wizardRes.harnesses, { target });
    } catch (err) {
      return emitFailure(1, err.message);
    }
  } else {
    if (hasExplicitHarness) {
      try {
        harnesses = parseHarnessList(opts.harness, { target });
      } catch (err) {
        return emitFailure(1, err.message);
      }
    } else {
      harnesses = detectInstalledHarnesses({ projectRoot: projReal, homeDir: homeReal, target });
      if (harnesses.length === 0) {
        return emitFailure(
          1,
          `No installed AI coding harnesses detected for ${target} install. Pass --harness <${(target === "local" ? LOCAL_HARNESSES : GLOBAL_HARNESSES).join("|")}|all> or run interactively without -y.`
        );
      }
    }
  }

  let clack = null;
  let clackIo = null;
  let spin = null;
  if (usedClackWizard && !opts.json) {
    clack = await loadClackPrompts();
    clackIo = { input: stdin, output: wrapOutputStream(stdout, stdin) };
    spin = clack.spinner(clackIo);
    spin.start(wizardQuickUpdate ? "Updating bundle & syncing adapters..." : "Installing bundle & exporting adapters...");
  }

  // Asked before the install writes its own meta file.
  const firstInstall = !detectExistingInstall({ projectRoot: effectiveProjReal, homeDir: homeReal, preferredTarget: target });

  const res = installBundle({
    sourceRoot,
    projectRoot: effectiveProjReal,
    target,
    dest: resolvedDestOpt,
    harnesses,
    cleanLoose,
    gitignore: opts.gitignore,
    dryRun: opts.dryRun,
    skipTests: opts.skipTests,
    homeDir: homeReal,
    runTests,
    stderr,
    shimDir: resolvedShimDir
  });

  if (opts.json) {
    stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    if (!res.ok && (foreignShimFailures.has(res) || res.error?.startsWith("shim: refusing to overwrite foreign "))) {
      stderr.write(`${res.error}\n`);
    }
  } else if (res.ok) {
    const cliCheck = usedClackWizard && !res.dryRun ? verifyInstalledCli(res.dest) : null;
    if (spin) {
      const verb = wizardQuickUpdate || existingVersion ? "Updated" : "Installed";
      const verText =
        existingVersion && existingVersion !== res.version
          ? `${existingVersion} → ${res.version}`
          : `v${res.version}`;
      const verifiedSuffix = cliCheck?.ok ? ` (verified: d3n-swarm ${cliCheck.version})` : "";
      spin.stop(res.dryRun ? `Dry run complete (${verText})` : `${verb} ${verText}${verifiedSuffix}`);
    }

    const label = res.dryRun ? "DRY_RUN" : "INSTALLED";
    stdout.write(
      `${label} ${res.dest} (target: ${res.target}, harnesses: ${res.harnesses.join(",")})\n`
    );
    const agyDest = path.join(homeReal, ".gemini", "config", "plugins", "agent-swarm");
    for (const harness of res.harnesses) {
      const note = harness === "codex" && !res.dryRun ? " (run /hooks inside Codex CLI to approve .codex/hooks.json)" : "";
      const state = harness === "agy" ? (sameResolvedPath(res.dest, agyDest) ? "loads this bundle directly" : `loads a bundle only from ${agyDest}`) : `adapter ${res.dryRun ? "would be exported" : "exported"}`;
      stdout.write(`  ${HARNESS_META[harness].label}: ${state}${note}\n`);
    }
    if (res.cleanedLooseSkills.length > 0) {
      stdout.write(`  Cleaned loose skills: ${res.cleanedLooseSkills.join(", ")}\n`);
    }
    if (res.keptLooseSkills.length > 0) {
      stdout.write(`  Kept loose skills: ${res.keptLooseSkills.join(", ")}\n`);
    }
    if (res.gitignoreUpdated) {
      stdout.write("  Updated .gitignore with .swarm/\n");
    }
    if (res.removedOldBundle) {
      stdout.write(`  Removed old bundle: ${res.removedOldBundle}\n`);
    }
    if (res.shim) {
      const shimParent = path.dirname(res.shim);
      stdout.write(`  Shim written: ${res.shim}\n`);
      if (!isDirOnPath(shimParent, { envPath, platform, homeDir: homeReal })) {
        if (platform === "win32") {
          stdout.write(`  Note: "${shimParent}" is not on PATH. Add it to your User PATH to run \`d3n-swarm\` directly.\n`);
        } else {
          stdout.write(`  Note: "${shimParent}" is not on PATH. Add this to your shell profile:\n`);
          stdout.write(`        export PATH="${shimParent}:$PATH"\n`);
        }
      }
    }
    if (Array.isArray(res.warnings) && res.warnings.length > 0) {
      for (const warn of res.warnings) {
        stderr.write(`[agent-swarm] warning: ${warn}\n`);
      }
    }
    const hasCli = Boolean(findCommandOnPath("d3n-swarm", { envPath, platform, homeDir: homeReal }));
    const cmd = hasCli ? "d3n-swarm" : `node "${path.join(res.dest, "scripts", "swarm.mjs")}"`;
    if (firstInstall && !res.dryRun) {
      stdout.write(`Next: run "${cmd} init" in your project\n`);
      // 128 is "not a repository"; a machine without git gets no note.
      if (target === "local" && git(effectiveProjReal, ["rev-parse", "--git-dir"]).status === 128) {
        stdout.write(`Note: ${effectiveProjReal} is not a git repository yet: run git init there first\n`);
      }
    }
    if (clack && clackIo) {
      clack.outro(
        res.dryRun
          ? "Dry run complete."
          : wizardQuickUpdate
            ? "Done! Everything is up to date."
            : firstInstall
              ? `Done! Run \`${cmd} init\` in your project.`
              : `Done! Run \`${cmd} --help\` to get started.`,
        clackIo
      );
    }
  } else if (foreignShimFailures.has(res) || res.error?.startsWith("shim: refusing to overwrite foreign ")) {
    if (spin) spin.stop("Installation failed.");
    stderr.write(`${res.error}\n`);
    if (clack && clackIo) {
      clack.cancel("Installation failed.", clackIo);
    }
  } else {
    if (spin) spin.stop("Installation failed.");
    stderr.write(`[agent-swarm] ${res.error}\n`);
    if (clack && clackIo) {
      clack.cancel("Installation failed.", clackIo);
    }
  }

  return res.ok ? 0 : (failureExitCodes.get(res) ?? 2);
}

if (
  process.argv[1] &&
  resolveRealPath(process.argv[1]).toLowerCase() === resolveRealPath(fileURLToPath(import.meta.url)).toLowerCase()
) {
  process.exitCode = await runInstallCli();
}
