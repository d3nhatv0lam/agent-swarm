/**
 * Quote-aware shell command splitting and pattern helpers for `policy-core`.
 * Heuristic by design (R1); pairs with read-only command allowlists and final `git diff` audit.
 */

export const WRITE_OP =
  /(>|\b(rm|rmdir|del|erase|mv|move|cp|copy|tee|touch|truncate|ren|rename|Set-Content|Add-Content|Out-File|Clear-Content|Remove-Item|Move-Item|Copy-Item|New-Item|Rename-Item|ri|mi|ci|sc|ac)\b|\bsed\s+-i\b|\bgit\s+(rm|mv|restore|checkout)\b|WriteAllText|writeFileSync|unlinkSync)/i;

export const RUN_LOCKED_PREFIX =
  /^\s*(?:[A-Za-z_]\w*=\S+\s+)*["']?(?:[^\s"']*[/\\])?node(?:\.exe)?["']?\s+(?:--[\w-]+(?:=\S+)?\s+)*["']?[^\s"']*run-locked\.mjs["']?\b/i;

const SHELL_LAUNCHER =
  /^\s*["']?(?:[^\s"']*[/\\])?(?:(?:ba|z|da|k)?sh|pwsh|powershell|cmd)(?:\.exe)?["']?\s+(?:-(?:[a-zA-Z]+|Command|EncodedCommand)\s+|\/[dDsScC]\s+)+/i;

export function stripShellLauncher(text) {
  const stripped = text.replace(SHELL_LAUNCHER, "").trim();
  if (stripped !== text.trim() && ((stripped.startsWith('"') && stripped.endsWith('"')) || (stripped.startsWith("'") && stripped.endsWith("'")))) {
    return stripped.slice(1, -1).trim();
  }
  return stripped;
}

export function splitShellSegments(command) {
  const source = stripShellLauncher(command);
  const segments = [];
  let cur = "";
  let quote = null;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      cur += ch;
      if (quote === '"' && ch === "\\" && source[i + 1] === '"') {
        cur += source[++i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
    } else if (ch === ";" || ch === "\n" || ch === "|") {
      if (source[i + 1] === "|") i++;
      if (cur.trim()) segments.push(stripShellLauncher(cur.trim()));
      cur = "";
    } else if (ch === "&" && source[i + 1] === "&") {
      i++;
      if (cur.trim()) segments.push(stripShellLauncher(cur.trim()));
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) segments.push(stripShellLauncher(cur.trim()));
  return segments.filter(Boolean);
}

const SAFE_DEVNULL = /\b[12]?>\s*(?:\/dev\/null|\$null|nul)\b/gi;
const LEADING_ENV = /^(?:[A-Za-z_]\w*=\S+\s+)+/;
const RUN_LOCKED_OPTS = new Set(["--lock", "--repo", "--wait", "--role", "--harness"]);

export function unwrapRunLocked(seg) {
  const m = seg.match(RUN_LOCKED_PREFIX);
  if (!m) return null;
  let rest = seg.slice(m[0].length).trim();
  const tokens = rest.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
  let i = 0;
  while (i < tokens.length) {
    if (tokens[i] === "--") { i++; break; }
    if (RUN_LOCKED_OPTS.has(tokens[i])) { i += 2; continue; }
    if (tokens[i].startsWith("-")) { i++; continue; }
    break;
  }
  rest = tokens.slice(i).join(" ").trim();
  if ((rest.startsWith('"') && rest.endsWith('"')) || (rest.startsWith("'") && rest.endsWith("'"))) {
    rest = rest.slice(1, -1).trim();
  }
  return rest;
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

export function stripLeadingEnv(segment) {
  return segment.replace(LEADING_ENV, "").trim();
}

export function compilePatterns(patterns = []) {
  const compiled = [];
  for (const raw of patterns) {
    if (typeof raw !== "string") continue;
    try {
      compiled.push(new RegExp(raw, "i"));
    } catch {}
  }
  return compiled;
}
