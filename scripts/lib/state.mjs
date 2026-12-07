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

const ACTIVE_LINE = /^.*\bStatus\b.*\bACTIVE\b/m;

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
    roles: readJson(path.join(swarmDir, "roles.json")) ?? {},
    config,
    presets: active ? resolvePresetConfig(repoRoot, config, { presetsDir }) : EMPTY_PRESET_CONFIG,
    envRole: typeof env.SWARM_ROLE === "string" && env.SWARM_ROLE ? env.SWARM_ROLE : null
  };
}

/** Registry entry for the session wins; otherwise SWARM_ROLE + its role defaults; otherwise null (unrestricted). */
export function resolveRole(state, sessionId) {
  const bySession = sessionId ? state.roles?.sessions?.[sessionId] : undefined;
  if (bySession) {
    return bySession;
  }
  if (state.envRole) {
    return { ...(state.roles?.roles?.[state.envRole] ?? {}), role: state.envRole };
  }
  return null;
}
