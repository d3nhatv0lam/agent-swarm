/**
 * Minimal, dependency-free glob matching for repo-relative POSIX paths.
 * Supports `**` (any depth, including zero segments), `*` (within a segment), `?`.
 * Case-insensitive by default on Windows.
 */

import fs from "node:fs";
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

function epsilonClosure(states, startSet) {
  const seen = new Uint8Array(states.length);
  const stack = [];
  for (let i = 0; i < startSet.length; i++) {
    const id = startSet[i];
    if (!seen[id]) {
      seen[id] = 1;
      stack.push(id);
    }
  }
  const out = [];
  while (stack.length > 0) {
    const cur = stack.pop();
    out.push(cur);
    const eps = states[cur].eps;
    for (let i = 0; i < eps.length; i++) {
      const nxt = eps[i];
      if (!seen[nxt]) {
        seen[nxt] = 1;
        stack.push(nxt);
      }
    }
  }
  return out;
}

export function matchesGlob(relPath, glob, { caseInsensitive = IS_WIN } = {}) {
  const raw = toPosix(relPath);
  const str = caseInsensitive ? raw.toLowerCase() : raw;
  const nfa = compileGlobNfa(glob, caseInsensitive);
  if (!nfa.hasWildcard) {
    return str === nfa.prefix;
  }
  if (nfa.prefix && !str.startsWith(nfa.prefix)) return false;
  if (nfa.suffix && !str.endsWith(nfa.suffix)) return false;

  let active = epsilonClosure(nfa.states, [0]);
  for (let i = 0; i < str.length && active.length > 0; i++) {
    const ch = str[i];
    const nextSet = [];
    for (let k = 0; k < active.length; k++) {
      const nexts = stepState(nfa.states[active[k]], ch);
      for (let j = 0; j < nexts.length; j++) nextSet.push(nexts[j]);
    }
    active = epsilonClosure(nfa.states, nextSet);
  }
  return active.includes(nfa.accept);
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

const OTHER_SYM = Symbol("OTHER");
const NFA_CACHE_MAX = 4096;
const nfaCache = new Map();

function compileGlobNfa(glob, caseInsensitive) {
  const raw = toPosix(glob).replace(/^\.\//, "");
  const g = caseInsensitive ? raw.toLowerCase() : raw;
  const cacheKey = `${caseInsensitive ? 1 : 0}:${g}`;
  const cached = nfaCache.get(cacheKey);
  if (cached) return cached;

  const states = [{ eps: [], any: [], nonSlash: [], chars: new Map() }];
  const literals = new Set();
  let cur = 0;
  let hasWildcard = false;
  let prefix = "";
  let suffix = "";

  const newState = () => {
    const id = states.length;
    states.push({ eps: [], any: [], nonSlash: [], chars: new Map() });
    return id;
  };

  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*") {
      hasWildcard = true;
      suffix = "";
      if (g[i + 1] === "*") {
        const atSegmentStart = i === 0 || g[i - 1] === "/";
        i++;
        if (atSegmentStart && g[i + 1] === "/") {
          // (?:.*/)?
          const loop = newState();
          const next = newState();
          states[cur].eps.push(next, loop);
          states[loop].any.push(loop);
          const slashTargets = states[loop].chars.get("/") ?? [];
          slashTargets.push(next);
          states[loop].chars.set("/", slashTargets);
          cur = next;
          i++;
        } else {
          // .*
          states[cur].any.push(cur);
        }
      } else {
        // [^/]*
        states[cur].nonSlash.push(cur);
      }
    } else if (c === "?") {
      hasWildcard = true;
      suffix = "";
      const next = newState();
      states[cur].nonSlash.push(next);
      cur = next;
    } else {
      literals.add(c);
      if (!hasWildcard) {
        prefix += c;
      } else {
        suffix += c;
      }
      const next = newState();
      const targets = states[cur].chars.get(c) ?? [];
      targets.push(next);
      states[cur].chars.set(c, targets);
      cur = next;
    }
  }

  const compiled = {
    states,
    accept: cur,
    literals,
    hasWildcard,
    prefix,
    suffix
  };
  if (nfaCache.size >= NFA_CACHE_MAX) {
    nfaCache.clear();
  }
  nfaCache.set(cacheKey, compiled);
  return compiled;
}

