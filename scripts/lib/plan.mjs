/**
 * Plan readiness parser (v2.1, E4/E10). Pure functions, no I/O except `resolvePlanPath` (path math only).
 * A plan is READY when every required section exists and is non-empty, Acceptance Criteria has
 * at least one checkbox, and Open Questions resolves to zero. Headings inside fenced code are ignored.
 */

import path from "node:path";
import { matchesAny, toPosix } from "./glob.mjs";

export const SECTIONS = Object.freeze([
  { key: "objective", label: "Objective", match: /\b(objective|goal)s?\b/i },
  { key: "acceptance", label: "Acceptance Criteria", match: /\bacceptance\b|\bdone when\b/i },
  { key: "scope", label: "Scope / Lanes", match: /\bscope\b|\blanes?\b/i, exclude: /\bout[\s-]+of[\s-]+scope\b|\bnon[\s-]?goals?\b/i },
  { key: "contracts", label: "Contracts", match: /\bcontracts?\b|\binterfaces?\b/i },
  { key: "testMatrix", label: "Test Matrix", match: /\btest\s+(matrix|cases|plan)\b/i },
  { key: "outOfScope", label: "Out of Scope", match: /\bout[\s-]+of[\s-]+scope\b|\bnon[\s-]?goals?\b/i },
  { key: "openQuestions", label: "Open Questions", match: /\bopen\s+questions?\b/i }
]);

export const DEFAULT_SINGLE_AGENT = Object.freeze({ maxScopeFiles: 2, maxCriteria: 3 });

const NONE_RE = /^(none|n\/a|-|0|no|nothing)\.?$/i;
const CHECKBOX_RE = /^\s*[-*+]\s+\[[ xX~]\]\s+/;
const LIST_RE = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/;
const INLINE_OQ_RE = /^\s*\**open\s+questions?\**\s*:\s*\**(.*?)\**\s*$/i;
const PATH_TOKEN_RE = /`([^`\s]+)`/g;

/** Splits markdown into `{ heading, lines[] }` blocks, skipping headings inside ``` / ~~~ fences. */
export function splitSections(text) {
  const blocks = [];
  let current = { heading: "", lines: [] };
  let fence = null;
  for (const line of String(text ?? "").replace(/\r\n?/g, "\n").split("\n")) {
    const f = line.match(/^\s*(```|~~~)/);
    if (f) {
      fence = fence === f[1] ? null : fence ?? f[1];
      current.lines.push(line);
      continue;
    }
    const h = fence ? null : line.match(/^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/);
    if (h) {
      blocks.push(current);
      current = { heading: h[1].replace(/^[\d.\s]+/, "").trim(), lines: [] };
    } else {
      current.lines.push(line);
    }
  }
  blocks.push(current);
  return blocks.filter((b) => b.heading);
}

/** True for template placeholders such as `<Describe ...>` or `- [ ] <criterion>`. */
function isPlaceholder(line) {
  return /^<[^>]*>\.?$/.test(line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").replace(/^\[[ xX~]\]\s*/, "").trim());
}

function contentLines(lines) {
  return lines.filter(
    (l) => l.trim() && !/^\s*(```|~~~)/.test(l) && !/^\s*>/.test(l) && !/^\s*<!--.*-->\s*$/.test(l) && !isPlaceholder(l)
  );
}

function countOpenQuestions(lines) {
  for (const l of lines) {
    const m = l.match(INLINE_OQ_RE);
    if (m) {
      return NONE_RE.test(m[1].trim()) || m[1].trim() === "" ? 0 : 1;
    }
  }
  let count = 0;
  for (const l of contentLines(lines)) {
    if (/^\s*\|/.test(l)) continue;
    if (/^\s*[-*+]\s+\[[xX]\]/.test(l)) continue;
    const m = l.match(LIST_RE);
    const body = (m ? m[1] : l).replace(/^\[[ ~]\]\s*/, "").trim();
    if (!NONE_RE.test(body)) count++;
  }
  return count;
}

function countScopeFiles(lines) {
  const tokens = new Set();
  for (const l of lines) {
    for (const m of l.matchAll(PATH_TOKEN_RE)) {
      if (/[/\\*.]/.test(m[1])) tokens.add(m[1]);
    }
  }
  if (tokens.size) return tokens.size;
  return contentLines(lines).filter((l) => LIST_RE.test(l) && !NONE_RE.test(l.match(LIST_RE)[1].trim())).length;
}

const LANE_SENTINEL_RE = /^(?:read_only|readonly|none|n\/a|-)$/i;
const CANONICAL_ROLE_RE = /^(?:orchestrator|.+(?:-agent|-reviewer))$/;
const ORCHESTRATOR_STATE_PATHS = new Set([
  ".swarm/shared_memory.md",
  ".swarm/roles.json",
  ".swarm/swarm.config.json",
  ".swarm/state.json"
]);
const OWNS_OVERRIDE_RE = /\b(?:roles\.json|owns\s+override|override\s+owns)\b/i;

function splitLaneAssignment(body) {
  let inTick = false;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "`") {
      inTick = !inTick;
      continue;
    }
    if (inTick) continue;
    const rest = body.slice(i);
    const m = rest.match(/^\s+(?:—|–|--|->)\s+/);
    if (m) {
      return { lhs: body.slice(0, i).trim(), rhs: rest.slice(m[0].length).trim() };
    }
  }
  return null;
}

