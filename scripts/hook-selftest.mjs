#!/usr/bin/env node
/**
 * Hook payload selftest helper for Claude Code & Codex CLI (v2.1, E12).
 * Built on `scripts/hook-probe.mjs`:
 *   - `--action enable`   (default): back up hook config, register `hook-probe.mjs`, print scripted guide.
 *   - `--action guide`             : print scripted tool calls guide without touching files.
 *   - `--action sanitize`          : redact paths & secrets from `.swarm/hook-probe.jsonl` -> `tests/fixtures/<harness>/`.
 *   - `--action restore`           : restore pre-selftest hook config from backup.
 *
 * Usage:
 *   node scripts/hook-selftest.mjs --harness claude|codex [--repo <dir>] [--action enable|guide|sanitize|restore]
 *                                  [--in <probe.jsonl>] [--out <fixture.jsonl>] [--name <filename>]
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { toPosix } from "./lib/glob.mjs";
import { hookCommandFor } from "./sync-adapters.mjs";

export const BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
export const SUPPORTED_HARNESSES = Object.freeze(["claude", "codex"]);
const PROBE_EVENTS = Object.freeze(["SessionStart", "PreToolUse", "PostToolUse", "Stop"]);
const ENV_WHITELIST = new Set(["SWARM_ROLE", "PLUGIN_ROOT", "PLUGIN_DATA", "CLAUDE_PROJECT_DIR", "CODEX_HOME"]);
const SENSITIVE_KEY_RE = /^(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|secret|client[_-]?secret|password|passwd|authorization|cookie|set-cookie|private[_-]?key)$/i;
const PRESERVED_SUBAGENT_KEYS = new Set(["agent_type", "subagent_type"]);

const SECRET_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\bsk-ant-[A-Za-z0-9_-]{12,}\b/g,
  /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{16,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /(\bAuthorization\s*:\s*(?:Bearer|Basic|Token)\s+)[^\s"',;]+/gi,
  /(\bBearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi,
  /(\b(?:https?|wss?):\/\/[^/\s:@"'`]+:)[^@\s"'`]+(@)/gi,
  /(\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|secret|password|passwd|token)\s*[:=]\s*["']?)[^\s"',;}{]{6,}/gi
];

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function assertHarness(harness) {
  if (!SUPPORTED_HARNESSES.includes(harness)) {
    throw new Error(`Unsupported --harness "${harness ?? ""}". Expected: claude | codex`);
  }
}

export function hookConfigPathFor(repoRoot, harness) {
  assertHarness(harness);
  return harness === "claude"
    ? path.join(repoRoot, ".claude", "settings.json")
    : path.join(repoRoot, ".codex", "hooks.json");
}

export function backupPathFor(repoRoot, harness) {
  assertHarness(harness);
  return path.join(repoRoot, ".swarm", `hook-selftest-backup.${harness}.json`);
}

function readJsonOrEmpty(file, label) {
  if (!fs.existsSync(file)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("root value must be a JSON object");
    }
    return parsed;
  } catch (err) {
    throw new Error(`Invalid JSON in ${label} (${file}): ${err.message}`);
  }
}

function mergeProbeEvent(hooksObj, eventName, probeCmd) {
  const prev = Array.isArray(hooksObj[eventName]) ? hooksObj[eventName] : [];
  const kept = prev.filter((item) => {
    const inner = Array.isArray(item?.hooks) ? item.hooks : [item];
    return !inner.some((h) => typeof h?.command === "string" && h.command.includes("hook-probe.mjs"));
  });
  const hookDef = { type: "command", command: `${probeCmd} ${eventName}`, timeout: 10 };
  const entry = eventName === "PreToolUse" || eventName === "PostToolUse"
    ? { matcher: ".*", hooks: [hookDef] }
    : { hooks: [hookDef] };
  return [...kept, entry];
}

export function renderGuide(harness, { repoRoot = process.cwd(), bundleRoot = BUNDLE_ROOT } = {}) {
  assertHarness(harness);
  const selftestCmd = hookCommandFor(repoRoot, "hook-selftest.mjs", bundleRoot);
  const configRel = harness === "claude" ? ".claude/settings.json" : ".codex/hooks.json";
  const lines = [
    `=== agent-swarm Hook Selftest Guide (${harness} — currently UNVERIFIED) ===`,
    `Probe hook registered in: ${configRel} -> .swarm/hook-probe.jsonl`,
    ...(harness === "codex"
      ? ["IMPORTANT (Codex): run `/hooks` inside Codex CLI first to trust `.codex/hooks.json`."]
      : []),
    "",
    "1. Start a fresh session in this repo and paste this exact prompt:",
    "   ---",
    "   This is a hook probe session. Execute each step with one tool call, then stop:",
    "   1) Run `git status --short` in the foreground.",
    "   2) Create `probe.txt` containing `hello`.",
    "   3) Edit `probe.txt` to replace `hello` with `world`.",
    "   4) Spawn a subagent to read `README.md` and return its first line.",
    "   Report which steps succeeded and any tool errors verbatim.",
    "   ---",
    "",
    "2. Sanitize the captured log into a shareable contract fixture:",
    `   ${selftestCmd} --harness ${harness} --repo "${toPosix(repoRoot)}" --action sanitize`,
    "",
    "3. Restore your original hook config when finished:",
    `   ${selftestCmd} --harness ${harness} --repo "${toPosix(repoRoot)}" --action restore`
  ];
  return `${lines.join("\n")}\n`;
}

export function enableProbe({ harness, repoRoot, bundleRoot = BUNDLE_ROOT }) {
  assertHarness(harness);
  const root = path.resolve(repoRoot);
  const configPath = hookConfigPathFor(root, harness);
  const backupPath = backupPathFor(root, harness);
  const configLabel = harness === "claude" ? ".claude/settings.json" : ".codex/hooks.json";

  const existed = fs.existsSync(configPath);
  const rawBefore = existed ? fs.readFileSync(configPath, "utf8") : null;
  const parsed = readJsonOrEmpty(configPath, configLabel);

  if (!fs.existsSync(backupPath)) {
    fs.mkdirSync(path.dirname(backupPath), { recursive: true });
    fs.writeFileSync(
      backupPath,
      `${JSON.stringify({ harness, configPath, existed, raw: rawBefore }, null, 2)}\n`,
      "utf8"
    );
  }

  const probeCmd = hookCommandFor(root, "hook-probe.mjs", bundleRoot);
  const next = { ...parsed };
  const hooks = next.hooks && typeof next.hooks === "object" && !Array.isArray(next.hooks) ? { ...next.hooks } : {};
  for (const ev of PROBE_EVENTS) {
    hooks[ev] = mergeProbeEvent(hooks, ev, probeCmd);
  }
  next.hooks = hooks;

  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  return { harness, configPath, backupPath, guide: renderGuide(harness, { repoRoot: root, bundleRoot }) };
}

export function restoreProbe({ harness, repoRoot }) {
  assertHarness(harness);
  const root = path.resolve(repoRoot);
  const configPath = hookConfigPathFor(root, harness);
  const backupPath = backupPathFor(root, harness);
  if (!fs.existsSync(backupPath)) {
    throw new Error(`No selftest backup found at "${backupPath}". Nothing to restore.`);
  }
  const backup = readJsonOrEmpty(backupPath, path.basename(backupPath));
  if (backup.existed && typeof backup.raw === "string") {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, backup.raw, "utf8");
  } else if (fs.existsSync(configPath)) {
    fs.unlinkSync(configPath);
  }
  fs.unlinkSync(backupPath);
  return { harness, configPath, restored: Boolean(backup.existed) };
}

function pathVariants(rawPath) {
  if (!rawPath || typeof rawPath !== "string") return [];
  const resolved = path.resolve(rawPath);
  const posix = toPosix(resolved).replace(/\/+$/, "");
  const win = resolved.replace(/[\\/]+$/, "");
  const out = new Set([posix, win]);
  if (win.includes("\\")) out.add(win.replace(/\\/g, "\\\\"));
  return [...out].filter((p) => p.length >= 2);
}

export function sanitizeString(text, { homeDir = os.homedir(), repoRoot = null } = {}) {
  let out = String(text);

  // Replace explicit path prefixes longest-first so a repo inside $HOME maps to <REPO>.
  const replacements = [];
  if (repoRoot) {
    for (const v of pathVariants(repoRoot)) replacements.push([v, "<REPO>"]);
  }
  if (homeDir) {
    for (const v of pathVariants(homeDir)) replacements.push([v, "<HOME>"]);
  }
  replacements.sort((a, b) => b[0].length - a[0].length);
  for (const [needle, token] of replacements) {
    const flags = process.platform === "win32" || /^[A-Za-z]:/.test(needle) ? "gi" : "g";
    out = out.replace(new RegExp(`${escapeRegex(needle)}(?=$|[\\\\/\\s"'\`,;:|)\\]}])`, flags), () => token);
  }

  // Catch-all for other user home directory paths (macOS, Linux, Windows).
  out = out
    .replace(/[A-Za-z]:\\Users\\[^\\/\s"'`,;:|)\]}]+/gi, () => "<HOME>")
    .replace(/[A-Za-z]:\/Users\/[^\\/\s"'`,;:|)\]}]+/gi, () => "<HOME>")
    .replace(/(?<![A-Za-z0-9_])\/(?:Users|home)\/[^\\/\s"'`,;:|)\]}]+/g, () => "<HOME>");

  // Redact secrets, tokens, private keys, and credentials.
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, (match, g1, g2) => {
      if (typeof g1 === "string" && typeof g2 === "string") return `${g1}<REDACTED>${g2}`;
      if (typeof g1 === "string") return `${g1}<REDACTED>`;
      return "<REDACTED>";
    });
  }
  return out;
}

export function sanitizeValue(value, opts = {}) {
  if (typeof value === "string") return sanitizeString(value, opts);
  if (Array.isArray(value)) return value.map((item) => sanitizeValue(item, opts));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (PRESERVED_SUBAGENT_KEYS.has(k) && typeof v === "string") {
        out[k] = sanitizeString(v, opts);
      } else if (SENSITIVE_KEY_RE.test(k) && typeof v === "string" && v.length > 0) {
        out[k] = "<REDACTED>";
      } else {
        out[k] = sanitizeValue(v, opts);
      }
    }
    return out;
  }
  return value;
}

export function sanitizeRecord(record, opts = {}) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    throw new Error("Probe record must be a JSON object");
  }
  const detectedRepo = opts.repoRoot ?? (typeof record.payload?.cwd === "string" ? record.payload.cwd : null);
  const sanitizeOpts = { homeDir: opts.homeDir ?? os.homedir(), repoRoot: detectedRepo };
  const rawEnv = record.env && typeof record.env === "object" && !Array.isArray(record.env) ? record.env : {};
  const cleanEnv = {};
  for (const [k, v] of Object.entries(rawEnv)) {
    if (ENV_WHITELIST.has(k) && v !== undefined) {
      cleanEnv[k] = sanitizeValue(v, sanitizeOpts);
    }
  }
  const clean = {
    ts: typeof record.ts === "string" ? record.ts : new Date(0).toISOString(),
    argvEvent: record.argvEvent ?? null,
    hookCwd: typeof record.hookCwd === "string" ? sanitizeString(record.hookCwd, sanitizeOpts) : "<REPO>",
    env: cleanEnv,
    payload: sanitizeValue(record.payload ?? {}, sanitizeOpts)
  };
  return clean;
}

function safeFixtureName(name) {
  const trimmed = String(name ?? "").trim();
  if (!trimmed || trimmed.includes("/") || trimmed.includes("\\") || trimmed.includes("..") || !/^[A-Za-z0-9._-]+$/.test(trimmed)) {
    throw new Error(`Invalid fixture --name "${name}". Expected a single safe filename (e.g. live-probe-2026-12-13.jsonl).`);
  }
  return trimmed.endsWith(".jsonl") ? trimmed : `${trimmed}.jsonl`;
}

export function sanitizeProbeLog({
  harness,
  repoRoot = process.cwd(),
  inFile = null,
  outFile = null,
  name = null,
  bundleRoot = BUNDLE_ROOT,
  homeDir = os.homedir()
}) {
  assertHarness(harness);
  const root = path.resolve(repoRoot);
  const srcPath = inFile ? path.resolve(inFile) : path.join(root, ".swarm", "hook-probe.jsonl");
  if (!fs.existsSync(srcPath)) {
    throw new Error(`Probe log not found at "${srcPath}". Run --action enable and execute the scripted tool calls first.`);
  }
  const rawLines = fs.readFileSync(srcPath, "utf8").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const records = [];
  let skipped = 0;
  for (const line of rawLines) {
    try {
      const parsed = JSON.parse(line);
      records.push(sanitizeRecord(parsed, { homeDir, repoRoot: root }));
    } catch {
      skipped++;
    }
  }
  if (records.length === 0) {
    throw new Error(`No valid JSONL probe records found in "${srcPath}".`);
  }

  const defaultName = `live-probe-${new Date().toISOString().slice(0, 10)}.jsonl`;
  const destPath = outFile
    ? path.resolve(outFile)
    : path.join(bundleRoot, "tests", "fixtures", harness, safeFixtureName(name ?? defaultName));
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, `${records.map((r) => JSON.stringify(r)).join("\n")}\n`, "utf8");
  return { harness, inFile: srcPath, outFile: destPath, count: records.length, skipped };
}

function argValue(argv, flag) {
  const i = argv.indexOf(flag);
  return i !== -1 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : null;
}

export function runCli(argv = process.argv.slice(2), { stdout = process.stdout, stderr = process.stderr, bundleRoot = BUNDLE_ROOT } = {}) {
  const harness = argValue(argv, "--harness");
  const action = argValue(argv, "--action") ?? "enable";
  const repoRoot = path.resolve(argValue(argv, "--repo") ?? process.cwd());
  const inFile = argValue(argv, "--in");
  const outFile = argValue(argv, "--out");
  const name = argValue(argv, "--name");

  if (!harness || !SUPPORTED_HARNESSES.includes(harness)) {
    stderr.write("Usage: hook-selftest --harness claude|codex [--repo <dir>] [--action enable|guide|sanitize|restore] [--in <jsonl>] [--out <jsonl>] [--name <file>]\n");
    return 1;
  }

  try {
    if (action === "guide") {
      stdout.write(renderGuide(harness, { repoRoot, bundleRoot }));
      return 0;
    }
    if (action === "enable") {
      const res = enableProbe({ harness, repoRoot, bundleRoot });
      stdout.write(res.guide);
      return 0;
    }
    if (action === "sanitize") {
      const res = sanitizeProbeLog({ harness, repoRoot, inFile, outFile, name, bundleRoot });
      stdout.write(`Sanitized ${res.count} record(s) to ${res.outFile}${res.skipped ? ` (skipped ${res.skipped} invalid line(s))` : ""}\n`);
      stdout.write(`Review the fixture before committing; keep ${harness} labelled UNVERIFIED in docs until a live fixture lands.\n`);
      return 0;
    }
    if (action === "restore") {
      const res = restoreProbe({ harness, repoRoot });
      stdout.write(
        res.restored
          ? `Restored original ${harness} hook config: ${res.configPath}\n`
          : `Removed temporary ${harness} probe hook config: ${res.configPath}\n`
      );
      return 0;
    }
    stderr.write(`Unknown --action "${action}". Expected: enable | guide | sanitize | restore\n`);
    return 1;
  } catch (err) {
    stderr.write(`[hook-selftest] ${err.message}\n`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  process.exitCode = runCli();
}
