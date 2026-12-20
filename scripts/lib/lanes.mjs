/**
 * Path governance and lane ownership checks (`D6`, `D7`) for `policy-core`.
 * Protects the plugin bundle, host hook configs, Orchestrator state files, and per-role `owns` / `mustNotTouch` globs.
 */

import fs from "node:fs";
import path from "node:path";
import { matchesAny, relativeTo, toPosix } from "./glob.mjs";
import { expandShellSegments, hasShellWrite, stripLeadingEnv, unquoteWhole } from "./shell.mjs";

/** Files whose modification would disable enforcement. Repo-relative, POSIX. */
export const HOOK_CONFIG_FILES = [
  ".claude/settings.json",
  ".claude/settings.local.json",
  ".codex/hooks.json",
  ".codex/config.toml",
  ".agents/hooks.json"
];

export const ORCHESTRATOR_STATE_FILES = [
  ".swarm/shared_memory.md",
  ".swarm/roles.json",
  ".swarm/swarm.config.json",
  ".swarm/checkpoint.md",
  ".swarm/lessons.draft.md"
];

export const ORCHESTRATOR_STATE_DIRS = Object.freeze([".swarm/handovers/"]);

const ORCHESTRATOR_STATE_DIR_RES = ORCHESTRATOR_STATE_DIRS.map((dir) => {
  const bare = dir.slice(0, -1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`${bare}(?:[\\/"'\\s;|&)]|$)`);
});

function isOrchestratorStateDirPath(relPosix) {
  const lower = toPosix(relPosix).toLowerCase();
  return ORCHESTRATOR_STATE_DIRS.some((dir) => lower === dir.slice(0, -1) || lower.startsWith(dir));
}

export const HOOK_MANAGED_STATE_FILES = [
  ".swarm/.hook-sessions.json"
];

export const SHARED_SWARM_WRITABLE = [".swarm/artifacts/**", ".swarm/inbox.md"];

export const REVIEW_ROLE_OWNERS = Object.freeze({
  ".swarm/reviews/spec.md": "spec-reviewer",
  ".swarm/reviews/quality.md": "quality-reviewer",
  ".swarm/reviews/ui.md": "ui-agent",
  ".swarm/reviews/plan.md": "spec-reviewer"
});

export function resolveRealPath(absPath) {
  let cur = path.resolve(absPath);
  const tail = [];
  let hops = 0;
  while (hops < 16) {
    try {
      return path.join(fs.realpathSync.native(cur), ...tail);
    } catch {
      try {
        if (fs.lstatSync(cur).isSymbolicLink()) {
          const rawTarget = fs.readlinkSync(cur).replace(/^\\\\\?\\/, "");
          cur = path.resolve(path.dirname(cur), rawTarget);
          hops++;
          continue;
        }
      } catch {}
      const parent = path.dirname(cur);
      if (parent === cur) return path.resolve(cur, ...tail);
      tail.unshift(path.basename(cur));
      cur = parent;
    }
  }
  return path.resolve(absPath);
}

export function effectiveRepoRels(absPath, repoRoot) {
  const rels = [];
  const lex = relativeTo(absPath, repoRoot);
  if (lex !== null) rels.push(lex);
  if (repoRoot) {
    const realRel = relativeTo(resolveRealPath(absPath), resolveRealPath(repoRoot));
    if (realRel === null) {
      return { escapes: true, rels };
    }
    if (!rels.some((r) => r.toLowerCase() === realRel.toLowerCase())) {
      rels.push(realRel);
    }
  }
  return { escapes: lex === null, rels };
}

/**
 * Maps `absPath` against both `state.repoRoot` AND `state.swarmDir` (lexically and via
 * `resolveRealPath`, prefixing `.swarm/`), preventing linked-worktree bypasses of 24/7
 * `.swarm/{reviews,roles.json,SHARED_MEMORY.md,.hook-sessions.json}` gates.
 */
export function effectiveSwarmRels(absPath, state) {
  const { escapes, rels } = effectiveRepoRels(absPath, state?.repoRoot);
  const out = [...rels];
  const addUnique = (rel) => {
    if (rel !== null && !out.some((r) => r.toLowerCase() === rel.toLowerCase())) {
      out.push(rel);
    }
  };
  const swarmDir = state?.swarmDir;
  if (swarmDir) {
    for (const candidate of [
      relativeTo(absPath, swarmDir),
      relativeTo(resolveRealPath(absPath), resolveRealPath(swarmDir))
    ]) {
      if (candidate === "") {
        addUnique(".swarm");
      } else if (candidate !== null) {
        addUnique(`.swarm/${candidate}`);
      }
    }
  }
  return { escapes, rels: out };
}

