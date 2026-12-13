/**
 * Loads per-repo swarm runtime state from `<repoRoot>/.swarm/`:
 *   SHARED_MEMORY.md  -> active flag (a line containing "Status" and the word ACTIVE)
 *   roles.json        -> { sessions: { <sessionId>: {role, owns, mustNotTouch} }, roles: { <role>: {...} } }
 *   swarm.config.json -> presets / overrides (P2)
 * plus SWARM_ROLE from the hook environment (cross-harness workers, Mode B).
 */

import fs from "node:fs";
import path from "node:path";
import { EMPTY_PRESET_CONFIG, resolvePresetConfig } from "../detect-presets.mjs";
import { loadAgents } from "./agents.mjs";

export const ACTIVE_LINE = /^[ \t*-]*\**Status\**\s*:\**\s*`?ACTIVE`?(?:\s|$)/m;
export const CLOSED_LINE = /^[ \t*-]*\**Status\**\s*:\**\s*`?CLOSED`?(?:\s|$)/m;
export const SOURCE_PLAN_LINE = /^[ \t*-]*\**Source\s+Plan\**\s*:\**\s*(.*?)\s*$/im;
export const BASE_COMMIT_LINE = /^[ \t*-]*\**Base\s+Commit\**\s*:\**\s*(.*?)\s*$/im;

const LOCKED_REVIEWER_ROLES = new Set(["spec-reviewer", "quality-reviewer"]);

function extractHeaderField(text, lineRe) {
  if (typeof text !== "string") return null;
  const m = text.match(lineRe);
  if (!m) return null;
  const raw = m[1].trim();
  const tick = raw.match(/^`([^`]+)`/);
  const val = (tick ? tick[1] : raw.replace(/^["']|["']$/g, "")).trim();
  if (!val || /^<.*>$/.test(val) || /^(none|n\/a|-)$/i.test(val)) return null;
  return val;
}

export function extractSourcePlan(text) {
  return extractHeaderField(text, SOURCE_PLAN_LINE);
}

export function extractBaseCommit(text) {
  return extractHeaderField(text, BASE_COMMIT_LINE);
}

function readText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function readJson(file) {
  const text = readText(file);
  if (text === null) {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function loadRoleDefaults(bundleRoot) {
  if (!bundleRoot) return {};
  const agents = loadAgents(path.join(bundleRoot, "agents"));
  const defaults = {};
  for (const [name, a] of agents.entries()) {
    const entry = { readOnly: a.readOnly };
    if (a.commandAllowlist !== null) entry.commandAllowlist = a.commandAllowlist;
    if (a.owns !== null) entry.owns = a.owns;
    if (a.mustNotTouch !== null) entry.mustNotTouch = a.mustNotTouch;
    defaults[name] = entry;
  }
  return defaults;
}

export function loadState(repoRoot, { env = process.env, bundleRoot = null } = {}) {
  const swarmDir = path.join(repoRoot, ".swarm");
  const memory = readText(path.join(swarmDir, "SHARED_MEMORY.md"));
  const active = memory !== null && ACTIVE_LINE.test(memory);
  const config = readJson(path.join(swarmDir, "swarm.config.json")) ?? {};
  const presetsDir = bundleRoot ? path.join(bundleRoot, "presets") : undefined;
  return {
    repoRoot,
    bundleRoot,
    active,
    memory,
    roles: readJson(path.join(swarmDir, "roles.json")) ?? {},
    roleDefaults: loadRoleDefaults(bundleRoot),
    config,
    presets: active ? resolvePresetConfig(repoRoot, config, { presetsDir }) : EMPTY_PRESET_CONFIG,
    envRole: typeof env.SWARM_ROLE === "string" && env.SWARM_ROLE ? env.SWARM_ROLE : null
  };
}

/** Registry entry for the session wins; otherwise SWARM_ROLE + its role defaults; otherwise null (unrestricted). */
export function resolveRole(state, sessionId) {
  const bySession = sessionId ? state.roles?.sessions?.[sessionId] : undefined;
  const roleName = bySession?.role ?? state.envRole ?? null;
  if (!bySession && !roleName) {
    return null;
  }
  const canonical = roleName ? state.roleDefaults?.[roleName] ?? {} : {};
  const fromRolesMap = roleName ? state.roles?.roles?.[roleName] ?? {} : {};
  if (roleName && LOCKED_REVIEWER_ROLES.has(roleName) && Object.keys(canonical).length > 0) {
    return {
      ...fromRolesMap,
      ...(bySession ?? {}),
      ...canonical,
      role: roleName
    };
  }
  return {
    ...canonical,
    ...fromRolesMap,
    ...(bySession ?? {}),
    ...(roleName ? { role: roleName } : {})
  };
}
