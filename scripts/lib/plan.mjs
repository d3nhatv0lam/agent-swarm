/**
 * Plan readiness parser (v2.1, E4/E10). Pure functions, no I/O except `resolvePlanPath` (path math only).
 * A plan is READY when every required section exists and is non-empty, Acceptance Criteria has
 * at least one checkbox, and Open Questions resolves to zero. Headings inside fenced code are ignored.
 */

import path from "node:path";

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

/**
 * @returns {{ ready, missing: string[], criteria, scopeFiles, openQuestions, suggestSingleAgent }}
 * `missing` holds human-readable reasons (absent section, empty section, no checkboxes, open questions).
 */
export function analyzePlan(text, { singleAgent = DEFAULT_SINGLE_AGENT } = {}) {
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