function expandSimpleBraces(token) {
  const m = token.match(/^([^{}]*)\{([^{}]+)\}([^{}]*)$/);
  if (!m) return [token];
  return m[2]
    .split(",")
    .map((part) => `${m[1]}${part.trim()}${m[3]}`)
    .filter(Boolean);
}

function matchesLaneGlob(relPosix, globs) {
  const clean = relPosix.replace(/\/+$/, "");
  if (!clean) return false;
  if (matchesAny(clean, globs)) return true;
  const base = path.posix.basename(clean);
  return !/[*?.]/.test(base) && matchesAny(`${clean}/__probe__`, globs);
}

function lookupRole(roles, name) {
  if (!roles || !name) return null;
  if (roles instanceof Map) return roles.get(name) ?? null;
  return typeof roles === "object" && Object.hasOwn(roles, name) ? roles[name] : null;
}

export function validateScopeLanes(lines, roles) {
  if (!roles || !Array.isArray(lines)) return [];
  const issues = [];
  const claimedBy = new Map();
  let fence = null;

  for (const line of lines) {
    const f = line.match(/^\s*(```|~~~)/);
    if (f) {
      fence = fence === f[1] ? null : fence ?? f[1];
      continue;
    }
    if (fence || isPlaceholder(line)) continue;
    const bullet = line.match(LIST_RE);
    if (!bullet) continue;
    const pair = splitLaneAssignment(bullet[1]);
    if (!pair) continue;

    const rm = pair.rhs.match(/^`?(@?[a-z][a-z0-9-]*)`?(?=$|[\s,;(])/i);
    const roleName = rm ? rm[1].replace(/^@/, "").toLowerCase() : null;
    if (!roleName || LANE_SENTINEL_RE.test(roleName)) continue;
    const role = lookupRole(roles, roleName);
    if (!role) {
      if (CANONICAL_ROLE_RE.test(roleName)) {
        issues.push(`lane conflict: unknown role "${roleName}"`);
      }
      continue;
    }

    const hasOwnsOverride = OWNS_OVERRIDE_RE.test(pair.rhs);
    const rawTokens = [...pair.lhs.matchAll(PATH_TOKEN_RE)].map((m) => m[1].trim());
    const paths = rawTokens
      .filter((t) => t && !LANE_SENTINEL_RE.test(t) && !/^<.*>$/.test(t))
      .flatMap(expandSimpleBraces)
      .map((t) => {
        const norm = path.posix.normalize(toPosix(t).replace(/\/+/g, "/"));
        if (norm === "./") return ".";
        const stripped = norm.replace(/^\.\//, "").replace(/\/+$/, "");
        return stripped || (norm.startsWith("/") ? "/" : ".");
      })
      .filter(Boolean);

    for (const p of paths) {
      if (p === "." || p === ".." || p.startsWith("../") || p.startsWith("/") || /^[a-z]:/i.test(p)) {
        issues.push(`lane conflict: "${p}" must stay inside the repository`);
        continue;
      }

      const key = p.toLowerCase();
      const prevOwner = claimedBy.get(key);
      if (prevOwner && prevOwner !== roleName) {
        issues.push(`lane conflict: "${p}" is assigned to multiple roles (${prevOwner}, ${roleName})`);
      } else {
        claimedBy.set(key, roleName);
      }

      const matchesStatePath =
        roleName !== "orchestrator" &&
        (key === ".swarm" ||
          ORCHESTRATOR_STATE_PATHS.has(key) ||
          [...ORCHESTRATOR_STATE_PATHS].some((sp) => matchesAny(sp, [p], { caseInsensitive: true })));
      if (matchesStatePath) {
        issues.push(`lane conflict: "${p}" is an Orchestrator-only state file (cannot assign to ${roleName})`);
        continue;
      }

      const isExplicitReviewPath = key === ".swarm/reviews" || key.startsWith(".swarm/reviews/");
      const matchesVerdictGlob =
        roleName !== "orchestrator" &&
        (matchesAny(".swarm/reviews/spec.md", [p], { caseInsensitive: true }) ||
          matchesAny(".swarm/reviews/quality.md", [p], { caseInsensitive: true }));
      if (isExplicitReviewPath || matchesVerdictGlob) {
        const matchesReviewer =
          (roleName === "spec-reviewer" && key === ".swarm/reviews/spec.md") ||
          (roleName === "quality-reviewer" && key === ".swarm/reviews/quality.md");
        if (!matchesReviewer) {
          issues.push(`lane conflict: review path "${p}" is locked to its matching reviewer role`);
          continue;
        }
      }

      if (role.readOnly) {
        if (!Array.isArray(role.owns) || !matchesLaneGlob(p, role.owns)) {
          issues.push(`lane conflict: read-only role "${roleName}" cannot own "${p}"`);
        }
        continue;
      }
      if (Array.isArray(role.mustNotTouch) && matchesLaneGlob(p, role.mustNotTouch)) {
        issues.push(`lane conflict: "${p}" matches mustNotTouch for ${roleName}`);
        continue;
      }
      if (Array.isArray(role.owns) && !matchesLaneGlob(p, role.owns) && !hasOwnsOverride) {
        issues.push(
          `lane conflict: "${p}" is outside default owns for ${roleName} (annotate "(roles.json owns)" or reassign role)`
        );
      }
    }
  }
  return issues;
}

/**
 * @returns {{ ready, missing: string[], criteria, scopeFiles, openQuestions, suggestSingleAgent }}
 * `missing` holds human-readable reasons (absent section, empty section, no checkboxes, open questions).
 */
export function analyzePlan(text, { singleAgent = DEFAULT_SINGLE_AGENT, roles = null } = {}) {
  const blocks = splitSections(text);
  const found = {};
  for (const s of SECTIONS) {
    const hits = blocks.filter((b) => s.match.test(b.heading) && !(s.exclude && s.exclude.test(b.heading)));
    found[s.key] = hits.length ? hits.flatMap((b) => b.lines) : null;
  }

  const missing = [];
  for (const s of SECTIONS) {
    if (found[s.key] === null) {
      missing.push(`missing section: ${s.label}`);
    } else if (contentLines(found[s.key]).length === 0) {
      missing.push(`empty section: ${s.label}`);
    }
  }

  const criteria = (found.acceptance ?? []).filter((l) => CHECKBOX_RE.test(l) && !isPlaceholder(l)).length;
  if (found.acceptance && contentLines(found.acceptance).length && criteria === 0) {
    missing.push("Acceptance Criteria has no checkbox items (- [ ] ...)");
  }

  const openQuestions = found.openQuestions ? countOpenQuestions(found.openQuestions) : 0;
  if (openQuestions > 0) {
    missing.push(`Open Questions not resolved (${openQuestions})`);
  }

  if (found.scope && roles) {
    missing.push(...validateScopeLanes(found.scope, roles));
  }

  const scopeFiles = found.scope ? countScopeFiles(found.scope) : 0;
  const limits = { ...DEFAULT_SINGLE_AGENT, ...(singleAgent ?? {}) };
  const ready = missing.length === 0;
  return {
    ready,
    missing,
    criteria,
    scopeFiles,
    openQuestions,
    suggestSingleAgent: ready && scopeFiles <= limits.maxScopeFiles && criteria <= limits.maxCriteria
  };
}

/** Resolves a repo-relative plan path; returns null when it escapes `repoRoot`. */
export function resolvePlanPath(repoRoot, planPath) {
  if (typeof planPath !== "string" || !planPath.trim()) return null;
  const root = path.resolve(repoRoot);
  const full = path.resolve(root, planPath.trim().replace(/^`|`$/g, ""));
  const rel = path.relative(root, full);
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? full : null;
}
