/**
 * Quote-aware shell command splitting and pattern helpers for `policy-core`.
 * Heuristic by design (R1); pairs with read-only command allowlists and final `git diff` audit.
 */

export const WRITE_OP =
  /(>|\b(rm|rmdir|del|erase|mv|move|cp|copy|ln|mklink|tee|touch|truncate|ren|rename|Set-Content|Add-Content|Out-File|Clear-Content|Remove-Item|Move-Item|Copy-Item|New-Item|Rename-Item|ri|mi|ci|sc|ac)\b|\bsed\s+-i\b|\bgit\s+(rm|mv|restore|checkout)\b|WriteAllText|writeFileSync|appendFileSync|copyFileSync|renameSync|rmSync|symlinkSync|unlinkSync)/i;

const NODE_BIN = `(?:"[^"]*[/\\\\]node(?:\\.exe)?"|'[^']*[/\\\\]node(?:\\.exe)?'|(?:[^\\s"']*[/\\\\])?node(?:\\.exe)?)`;
const LOCK_SCRIPT = `(?:"[^"]*run-locked\\.mjs"|'[^']*run-locked\\.mjs'|[^\\s"']*run-locked\\.mjs)`;
export const RUN_LOCKED_PREFIX = new RegExp(
  `^\\s*(?:[A-Za-z_]\\w*=\\S+\\s+)*${NODE_BIN}(?=\\s)\\s+(?:--[\\w-]+(?:=\\S+)?\\s+)*${LOCK_SCRIPT}(?=\\s|$)`,
  "i"
);

const SHELL_LAUNCHER =
  /^\s*(?:"[^"]*[/\\](?:(?:ba|z|da|k)?sh|pwsh|powershell|cmd)(?:\.exe)?"|'[^']*[/\\](?:(?:ba|z|da|k)?sh|pwsh|powershell|cmd)(?:\.exe)?'|(?:[^\s"']*[/\\])?(?:(?:ba|z|da|k)?sh|pwsh|powershell|cmd)(?:\.exe)?)\s+(?:-(?:[a-zA-Z]+|Command|EncodedCommand)\s+|\/[dDsScC]\s+)+/i;

export function unquoteWhole(text) {
  const s = text.trim();
  const q = s[0];
  if ((q !== '"' && q !== "'") || s[s.length - 1] !== q || s.length < 2) return null;
  for (let i = 1; i < s.length - 1; i++) {
    if (q === '"' && s[i] === "\\" && s[i + 1] === '"') { i++; continue; }
    if (s[i] === q) return null;
  }
  return s.slice(1, -1);
}

function splitRawSegments(source) {
  const segments = [];
  let cur = "";
  let quote = null;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      cur += ch;
      if (quote === '"' && ch === "\\" && source[i + 1] === '"') cur += source[++i];
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
    } else if (ch === ";" || ch === "\n" || ch === "|") {
      if (source[i + 1] === "|") i++;
      if (cur.trim()) segments.push(cur.trim());
      cur = "";
    } else if (ch === "&") {
      if (source[i + 1] === "&") {
        i++;
      } else if (source[i - 1] === ">" || source[i + 1] === ">") {
        cur += ch;
        continue;
      }
      if (cur.trim()) segments.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) segments.push(cur.trim());
  return segments;
}

export function splitShellSegments(command) {
  const out = [];
  for (const seg of splitRawSegments(command)) {
    if (!SHELL_LAUNCHER.test(seg)) {
      out.push(seg);
      continue;
    }
    const rest = seg.replace(SHELL_LAUNCHER, "").trim();
    const inner = unquoteWhole(rest);
    if (inner !== null) out.push(...splitShellSegments(inner));
    else if (rest) out.push(rest);
  }
  return out;
}

const SAFE_DEVNULL = /\b[12]?>\s*(?:\/dev\/null|\$null|nul)\b/gi;
const LEADING_ENV = /^(?:[A-Za-z_]\w*=\S+\s+)+/;
const RUN_LOCKED_OPTS = new Set(["--lock", "--repo", "--wait", "--role", "--harness"]);

export function unwrapRunLocked(seg) {
  const m = seg.match(RUN_LOCKED_PREFIX);
  if (!m) return null;
  const rest = seg.slice(m[0].length).trim();
  const tokens = rest.match(/(?:"(?:\\"|[^"])*"|'[^']*'|[^\s"']+)+/g) ?? [];
  let i = 0;
  while (i < tokens.length) {
    if (tokens[i] === "--") { i++; break; }
    if (RUN_LOCKED_OPTS.has(tokens[i])) { i += 2; continue; }
    if (tokens[i].startsWith("-")) { i++; continue; }
    break;
  }
  const joined = tokens.slice(i).join(" ").trim();
  return unquoteWhole(joined) ?? joined;
}

export function expandShellSegments(command) {
  const out = [];
  for (const seg of splitShellSegments(command)) {
    const inner = unwrapRunLocked(seg);
    if (inner !== null) {
      if (inner) out.push(...splitShellSegments(inner));
    } else {
      out.push(seg);
    }
  }
  return out;
}

export function hasShellWrite(segment) {
  return WRITE_OP.test(segment.replace(SAFE_DEVNULL, ""));
}

export function hasCommandSubstitution(segment) {
  let quote = null;
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (quote === '"' && ch === "\\" && (segment[i + 1] === '"' || segment[i + 1] === "\\" || segment[i + 1] === "$" || segment[i + 1] === "`")) {
      i++;
      continue;
    }
    if (!quote && (ch === "'" || ch === '"')) {
      quote = ch;
    } else if (quote === '"' && ch === '"') {
      quote = null;
    } else if (ch === "`" || (ch === "$" && segment[i + 1] === "(")) {
      return true;
    }
  }
  return false;
}

export function stripLeadingEnv(segment) {
  return segment.replace(LEADING_ENV, "").trim();
}

export function compilePatterns(patterns = []) {
  const compiled = [];
  for (const raw of patterns) {
    if (typeof raw !== "string") continue;
    try { compiled.push(new RegExp(raw, "i")); } catch {}
  }
  return compiled;
}
