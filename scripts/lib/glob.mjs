/**
 * Minimal, dependency-free glob matching for repo-relative POSIX paths.
 * Supports `**` (any depth, including zero segments), `*` (within a segment), `?`.
 * Case-insensitive by default on Windows.
 */

import path from "node:path";

const IS_WIN = process.platform === "win32";

export function toPosix(p) {
  return String(p).replace(/\\/g, "/");
}

export function globToRegExp(glob, { caseInsensitive = IS_WIN } = {}) {
  const g = toPosix(glob).replace(/^\.\//, "");
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*") {
      if (g[i + 1] === "*") {
        const atSegmentStart = i === 0 || g[i - 1] === "/";
        i++;
        if (atSegmentStart && g[i + 1] === "/") {
          re += "(?:.*/)?";
          i++;
        } else {
          re += ".*";
        }
      } else {
        re += "[^/]*";
      }
    } else if (c === "?") {
      re += "[^/]";
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${re}$`, caseInsensitive ? "i" : "");
}

export function matchesGlob(relPath, glob, opts) {
  return globToRegExp(glob, opts).test(toPosix(relPath));
}

export function matchesAny(relPath, globs = [], opts) {
  return globs.some((g) => matchesGlob(relPath, g, opts));
}

/**
 * Returns `p` relative to `root` in POSIX form ("" for the root itself),
 * or null when `p` resolves outside `root` (after `..` normalisation).
 */
export function relativeTo(p, root, { caseInsensitive = IS_WIN } = {}) {
  const base = toPosix(path.resolve(root)).replace(/\/+$/, "");
  const target = toPosix(path.resolve(root, String(p)));
  const a = caseInsensitive ? target.toLowerCase() : target;
  const b = caseInsensitive ? base.toLowerCase() : base;
  if (a === b) {
    return "";
  }
  return a.startsWith(`${b}/`) ? target.slice(base.length + 1) : null;
}
