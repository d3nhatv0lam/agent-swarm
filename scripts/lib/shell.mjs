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

const SUB_DEPTH_CAP = 6;
const DATA_ONLY_ALL_ARGS = new Set(["echo", "printf", "grep", "egrep", "fgrep", "rg"]);
const HEREDOC_DATA_CMDS = new Set(["cat", "tee"]);
const SHELL_LEAD_KEYWORDS = new Set(["{", "(", "!", "time", "then", "do", "else", "elif"]);
const GIT_SAFE_GLOBAL_VALUE_FLAGS = new Set(["-C", "--git-dir", "--work-tree"]);
const GIT_SAFE_GLOBAL_BOOL_FLAGS = new Set([
  "--no-pager", "-p", "--paginate", "--bare", "--no-replace-objects", "--literal-pathspecs"
]);
const HEREDOC_DELIM_WORD_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HEREDOC_DELIM_TERM_RE = /^[ \t\n;&|<>)]$/;
const CAT_HEREDOC_OPEN_RE =
  /"\$\([ \t]*cat[ \t]+<<(-?)(?:'([A-Za-z_][A-Za-z0-9_]*)'|"([A-Za-z_][A-Za-z0-9_]*)")[ \t]*\r?\n/y;
const FUNC_DEF_RE = /^[A-Za-z_][\w.:-]*[ \t]*\([ \t]*\)/;
const LEADING_ENV_TOK_RE = /^[A-Za-z_]\w*=/;

function isWordStartBefore(src, idx) {
  if (idx <= 0) return true;
  const prev = src[idx - 1];
  return (
    prev === " " ||
    prev === "\t" ||
    prev === "\r" ||
    prev === "\n" ||
    prev === ";" ||
    prev === "&" ||
    prev === "|" ||
    prev === "("
  );
}

function findMatchingBacktickPosix(src, openIdx, subDepth = 0, inDoubleQuote = false) {
  if (subDepth >= SUB_DEPTH_CAP) return -1;
  let j = openIdx + 1;
  let innerQuote = null;
  let atWordStart = true;
  while (j < src.length) {
    const c = src[j];
    if (innerQuote === "'") {
      if (c === "'") innerQuote = null;
      j++;
      continue;
    }
    if (innerQuote === '"') {
      if (c === "\\" && j + 1 < src.length) {
        if (inDoubleQuote && src[j + 1] === "$" && (src[j + 2] === "'" || src[j + 2] === '"')) {
          return -1;
        }
        j += 2;
        continue;
      }
      if (c === "$" && src[j + 1] === "(") {
        const innerEnd = findMatchingParenPosix(src, j + 1, subDepth + 1);
        if (innerEnd === -1) return -1;
        j = innerEnd + 1;
        continue;
      }
      if (c === '"') innerQuote = null;
      j++;
      continue;
    }
    if (c === "\\" && j + 1 < src.length) {
      if (inDoubleQuote && src[j + 1] === "$" && (src[j + 2] === "'" || src[j + 2] === '"')) {
        return -1;
      }
      atWordStart = src[j + 1] === "`";
      j += 2;
      continue;
    }
    if (c === "`") return j;
    if (atWordStart && c === "#") return -1;
    if (c === "$" && (src[j + 1] === "'" || src[j + 1] === '"')) return -1;
    if (c === "<" && src[j + 1] === "<") return -1;
    if (c === "'" || c === '"') {
      innerQuote = c;
      atWordStart = false;
      j++;
      continue;
    }
    if (c === "$" && src[j + 1] === "(") {
      const innerEnd = findMatchingParenPosix(src, j + 1, subDepth + 1);
      if (innerEnd === -1) return -1;
      atWordStart = false;
      j = innerEnd + 1;
      continue;
    }
    atWordStart =
      c === " " ||
      c === "\t" ||
      c === "\r" ||
      c === "\n" ||
      c === ";" ||
      c === "&" ||
      c === "|" ||
      c === "(";
    j++;
  }
  return -1;
}

