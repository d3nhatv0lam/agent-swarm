/**
 * Path governance and lane ownership checks (`D6`, `D7`) for `policy-core`.
 * Protects the plugin bundle, host hook configs, Orchestrator state files, and per-role `owns` / `mustNotTouch` globs.
 */

import { matchesAny, relativeTo, toPosix } from "./glob.mjs";
import { expandShellSegments, hasShellWrite } from "./shell.mjs";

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
  ".swarm/swarm.config.json"
];

export const SHARED_SWARM_WRITABLE = [".swarm/artifacts/**", ".swarm/inbox.md"];

export const REVIEW_ROLE_OWNERS = Object.freeze({
  ".swarm/reviews/spec.md": "spec-reviewer",
  ".swarm/reviews/quality.md": "quality-reviewer"
});

export function isReviewPath(relPosix) {
  const lower = toPosix(relPosix).toLowerCase();
  return lower === ".swarm/reviews" || lower.startsWith(".swarm/reviews/");
}

export function shellWritesReviews(command) {
  const fullPosix = toPosix(command).toLowerCase();
  const touchesReviewsDir = /\.swarm\/reviews(?:\b|\/|$)/.test(fullPosix);
  return expandShellSegments(command).some((seg) => {
    if (!hasShellWrite(seg)) return false;
    const haystack = toPosix(seg).toLowerCase();
    return (
      /\.swarm\/reviews(?:\b|\/|$)|\breviews\/(?:spec|quality)\.md\b/.test(haystack) ||
      (touchesReviewsDir && /\b(?:spec|quality)\.md\b/.test(haystack))
    );
  });
}

export function checkReviewEdits(editPaths, state, roleEntry) {
  if (!Array.isArray(editPaths) || editPaths.length === 0) return null;
  for (const absPath of editPaths) {
    const rel = relativeTo(absPath, state.repoRoot);
    if (rel === null || !isReviewPath(rel)) continue;
    const requiredRole = REVIEW_ROLE_OWNERS[rel.toLowerCase()] ?? null;
    const actualRole = roleEntry?.role ?? null;
    if (!requiredRole) {
      return `[Law #2] Review path "${rel}" is locked; only ".swarm/reviews/spec.md" and ".swarm/reviews/quality.md" are writable by their matching reviewer roles.`;
    }
    if (actualRole !== requiredRole) {
      return `[Law #2] Review verdict "${rel}" is writable only by "${requiredRole}" (current role: "${actualRole ?? "unregistered"}").`;
    }
  }
  return null;
}

export function isProtectedPath(absPath, state) {
  if (state.bundleRoot && relativeTo(absPath, state.bundleRoot) !== null) {
    return true;
  }
  const rel = relativeTo(absPath, state.repoRoot);
  return rel !== null && HOOK_CONFIG_FILES.includes(rel.toLowerCase());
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

export function shellWritesStateFiles(command, roleEntry) {
  if (!roleEntry || roleEntry.role === "orchestrator") return false;
  return expandShellSegments(command).some((seg) => {
    if (!hasShellWrite(seg)) return false;
    const haystack = toPosix(seg).toLowerCase();
    return ORCHESTRATOR_STATE_FILES.some((f) => haystack.includes(f));
  });
}

export function checkLaneEdits(editPaths, state, roleEntry) {
  const reviewHit = checkReviewEdits(editPaths, state, roleEntry);
  if (reviewHit) return reviewHit;
  if (!roleEntry || editPaths.length === 0) return null;

  for (const absPath of editPaths) {
    const rel = relativeTo(absPath, state.repoRoot);
    if (rel === null || rel === "") {
      return `[Law #1] Role "${roleEntry.role}" cannot edit paths outside the repository (${absPath}).`;
    }
    if (isReviewPath(rel)) {
      continue;
    }
    if (ORCHESTRATOR_STATE_FILES.includes(rel.toLowerCase())) {
      if (roleEntry.role !== "orchestrator") {
        return `[Law #2] Swarm state file "${rel}" is writable only by Orchestrator.`;
      }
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
  return null;
}
