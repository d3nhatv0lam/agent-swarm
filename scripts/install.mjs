#!/usr/bin/env node
/**
 * Zero-dependency npx installer & interactive setup wizard (`scripts/install.mjs`).
 * Supports Local (`<project>`) and Global (`-g` / `--global`) multi-harness installs
 * across Antigravity (`agy`), Claude Code (`claude`), OpenAI Codex CLI (`codex`),
 * and Tier-2 Generic (`generic`), plus Model Tier Profiles and loose-skill cleanup.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { SwarmError } from "./lib/cmd/common.mjs";
import { relativeTo } from "./lib/glob.mjs";
import { resolveRealPath } from "./lib/lanes.mjs";
import { writeShim } from "./lib/shim.mjs";
import { BUNDLE_ITEMS, defaultRunTests, promoteBundle, resolveInstallDest } from "./self-update.mjs";
import { EXPORTED_SKILLS, exportAdapters } from "./sync-adapters.mjs";

export const BUNDLE_SOURCE_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
export const LOCAL_HARNESSES = Object.freeze(["agy", "claude", "codex", "generic"]);
export const GLOBAL_HARNESSES = Object.freeze(["agy", "claude", "codex"]);
export const MODEL_PROFILES = Object.freeze(["balanced", "quota-saver", "max-frontier"]);
export const LOOSE_SKILL_NAMES = Object.freeze(["agent-swarm", ...EXPORTED_SKILLS]);

const HARNESS_LABELS = Object.freeze({
  agy: "Antigravity (native plugin bundle + PreToolUse hooks)",
  claude: "Claude Code (.claude/agents/*.md, skills, settings.json hooks)",
  codex: "OpenAI Codex CLI (.codex/agents/*.toml, .agents/skills, hooks.json)",
  generic: "Generic / Tier-2 (AGENTS.md marker block + .agent-swarm/roles)"
});

const PROFILE_LABELS = Object.freeze({
  balanced: "Balanced — frontier orchestrator, specialist coder, distinct reviewer, fast executor",
  "quota-saver": "Quota-Saver — fast/cheap subagents with distinct mid-tier reviewer",
  "max-frontier": "Max-Frontier — top-tier capability across orchestrator, coder, and reviewer"
});

const failureExitCodes = new WeakMap();
const foreignShimFailures = new WeakSet();

function sameResolvedPath(a, b) {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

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
  const hasAgy =
    Boolean(home && existsPath(path.join(home, ".gemini"))) ||
    Boolean(proj && existsPath(path.join(proj, ".agents", "plugins")));
  if (hasAgy) detected.push("agy");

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

export function applyModelProfile(modelsObj, profile = "balanced") {
  if (!modelsObj || typeof modelsObj !== "object" || Array.isArray(modelsObj)) {
    throw new Error("models.json must contain a JSON object.");
  }
  if (!MODEL_PROFILES.includes(profile)) {
    throw new Error(`Unknown model profile "${profile}". Expected: ${MODEL_PROFILES.join(", ")}.`);
  }
  const next = structuredClone(modelsObj);
  if (profile === "balanced") {
    return next;
  }

  if (!next.tiers || typeof next.tiers !== "object" || Array.isArray(next.tiers)) {
    next.tiers = {};
  }
  const setTier = (tierName, { subagentModel, claude, effort }) => {
    const cur = next.tiers[tierName] && typeof next.tiers[tierName] === "object" ? next.tiers[tierName] : {};
    const curAgy = cur.agy && typeof cur.agy === "object" ? cur.agy : {};
    const curCodex = cur.codex && typeof cur.codex === "object" ? cur.codex : {};
    next.tiers[tierName] = {
      ...cur,
      agy: { ...curAgy, subagentModel },
      claude,
      codex: { ...curCodex, effort }
    };
  };

  if (profile === "quota-saver") {
    setTier("TIER_2_SPECIALIST", { subagentModel: "flash", claude: "haiku", effort: "low" });
    setTier("TIER_2_REVIEWER", { subagentModel: "inherit", claude: "sonnet", effort: "medium" });
    setTier("TIER_3_FAST_CHEAP", { subagentModel: "flash", claude: "haiku", effort: "low" });
  } else if (profile === "max-frontier") {
    setTier("TIER_1_FRONTIER", { subagentModel: "pro", claude: "opus", effort: "high" });
    setTier("TIER_2_SPECIALIST", { subagentModel: "pro", claude: "opus", effort: "high" });
    setTier("TIER_2_REVIEWER", { subagentModel: "inherit", claude: "opus", effort: "high" });
    setTier("TIER_3_FAST_CHEAP", { subagentModel: "flash", claude: "sonnet", effort: "medium" });
  }
  return next;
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

function validateLocalInstallTargets(projReal, selectedHarnesses, { cleanLoose = false, checkDefaultBundleDest = true } = {}) {
  validateContainedTarget(path.join(projReal, ".agents"), projReal, ".agents", { expectType: "dir" });
  validateContainedTarget(path.join(projReal, ".agents", "plugins"), projReal, ".agents/plugins", { expectType: "dir" });
  if (checkDefaultBundleDest) {
    const destReal = resolveRealPath(path.join(projReal, ".agents", "plugins", "agent-swarm"));
    if (relativeTo(destReal, projReal)?.toLowerCase() !== ".agents/plugins/agent-swarm") {
      throw makeSafetyError(
        `Refusing local install: bundle destination resolves outside ".agents/plugins/agent-swarm" ("${destReal}").`
      );
    }
  }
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
    const lines = raw.split(/\r?\n/);
    const hasSwarm = lines.some((line) => /^(?:\/)?\.swarm(?:\/|\/\*\*)?$/.test(line.trim()));
    if (hasSwarm) {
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
  const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n([\s\S]*))?$/);
  if (!fmMatch) return false;
  const [, fmText, body = ""] = fmMatch;
  let fmName = null;
  let fmDesc = "";
  let inDesc = false;
  for (const line of fmText.split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*?)\s*$/);
    if (kv) {
      inDesc = false;
      const [, key, val] = kv;
      if (key === "name" && fmName === null) {
        fmName = val.replace(/^(['"])(.*)\1$/, "$2").trim();
      } else if (key === "description") {
        fmDesc = val;
        inDesc = true;
      }
    } else if (inDesc && /^\s+/.test(line)) {
      fmDesc += ` ${line.trim()}`;
    } else {
      inDesc = false;
    }
  }
  if (fmName !== skillName) return false;
  return fmDesc.includes("agent-swarm") || body.includes("npx github:d3nhatv0lam/agent-swarm");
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

function createLineReader(stdin) {
  let buffer = "";
  let ended = false;
  const waiters = [];

  const flush = () => {
    while (waiters.length > 0) {
      const idx = buffer.indexOf("\n");
      if (idx !== -1) {
        const line = buffer.slice(0, idx).replace(/\r$/, "");
        buffer = buffer.slice(idx + 1);
        waiters.shift()(line);
      } else if (ended) {
        const tail = buffer.length > 0 ? buffer.replace(/\r$/, "") : null;
        buffer = "";
        waiters.shift()(tail);
      } else {
        break;
      }
    }
  };

  const onData = (chunk) => {
    buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    flush();
  };
  const onEnd = () => {
    ended = true;
    flush();
  };

  stdin.on("data", onData);
  stdin.on("end", onEnd);
  stdin.on("close", onEnd);
  if (typeof stdin.resume === "function") stdin.resume();

  return {
    readLine() {
      return new Promise((resolve) => {
        waiters.push(resolve);
        flush();
      });
    },
    close() {
      stdin.off("data", onData);
      stdin.off("end", onEnd);
      stdin.off("close", onEnd);
      if (typeof stdin.pause === "function") stdin.pause();
    }
  };
}

function runRawKeyLoop(stdin, stdout, render, onKey) {
  return new Promise((resolve) => {
    const wasRaw = Boolean(stdin.isRaw);
    readline.emitKeypressEvents(stdin);
    if (typeof stdin.setRawMode === "function") stdin.setRawMode(true);
    if (typeof stdin.resume === "function") stdin.resume();

    let renderedLines = 0;
    const draw = (extraMsg = "") => {
      if (renderedLines > 0) {
        stdout.write(`\x1b[${renderedLines}A\r\x1b[J`);
      }
      const text = render(extraMsg);
      stdout.write(text);
      renderedLines = text.split("\n").length - 1;
    };

    const cleanup = () => {
      stdin.off("keypress", handleKeypress);
      stdin.off("end", handleClose);
      stdin.off("close", handleClose);
      if (typeof stdin.setRawMode === "function") stdin.setRawMode(wasRaw);
      if (typeof stdin.pause === "function") stdin.pause();
    };

    const handleClose = () => {
      cleanup();
      resolve({ aborted: true });
    };

    const handleKeypress = (str, key = {}) => {
      if ((key.ctrl && key.name === "c") || key.name === "escape" || str === "\x03" || str === "\x1b") {
        cleanup();
        stdout.write("\n");
        resolve({ aborted: true });
        return;
      }
      const outcome = onKey(str, key);
      if (outcome?.aborted) {
        cleanup();
        stdout.write("\n");
        resolve({ aborted: true });
        return;
      }
      if (outcome?.done) {
        cleanup();
        resolve({ aborted: false, value: outcome.value });
        return;
      }
      draw(outcome?.hint ?? "");
    };

    stdin.on("keypress", handleKeypress);
    stdin.on("end", handleClose);
    stdin.on("close", handleClose);
    draw();
  });
}

async function promptSingleSelect({ title, options, defaultId, stdin, stdout, lineReader, useRaw }) {
  let cursor = Math.max(0, options.findIndex((o) => o.id === defaultId));

  if (useRaw) {
    const res = await runRawKeyLoop(
      stdin,
      stdout,
      (hint) => {
        const lines = [`\n${title} (Up/Down to move, Enter to confirm, Esc to cancel)`];
        options.forEach((opt, i) => {
          const pointer = i === cursor ? ">" : " ";
          const radio = i === cursor ? "(*)" : "( )";
          lines.push(`  ${pointer} ${radio} ${i + 1}. ${opt.id} — ${opt.label}`);
        });
        if (hint) lines.push(`  [!] ${hint}`);
        return `${lines.join("\n")}\n`;
      },
      (str, key) => {
        if (key.name === "up" || str === "k") {
          cursor = (cursor - 1 + options.length) % options.length;
          return {};
        }
        if (key.name === "down" || str === "j") {
          cursor = (cursor + 1) % options.length;
          return {};
        }
        if (str === "q") return { aborted: true };
        if (/^[1-9]$/.test(str ?? "")) {
          const idx = Number(str) - 1;
          if (idx < options.length) {
            cursor = idx;
            return { done: true, value: options[cursor].id };
          }
        }
        if (key.name === "return" || key.name === "enter" || str === "\r" || str === "\n") {
          return { done: true, value: options[cursor].id };
        }
        return {};
      }
    );
    return res.aborted ? null : res.value;
  }

  stdout.write(`\n${title}\n`);
  options.forEach((opt, i) => {
    const mark = i === cursor ? "*" : " ";
    stdout.write(`  [${mark}] ${i + 1}. ${opt.id} — ${opt.label}\n`);
  });
  while (true) {
    stdout.write(`Choose [1-${options.length}] (default ${options[cursor].id}, q to cancel): `);
    const line = await lineReader.readLine();
    if (line === null) return null;
    const trimmed = line.trim().toLowerCase();
    if (trimmed === "") return options[cursor].id;
    if (trimmed === "q" || trimmed === "cancel" || trimmed === "exit") return null;
    const asNum = Number(trimmed);
    if (Number.isInteger(asNum) && asNum >= 1 && asNum <= options.length) {
      return options[asNum - 1].id;
    }
    const byId = options.find((o) => o.id.toLowerCase() === trimmed);
    if (byId) return byId.id;
    stdout.write(`  Invalid choice "${line.trim()}". Enter 1-${options.length} or option name.\n`);
  }
}

async function promptMultiSelect({ title, options, defaultIds, stdin, stdout, lineReader, useRaw }) {
  const checked = new Set(defaultIds.filter((id) => options.some((o) => o.id === id)));
  let cursor = 0;

  if (useRaw) {
    const res = await runRawKeyLoop(
      stdin,
      stdout,
      (hint) => {
        const lines = [`\n${title} (Up/Down move, Space toggle, a all, Enter confirm, Esc cancel)`];
        options.forEach((opt, i) => {
          const pointer = i === cursor ? ">" : " ";
          const box = checked.has(opt.id) ? "[x]" : "[ ]";
          lines.push(`  ${pointer} ${box} ${i + 1}. ${opt.id} — ${opt.label}`);
        });
        if (hint) lines.push(`  [!] ${hint}`);
        return `${lines.join("\n")}\n`;
      },
      (str, key) => {
        if (key.name === "up" || str === "k") {
          cursor = (cursor - 1 + options.length) % options.length;
          return {};
        }
        if (key.name === "down" || str === "j") {
          cursor = (cursor + 1) % options.length;
          return {};
        }
        if (key.name === "space" || str === " ") {
          const id = options[cursor].id;
          if (checked.has(id)) checked.delete(id);
          else checked.add(id);
          return {};
        }
        if (str === "a") {
          if (checked.size === options.length) checked.clear();
          else options.forEach((o) => checked.add(o.id));
          return {};
        }
        if (/^[1-9]$/.test(str ?? "")) {
          const idx = Number(str) - 1;
          if (idx < options.length) {
            const id = options[idx].id;
            if (checked.has(id)) checked.delete(id);
            else checked.add(id);
            cursor = idx;
          }
          return {};
        }
        if (str === "q") return { aborted: true };
        if (key.name === "return" || key.name === "enter" || str === "\r" || str === "\n") {
          if (checked.size === 0) {
            return { hint: "Select at least one harness (Space to toggle)." };
          }
          return { done: true, value: options.map((o) => o.id).filter((id) => checked.has(id)) };
        }
        return {};
      }
    );
    return res.aborted ? null : res.value;
  }

  stdout.write(`\n${title}\n`);
  options.forEach((opt, i) => {
    const box = checked.has(opt.id) ? "[x]" : "[ ]";
    stdout.write(`  ${box} ${i + 1}. ${opt.id} — ${opt.label}\n`);
  });
  while (true) {
    const defText = checked.size > 0 ? [...checked].join(",") : "none pre-selected";
    stdout.write(`Select comma-separated numbers/names or "all" (default: ${defText}, q to cancel): `);
    const line = await lineReader.readLine();
    if (line === null) return null;
    const trimmed = line.trim().toLowerCase();
    if (trimmed === "q" || trimmed === "cancel" || trimmed === "exit") return null;
    if (trimmed === "") {
      if (checked.size > 0) {
        return options.map((o) => o.id).filter((id) => checked.has(id));
      }
      stdout.write("  Select at least one harness.\n");
      continue;
    }
    if (trimmed === "all") {
      return options.map((o) => o.id);
    }
    const picked = new Set();
    let invalid = null;
    for (const part of trimmed.split(",")) {
      const tok = part.trim();
      if (!tok) {
        invalid = "(empty)";
        break;
      }
      const num = Number(tok);
      if (Number.isInteger(num) && num >= 1 && num <= options.length) {
        picked.add(options[num - 1].id);
        continue;
      }
      const opt = options.find((o) => o.id.toLowerCase() === tok);
      if (opt) {
        picked.add(opt.id);
        continue;
      }
      invalid = tok;
      break;
    }
    if (invalid || picked.size === 0) {
      stdout.write(`  Invalid selection "${invalid ?? ""}". Try e.g. 1,2 or claude,codex.\n`);
      continue;
    }
    return options.map((o) => o.id).filter((id) => picked.has(id));
  }
}

async function promptConfirm({ message, defaultYes = true, stdin, stdout, lineReader, useRaw }) {
  const suffix = defaultYes ? "[Y/n]" : "[y/N]";
  if (useRaw) {
    const res = await runRawKeyLoop(
      stdin,
      stdout,
      () => `\n${message} ${suffix} (Enter default, Esc to cancel): `,
      (str, key) => {
        if (str === "y" || str === "Y") return { done: true, value: true };
        if (str === "n" || str === "N") return { done: true, value: false };
        if (str === "q") return { aborted: true };
        if (key.name === "return" || key.name === "enter" || str === "\r" || str === "\n") {
          return { done: true, value: defaultYes };
        }
        return {};
      }
    );
    stdout.write("\n");
    return res.aborted ? null : res.value;
  }

  while (true) {
    stdout.write(`\n${message} ${suffix}: `);
    const line = await lineReader.readLine();
    if (line === null) return null;
    const trimmed = line.trim().toLowerCase();
    if (trimmed === "") return defaultYes;
    if (trimmed === "y" || trimmed === "yes") return true;
    if (trimmed === "n" || trimmed === "no") return false;
    if (trimmed === "q" || trimmed === "cancel" || trimmed === "exit") return null;
    stdout.write("  Please enter y or n.\n");
  }
}

export async function runInteractiveWizard(
  initial = {},
  { stdin = process.stdin, stdout = process.stdout, projectRoot = process.cwd(), homeDir = os.homedir() } = {}
) {
  const projReal = resolveRealPath(path.resolve(projectRoot));
  const homeReal = resolveRealPath(path.resolve(homeDir));
  const isHome = sameResolvedPath(projReal, homeReal);
  const useRaw = Boolean(stdin?.isTTY && typeof stdin.setRawMode === "function");
  const lineReader = useRaw ? null : createLineReader(stdin);

  try {
    stdout.write("=== agent-swarm Setup Wizard ===\n");

    // Step 1: Install scope
    let target = initial?.target === "global" || initial?.target === "local" ? initial.target : (isHome ? "global" : "local");
    if (!initial?.explicitTarget) {
      const pickedTarget = await promptSingleSelect({
        title: "Step 1/4 — Select installation scope:",
        options: [
          { id: "local", label: `Local project (${projReal})` },
          { id: "global", label: `Global user config (${homeReal})` }
        ],
        defaultId: target,
        stdin,
        stdout,
        lineReader,
        useRaw
      });
      if (!pickedTarget) return { aborted: true };
      target = pickedTarget;
    }

    // Step 2: Multi-select harnesses (pre-checked by detection only — no hardcoded bias)
    const available = target === "global" ? GLOBAL_HARNESSES : LOCAL_HARNESSES;
    const detected = detectInstalledHarnesses({ projectRoot: projReal, homeDir: homeReal, target });
    const initialHarnesses =
      Array.isArray(initial?.harnesses) && initial.harnesses.length > 0
        ? initial.harnesses.filter((h) => available.includes(h))
        : detected;
    const harnesses = await promptMultiSelect({
      title: "Step 2/4 — Select harnesses to configure:",
      options: available.map((id) => ({
        id,
        label: `${HARNESS_LABELS[id]}${detected.includes(id) ? " [detected]" : ""}`
      })),
      defaultIds: initialHarnesses,
      stdin,
      stdout,
      lineReader,
      useRaw
    });
    if (!harnesses || harnesses.length === 0) return { aborted: true };

    // Step 3: Model tier profile
    const defaultProfile = MODEL_PROFILES.includes(initial?.profile) ? initial.profile : "balanced";
    const profile = await promptSingleSelect({
      title: "Step 3/4 — Select model tier profile:",
      options: MODEL_PROFILES.map((id) => ({ id, label: PROFILE_LABELS[id] })),
      defaultId: defaultProfile,
      stdin,
      stdout,
      lineReader,
      useRaw
    });
    if (!profile) return { aborted: true };

    // Step 4: Loose-skills cleanup (when detected) & summary confirmation
    const scopeRoot = target === "global" ? homeReal : projReal;
    const looseExist = hasAnyLooseSkill(scopeRoot);
    let cleanLoose = Boolean(initial?.cleanLoose);
    if (looseExist && !initial?.cleanLoose) {
      const cleanChoice = await promptConfirm({
        message: `Found loose skills under ${path.join(scopeRoot, ".agents", "skills")}. Clean {${LOOSE_SKILL_NAMES.join(",")}} before installing?`,
        defaultYes: true,
        stdin,
        stdout,
        lineReader,
        useRaw
      });
      if (cleanChoice === null) return { aborted: true };
      cleanLoose = cleanChoice;
    }

    const previewDest =
      target === "global"
        ? harnesses.includes("agy")
          ? path.join(homeReal, ".gemini", "config", "plugins", "agent-swarm")
          : path.join(homeReal, ".agents", "plugins", "agent-swarm")
        : path.join(projReal, ".agents", "plugins", "agent-swarm");

    stdout.write("\n--- Install Summary ---\n");
    stdout.write(`  Scope:        ${target}\n`);
    stdout.write(`  Bundle dest:  ${previewDest}\n`);
    stdout.write(`  Harnesses:    ${harnesses.join(", ")}\n`);
    stdout.write(`  Profile:      ${profile}\n`);
    stdout.write(`  Clean loose:  ${cleanLoose ? "yes" : "no"}\n`);

    const confirmed = await promptConfirm({
      message: "Step 4/4 — Proceed with installation?",
      defaultYes: true,
      stdin,
      stdout,
      lineReader,
      useRaw
    });
    if (!confirmed) return { aborted: true };

    return { aborted: false, target, harnesses, profile, cleanLoose };
  } finally {
    if (lineReader) lineReader.close();
  }
}

export function installBundle({
  sourceRoot = BUNDLE_SOURCE_ROOT,
  projectRoot = process.cwd(),
  target = "local",
  dest = null,
  harnesses = [],
  profile = "balanced",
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
      profile: String(profile ?? ""),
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

  if (!MODEL_PROFILES.includes(profile)) {
    return buildResult(false, 1, {
      harnesses: selectedHarnesses,
      error: `Unknown model profile "${profile}". Expected: ${MODEL_PROFILES.join(", ")}.`
    });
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
      const customResolved = resolveInstallDest({ repoRoot: srcReal, projectRoot: projReal, target, dest, homeDir: homeReal });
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
    bundleDest = path.join(projReal, ".agents", "plugins", "agent-swarm");
    bundleTargetLabel = "local";
  }

  const scopeRoot = target === "global" ? homeReal : projReal;

  // Pre-flight safety checks before any disk mutation
  if (target === "local") {
    try {
      validateLocalInstallTargets(projReal, selectedHarnesses, {
        cleanLoose: Boolean(cleanLoose),
        checkDefaultBundleDest: dest === null || dest === undefined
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
    target: bundleTargetLabel === "global-neutral" || bundleTargetLabel === "custom" ? "global" : bundleTargetLabel,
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
    // 1. Rewrite <dest>/models.json + .installed-meta.json BEFORE exportAdapters
    const destModelsPath = path.join(promo.dest, "models.json");
    const installedModels = JSON.parse(fs.readFileSync(destModelsPath, "utf8"));
    const profiledModels = applyModelProfile(installedModels, profile);
    fs.writeFileSync(destModelsPath, `${JSON.stringify(profiledModels, null, 2)}\n`, "utf8");

    const metaPath = path.join(promo.dest, ".installed-meta.json");
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    meta.target = bundleTargetLabel;
    meta.profile = profile;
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
    if (shimDir) {
      extra.shim = writeShim({ binDir: path.resolve(shimDir), bundleRoot: promo.dest });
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
      "  --local                       Install locally inside project directory (.agents/plugins/agent-swarm)",
      "  --project <dir>               Target project directory for local install (default: cwd)",
      "  --source <dir>                Source bundle repository (default: package root)",
      "  --dest <dir>                  Override bundle destination directory",
      "  --shim-dir <dir>              Write opt-in d3n-swarm CLI shim into <dir>",
      "  --harness <csv|all>           Harnesses: agy, claude, codex, generic (local only), or all",
      "  --profile <name>              Model profile: balanced (default) | quota-saver | max-frontier",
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
    project: null,
    source: null,
    dest: null,
    shimDir: null,
    harness: null,
    profile: "balanced",
    cleanLoose: false,
    gitignore: true,
    skipTests: true,
    dryRun: false,
    json: argv.includes("--json"),
    yes: false,
    help: false,
    error: null
  };

  const valueFlags = new Set(["--project", "--source", "--dest", "--shim-dir", "--harness", "--profile"]);

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-g" || arg === "--global") {
      opts.explicitGlobal = true;
    } else if (arg === "--local") {
      opts.explicitLocal = true;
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
        else if (flag === "--profile") opts.profile = val;
      } else {
        return { ...opts, error: `Unknown argument "${arg}"` };
      }
    }
  }

  if (opts.explicitGlobal && opts.explicitLocal) {
    return { ...opts, error: "Conflicting flags: cannot pass both -g/--global and --local." };
  }
  if (!MODEL_PROFILES.includes(opts.profile)) {
    return { ...opts, error: `Unknown model profile "${opts.profile}". Expected: ${MODEL_PROFILES.join(", ")}.` };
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
    isTTY = undefined,
    wizardRunner = null,
    runTests = defaultRunTests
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

  const projectRoot = path.resolve(opts.project ?? cwd);
  const sourceRoot = path.resolve(opts.source ?? BUNDLE_SOURCE_ROOT);
  const homeReal = resolveRealPath(path.resolve(homeDir));
  const projReal = resolveRealPath(projectRoot);
  const hasExplicitScope = opts.explicitGlobal || opts.explicitLocal;
  const hasExplicitHarness = opts.harness !== null;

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
  let harnesses = [];
  let profile = opts.profile;
  let cleanLoose = opts.cleanLoose;

  if (!opts.yes && !opts.json && isInteractiveTty && (!hasExplicitHarness || !hasExplicitScope)) {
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
    const wizardRes = await runner(
      {
        target: initialTarget,
        explicitTarget: hasExplicitScope,
        harnesses: initialHarnesses,
        detectedHarnesses: detected,
        profile,
        cleanLoose
      },
      { stdin, stdout, projectRoot: projReal, homeDir: homeReal }
    );
    if (!wizardRes || wizardRes.aborted) {
      stdout.write("Cancelled. No files were written.\n");
      return 0;
    }
    target = wizardRes.target ?? initialTarget;
    profile = wizardRes.profile ?? profile;
    cleanLoose = wizardRes.cleanLoose ?? cleanLoose;
    try {
      harnesses = parseHarnessList(wizardRes.harnesses, { target });
    } catch (err) {
      return emitFailure(1, err.message);
    }
    if (!MODEL_PROFILES.includes(profile)) {
      return emitFailure(1, `Unknown model profile "${profile}". Expected: ${MODEL_PROFILES.join(", ")}.`);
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
          `No installed AI coding harnesses detected for ${target} install. Pass --harness <agy|claude|codex${target === "local" ? "|generic" : ""}|all> or run interactively without -y.`
        );
      }
    }
  }

  const res = installBundle({
    sourceRoot,
    projectRoot: projReal,
    target,
    dest: opts.dest,
    harnesses,
    profile,
    cleanLoose,
    gitignore: opts.gitignore,
    dryRun: opts.dryRun,
    skipTests: opts.skipTests,
    homeDir: homeReal,
    runTests,
    stderr,
    shimDir: opts.shimDir !== null ? path.resolve(cwd, opts.shimDir) : null
  });

  if (opts.json) {
    stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    if (!res.ok && (foreignShimFailures.has(res) || res.error?.startsWith("shim: refusing to overwrite foreign "))) {
      stderr.write(`${res.error}\n`);
    }
  } else if (res.ok) {
    const label = res.dryRun ? "DRY_RUN" : "INSTALLED";
    stdout.write(
      `${label} ${res.dest} (target: ${res.target}, harnesses: ${res.harnesses.join(",")}, profile: ${res.profile})\n`
    );
    if (res.adaptersExported.length > 0) {
      stdout.write(`  Adapters exported: ${res.adaptersExported.join(", ")}\n`);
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
    if (res.shim) {
      stdout.write(`  Shim written: ${res.shim}\n`);
    }
    if (!res.dryRun && res.harnesses.includes("codex")) {
      stdout.write("  Note: Run /hooks inside Codex CLI to approve .codex/hooks.json.\n");
    }
  } else if (foreignShimFailures.has(res) || res.error?.startsWith("shim: refusing to overwrite foreign ")) {
    stderr.write(`${res.error}\n`);
  } else {
    stderr.write(`[agent-swarm] ${res.error}\n`);
  }

  return res.ok ? 0 : (failureExitCodes.get(res) ?? 2);
}

if (
  process.argv[1] &&
  resolveRealPath(process.argv[1]).toLowerCase() === resolveRealPath(fileURLToPath(import.meta.url)).toLowerCase()
) {
  process.exitCode = await runInstallCli();
}