function findMatchingParenPosix(src, openIdx, subDepth = 0) {
  if (subDepth >= SUB_DEPTH_CAP) return -1;
  let depth = 1;
  let j = openIdx + 1;
  let innerQuote = null;
  let atWordStart = true;
  while (j < src.length && depth > 0) {
    const c = src[j];
    if (innerQuote === "'") {
      if (c === "'") innerQuote = null;
      j++;
      continue;
    }
    if (innerQuote === '"') {
      if (c === "\\" && j + 1 < src.length) {
        j += 2;
        continue;
      }
      if (c === "$" && src[j + 1] === "(") {
        const innerEnd = findMatchingParenPosix(src, j + 1, subDepth + 1);
        if (innerEnd === -1) return -1;
        j = innerEnd + 1;
        continue;
      }
      if (c === "`") {
        const innerEnd = findMatchingBacktickPosix(src, j, subDepth + 1, true);
        if (innerEnd === -1) return -1;
        j = innerEnd + 1;
        continue;
      }
      if (c === '"') innerQuote = null;
      j++;
      continue;
    }
    if (c === "\\" && j + 1 < src.length) {
      atWordStart = false;
      j += 2;
      continue;
    }
    if (atWordStart && c === "#") return -1;
    if (c === "$" && (src[j + 1] === "'" || src[j + 1] === '"')) return -1;
    if (c === "<" && src[j + 1] === "<") return -1;
    if (c === "'" || c === '"') {
      innerQuote = c;
      atWordStart = false;
      j++;
      continue;
    }
    if (c === "$" && src[j + 1] === "(") {
      const innerEnd = findMatchingParenPosix(src, j + 1, subDepth + 1);
      if (innerEnd === -1) return -1;
      atWordStart = false;
      j = innerEnd + 1;
      continue;
    }
    if (c === "`") {
      const innerEnd = findMatchingBacktickPosix(src, j, subDepth + 1, false);
      if (innerEnd === -1) return -1;
      atWordStart = false;
      j = innerEnd + 1;
      continue;
    }
    if (c === "(") {
      depth++;
      atWordStart = true;
    } else if (c === ")") {
      depth--;
      if (depth === 0) return j;
      atWordStart = false;
    } else {
      atWordStart =
        c === " " ||
        c === "\t" ||
        c === "\r" ||
        c === "\n" ||
        c === ";" ||
        c === "&" ||
        c === "|";
    }
    j++;
  }
  return -1;
}

function scanDoubleQuotePosix(src, openIdx, subDepth = 0) {
  let j = openIdx + 1;
  while (j < src.length) {
    const c = src[j];
    if (c === "\\" && j + 1 < src.length) {
      j += 2;
      continue;
    }
    if (c === "$" && src[j + 1] === "(") {
      const end = findMatchingParenPosix(src, j + 1, subDepth + 1);
      if (end === -1) return -1;
      j = end + 1;
      continue;
    }
    if (c === "`") {
      if (subDepth + 1 >= SUB_DEPTH_CAP) return -1;
      const end = findMatchingBacktickPosix(src, j, subDepth + 1, true);
      if (end === -1) return -1;
      j = end + 1;
      continue;
    }
    if (c === '"') return j + 1;
    j++;
  }
  return -1;
}

function matchCatHeredocAt(raw, quoteStart) {
  CAT_HEREDOC_OPEN_RE.lastIndex = quoteStart;
  const m = CAT_HEREDOC_OPEN_RE.exec(raw);
  if (!m) return { matched: false };
  const indented = m[1] === "-";
  const delim = m[2] ?? m[3];
  const bodyStart = CAT_HEREDOC_OPEN_RE.lastIndex;
  let pos = bodyStart;
  let lineStart = -1;
  let lineEnd = -1;
  while (pos <= raw.length) {
    const nl = raw.indexOf("\n", pos);
    const endRaw = nl === -1 ? raw.length : nl;
    const endNoCr = endRaw > pos && raw[endRaw - 1] === "\r" ? endRaw - 1 : endRaw;
    const lineText = raw.slice(pos, endNoCr);
    const lineCmp = indented ? lineText.replace(/^\t+/, "") : lineText;
    if (lineCmp === delim) {
      lineStart = pos;
      lineEnd = endNoCr;
      break;
    }
    if (nl === -1) break;
    pos = nl + 1;
  }
  if (lineStart === -1) {
    return { matched: true, unterminated: true };
  }
  let p = lineEnd;
  while (p < raw.length && (raw[p] === " " || raw[p] === "\t" || raw[p] === "\r" || raw[p] === "\n")) {
    p++;
  }
  if (raw[p] === ")" && raw[p + 1] === '"') {
    return {
      matched: true,
      unterminated: false,
      quoteStart,
      bodyStart,
      bodyEnd: lineStart,
      end: p + 2
    };
  }
  return { matched: false };
}

