#!/usr/bin/env node
/**
 * Hook payload probe (P0). Appends every hook payload it receives to
 * `<agent cwd>/.swarm/hook-probe.jsonl` and writes NOTHING to stdout.
 * Probe 2026-12-06 (Antigravity CLI): stdout `{}` is treated as DENY with an empty
 * reason; empty stdout is the only verified pass-through.
 * Harness-neutral: works for Antigravity, Claude Code and Codex hook payloads.
 * Usage in hook config: `node ./scripts/hook-probe.mjs <EventName>`
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MAX_STRING = 2000;
const ENV_KEYS = ["SWARM_ROLE", "PLUGIN_ROOT", "PLUGIN_DATA", "CLAUDE_PROJECT_DIR", "CODEX_HOME"];

export function truncate(value) {
  if (typeof value === "string") {
    return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}...[+${value.length - MAX_STRING}]` : value;
  }
  if (Array.isArray(value)) {
    return value.map(truncate);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, truncate(v)]));
  }
  return value;
}

export function buildRecord(raw, argvEvent, env = process.env) {
  let payload;
  try {
    payload = raw ? JSON.parse(raw) : {};
  } catch {
    payload = { _unparsed: raw };
  }
  return {
    ts: new Date().toISOString(),
    argvEvent: argvEvent ?? null,
    hookCwd: process.cwd(),
    pid: process.pid,
    ppid: process.ppid,
    env: Object.fromEntries(ENV_KEYS.filter((k) => env[k] !== undefined).map((k) => [k, env[k]])),
    payload: truncate(payload)
  };
}

export function resolveLogPath(record) {
  const agentCwd = record.payload?.cwd;
  const base = typeof agentCwd === "string" && fs.existsSync(agentCwd) ? agentCwd : record.hookCwd;
  return path.join(base, ".swarm", "hook-probe.jsonl");
}

function main() {
  let raw = "";
  try {
    raw = fs.readFileSync(0, "utf8").trim();
  } catch {
    raw = "";
  }
  try {
    const record = buildRecord(raw, process.argv[2]);
    const logPath = resolveLogPath(record);
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.appendFileSync(logPath, `${JSON.stringify(record)}\n`, "utf8");
  } catch {
    // Probe must never break the agent loop.
  }
  // Empty stdout = pass-through. Do NOT print "{}" (Antigravity denies it).
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
