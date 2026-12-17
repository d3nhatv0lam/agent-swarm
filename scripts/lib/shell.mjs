/**
 * Quote-aware shell command splitting and pattern helpers for `policy-core`.
 * Heuristic by design (R1); pairs with read-only command allowlists and final `git diff` audit.
 */

export const UNQUOTED_SHELL_WRITE_OP =
  /(>|\b(rm|rmdir|del|erase|mv|move|cp|copy|ln|mklink|tee|touch|truncate|ren|rename|Set-Content|Add-Content|Out-File|Clear-Content|Remove-Item|Move-Item|Copy-Item|New-Item|Rename-Item|ri|mi|ci|sc|ac)\b|\bsed\s+-i\b|\bgit\s+(rm|mv|restore|checkout)\b)/i;

export const INLINE_CODE_WRITE_OP =
  /(WriteAllText|WriteAllLines|WriteAllBytes|AppendAllText|writeFileSync|appendFileSync|copyFileSync|renameSync|rmSync|symlinkSync|unlinkSync|createWriteStream|\bfs\.promises\.(?:writeFile|appendFile|rm|unlink|rename|copyFile)\b|\bshutil\.(?:rmtree|move|copy)\b|\bos\.(?:remove|unlink|rename|replace)\b|\.write_(?:text|bytes)\s*\(|\.(?:writeFile|appendFile|writeSync|cpSync|linkSync|truncateSync|openSync|unlink|rm|rename|copyFile)\s*\(|\bopen\s*\([^)]*['"][wax+])/i;

export const WRITE_OP =
  /(>|\b(rm|rmdir|del|erase|mv|move|cp|copy|ln|mklink|tee|touch|truncate|ren|rename|Set-Content|Add-Content|Out-File|Clear-Content|Remove-Item|Move-Item|Copy-Item|New-Item|Rename-Item|ri|mi|ci|sc|ac)\b|\bsed\s+-i\b|\bgit\s+(rm|mv|restore|checkout)\b|WriteAllText|WriteAllLines|WriteAllBytes|AppendAllText|writeFileSync|appendFileSync|copyFileSync|renameSync|rmSync|symlinkSync|unlinkSync|createWriteStream)/i;

const NODE_BIN = `(?:"[^"]*[/\\\\]node(?:\\.exe)?"|'[^']*[/\\\\]node(?:\\.exe)?'|(?:[^\\s"']*[/\\\\])?node(?:\\.exe)?)`;
const LOCK_SCRIPT = `(?:"[^"]*run-locked\\.mjs"|'[^']*run-locked\\.mjs'|[^\\s"']*run-locked\\.mjs)`;
export const RUN_LOCKED_PREFIX = new RegExp(
  `^\\s*(?:[A-Za-z_]\\w*=\\S+\\s+)*${NODE_BIN}(?=\\s)\\s+(?:--[\\w-]+(?:=\\S+)?\\s+)*${LOCK_SCRIPT}(?=\\s|$)`,
  "i"
);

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

function splitRawSegments(source, { backslashEscape = true } = {}) {
  const segments = [];
  let cur = "";
  let quote = null;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      cur += ch;
      if (quote === '"') {
        if (backslashEscape && ch === "\\" && (source[i + 1] === '"' || source[i + 1] === "\\")) {
          cur += source[++i];
          continue;
        }
        if (!backslashEscape && ch === "`" && (source[i + 1] === '"' || source[i + 1] === "`")) {
          cur += source[++i];
          continue;
        }
      }
      if (ch === quote) quote = null;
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

const SHELL_EXE_RE = /^(?:(?:ba|z|da|k|a)?sh|pwsh|powershell|cmd)(?:\.exe)?$/i;
const PWSH_EXE_RE = /^(?:pwsh|powershell)(?:\.exe)?$/i;
const ENV_VALUE_FLAGS = new Set(["-u", "--unset", "-C", "--chdir", "-a", "--argv0"]);
const PWSH_VALUE_FLAGS = new Set([
  "-executionpolicy", "-ep", "-windowstyle", "-w", "-workingdirectory", "-wd",
  "-configurationname", "-config", "-settingsfile", "-inputformat", "-if", "-outputformat", "-of"
]);
export const PWSH_ENCODED_FLAG_RE =
  /^[-/](e|ec|en(?:c(?:o(?:d(?:e(?:d(?:c(?:o(?:m(?:m(?:a(?:n(?:d)?)?)?)?)?)?)?)?)?)?)?)?)(?::(.*))?$/i;

function unquoteToken(raw) {
  const whole = unquoteWhole(raw);
  return whole !== null ? whole : raw.replace(/["']/g, "");
}

function unwrapCommandArg(raw) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return null;
  const inner = unquoteWhole(trimmed);
  if (inner === null) return trimmed;
  return trimmed.startsWith('"') ? inner.replace(/\\"/g, '"') : inner;
}

function decodeBase64Utf16Le(rawB64) {
  if (!rawB64) return null;
  const b64 = unquoteToken(rawB64).trim();
  if (!b64 || !/^[A-Za-z0-9+/=\s]+$/.test(b64)) return null;
  try {
    const decoded = Buffer.from(b64, "base64").toString("utf16le").replace(/\0/g, "").trim();
    return decoded || null;
  } catch {
    return null;
  }
}

function tokenizeWithIndices(seg) {
  const tokens = [];
  for (const m of String(seg ?? "").matchAll(/(?:"(?:\\"|[^"])*"|'[^']*'|[^\s"']+)+/g)) {
    tokens.push({ raw: m[0], index: m.index });
  }
  return tokens;
}

function unwrapShellLauncher(seg) {
  const src = String(seg ?? "");
  const tokens = tokenizeWithIndices(src);
  if (tokens.length < 2) return null;

  let idx = 0;
  while (idx < tokens.length) {
    const tok = unquoteToken(tokens[idx].raw);
    if (/^[A-Za-z_]\w*=/.test(tok)) {
      idx++;
      continue;
    }
    const base = tok.replace(/\\/g, "/").split("/").pop()?.toLowerCase() ?? "";
    if (base === "env") {
      idx++;
      while (idx < tokens.length) {
        const opt = unquoteToken(tokens[idx].raw);
        if (opt === "--") {
          idx++;
          break;
        }
        if (opt === "-S" || opt === "--split-string") {
          const splitRaw = tokens[idx + 1] ? unquoteToken(tokens[idx + 1].raw) : "";
          const tail = tokens[idx + 2] ? src.slice(tokens[idx + 2].index).trim() : "";
          const combined = [splitRaw, tail].filter(Boolean).join(" ").trim();
          return combined ? unwrapShellLauncher(combined) : null;
        }
        if (opt.startsWith("--split-string=")) {
          const splitRaw = opt.slice("--split-string=".length);
          const tail = tokens[idx + 1] ? src.slice(tokens[idx + 1].index).trim() : "";
          const combined = [splitRaw, tail].filter(Boolean).join(" ").trim();
          return combined ? unwrapShellLauncher(combined) : null;
        }
        if (ENV_VALUE_FLAGS.has(opt)) {
          idx += 2;
          continue;
        }
        if (opt.startsWith("-") || /^[A-Za-z_]\w*=/.test(opt)) {
          idx++;
          continue;
        }
        break;
      }
      continue;
    }
    break;
  }

  if (idx >= tokens.length) return null;
  const first = unquoteToken(tokens[idx].raw).replace(/\\/g, "/");
  const cmdBase = first.slice(first.lastIndexOf("/") + 1).toLowerCase();
  if (!SHELL_EXE_RE.test(cmdBase)) return null;

  if (cmdBase === "cmd" || cmdBase === "cmd.exe") {
    for (let i = idx + 1; i < tokens.length; i++) {
      const tok = unquoteToken(tokens[i].raw).toLowerCase();
      if (tok === "/c" || tok === "/k") {
        let j = i + 1;
        while (j < tokens.length && /^\/[a-z](?::\S+)?$/i.test(unquoteToken(tokens[j].raw))) {
          j++;
        }
        if (j >= tokens.length) return null;
        return unwrapCommandArg(src.slice(tokens[j].index).trim());
      }
    }
    return null;
  }

  if (PWSH_EXE_RE.test(cmdBase)) {
    for (let i = idx + 1; i < tokens.length; i++) {
      const rawTok = unquoteToken(tokens[i].raw);
      const tokLower = rawTok.toLowerCase();
      if (PWSH_VALUE_FLAGS.has(tokLower)) {
        i++;
        continue;
      }
      const encMatch = rawTok.match(PWSH_ENCODED_FLAG_RE);
      if (encMatch) {
        const inlineVal = encMatch[2];
        const rawB64 = inlineVal !== undefined && inlineVal !== "" ? inlineVal : tokens[i + 1]?.raw;
        return decodeBase64Utf16Le(rawB64);
      }
      if (tokLower === "-command" || tokLower === "-c" || tokLower === "/command" || tokLower === "/c") {
        if (i + 1 >= tokens.length) return null;
        let rest = unwrapCommandArg(src.slice(tokens[i + 1].index).trim()) ?? "";
        rest = rest.replace(/^&\s*/, "").trim();
        if (rest.startsWith("{") && rest.endsWith("}")) {
          rest = rest.slice(1, -1).trim();
        }
        return rest || null;
      }
    }
    return null;
  }

  // POSIX shells: sh, bash, zsh, dash, ksh, ash
  for (let i = idx + 1; i < tokens.length; i++) {
    const tok = unquoteToken(tokens[i].raw);
    if (tok === "--") break;
    if (tok === "-o" || tok === "+o") {
      i++;
      continue;
    }
    if (tok === "--command" || /^-[a-z]*c[a-z]*$/i.test(tok)) {
      if (i + 1 >= tokens.length) return null;
      const nextRaw = tokens[i + 1].raw;
      if (unquoteWhole(nextRaw) !== null) {
        return unwrapCommandArg(nextRaw);
      }
      return src.slice(tokens[i + 1].index).trim() || null;
    }
  }
  return null;
}

function findMatchingParen(src, openIdx, backslashEscape) {
  let depth = 1;
  let j = openIdx + 1;
  let innerQuote = null;
  while (j < src.length && depth > 0) {
    const c = src[j];
    if (innerQuote === "'") {
      if (c === "'") {
        if (src[j + 1] === "'") {
          j += 2;
          continue;
        }
        innerQuote = null;
      }
      j++;
      continue;
    }
    if (innerQuote === '"') {
      if (backslashEscape && c === "\\" && (src[j + 1] === '"' || src[j + 1] === "\\" || src[j + 1] === "$" || src[j + 1] === "`")) {
        j += 2;
        continue;
      }
      if (!backslashEscape && c === "`" && (src[j + 1] === '"' || src[j + 1] === "`" || src[j + 1] === "$")) {
        j += 2;
        continue;
      }
      if (c === '"') innerQuote = null;
      j++;
      continue;
    }
    if (c === "'" || c === '"') {
      innerQuote = c;
      j++;
      continue;
    }
    if (c === "(") depth++;
    else if (c === ")") {
      depth--;
      if (depth === 0) return j;
    }
    j++;
  }
  return -1;
}

function findMatchingBacktick(src, openIdx) {
  let j = openIdx + 1;
  while (j < src.length) {
    if (src[j] === "\\" && (src[j + 1] === "`" || src[j + 1] === "\\")) {
      j += 2;
      continue;
    }
    if (src[j] === "`") return j;
    j++;
  }
  return -1;
}

export function extractCommandSubstitutions(segment, { backslashEscape = true } = {}) {
  const src = String(segment ?? "");
  const bodies = [];
  let quote = null;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quote === "'") {
      if (ch === "'") {
        if (src[i + 1] === "'") {
          i++;
          continue;
        }
        quote = null;
      }
      continue;
    }
    if (quote === '"') {
      if (backslashEscape && ch === "\\" && (src[i + 1] === '"' || src[i + 1] === "\\" || src[i + 1] === "$" || src[i + 1] === "`")) {
        i++;
        continue;
      }
      if (!backslashEscape && ch === "`" && (src[i + 1] === '"' || src[i + 1] === "`" || src[i + 1] === "$")) {
        i++;
        continue;
      }
      if (ch === '"') {
        quote = null;
        continue;
      }
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "$" && src[i + 1] === "(") {
      const end = findMatchingParen(src, i + 1, backslashEscape);
      if (end !== -1) {
        const body = src.slice(i + 2, end).trim();
        if (body) bodies.push(body);
        i = end;
      }
    } else if (backslashEscape && ch === "`") {
      const end = findMatchingBacktick(src, i);
      if (end !== -1) {
        const body = src.slice(i + 1, end).trim();
        if (body) bodies.push(body);
        i = end;
      }
    }
  }
  return bodies;
}

export function stripQuotedStrings(segment, { backslashEscape = true } = {}) {
  const src = String(segment ?? "");
  let out = "";
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "'") {
      let j = i + 1;
      let closed = false;
      while (j < src.length) {
        if (src[j] === "'") {
          if (src[j + 1] === "'") {
            j += 2;
            continue;
          }
          closed = true;
          j++;
          break;
        }
        j++;
      }
      if (closed) {
        out += "''";
        i = j;
      } else {
        out += src.slice(i);
        break;
      }
    } else if (ch === '"') {
      let j = i + 1;
      let closed = false;
      const preservedSubs = [];
      while (j < src.length) {
        if (backslashEscape && src[j] === "\\" && (src[j + 1] === '"' || src[j + 1] === "\\" || src[j + 1] === "$" || src[j + 1] === "`")) {
          j += 2;
          continue;
        }
        if (!backslashEscape && src[j] === "`" && (src[j + 1] === '"' || src[j + 1] === "`" || src[j + 1] === "$")) {
          j += 2;
          continue;
        }
        if (src[j] === "$" && src[j + 1] === "(") {
          const end = findMatchingParen(src, j + 1, backslashEscape);
          if (end !== -1) {
            const inner = src.slice(j + 2, end);
            preservedSubs.push(`$(${stripQuotedStrings(inner, { backslashEscape })})`);
            j = end + 1;
            continue;
          }
        }
        if (backslashEscape && src[j] === "`") {
          const end = findMatchingBacktick(src, j);
          if (end !== -1) {
            const inner = src.slice(j + 1, end);
            preservedSubs.push(`\`${stripQuotedStrings(inner, { backslashEscape })}\``);
            j = end + 1;
            continue;
          }
        }
        if (src[j] === '"') {
          closed = true;
          j++;
          break;
        }
        j++;
      }
      if (closed) {
        out += preservedSubs.length > 0 ? `"" ${preservedSubs.join(" ")}` : '""';
        i = j;
      } else {
        out += src.slice(i);
        break;
      }
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

export function splitShellSegments(command, depth = 0) {
  const src = String(command ?? "");
  const rawList = [...splitRawSegments(src, { backslashEscape: true })];
  if (src.includes('\\"') || src.includes('`"')) {
    for (const s of splitRawSegments(src, { backslashEscape: false })) {
      if (!rawList.includes(s)) rawList.push(s);
    }
  }
  const seen = new Set();
  const out = [];
  const push = (seg) => {
    if (seg && !seen.has(seg)) {
      seen.add(seg);
      out.push(seg);
    }
  };
  for (const seg of rawList) {
    if (depth < 6) {
      const unwrapped = unwrapShellLauncher(seg);
      if (unwrapped !== null) {
        for (const sub of splitShellSegments(unwrapped, depth + 1)) push(sub);
        continue;
      }
    }
    push(seg);
    if (depth < 6) {
      for (const body of extractCommandSubstitutions(seg, { backslashEscape: true })) {
        for (const sub of splitShellSegments(body, depth + 1)) push(sub);
      }
      if (seg.includes('\\"') || seg.includes('`"')) {
        for (const body of extractCommandSubstitutions(seg, { backslashEscape: false })) {
          for (const sub of splitShellSegments(body, depth + 1)) push(sub);
        }
      }
    }
  }
  return out;
}

const SAFE_DEVNULL = /[12&*]?>\s*(?:\/dev\/null|\$null|nul)(?=$|[\s;|&)])/gi;
const SAFE_FD_DUP = /(?:\b[12]|(?<=^|\s))>&[12](?=$|[\s;|&)])/g;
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
  const cleaned = String(segment ?? "").replace(SAFE_DEVNULL, "").replace(SAFE_FD_DUP, "");
  if (INLINE_CODE_WRITE_OP.test(cleaned)) return true;
  if (UNQUOTED_SHELL_WRITE_OP.test(stripQuotedStrings(cleaned, { backslashEscape: true }))) return true;
  if (
    (cleaned.includes('\\"') || cleaned.includes('`"')) &&
    UNQUOTED_SHELL_WRITE_OP.test(stripQuotedStrings(cleaned, { backslashEscape: false }))
  ) {
    return true;
  }
  return false;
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