export function isReviewPath(relPosix) {
  const lower = toPosix(relPosix).toLowerCase();
  return lower === ".swarm/reviews" || lower.startsWith(".swarm/reviews/");
}

const CD_SEG_RE = /^(?:cd|chdir|pushd|Set-Location|Push-Location|sl)\s+(?:\/d\s+)?(.+)$/i;
const DIR_DESTROY_RE = /\b(?:rm|rmdir|del|erase|mv|move|ren|rename|ln|mklink|Remove-Item|Move-Item|Rename-Item|ri|mi|symlinkSync|rmSync|renameSync)\b/i;

function extractShellPathCandidates(seg) {
  const out = [];
  const rawTokens = seg.match(/(?:"(?:\\"|[^"])*"|'[^']*'|[^\s"'<>|;&()]+)/g) ?? [];
  for (const raw of rawTokens) {
    let tok = unquoteWhole(raw) ?? raw.replace(/^["']|["']$/g, "");
    tok = tok.replace(/^--[\w-]+=/, "").replace(/[\\/]+$/, "").trim();
    if (!tok || tok.startsWith("-") || /^\/[a-zA-Z]$/.test(tok)) continue;
    out.push(tok);
  }
  for (const m of seg.matchAll(/'([^'\r\n]+)'|"([^"\r\n]+)"/g)) {
    const lit = (m[1] ?? m[2] ?? "").replace(/[\\/]+$/, "").trim();
    if (lit && lit.length <= 260 && !lit.startsWith("-")) out.push(lit);
  }
  return out;
}

/**
 * Tracks working directory across `cd` / `pushd` / `Set-Location` segments and inspects
 * shell writes for `.swarm` directory destruction, `.swarm/reviews/*`, `.swarm/SHARED_MEMORY.md`,
 * and Orchestrator state files.
 */
