/**
 * Loads per-repo swarm runtime state from `<repoRoot>/.swarm/`:
 *   SHARED_MEMORY.md  -> active flag (a line containing "Status" and the word ACTIVE)
 *   CHECKPOINT.md     -> paused flag (PAUSED_HANDOFF with valid pause handover)
 *   roles.json        -> { sessions: { <sessionId>: {role, owns, mustNotTouch} }, roles: { <role>: {...} } }
 *   swarm.config.json -> presets / overrides (P2)
 * plus SWARM_ROLE from the hook environment (cross-harness workers, Mode B).
 */

import fs from "node:fs";
import path from "node:path";
import { EMPTY_PRESET_CONFIG, resolvePresetConfig } from "../detect-presets.mjs";
import { loadAgents } from "./agents.mjs";
import { relativeTo } from "./glob.mjs";
import { PLAN_ID_RE } from "./plan.mjs";

export const ACTIVE_LINE = /^[ \t*-]*\**Status\**\s*:\**\s*`?ACTIVE`?(?:\s|$)/m;
export const CLOSED_LINE = /^[ \t*-]*\**Status\**\s*:\**\s*`?CLOSED`?(?:\s|$)/m;
export const SOURCE_PLAN_LINE = /^[ \t*-]*\**Source\s+Plan\**\s*:\**\s*(.*?)\s*$/im;
export const BASE_COMMIT_LINE = /^[ \t*-]*\**Base\s+Commit\**\s*:\**\s*(.*?)\s*$/im;

const CHECKPOINT_RUN_STATE_LINE = /^[ \t*-]*\**Run-State\**\s*:\**\s*(.*?)\s*$/im;
const CHECKPOINT_PHASE_LINE = /^[ \t*-]*\**Current\s+Phase\**\s*:\**\s*(.*?)\s*$/im;
const CHECKPOINT_TASK_ID_LINE = /^[ \t*-]*\**Task-Id\**\s*:\**\s*(.*?)\s*$/im;
const CHECKPOINT_PLAN_ID_LINE = /^[ \t*-]*\**Plan-Id\**\s*:\**\s*(.*?)\s*$/im;

const LOCKED_REVIEWER_ROLES = new Set(["spec-reviewer", "quality-reviewer", "ui-agent"]);
const SWARM_STATE_MARKERS = ["SHARED_MEMORY.md", "roles.json", "swarm.config.json", ".hook-sessions.json"];

function hasSwarmMarker(dir) {
  return SWARM_STATE_MARKERS.some((file) => fs.existsSync(path.join(dir, file)));
}

/**
 * Resolves the main repository root when `repoRoot` is a linked `git worktree`
 * (pure `fs`, zero subprocesses). Returns `null` when not a linked worktree.
 */