function readPendingHeredocs(raw, heredocs, startPos) {
  let pos = startPos;
  for (const h of heredocs) {
    const bodyStart = pos;
    let found = false;
    while (pos <= raw.length) {
      const nl = raw.indexOf("\n", pos);
      const endRaw = nl === -1 ? raw.length : nl;
      const endNoCr = endRaw > pos && raw[endRaw - 1] === "\r" ? endRaw - 1 : endRaw;
      const lineText = raw.slice(pos, endNoCr);
      const lineCmp = h.indented ? lineText.replace(/^\t+/, "") : lineText;
      if (lineCmp === h.delim) {
        h.bodyStart = bodyStart;
        h.bodyEnd = pos;
        pos = nl === -1 ? raw.length : nl + 1;
        found = true;
        break;
      }
      if (nl === -1) break;
      pos = nl + 1;
    }
    if (!found) return -1;
  }
  return pos;
}

function findCommandStartIndex(seg, raw) {
  let idx = 0;
  const tokens = seg.tokens;
  while (idx < tokens.length) {
    const t = tokens[idx];
    if (t.isRedir) { idx++; continue; }
    if (t.quotes.length === 0 && (LEADING_ENV_TOK_RE.test(t.raw) || SHELL_LEAD_KEYWORDS.has(t.raw))) {
      idx++;
      continue;
    }
    break;
  }
  if (idx >= tokens.length) return -1;

  // Unwrap run-locked.mjs prefix if present (keeps leading env assignments raw in text).
  const sliceFromCmd = raw.slice(tokens[idx].start, seg.end).trim();
  if (RUN_LOCKED_PREFIX.test(sliceFromCmd) && unwrapRunLocked(sliceFromCmd) !== null) {
    const m = sliceFromCmd.match(RUN_LOCKED_PREFIX);
    const lockEndAbs = raw.indexOf(m[0], tokens[idx].start) + m[0].length;
    let j = idx;
    while (j < tokens.length && tokens[j].end <= lockEndAbs) j++;
    while (j < tokens.length) {
      const tr = tokens[j].raw;
      if (tr === "--") { j++; break; }
      if (RUN_LOCKED_OPTS.has(tr)) { j += 2; continue; }
      if (tr.startsWith("-")) { j++; continue; }
      break;
    }
    if (j >= tokens.length) return -1;
    const innerTok = tokens[j];
    if (innerTok.quotes.length === 1 && innerTok.quotes[0].start === innerTok.start && innerTok.quotes[0].end === innerTok.end) {
      return -1;
    }
    idx = j;
  }
  return idx;
}

function exceedsShellUnwrapDepth(segText) {
  let cur = segText;
  for (let d = 0; d < SUB_DEPTH_CAP; d++) {
    const next = unwrapShellLauncher(cur);
    if (next === null) return false;
    cur = next;
  }
  return unwrapShellLauncher(cur) !== null;
}

function isBareUnquoted(tok) {
  return tok && !tok.isRedir && tok.quotes.length === 0 && !tok.hasSub && !tok.raw.includes("/") && !tok.raw.includes("\\");
}

function appendQuotedSubstitutions(lit, appendedSubs) {
  if (!lit.includes("$(") && !lit.includes("`")) return true;
  if (lit.includes("''")) return false;
  for (const sub of extractCommandSubstitutions(lit, { backslashEscape: true })) {
    appendedSubs.push(sub);
  }
  return true;
}