export function inspectShellSwarmWrites(command, { cwd = null, repoRoot = null, swarmDir = null } = {}) {
  const hits = {
    reviews: false,
    swarmDir: false,
    sharedMemory: false,
    rolesJson: false,
    hookSessions: false,
    stateFiles: false,
    segments: []
  };
  const baseRoot = repoRoot ? path.resolve(repoRoot) : process.cwd();
  const realRoot = repoRoot ? resolveRealPath(repoRoot) : baseRoot;
  const resolvedSwarmDir = swarmDir ? path.resolve(swarmDir) : null;
  const realSwarmDir = resolvedSwarmDir ? resolveRealPath(resolvedSwarmDir) : null;
  let curDir = path.resolve(baseRoot, cwd ?? baseRoot);

  const relFor = (absCandidate) => {
    const out = [];
    const pushUnique = (val) => {
      if (val !== null) {
        const lower = val.toLowerCase();
        if (!out.includes(lower)) out.push(lower);
      }
    };
    pushUnique(relativeTo(absCandidate, baseRoot));
    pushUnique(relativeTo(resolveRealPath(absCandidate), realRoot));
    if (resolvedSwarmDir) {
      for (const rel of [
        relativeTo(absCandidate, resolvedSwarmDir),
        relativeTo(resolveRealPath(absCandidate), realSwarmDir)
      ]) {
        if (rel === "") pushUnique(".swarm");
        else if (rel !== null) pushUnique(`.swarm/${rel}`);
      }
    }
    return out;
  };

  const fullPosix = toPosix(command).toLowerCase();
  const mentionsReviewsDir = /\.swarm\/reviews(?:\b|\/|$)/.test(fullPosix);

  for (const seg of expandShellSegments(command)) {
    const cleanSeg = stripLeadingEnv(seg);
    const cdMatch = cleanSeg.match(CD_SEG_RE);
    if (cdMatch && !hasShellWrite(seg)) {
      const rawDir = cdMatch[1].trim();
      const dirArg = unquoteWhole(rawDir) ?? rawDir.replace(/^["']|["']$/g, "").trim();
      if (dirArg && dirArg !== "-") {
        curDir = path.resolve(curDir, dirArg);
      }
      continue;
    }

    if (!hasShellWrite(seg)) continue;
    hits.segments.push(seg);

    const haystack = toPosix(seg).toLowerCase();
    if (
      /\.swarm\/reviews(?:\b|\/|$)|\breviews\/(?:spec|quality|plan|ui)\.md\b/.test(haystack) ||
      (mentionsReviewsDir && /\b(?:spec|quality|plan|ui)\.md\b/.test(haystack))
    ) {
      hits.reviews = true;
    }
    if (/\bshared_memory\.md\b/.test(haystack)) {
      hits.sharedMemory = true;
      hits.stateFiles = true;
    }
    if (/(?:^|[\\/\s"'])roles\.json(?:\b|$)/.test(haystack) && (haystack.includes(".swarm") || relFor(curDir).includes(".swarm"))) {
      hits.rolesJson = true;
      hits.stateFiles = true;
    }
    if (/(?:^|[\\/\s"'])\.hook-sessions\.json(?:\b|$)/.test(haystack) || HOOK_MANAGED_STATE_FILES.some((f) => haystack.includes(f))) {
      hits.hookSessions = true;
      hits.stateFiles = true;
    }
    if (
      ORCHESTRATOR_STATE_FILES.some((f) => haystack.includes(f)) ||
      ORCHESTRATOR_STATE_DIR_RES.some((re) => re.test(haystack))
    ) {
      hits.stateFiles = true;
    }

    for (const curRel of relFor(curDir)) {
      if (isReviewPath(curRel)) hits.reviews = true;
      if (isOrchestratorStateDirPath(curRel)) hits.stateFiles = true;
    }

    const allowDot = DIR_DESTROY_RE.test(seg);
    for (const tok of extractShellPathCandidates(seg)) {
      if (tok === "." && !allowDot) continue;
      for (const rel of relFor(path.resolve(curDir, tok))) {
        if (rel === ".swarm") {
          hits.swarmDir = true;
        } else if (isReviewPath(rel)) {
          hits.reviews = true;
        } else if (rel === ".swarm/shared_memory.md") {
          hits.sharedMemory = true;
          hits.stateFiles = true;
        } else if (rel === ".swarm/roles.json") {
          hits.rolesJson = true;
          hits.stateFiles = true;
        } else if (HOOK_MANAGED_STATE_FILES.includes(rel)) {
          hits.hookSessions = true;
          hits.stateFiles = true;
        } else if (ORCHESTRATOR_STATE_FILES.includes(rel) || isOrchestratorStateDirPath(rel)) {
          hits.stateFiles = true;
        }
      }
    }

    if (cdMatch) {
      const rawDir = cdMatch[1].trim();
      const dirArg = unquoteWhole(rawDir) ?? rawDir.replace(/^["']|["']$/g, "").trim();
      if (dirArg && dirArg !== "-") {
        curDir = path.resolve(curDir, dirArg);
      }
    }
  }

  return hits;
}

export function shellWritesReviews(command, opts) {
  return inspectShellSwarmWrites(command, opts).reviews;
}

export function shellWritesHookSessions(command, opts) {
  return inspectShellSwarmWrites(command, opts).hookSessions;
}

export function checkHookManagedEdits(editPaths, state) {
  if (!Array.isArray(editPaths) || editPaths.length === 0) return null;
  for (const absPath of editPaths) {
    const { rels } = effectiveSwarmRels(absPath, state);
    for (const rel of rels) {
      if (HOOK_MANAGED_STATE_FILES.includes(rel.toLowerCase())) {
        return `[Law #2] Hook-managed session registry "${rel}" is read-only for all agents.`;
      }
    }
  }
  return null;
}

export function checkReviewEdits(editPaths, state, roleEntry) {
  if (!Array.isArray(editPaths) || editPaths.length === 0) return null;
  for (const absPath of editPaths) {
    const { rels } = effectiveSwarmRels(absPath, state);
    for (const rel of rels) {
      if (!isReviewPath(rel)) continue;
      const requiredRole = REVIEW_ROLE_OWNERS[rel.toLowerCase()] ?? null;
      const actualRole = roleEntry?.role ?? null;
      if (!requiredRole) {
        return `[Law #2] Review path "${rel}" is locked; only ".swarm/reviews/spec.md", ".swarm/reviews/quality.md", ".swarm/reviews/ui.md", and ".swarm/reviews/plan.md" are writable by their matching reviewer roles.`;
      }
      if (actualRole !== requiredRole) {
        return `[Law #2] Review verdict "${rel}" is writable only by "${requiredRole}" (current role: "${actualRole ?? "unregistered"}").`;
      }
    }
  }
  return null;
}

export function isProtectedPath(absPath, state) {
  if (state.bundleRoot) {
    if (relativeTo(absPath, state.bundleRoot) !== null) return true;
    if (relativeTo(resolveRealPath(absPath), resolveRealPath(state.bundleRoot)) !== null) return true;
  }
  const { rels } = effectiveRepoRels(absPath, state.repoRoot);
  return rels.some((rel) => HOOK_CONFIG_FILES.includes(rel.toLowerCase()));
}

function protectedTokens(state) {
  const tokens = [...HOOK_CONFIG_FILES];
  if (state.bundleRoot) {
    tokens.push(toPosix(state.bundleRoot));
    const rel = relativeTo(state.bundleRoot, state.repoRoot);
    if (rel) tokens.push(rel);
  }
  return tokens.map((t) => t.toLowerCase());
}

export function shellWritesProtected(command, state) {
  const tokens = protectedTokens(state);
  return expandShellSegments(command).some((seg) => {
    if (!hasShellWrite(seg)) return false;
    const haystack = toPosix(seg).toLowerCase();
    return tokens.some((t) => haystack.includes(t));
  });
}

export function shellWritesStateFiles(command, roleEntry, opts) {
  if (!roleEntry || roleEntry.role === "orchestrator") return false;
  const hits = inspectShellSwarmWrites(command, opts);
  return hits.stateFiles || hits.swarmDir;
}

export function checkOrchestratorStateEdits(editPaths, state, roleEntry) {
  if (!Array.isArray(editPaths) || editPaths.length === 0) return null;
  if (!roleEntry) return null;
  for (const absPath of editPaths) {
    const { rels } = effectiveRepoRels(absPath, state.repoRoot);
    for (const rel of rels) {
      if (isReviewPath(rel)) continue;
      const lowerRel = rel.toLowerCase();
      if (ORCHESTRATOR_STATE_FILES.includes(lowerRel) || isOrchestratorStateDirPath(lowerRel)) {
        if (roleEntry.role !== "orchestrator") {
          return `[Law #2] Swarm state file "${rel}" is writable only by Orchestrator.`;
        }
      }
    }
  }
  return null;
}

export function checkLaneEdits(editPaths, state, roleEntry) {
  const hookManagedHit = checkHookManagedEdits(editPaths, state);
  if (hookManagedHit) return hookManagedHit;
  const reviewHit = checkReviewEdits(editPaths, state, roleEntry);
  if (reviewHit) return reviewHit;
  if (!roleEntry || editPaths.length === 0) return null;

  for (const absPath of editPaths) {
    const { escapes, rels } = effectiveRepoRels(absPath, state.repoRoot);
    if (escapes || rels.length === 0 || rels.some((r) => r === "")) {
      return `[Law #1] Role "${roleEntry.role}" cannot edit paths outside the repository (${absPath}).`;
    }
    const stateHit = checkOrchestratorStateEdits([absPath], state, roleEntry);
    if (stateHit) return stateHit;
    for (const rel of rels) {
      if (isReviewPath(rel)) {
        continue;
      }
      const lowerRel = rel.toLowerCase();
      if (ORCHESTRATOR_STATE_FILES.includes(lowerRel) || isOrchestratorStateDirPath(lowerRel)) {
        continue;
      }
      if (matchesAny(rel, SHARED_SWARM_WRITABLE)) {
        continue;
      }
      if (roleEntry.readOnly) {
        return `[Law #2] Read-only role "${roleEntry.role}" cannot modify "${rel}".`;
      }
      if (Array.isArray(roleEntry.mustNotTouch) && matchesAny(rel, roleEntry.mustNotTouch)) {
        return `[Law #1] Path "${rel}" matches MUST NOT TOUCH for role "${roleEntry.role}".`;
      }
      if (Array.isArray(roleEntry.owns) && !matchesAny(rel, roleEntry.owns)) {
        return `[Law #1] Path "${rel}" is outside OWNS (${roleEntry.owns.join(", ")}) for role "${roleEntry.role}".`;
      }
    }
  }
  return null;
}