export function resolveMainRepoRoot(repoRoot) {
  if (!repoRoot) return null;
  const root = path.resolve(repoRoot);
  const dotGit = path.join(root, ".git");
  try {
    const st = fs.lstatSync(dotGit);
    if (!st.isFile()) return null;
    const content = fs.readFileSync(dotGit, "utf8");
    const m = content.match(/^\s*gitdir:\s*(.+?)\s*$/im);
    if (!m) return null;
    const gitDir = path.resolve(root, m[1].trim());
    let commonDir = null;
    const commondirFile = path.join(gitDir, "commondir");
    try {
      const cst = fs.lstatSync(commondirFile);
      if (!cst.isSymbolicLink() && cst.isFile()) {
        const relCommon = fs.readFileSync(commondirFile, "utf8").trim();
        if (relCommon) commonDir = path.resolve(gitDir, relCommon);
      }
    } catch {}
    if (!commonDir) {
      const parentDir = path.dirname(gitDir);
      if (path.basename(parentDir).toLowerCase() === "worktrees") {
        commonDir = path.dirname(parentDir);
      }
    }
    if (!commonDir) return null;
    if (path.basename(commonDir).toLowerCase() === ".git") {
      return path.dirname(commonDir);
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Resolves `.swarm` directory for `repoRoot`: uses `<repoRoot>/.swarm` if it holds
 * swarm state files; otherwise resolves linked `git worktree` `.git` pointer files
 * via pure `fs` to `<mainRepoRoot>/.swarm` when present.
 */
export function resolveSwarmDir(repoRoot) {
  const root = path.resolve(repoRoot);
  const localSwarm = path.join(root, ".swarm");
  if (hasSwarmMarker(localSwarm)) {
    return localSwarm;
  }
  const mainRoot = resolveMainRepoRoot(root);
  if (mainRoot) {
    const mainSwarm = path.join(mainRoot, ".swarm");
    try {
      const mst = fs.lstatSync(mainSwarm);
      if (!mst.isSymbolicLink() && mst.isDirectory()) {
        return mainSwarm;
      }
    } catch {}
  }
  return localSwarm;
}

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

export function parseCheckpoint(text) {
  if (typeof text !== "string") {
    return { runState: null, phase: null, taskId: null, planId: null, nextAction: null };
  }
  let nextAction = null;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const headingIdx = lines.findIndex((line) => /^##\s+Next Exact Action\s*$/i.test(line));
  if (headingIdx !== -1) {
    for (let i = headingIdx + 1; i < lines.length; i++) {
      const line = lines[i];
      if (/^##\s+/.test(line)) break;
      const trimmed = line.trim();
      if (trimmed) {
        nextAction = trimmed;
        break;
      }
    }
  }
  return {
    runState: extractHeaderField(text, CHECKPOINT_RUN_STATE_LINE),
    phase: extractHeaderField(text, CHECKPOINT_PHASE_LINE),
    taskId: extractHeaderField(text, CHECKPOINT_TASK_ID_LINE),
    planId: extractHeaderField(text, CHECKPOINT_PLAN_ID_LINE),
    nextAction
  };
}

function isPlainFileInside(file, realSwarm) {
  const lst = fs.lstatSync(file);
  if (lst.isSymbolicLink() || !lst.isFile()) return false;
  if (typeof lst.nlink === "number" && lst.nlink !== 1) return false;
  const realFile = fs.realpathSync.native(file);
  const rel = relativeTo(realFile, realSwarm);
  return rel !== null && rel !== "";
}

export function isPaused(swarmDir, memoryText) {
  try {
    if (typeof memoryText !== "string" || !ACTIVE_LINE.test(memoryText)) return false;
    const dst = fs.lstatSync(swarmDir);
    if (dst.isSymbolicLink() || !dst.isDirectory()) return false;
    const realSwarm = fs.realpathSync.native(swarmDir);
    const cp = path.join(swarmDir, "CHECKPOINT.md");
    if (!isPlainFileInside(cp, realSwarm)) return false;
    const parsed = parseCheckpoint(readText(cp));
    if (parsed.runState !== "PAUSED_HANDOFF") return false;
    if (typeof parsed.planId !== "string" || !PLAN_ID_RE.test(parsed.planId)) return false;
    const handoversDir = path.join(swarmDir, "handovers");
    const hst = fs.lstatSync(handoversDir);
    if (hst.isSymbolicLink() || !hst.isDirectory()) return false;
    const pauseFile = path.join(handoversDir, `${parsed.planId}-pause.md`);
    return isPlainFileInside(pauseFile, realSwarm);
  } catch {
    return false;
  }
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

function readHookSessions(swarmDir) {
  try {
    const dst = fs.lstatSync(swarmDir);
    if (dst.isSymbolicLink() || !dst.isDirectory()) return {};
    const target = path.join(swarmDir, ".hook-sessions.json");
    const lst = fs.lstatSync(target);
    if (lst.isSymbolicLink() || !lst.isFile()) return {};
    if (typeof lst.nlink === "number" && lst.nlink > 1) return {};
    const realSwarm = fs.realpathSync.native(swarmDir);
    const realTarget = fs.realpathSync.native(target);
    if (relativeTo(realTarget, path.join(realSwarm, ".hook-sessions.json")) !== "") {
      return {};
    }
    const parsed = JSON.parse(fs.readFileSync(target, "utf8"));
    if (parsed && typeof parsed.sessions === "object" && !Array.isArray(parsed.sessions)) {
      return parsed.sessions;
    }
    return {};
  } catch {
    return {};
  }
}

export function loadState(repoRoot, { env = process.env, bundleRoot = null } = {}) {
  const swarmDir = resolveSwarmDir(repoRoot);
  const memory = readText(path.join(swarmDir, "SHARED_MEMORY.md"));
  const active = memory !== null && ACTIVE_LINE.test(memory);
  const config = readJson(path.join(swarmDir, "swarm.config.json")) ?? {};
  const hookSessions = readHookSessions(swarmDir);
  const presetsDir = bundleRoot ? path.join(bundleRoot, "presets") : undefined;
  return {
    repoRoot,
    swarmDir,
    bundleRoot,
    active,
    paused: active ? isPaused(swarmDir, memory) : false,
    memory,
    roles: readJson(path.join(swarmDir, "roles.json")) ?? {},
    hookSessions,
    roleDefaults: loadRoleDefaults(bundleRoot),
    config,
    presets: active ? resolvePresetConfig(repoRoot, config, { presetsDir }) : EMPTY_PRESET_CONFIG,
    envRole: typeof env.SWARM_ROLE === "string" && env.SWARM_ROLE ? env.SWARM_ROLE : null,
    publishOptIn: env.AGENT_SWARM_ALLOW_PUBLISH === "1"
  };
}

function buildRoleEntry(state, roleName, sessionOverride = null) {
  const canonical = roleName ? state.roleDefaults?.[roleName] ?? {} : {};
  const fromRolesMap = roleName ? state.roles?.roles?.[roleName] ?? {} : {};
  if (roleName && LOCKED_REVIEWER_ROLES.has(roleName)) {
    const reviewerFloor = Object.keys(canonical).length > 0 ? canonical : { readOnly: true };
    return {
      ...fromRolesMap,
      ...(sessionOverride ?? {}),
      ...reviewerFloor,
      role: roleName
    };
  }
  if (
    roleName === "orchestrator" &&
    Object.keys(canonical).length === 0 &&
    Object.keys(fromRolesMap).length === 0 &&
    !sessionOverride
  ) {
    return { readOnly: false, owns: [".swarm/**"], role: "orchestrator" };
  }
  return {
    ...canonical,
    ...fromRolesMap,
    ...(sessionOverride ?? {}),
    ...(roleName ? { role: roleName } : {})
  };
}

function inheritSingleSessionOwns(state, roleName) {
  const sessions = state.roles?.sessions;
  if (!sessions || typeof sessions !== "object" || Array.isArray(sessions)) return null;
  const matching = Object.values(sessions).filter((e) => e && typeof e === "object" && e.role === roleName);
  if (matching.length !== 1) return null;
  const only = matching[0];
  const inherited = {};
  if (Array.isArray(only.owns)) inherited.owns = only.owns;
  if (Array.isArray(only.mustNotTouch)) inherited.mustNotTouch = only.mustNotTouch;
  return Object.keys(inherited).length > 0 ? inherited : null;
}

function isKnownRole(state, roleName) {
  if (!roleName) return false;
  return (
    Object.hasOwn(state.roleDefaults ?? {}, roleName) ||
    Object.hasOwn(state.roles?.roles ?? {}, roleName) ||
    LOCKED_REVIEWER_ROLES.has(roleName)
  );
}

/**
 * 7-step cross-harness role resolution:
 *   1. Host-verified `.hook-sessions.json` (`state.hookSessions[sessionId]`, locking `role`)
 *   2. `state.roles.sessions[sessionId]`
 *   3. Canonical `agentType` (`roleDefaults` + `roles.roles[agentType]`, inheriting single-instance `owns`)
 *   4. Unmapped subagent guard (`isSubagent && state.active` -> `readOnly: true, owns: []`)
 *   5. `state.envRole` (`SWARM_ROLE`)
 *   6. `state.roles.defaultMainRole`
 *   7. `null` (unregistered human session)
 */
function hasOwnKey(obj, key) {
  return Boolean(obj && typeof obj === "object" && typeof key === "string" && Object.hasOwn(obj, key));
}

export function resolveRole(state, sessionId, { agentType = null, isSubagent = false } = {}) {
  const bySession = hasOwnKey(state.roles?.sessions, sessionId) ? state.roles.sessions[sessionId] : undefined;
  const hookBound = hasOwnKey(state.hookSessions, sessionId) ? state.hookSessions[sessionId] : undefined;
  const normAgentType = typeof agentType === "string" && agentType.trim() ? agentType.trim().toLowerCase() : null;

  // 1. Host-verified `.hook-sessions.json`
  if (hookBound && typeof hookBound.role === "string" && hookBound.role.trim()) {
    const boundRole = hookBound.role.trim().toLowerCase();
    const compatibleSession =
      bySession && (!bySession.role || bySession.role.trim().toLowerCase() === boundRole) ? bySession : null;
    if (!isKnownRole(state, boundRole) && !compatibleSession) {
      if (state.active) {
        return { role: boundRole, readOnly: true, owns: [] };
      }
      return null;
    }
    const inherited =
      !compatibleSession && !hasOwnKey(state.roles?.roles, boundRole)
        ? inheritSingleSessionOwns(state, boundRole)
        : null;
    return buildRoleEntry(state, boundRole, compatibleSession ?? inherited);
  }

  // 2 & 3. Host-supplied `agentType` locks role before trusting `roles.sessions[sessionId]` (C5)
  if (normAgentType) {
    const compatibleSession =
      bySession && (!bySession.role || bySession.role.trim().toLowerCase() === normAgentType) ? bySession : null;
    if (isKnownRole(state, normAgentType)) {
      const inherited =
        !compatibleSession && !hasOwnKey(state.roles?.roles, normAgentType)
          ? inheritSingleSessionOwns(state, normAgentType)
          : null;
      return buildRoleEntry(state, normAgentType, compatibleSession ?? inherited);
    }
    if (state.active) {
      return { role: normAgentType, readOnly: true, owns: [] };
    }
    return null;
  }

  // 2. Explicit `roles.sessions[sessionId]` (when host did not assert `agentType`)
  if (bySession) {
    const roleName = bySession.role ?? state.envRole ?? null;
    return buildRoleEntry(state, roleName, bySession);
  }

  // 4. Unmapped subagent guard while ACTIVE
  if (isSubagent === true && state.active === true) {
    return { role: "unregistered-subagent", readOnly: true, owns: [] };
  }

  // 5. Environment fallback (`SWARM_ROLE`, Mode B)
  if (state.envRole) {
    return buildRoleEntry(state, state.envRole, null);
  }

  // 6. Optional `roles.defaultMainRole` (root sessions only; never reviewer roles)
  if (!isSubagent && typeof state.roles?.defaultMainRole === "string" && state.roles.defaultMainRole.trim()) {
    const defRole = state.roles.defaultMainRole.trim().toLowerCase();
    if (!LOCKED_REVIEWER_ROLES.has(defRole)) {
      return buildRoleEntry(state, defRole, null);
    }
  }

  // 7. Unregistered human session (`D6`)
  return null;
}
