/**
 * Plan readiness parser (v2.1, E4/E10). Pure functions, no I/O except `resolvePlanPath` (path math only).
 * A plan is READY when every required section exists and is non-empty, Acceptance Criteria has
 * at least one checkbox, and Open Questions resolves to zero. Headings inside fenced code are ignored.
 */

import crypto from "node:crypto";
import path from "node:path";
import { globToRegExp, matchesAny, toPosix } from "./glob.mjs";
import {
  HOOK_MANAGED_STATE_FILES,
  ORCHESTRATOR_STATE_DIRS,
  ORCHESTRATOR_STATE_FILES,
  REVIEW_ROLE_OWNERS
} from "./lanes.mjs";

/** Computes deterministic `sha256:<64-hex>` over UTF-8 LF-normalized plan text. */
export function computePlanFingerprint(planText) {
  const normalized = String(planText ?? "").replace(/\r\n?/g, "\n");
  return `sha256:${crypto.createHash("sha256").update(normalized, "utf8").digest("hex")}`;
}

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

export const TASK_ID_RE = /^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9.-]{0,63}$/;
export const PLAN_ID_RE = /^\d{2}-[a-z0-9][a-z0-9-]{0,63}$/;
const PARALLEL_GROUP_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const INVARIANT_RE = /^INV-\d{2,3}$/;
const PLAN_METADATA_HEADING_RE = /^plan\s+metadata$/i;
const METADATA_KV_RE = /^\s*(?:[-*+]\s+)?\**([A-Za-z][A-Za-z-]*)\**\s*:\**\s*(.*?)\s*$/;
const METADATA_KEYS = Object.freeze({
  "task-folder": "Task-Folder",
  "depends-on": "Depends-On",
  "parallel-group": "Parallel-Group",
  "inherited-invariants": "Inherited-Invariants"
});

const LANE_SENTINEL_RE = /^(?:read_only|readonly|none|n\/a|-)$/i;
const CANONICAL_ROLE_RE = /^(?:orchestrator|.+(?:-agent|-reviewer))$/;
const ORCHESTRATOR_STATE_PATHS = new Set([
  ...ORCHESTRATOR_STATE_FILES,
  ".swarm/state.json",
  ...HOOK_MANAGED_STATE_FILES
]);
const OWNS_OVERRIDE_RE = /\b(?:roles\.json|owns\s+override|override\s+owns)\b/i;
const PAREN_LANE_RE = /\([^)]*\blane(?:\s*:\s*|\s+)([a-z0-9][a-z0-9_-]*)\b[^)]*\)/i;
const WORKTREE_ANNOT_RE = /\([^)]*(?:\b(?:isolated\s+)?worktree\b|\bworkspace\s*:\s*branch\b)[^)]*\)/i;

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

function matchesLaneGlob(relPosix, globs, opts) {
  const clean = relPosix.replace(/\/+$/, "");
  if (!clean) return false;
  if (matchesAny(clean, globs, opts)) return true;
  const base = path.posix.basename(clean);
  return !/[*?.]/.test(base) && matchesAny(`${clean}/__probe__`, globs, opts);
}