function stepState(st, sym) {
  const out = [];
  if (st.any.length > 0) {
    for (let i = 0; i < st.any.length; i++) out.push(st.any[i]);
  }
  if (sym !== "/" && st.nonSlash.length > 0) {
    for (let i = 0; i < st.nonSlash.length; i++) out.push(st.nonSlash[i]);
  }
  if (sym !== OTHER_SYM) {
    const targets = st.chars.get(sym);
    if (targets) {
      for (let i = 0; i < targets.length; i++) out.push(targets[i]);
    }
  }
  return out;
}

/**
 * Exact intersection check for two globs under `globToRegExp` semantics,
 * using a product-automaton search with a visited set (no backtracking regex).
 */
export function globsIntersect(a, b, { caseInsensitive = IS_WIN } = {}) {
  const nfaA = compileGlobNfa(a, caseInsensitive);
  const nfaB = compileGlobNfa(b, caseInsensitive);

  if (!nfaA.hasWildcard && !nfaB.hasWildcard) {
    return nfaA.prefix === nfaB.prefix;
  }

  const minPre = Math.min(nfaA.prefix.length, nfaB.prefix.length);
  for (let i = 0; i < minPre; i++) {
    if (nfaA.prefix[i] !== nfaB.prefix[i]) return false;
  }

  const sufA = nfaA.hasWildcard ? nfaA.suffix : nfaA.prefix;
  const sufB = nfaB.hasWildcard ? nfaB.suffix : nfaB.prefix;
  const minSuf = Math.min(sufA.length, sufB.length);
  for (let i = 1; i <= minSuf; i++) {
    if (sufA[sufA.length - i] !== sufB[sufB.length - i]) return false;
  }

  const alphaSet = new Set(["/", OTHER_SYM]);
  for (const c of nfaA.literals) alphaSet.add(c);
  for (const c of nfaB.literals) alphaSet.add(c);
  const alphabet = Array.from(alphaSet);

  const nA = nfaA.states.length;
  const nB = nfaB.states.length;
  const visited = new Uint8Array(nA * nB);
  const queue = [0];
  visited[0] = 1;

  for (let head = 0; head < queue.length; head++) {
    const packed = queue[head];
    const sa = (packed / nB) | 0;
    const sb = packed - sa * nB;

    if (sa === nfaA.accept && sb === nfaB.accept) {
      return true;
    }

    const stA = nfaA.states[sa];
    const stB = nfaB.states[sb];

    for (let i = 0; i < stA.eps.length; i++) {
      const idx = stA.eps[i] * nB + sb;
      if (!visited[idx]) {
        visited[idx] = 1;
        queue.push(idx);
      }
    }
    for (let i = 0; i < stB.eps.length; i++) {
      const idx = sa * nB + stB.eps[i];
      if (!visited[idx]) {
        visited[idx] = 1;
        queue.push(idx);
      }
    }

    const aWild = stA.any.length > 0 || stA.nonSlash.length > 0;
    const bWild = stB.any.length > 0 || stB.nonSlash.length > 0;
    if (!aWild && stA.chars.size === 0) continue;
    if (!bWild && stB.chars.size === 0) continue;

    const candidates = !aWild
      ? stA.chars.keys()
      : !bWild
        ? stB.chars.keys()
        : alphabet;

    for (const sym of candidates) {
      const nextA = stepState(stA, sym);
      if (nextA.length === 0) continue;
      const nextB = stepState(stB, sym);
      if (nextB.length === 0) continue;
      for (let i = 0; i < nextA.length; i++) {
        const base = nextA[i] * nB;
        for (let j = 0; j < nextB.length; j++) {
          const idx = base + nextB[j];
          if (!visited[idx]) {
            visited[idx] = 1;
            queue.push(idx);
          }
        }
      }
    }
  }

  return false;
}