function stripTokenQuotes(tok, raw, strippedRanges, appendedSubs) {
  for (const q of tok.quotes) {
    if (q.quote === "'") {
      strippedRanges.push({ start: q.start, end: q.end, replacement: "''" });
    } else {
      const lit = raw.slice(q.start, q.end);
      if (!appendQuotedSubstitutions(lit, appendedSubs)) continue;
      strippedRanges.push({ start: q.start, end: q.end, replacement: "''" });
    }
  }
}

/**
 * Returns the shell text that is actually executed (fail-closed): quoted literals
 * are replaced by `''` and quoted-delimiter heredoc bodies are removed ONLY in
 * the provably data-only positions specified by Plan 04 AC-1. Any parse error,
 * function definition, `alias`, or depth-cap hit returns `{ text: raw, parsed: false }`.
 */
export function executedText(command) {
  const raw = String(command ?? "");
  if (!raw) return { text: "", parsed: true };

  const segments = [];
  let pendingHeredocs = [];
  let seg = { start: -1, end: -1, tokens: [], heredocs: [], pipedOut: false, hasUnsafeOp: false };
  let nextIsRedir = false;

  const flushSegment = (endIdx, pipedOut = false) => {
    if (seg.tokens.length > 0 || seg.heredocs.length > 0 || seg.hasUnsafeOp) {
      seg.end = endIdx;
      seg.pipedOut = pipedOut;
      segments.push(seg);
    }
    seg = { start: -1, end: -1, tokens: [], heredocs: [], pipedOut: false, hasUnsafeOp: false };
    nextIsRedir = false;
  };

  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];

    // Horizontal whitespace
    if (ch === " " || ch === "\t" || ch === "\r") {
      i++;
      continue;
    }

    // Newline ends current segment and reads any pending heredoc bodies
    if (ch === "\n") {
      flushSegment(i, false);
      i++;
      if (pendingHeredocs.length > 0) {
        const nextPos = readPendingHeredocs(raw, pendingHeredocs, i);
        if (nextPos === -1) return { text: raw, parsed: false };
        pendingHeredocs = [];
        i = nextPos;
      }
      continue;
    }

    // Segment separators: ; | |& || && &
    if (ch === ";") {
      flushSegment(i, false);
      i++;
      continue;
    }
    if (ch === "|") {
      if (raw[i + 1] === "|") {
        flushSegment(i, false);
        i += 2;
      } else if (raw[i + 1] === "&") {
        flushSegment(i, true);
        i += 2;
      } else {
        flushSegment(i, true);
        i++;
      }
      continue;
    }
    if (ch === "&") {
      if (raw[i + 1] === "&") {
        flushSegment(i, false);
        i += 2;
        continue;
      }
      if (raw[i + 1] === ">") {
        i += raw[i + 2] === ">" ? 3 : 2;
        nextIsRedir = true;
        continue;
      }
      flushSegment(i, false);
      i++;
      continue;
    }

    // Process substitution <( or >(
    if ((ch === "<" || ch === ">") && raw[i + 1] === "(") {
      seg.hasUnsafeOp = true;
      const end = findMatchingParenPosix(raw, i + 1, 1);
      if (end === -1) return { text: raw, parsed: false };
      if (seg.start === -1) seg.start = i;
      seg.tokens.push({
        start: i,
        end: end + 1,
        raw: raw.slice(i, end + 1),
        quotes: [],
        hasSub: true,
        isRedir: false,
        catHeredoc: null
      });
      nextIsRedir = false;
      i = end + 1;
      continue;
    }

    // Heredoc / here-string / input redirect
    if (ch === "<") {
      if (raw[i + 1] === "<") {
        if (raw[i + 2] === "<") {
          seg.hasUnsafeOp = true;
          i += 3;
          nextIsRedir = true;
          continue;
        }
        let j = i + 2;
        let indented = false;
        if (raw[j] === "-") {
          indented = true;
          j++;
        }
        while (j < raw.length && (raw[j] === " " || raw[j] === "\t")) j++;
        if (j >= raw.length) return { text: raw, parsed: false };
        let delim = "";
        let quoted = false;
        if (raw[j] === "'" || raw[j] === '"') {
          const q = raw[j];
          const close = raw.indexOf(q, j + 1);
          if (close === -1) return { text: raw, parsed: false };
          delim = raw.slice(j + 1, close);
          if (!HEREDOC_DELIM_WORD_RE.test(delim)) return { text: raw, parsed: false };
          j = close + 1;
          if (j < raw.length && !HEREDOC_DELIM_TERM_RE.test(raw[j])) {
            return { text: raw, parsed: false };
          }
          quoted = true;
        } else {
          const dStart = j;
          while (j < raw.length && !/[\s;|&<>()]/.test(raw[j])) {
            if (raw[j] === "$" && (raw[j + 1] === "'" || raw[j + 1] === '"')) {
              return { text: raw, parsed: false };
            }
            if (raw[j] === "'" || raw[j] === '"' || raw[j] === "\\") {
              return { text: raw, parsed: false };
            }
            delim += raw[j];
            j++;
          }
          if (j === dStart || !delim) return { text: raw, parsed: false };
        }
        if (!delim) return { text: raw, parsed: false };
        const h = { delim, quoted, indented, bodyStart: null, bodyEnd: null };
        if (seg.start === -1) seg.start = i;
        seg.heredocs.push(h);
        pendingHeredocs.push(h);
        nextIsRedir = false;
        i = j;
        continue;
      }
      if (raw[i + 1] === "&" || raw[i + 1] === ">") i += 2;
      else i++;
      nextIsRedir = true;
      continue;
    }

    // Output redirect
    if (ch === ">") {
      if (raw[i + 1] === ">" || raw[i + 1] === "&" || raw[i + 1] === "|") i += 2;
      else i++;
      nextIsRedir = true;
      continue;
    }

    // Scan one shell word token (may combine unquoted parts, quotes, substitutions)
    const tokStart = i;
    const quotes = [];
    let hasSub = false;
    let catHeredoc = null;
    let catHeredocCount = 0;
    let atWordStart = isWordStartBefore(raw, i);

    while (i < raw.length) {
      const c = raw[i];
      if (c === " " || c === "\t" || c === "\r" || c === "\n" || c === ";" || c === "|" || c === "&" || c === "<" || c === ">") {
        break;
      }
      if (atWordStart && c === "#") {
        return { text: raw, parsed: false };
      }
      if (c === "$" && (raw[i + 1] === "'" || raw[i + 1] === '"')) {
        return { text: raw, parsed: false };
      }
      if (c === "\\" && i + 1 < raw.length) {
        atWordStart = false;
        i += 2;
        continue;
      }
      if (c === "'") {
        const close = raw.indexOf("'", i + 1);
        if (close === -1) return { text: raw, parsed: false };
        quotes.push({ start: i, end: close + 1, quote: "'" });
        atWordStart = false;
        i = close + 1;
        continue;
      }
      if (c === '"') {
        if (raw.startsWith('"$(', i)) {
          const cm = matchCatHeredocAt(raw, i);
          if (cm.matched) {
            if (cm.unterminated) return { text: raw, parsed: false };
            catHeredoc = cm;
            catHeredocCount++;
            hasSub = true;
            atWordStart = false;
            i = cm.end;
            continue;
          }
        }
        const closeEnd = scanDoubleQuotePosix(raw, i, 0);
        if (closeEnd === -1) return { text: raw, parsed: false };
        quotes.push({ start: i, end: closeEnd, quote: '"' });
        atWordStart = false;
        i = closeEnd;
        continue;
      }
      if (c === "$" && raw[i + 1] === "(") {
        const end = findMatchingParenPosix(raw, i + 1, 1);
        if (end === -1) return { text: raw, parsed: false };
        hasSub = true;
        atWordStart = false;
        i = end + 1;
        continue;
      }
      if (c === "`") {
        const end = findMatchingBacktickPosix(raw, i, 1, false);
        if (end === -1) return { text: raw, parsed: false };
        hasSub = true;
        atWordStart = false;
        i = end + 1;
        continue;
      }
      atWordStart = c === "(";
      i++;
    }

    if (i > tokStart) {
      if (seg.start === -1) seg.start = tokStart;
      seg.tokens.push({
        start: tokStart,
        end: i,
        raw: raw.slice(tokStart, i),
        quotes,
        hasSub,
        isRedir: nextIsRedir,
        catHeredoc: catHeredocCount === 1 ? catHeredoc : null
      });
      nextIsRedir = false;
    }
  }

  flushSegment(raw.length, false);
  if (pendingHeredocs.length > 0) return { text: raw, parsed: false };

  const strippedRanges = [];
  const appendedSubs = [];

  for (const s of segments) {
    const cmdIdx = findCommandStartIndex(s, raw);
    if (cmdIdx === -1) continue;
    const cmdTok = s.tokens[cmdIdx];
    const cmdTail = raw.slice(cmdTok.start, s.end).trim();

    if (exceedsShellUnwrapDepth(cmdTail)) {
      return { text: raw, parsed: false };
    }

    // Function definitions and alias shadowing -> fail closed (parsed: false)
    if (isBareUnquoted(cmdTok) && (cmdTok.raw === "alias" || cmdTok.raw === "function")) {
      return { text: raw, parsed: false };
    }
    if (cmdTok.quotes.length === 0 && !cmdTok.hasSub && FUNC_DEF_RE.test(cmdTail)) {
      return { text: raw, parsed: false };
    }

    // Never strip piped-out segments or segments with <<< / <( / >(
    if (s.pipedOut || s.hasUnsafeOp) continue;
    if (!isBareUnquoted(cmdTok)) continue;

    const cmdBase = cmdTok.raw;

    // 1. Quoted-delimiter heredoc body on cat / tee
    if (HEREDOC_DATA_CMDS.has(cmdBase)) {
      for (const h of s.heredocs) {
        if (h.quoted && h.bodyStart !== null && h.bodyEnd !== null && h.bodyEnd > h.bodyStart) {
          strippedRanges.push({ start: h.bodyStart, end: h.bodyEnd, replacement: "" });
        }
      }
      continue;
    }

    // 2. Every argument of echo / printf (except -v) / grep / egrep / fgrep / rg
    if (DATA_ONLY_ALL_ARGS.has(cmdBase)) {
      if (cmdBase === "printf") {
        let isPrintfVar = false;
        for (let k = cmdIdx + 1; k < s.tokens.length; k++) {
          const t = s.tokens[k];
          if (t.isRedir) continue;
          if (t.raw === "--") break;
          if (t.raw === "-v" || (t.raw.startsWith("-v") && t.raw.length > 2) || unquoteWhole(t.raw) === "-v") {
            isPrintfVar = true;
            break;
          }
        }
        if (isPrintfVar) continue;
      }
      for (let k = cmdIdx + 1; k < s.tokens.length; k++) {
        const t = s.tokens[k];
        if (t.isRedir) continue;
        stripTokenQuotes(t, raw, strippedRanges, appendedSubs);
      }
      continue;
    }

    // 3. git commit|tag -m/--message (quoted literals OR exact Claude Code cat-heredoc form)
    if (cmdBase === "git") {
      let k = cmdIdx + 1;
      while (k < s.tokens.length) {
        const t = s.tokens[k];
        if (t.isRedir) { k++; continue; }
        if (isBareUnquoted(t) && GIT_SAFE_GLOBAL_VALUE_FLAGS.has(t.raw)) { k += 2; continue; }
        if (isBareUnquoted(t) && (GIT_SAFE_GLOBAL_BOOL_FLAGS.has(t.raw) || t.raw.startsWith("--git-dir=") || t.raw.startsWith("--work-tree="))) {
          k++;
          continue;
        }
        break;
      }
      const subTok = s.tokens[k];
      if (!isBareUnquoted(subTok) || (subTok.raw !== "commit" && subTok.raw !== "tag")) continue;
      for (let j = k + 1; j < s.tokens.length; j++) {
        const t = s.tokens[j];
        if (t.isRedir) continue;
        if (t.raw === "--") break;
        if (t.raw === "-m" || t.raw === "--message") {
          let v = j + 1;
          while (v < s.tokens.length && s.tokens[v].isRedir) v++;
          if (v >= s.tokens.length) break;
          const vt = s.tokens[v];
          if (vt.catHeredoc && vt.catHeredoc.quoteStart === vt.start && vt.catHeredoc.end === vt.end) {
            if (vt.catHeredoc.bodyEnd > vt.catHeredoc.bodyStart) {
              strippedRanges.push({ start: vt.catHeredoc.bodyStart, end: vt.catHeredoc.bodyEnd, replacement: "" });
            }
          } else {
            stripTokenQuotes(vt, raw, strippedRanges, appendedSubs);
          }
          j = v;
        } else if (t.raw.startsWith("--message=") || (t.raw.startsWith("-m") && t.raw.length > 2 && (t.raw[2] === '"' || t.raw[2] === "'"))) {
          const prefixLen = t.raw.startsWith("--message=") ? 10 : 2;
          if (t.catHeredoc && t.catHeredoc.quoteStart === t.start + prefixLen && t.catHeredoc.end === t.end) {
            if (t.catHeredoc.bodyEnd > t.catHeredoc.bodyStart) {
              strippedRanges.push({ start: t.catHeredoc.bodyStart, end: t.catHeredoc.bodyEnd, replacement: "" });
            }
          } else {
            stripTokenQuotes(t, raw, strippedRanges, appendedSubs);
          }
        }
      }
      continue;
    }

    // 4. gh pr create|edit --title/--body (ONLY exact Claude Code cat-heredoc form)
    if (cmdBase === "gh") {
      let k = cmdIdx + 1;
      while (k < s.tokens.length && s.tokens[k].isRedir) k++;
      const sub1 = s.tokens[k];
      let m = k + 1;
      while (m < s.tokens.length && s.tokens[m].isRedir) m++;
      const sub2 = s.tokens[m];
      if (!isBareUnquoted(sub1) || sub1.raw !== "pr") continue;
      if (!isBareUnquoted(sub2) || (sub2.raw !== "create" && sub2.raw !== "edit")) continue;
      for (let j = m + 1; j < s.tokens.length; j++) {
        const t = s.tokens[j];
        if (t.isRedir) continue;
        if (t.raw === "--") break;
        if (t.raw === "--title" || t.raw === "--body") {
          let v = j + 1;
          while (v < s.tokens.length && s.tokens[v].isRedir) v++;
          if (v >= s.tokens.length) break;
          const vt = s.tokens[v];
          if (vt.catHeredoc && vt.catHeredoc.quoteStart === vt.start && vt.catHeredoc.end === vt.end) {
            if (vt.catHeredoc.bodyEnd > vt.catHeredoc.bodyStart) {
              strippedRanges.push({ start: vt.catHeredoc.bodyStart, end: vt.catHeredoc.bodyEnd, replacement: "" });
            }
          }
          j = v;
        } else if (t.raw.startsWith("--title=") || t.raw.startsWith("--body=")) {
          const prefixLen = t.raw.startsWith("--title=") ? 8 : 7;
          if (t.catHeredoc && t.catHeredoc.quoteStart === t.start + prefixLen && t.catHeredoc.end === t.end) {
            if (t.catHeredoc.bodyEnd > t.catHeredoc.bodyStart) {
              strippedRanges.push({ start: t.catHeredoc.bodyStart, end: t.catHeredoc.bodyEnd, replacement: "" });
            }
          }
        }
      }
    }
  }

  strippedRanges.sort((a, b) => a.start - b.start);
  let out = "";
  let cursor = 0;
  for (const r of strippedRanges) {
    if (r.start < cursor) continue;
    out += raw.slice(cursor, r.start) + r.replacement;
    cursor = r.end;
  }
  out += raw.slice(cursor);
  if (appendedSubs.length > 0) {
    out += "\n" + appendedSubs.join("\n");
  }
  return { text: out, parsed: true };
}