function normalizePlanGlob(g) {
  return toPosix(String(g ?? ""))
    .trim()
    .replace(/^\.\//, "")
    .replace(/\/+/g, "/")
    .replace(/\/+$/, "");
}

function concretePrefix(g) {
  const segs = g.split("/");
  const out = [];
  for (const seg of segs) {
    if (/[*?]/.test(seg)) break;
    out.push(seg);
  }
  return out.join("/");
}

function isDirPrefix(parent, child) {
  const p = parent.toLowerCase();
  const c = child.toLowerCase();
  return p === "" || c === p || c.startsWith(`${p}/`);
}

function isPureSubtreeGlob(g) {
  return g === "**" || g === "**/*" || g.endsWith("/**") || g.endsWith("/**/*");
}

function globWitness(g) {
  return g
    .replace(/\*\*/g, "__a__")
    .replace(/\*/g, "__x__")
    .replace(/\?/g, "x");
}

function segmentPatternsOverlap(sa, sb) {
  const la = sa.toLowerCase();
  const lb = sb.toLowerCase();
  if (la === lb) return true;
  if (
    globToRegExp(sa, { caseInsensitive: true }).test(globWitness(sb)) ||
    globToRegExp(sb, { caseInsensitive: true }).test(globWitness(sa))
  ) {
    return true;
  }
  if (la.includes("*") && lb.includes("*")) {
    const prefA = la.slice(0, la.indexOf("*"));
    const prefB = lb.slice(0, lb.indexOf("*"));
    const sufA = la.slice(la.lastIndexOf("*") + 1);
    const sufB = lb.slice(lb.lastIndexOf("*") + 1);
    const prefixCompatible = prefA.startsWith(prefB) || prefB.startsWith(prefA);
    const suffixCompatible = sufA.endsWith(sufB) || sufB.endsWith(sufA);
    if (prefixCompatible && suffixCompatible) return true;
  }
  return false;
}

/**
 * Bidirectional glob/path overlap detector for `validateScopeLanes`.
 * Checks exact match, `matchesLaneGlob` containment in both directions,
 * concrete-prefix / subtree overlap, multi-`**` overlap, and segment wildcard intersection.
 */
export function globsOverlap(a, b) {
  const na = normalizePlanGlob(a);
  const nb = normalizePlanGlob(b);
  if (!na || !nb) return false;
  if (na.toLowerCase() === nb.toLowerCase()) return true;
  if (matchesLaneGlob(na, [nb], { caseInsensitive: true }) || matchesLaneGlob(nb, [na], { caseInsensitive: true })) {
    return true;
  }

  const prefA = concretePrefix(na);
  const prefB = concretePrefix(nb);
  const hasWildA = /[*?]/.test(na);
  const hasWildB = /[*?]/.test(nb);
  if (!hasWildA && !hasWildB) return false;

  if (isPureSubtreeGlob(na)) {
    if (isDirPrefix(prefA, prefB)) return true;
    if (isDirPrefix(prefB, prefA) && nb.includes("**")) return true;
    if (prefA && matchesAny(`${prefA}/__probe__`, [nb], { caseInsensitive: true })) return true;
  }
  if (isPureSubtreeGlob(nb)) {
    if (isDirPrefix(prefB, prefA)) return true;
    if (isDirPrefix(prefA, prefB) && na.includes("**")) return true;
    if (prefB && matchesAny(`${prefB}/__probe__`, [na], { caseInsensitive: true })) return true;
  }

  const wa = globWitness(na);
  const wb = globWitness(nb);
  if (matchesAny(wa, [nb], { caseInsensitive: true }) || matchesAny(wb, [na], { caseInsensitive: true })) {
    return true;
  }

  if (!na.includes("**") && !nb.includes("**")) {
    const segsA = na.split("/");
    const segsB = nb.split("/");
    if (segsA.length === segsB.length && segsA.every((sa, idx) => segmentPatternsOverlap(sa, segsB[idx]))) {
      return true;
    }
  } else if (na.includes("**") && nb.includes("**")) {
    if (isDirPrefix(prefA, prefB) || isDirPrefix(prefB, prefA)) {
      const lastA = na.split("/").at(-1) ?? "";
      const lastB = nb.split("/").at(-1) ?? "";
      if (lastA === "**" || lastB === "**" || segmentPatternsOverlap(lastA, lastB)) {
        return true;
      }
    }
  }

  return false;
}

function lookupRole(roles, name) {
  if (!roles || !name) return null;
  if (roles instanceof Map) return roles.get(name) ?? null;
  return typeof roles === "object" && Object.hasOwn(roles, name) ? roles[name] : null;
}

export function validateScopeLanes(lines, roles) {
  if (!roles || !Array.isArray(lines)) return [];
  const issues = [];
  const claims = [];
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

    const rm = pair.rhs.match(/^`?(@?[a-z][a-z0-9-]*)(?:#([a-z0-9][a-z0-9_-]*))?`?(?=$|[\s,;(])/i);
    const roleName = rm ? rm[1].replace(/^@/, "").toLowerCase() : null;
    if (!roleName || LANE_SENTINEL_RE.test(roleName)) continue;
    const role = lookupRole(roles, roleName);
    if (!role) {
      if (CANONICAL_ROLE_RE.test(roleName)) {
        issues.push(`lane conflict: unknown role "${roleName}"`);
      }
      continue;
    }

    const hashLane = rm?.[2] ? rm[2].toLowerCase() : null;
    const parenLane = pair.rhs.match(PAREN_LANE_RE)?.[1]?.toLowerCase() ?? null;
    const laneId = hashLane ?? parenLane;
    const ownerKey = laneId ? `${roleName}#${laneId}` : roleName;
    const hasWorktree = WORKTREE_ANNOT_RE.test(pair.rhs);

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
      for (const prev of claims) {
        if (prev.ownerKey === ownerKey) continue;
        if (!globsOverlap(prev.path, p)) continue;
        const allowWorktreeOverlap =
          prev.roleName === "code-agent" &&
          roleName === "code-agent" &&
          prev.ownerKey !== ownerKey &&
          (prev.hasWorktree || hasWorktree);
        if (!allowWorktreeOverlap) {
          if (prev.path.toLowerCase() === key && prev.roleName !== roleName) {
            issues.push(`lane conflict: "${p}" is assigned to multiple roles (${prev.ownerKey}, ${ownerKey})`);
          } else {
            issues.push(`lane conflict: "${p}" (${ownerKey}) overlaps "${prev.path}" (${prev.ownerKey})`);
          }
        }
      }
      claims.push({ path: p, roleName, ownerKey, hasWorktree });

      if (key === ".swarm/.hook-sessions.json") {
        issues.push(`lane conflict: "${p}" is a hook-managed session registry (read-only for all roles)`);
        continue;
      }

      const matchesStateDir = ORCHESTRATOR_STATE_DIRS.some((dir) => {
        const bare = dir.slice(0, -1).toLowerCase();
        return key === bare || key.startsWith(dir.toLowerCase()) || globsOverlap(p, `${bare}/**`);
      });
      const matchesStatePath =
        roleName !== "orchestrator" &&
        (key === ".swarm" ||
          ORCHESTRATOR_STATE_PATHS.has(key) ||
          matchesStateDir ||
          [...ORCHESTRATOR_STATE_PATHS].some((sp) => matchesAny(sp, [p], { caseInsensitive: true })));
      if (matchesStatePath) {
        issues.push(`lane conflict: "${p}" is an Orchestrator-only state file (cannot assign to ${roleName})`);
        continue;
      }

      const reviewPaths = Object.keys(REVIEW_ROLE_OWNERS);
      const isExplicitReviewPath = key === ".swarm/reviews" || key.startsWith(".swarm/reviews/");
      const matchesVerdictGlob =
        roleName !== "orchestrator" &&
        reviewPaths.some((rp) => matchesAny(rp, [p], { caseInsensitive: true }));
      if (isExplicitReviewPath || matchesVerdictGlob) {
        const expectedOwner = REVIEW_ROLE_OWNERS[key] ?? null;
        const matchesReviewer = expectedOwner !== null && roleName === expectedOwner;
        if (!matchesReviewer) {
          issues.push(`lane conflict: review path "${p}" is locked to its matching reviewer role`);
          continue;
        }
        continue;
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

function parseBacktickList(rawValue, { fieldName, itemRe, label }) {
  const trimmed = rawValue.trim();
  if (/^`?none`?$/i.test(trimmed)) return { items: [], errors: [] };
  if (!trimmed) return { items: [], errors: [`empty ${fieldName} value`] };
  const items = [];
  const errors = [];
  for (const rawPart of trimmed.split(",")) {
    const part = rawPart.trim();
    if (!part) {
      errors.push(`empty item in ${fieldName}`);
      continue;
    }
    const bt = part.match(/^`([^`]+)`$/);
    if (!bt) {
      errors.push(`invalid ${fieldName} ${label} "${part}" (expected backticked value)`);
      continue;
    }
    const val = bt[1].trim();
    if (!itemRe.test(val)) {
      errors.push(`invalid ${fieldName} ${label} "${val}"`);
      continue;
    }
    items.push(val);
  }
  return { items, errors };
}

/**
 * Parses the optional C-03 `## Plan Metadata` section.
 * Self-dependency in `Depends-On` is checked only when `planId` is non-null.
 * @returns {{ present: boolean, taskFolder: string|null, dependsOn: string[], parallelGroup: string|null, inheritedInvariants: string[], errors: string[] }}
 */
export function parsePlanMetadata(text, { planId = null } = {}) {
  const blocks = splitSections(text).filter((b) => PLAN_METADATA_HEADING_RE.test(b.heading));
  if (blocks.length === 0) {
    return {
      present: false,
      taskFolder: null,
      dependsOn: [],
      parallelGroup: null,
      inheritedInvariants: [],
      errors: []
    };
  }

  let taskFolder = null;
  let dependsOn = [];
  let parallelGroup = null;
  let inheritedInvariants = [];
  const errors = [];
  const seenKeys = new Set();
  let fence = null;

  for (const line of blocks.flatMap((b) => b.lines)) {
    const f = line.match(/^\s*(```|~~~)/);
    if (f) {
      fence = fence === f[1] ? null : fence ?? f[1];
      continue;
    }
    if (fence) continue;
    const trimmed = line.trim();
    if (!trimmed || /^>/.test(trimmed) || /^<!--.*-->$/.test(trimmed)) continue;

    const kv = trimmed.match(METADATA_KV_RE);
    if (!kv) {
      errors.push(`unexpected line "${trimmed}"`);
      continue;
    }
    const rawKey = kv[1];
    const rawVal = kv[2].trim();
    const canonicalKey = METADATA_KEYS[rawKey.toLowerCase()];
    if (!canonicalKey) {
      errors.push(`unknown key "${rawKey}"`);
      continue;
    }
    if (seenKeys.has(canonicalKey)) {
      errors.push(`duplicate key "${canonicalKey}"`);
      continue;
    }
    seenKeys.add(canonicalKey);

    if (canonicalKey === "Task-Folder") {
      const bt = rawVal.match(/^`([^`]+)`$/);
      if (!bt) {
        errors.push(`invalid Task-Folder "${rawVal}" (expected one backticked path)`);
        continue;
      }
      const val = bt[1].trim();
      const norm = toPosix(val).replace(/^\.\//, "").replace(/\/+$/, "");
      const escapes =
        !norm ||
        norm === "." ||
        norm === ".." ||
        norm.startsWith("../") ||
        norm.includes("/../") ||
        norm.endsWith("/..") ||
        norm.startsWith("/") ||
        /^[a-z]:/i.test(norm);
      const lastSeg = escapes ? "" : path.posix.basename(norm);
      if (escapes || !TASK_ID_RE.test(lastSeg)) {
        errors.push(`invalid Task-Folder "${val}"`);
        continue;
      }
      taskFolder = val;
    } else if (canonicalKey === "Depends-On") {
      const parsed = parseBacktickList(rawVal, {
        fieldName: "Depends-On",
        itemRe: PLAN_ID_RE,
        label: "plan id"
      });
      errors.push(...parsed.errors);
      dependsOn = parsed.items;
      if (planId !== null) {
        for (const dep of dependsOn) {
          if (dep === planId) {
            errors.push(`self-dependency "${dep}" in Depends-On`);
          }
        }
      }
    } else if (canonicalKey === "Parallel-Group") {
      if (/^`?none`?$/i.test(rawVal)) {
        parallelGroup = null;
      } else {
        const bt = rawVal.match(/^`([^`]+)`$/);
        const val = bt ? bt[1].trim() : rawVal;
        if (!bt || !PARALLEL_GROUP_RE.test(val)) {
          errors.push(`invalid Parallel-Group "${val}"`);
        } else {
          parallelGroup = val;
        }
      }
    } else if (canonicalKey === "Inherited-Invariants") {
      const parsed = parseBacktickList(rawVal, {
        fieldName: "Inherited-Invariants",
        itemRe: INVARIANT_RE,
        label: "id"
      });
      errors.push(...parsed.errors);
      inheritedInvariants = parsed.items;
    }
  }

  return {
    present: true,
    taskFolder,
    dependsOn,
    parallelGroup,
    inheritedInvariants,
    errors
  };
}

/** Extracts normalized repo-relative paths/globs claimed in a `## Scope / Lanes` block. */
export function extractScopePaths(lines) {
  if (!Array.isArray(lines)) return [];
  const seen = new Set();
  const out = [];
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
    if (pair) {
      const rm = pair.rhs.match(/^`?(@?[a-z][a-z0-9-]*)`?(?=$|[\s,;(])/i);
      if (rm && LANE_SENTINEL_RE.test(rm[1].replace(/^@/, ""))) continue;
    }
    const source = pair ? pair.lhs : bullet[1];
    const rawTokens = [...source.matchAll(PATH_TOKEN_RE)].map((m) => m[1].trim());
    const paths = rawTokens
      .filter((t) => t && !LANE_SENTINEL_RE.test(t) && !/^<.*>$/.test(t) && (pair || /[/\\*.]/.test(t)))
      .flatMap(expandSimpleBraces)
      .map((t) => {
        const norm = path.posix.normalize(toPosix(t).replace(/\/+/g, "/"));
        if (norm === "./") return ".";
        const stripped = norm.replace(/^\.\//, "").replace(/\/+$/, "");
        return stripped || (norm.startsWith("/") ? "/" : ".");
      })
      .filter(Boolean);
    for (const p of paths) {
      const key = p.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(p);
      }
    }
  }
  return out;
}

/**
 * @returns {{ ready, missing: string[], criteria, scopeFiles, openQuestions, suggestSingleAgent }}
 * `missing` holds human-readable reasons (absent section, empty section, no checkboxes, open questions).
 */
export function analyzePlan(text, { singleAgent = DEFAULT_SINGLE_AGENT, roles = null, planId = null } = {}) {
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

  const metadata = parsePlanMetadata(text, { planId });
  for (const err of metadata.errors) {
    missing.push(`plan metadata: ${err}`);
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
