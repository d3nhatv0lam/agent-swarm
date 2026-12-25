import path from "node:path";

const MAX_NEST = 20, PS_MAX_NEST = 50;

/** Segments {words, redirects, inputs?}; text of $(…) and `…` is scanned as commands, heredoc bodies are dropped. */
export function scan(src) {
  const segs = [];
  const run = (start, close, depth) => {
    let seg = { words: [], redirects: [] };
    let word = null, redirect = null, parens = 0, i = start;
    const heredocs = [];
    const add = (s) => { word = (word ?? "") + s; };
    const endWord = () => {
      if (word === null) return;
      if (redirect === "heredoc") heredocs.push(word);
      else if (redirect === "file") seg.redirects.push(word);
      else if (redirect === "in") (seg.inputs ??= []).push(word);
      else if (!redirect) seg.words.push(word);
      word = redirect = null;
    };
    const endSeg = () => {
      endWord();
      redirect = null;
      if (seg.words.length || seg.redirects.length) segs.push(seg);
      seg = { words: [], redirects: [] };
    };
    const joined = () => { const m = /^\\\r?\n/.exec(src.slice(i, i + 3)); if (m) i += m[0].length - 1; return Boolean(m); }; // line continuation
    const nested = () => { // at "$(" or "`"
      const tick = src[i] === "`";
      i = run(i + (tick ? 1 : 2), tick ? "`" : ")", depth + 1);
      add("$()");
    };
    const opens = () => depth < MAX_NEST && (src.startsWith("$(", i) || (src[i] === "`" && close !== "`"));
    for (; i < src.length; i++) {
      const c = src[i];
      if (c === "\\") { if (!joined()) add(src[++i] ?? ""); continue; }
      if (c === "'") { const e = src.indexOf("'", i + 1); add(src.slice(i + 1, e < 0 ? src.length : e)); i = e < 0 ? src.length : e; continue; }
      if (c === '"') {
        add("");
        for (i++; i < src.length && src[i] !== '"'; i++) {
          if (opens()) nested();
          else if (src[i] === "\\") { if (!joined()) add(src[++i] ?? ""); }
          else add(src[i]);
        }
        continue;
      }
      if (opens()) { nested(); continue; }
      if (c === close && parens === 0) { endSeg(); return i; }
      if (c === "#" && word === null) { const e = src.indexOf("\n", i); if (e < 0) break; i = e - 1; continue; }
      if (src.startsWith("<<<", i)) { endWord(); i += 2; continue; }
      if (src.startsWith("<<", i)) { endWord(); i += src[i + 2] === "-" ? 2 : 1; redirect = "heredoc"; continue; }
      if (c === "<" || c === ">" || src.startsWith("&>", i)) {
        if (word !== null && /^\d+$/.test(word)) word = null;
        endWord();
        if (c === "<" && src[i + 1] === ">") continue;
        if (c === "&") i++;
        if (c !== "<" && /[>|!]/.test(src[i + 1] ?? "")) i++;
        if (src[i + 1] === "&") { i++; const m = /^(\d+|-)(?=[\s;|&()<>]|$)/.exec(src.slice(i + 1, i + 12)); if (m) { i += m[0].length; continue; } }
        redirect = c === "<" ? "in" : "file";
        continue;
      }
      if (c === "\n") {
        endSeg();
        while (heredocs.length) {
          const tag = heredocs.shift();
          for (let done = false; !done && i < src.length;) {
            const e = src.indexOf("\n", i + 1), end = e < 0 ? src.length : e;
            done = src.slice(i + 1, end).trim() === tag;
            i = end;
          }
        }
        continue;
      }
      if (c === "(") parens++;
      if (c === ")" && parens > 0) parens--;
      if (/[;|&()`]/.test(c)) { endSeg(); continue; }
      if (/\s/.test(c)) { endWord(); continue; }
      add(c);
    }
    endSeg();
    return i;
  };
  run(0, null, 0);
  return segs;
}

export const COMMA = "\0"; // an unquoted comma: PowerShell and cmd split a list there, bash does not
export const JOINED = "\x01"; // ends a word that a list in parentheses continues in the next word
export const unjoined = (word) => (word.includes(JOINED) ? word.replaceAll(JOINED, "") : word);
export const plain = (word) => unjoined(word.includes(COMMA) ? word.replaceAll(COMMA, ",") : word);

const LITERALS = /("[^"]*"|'[^']*')\s*,/g;

/**
 * The command as PowerShell reads it, with `C:\a` and `/c/a` (Git Bash) written as `C:/a`. As bash reads them, the first loses its backslashes and the second names no drive.
 * `("a","b")` and `@("a")` become one list; any other parentheses run a command, whose arguments are not the outer one's. Without `lists`, commas and parentheses stay.
 */
export const withDrivePaths = (command, lists = true) =>
  command.replace(/\\(?=[\p{L}\p{N}_.~*@-]|\$(?!\()|\s+-|$)/gu, "/").replace(/(^|[\s"'=(<>;&|])\/([a-z])(?=\/)/gi, "$1$2:")
    .replace(/(?<!\\)"([^"\s\\$`]+)\\"(?=[\s,;)]|$)/g, '"$1/"')
    .replace(/"(?:\\.|[^"\\])*"?|'[^']*'?|(?<![$<>])@?\(\s*((?:"[^"]*"|'[^']*')(?:\s*,\s*(?:"[^"]*"|'[^']*'))*)\s*\)|,/gs, (all, list) => (!lists ? all : all === "," ? COMMA : list ? list.replace(LITERALS, `$1${JOINED} `) : all));

const SUM = "\x02"; // the text before was the operator `+`, not the character
const DOUBLE = /["“”„]/, SINGLE = /['‘’‚‛]/; // PowerShell takes typographic quotes for quotes
const HERE_STRING = /@(["“”„'‘’‚‛])[ \t]*(?=\n)/y;
const ORDINARY = /[\w.:/\\-]+/y;
const ESCAPES = { n: "\n", r: "\r", t: "\t" };
const PS_BLOCKS = new Set("if elseif else while for foreach switch try catch finally trap do until function filter param begin process end class".split(" "));
const PS_LEADS = new Set([".", "return", "throw", "exit"]); // the rest of the statement is a command

/** A word with `/` for `\` and one spelling of the home and current folder, as the rules expect it. */
const psWord = (word) =>
  word.replaceAll("\\", "/").replace(/(^|\0 ?)\$\{?(?:(home|env:home|env:userprofile)|pwd)\}?(?=[/\0]|$)/gi, (_, start, home) => `${start}$${home ? "HOME" : "PWD"}`);

/**
 * The segments of a PowerShell command, as `scan` gives them for bash; `raw` holds the words with their backslashes, for text that another shell reads.
 * Text in `(…)`, `$(…)` and `{…}` is scanned as commands. Parentheses around plain values, as in `("a", "b")`, give the values; the result of a command or a method is `$()`.
 * In `('a' + 'b')` the operands become one value; of any other operator only the left operand is one.
 * A last segment with `tooDeep` stands for text that is nested too deeply to read.
 * An expression starts with `$()`, so that `"yarn"` or `$x` is not taken for a program.
 */
export function scanPowerShell(text) {
  const src = text.replace(/\r\n?/g, "\n").replace(/[\0-\x02]/g, " "); // a lone CR ends a line too; the marks above are never input
  const segs = [];
  const run = (start, close, depth, hash = false) => {
    const values = [];
    let ran = false; // a command ran in here, so its output is unknown
    let seg, word = null, head = "", last = "", redirect = false, quoted = false, i = start;
    const reset = () => { last = ""; seg = { words: [], raw: [], redirects: [], call: false, expression: false, values: [], isList: false, joins: false, isDone: false }; };
    const push = () => { if (seg.words.length || seg.redirects.length) segs.push({ words: seg.words, raw: seg.raw, redirects: seg.redirects }); };
    const add = (s) => {
      if (word === null && !redirect && !seg.words.length) seg.expression = !seg.call && (quoted || /^[$[@!-]/.test(s));
      if (word === null || last === COMMA) head = quoted ? '"' : s[0];
      word = (word ?? "") + s;
      last = s.at(-1) ?? last;
    };
    /** Whether a token starts here. Text goes on after `a` in `a#b`; after a comma, a bracket or a complete value `#` starts a comment. */
    const atToken = () => {
      if (word === null || last === COMMA || last === ")" || head === '"' || head === "(") return true;
      return seg.expression ? !(/\w/.test(last) && /\w/.test(head)) : head === "$" && /[[\]]/.test(last);
    };
    /** Keeps an operand of an expression: `+` joins it to the one before, or appends it to a list; after another operator the rest is dropped. */
    const addValue = () => {
      const isBare = head !== '"';
      if (seg.isDone || (isBare && /^(\[[^\]]*\]|[?:]+)$/.test(word))) return; // a cast; `$a ? 'b' : 'c'` may give each operand
      if (isBare && /^(-[a-z]+|[*/%])$/i.test(word)) { seg.isDone = seg.values.length > 0; return; } // `-join 'a'` has no left operand
      if (seg.joins && seg.values.length) seg.values[seg.values.length - 1] += (seg.isList ? COMMA : "") + word;
      else seg.values.push(word);
      seg.joins = false;
      seg.isList ||= word.includes(COMMA);
    };
    const endWord = () => {
      if (word === null) return;
      if (redirect) seg.redirects.push(psWord(word));
      else if (!seg.words.length && !seg.expression && PS_LEADS.has(word.toLowerCase())) seg.call = word === ".";
      else {
        if (seg.expression) addValue();
        seg.words.push(psWord(word));
        seg.raw.push(word);
      }
      word = null;
      last = "";
      redirect = false;
    };
    const endSeg = () => {
      endWord();
      redirect = false;
      if (seg.expression) {
        for (const value of seg.values) values.push(value);
        seg.words = ["$()"].concat(seg.words);
        seg.raw = ["$()"].concat(seg.raw);
        if (close !== ")" || seg.redirects.length) push();
      } else {
        ran ||= seg.words.length > 0;
        push();
      }
      reset();
    };
    const nested = (at, end, isHash) => {
      if (depth >= PS_MAX_NEST) throw TOO_LARGE; // read as flat text, the quotes would no longer match
      const res = run(at, end, depth + 1, isHash);
      i = res.i;
      return res;
    };
    const escape = () => { add(ESCAPES[src[++i]] ?? src[i] ?? ""); last = "`"; };
    /** Text up to the closing quote; `closes` says whether it is at i. */
    const expandable = (closes) => {
      for (; i < src.length && !closes(); i++) {
        if (src[i] === "`") escape();
        else if (src.startsWith("$(", i)) { nested(i + 2, ")"); add("$()"); }
        else if (DOUBLE.test(src[i]) && DOUBLE.test(src[i + 1] ?? "")) add(src[++i]);
        else add(src[i]);
      }
    };
    reset();
    for (; i < src.length; i++) {
      const c = src[i], next = src[i + 1] ?? "";
      HERE_STRING.lastIndex = i;
      const here = c === "@" ? HERE_STRING.exec(src) : null;
      if (here) {
        const quote = DOUBLE.test(here[1]) ? DOUBLE : SINGLE;
        const closes = () => src[i] === "\n" && quote.test(src[i + 1] ?? "") && src[i + 2] === "@";
        quoted = true;
        add("");
        i += here[0].length;
        if (quote === DOUBLE) expandable(closes);
        else for (; i < src.length && !closes(); i++) add(src[i]);
        quoted = false;
        i += 2;
        continue;
      }
      if (DOUBLE.test(c) || SINGLE.test(c)) {
        if ((head === "[" && last === "]") || (seg.expression && head === "-")) endWord(); // `[string]"a"`, `-f"a"`
        const opens = word === null || last === COMMA; // `"a"b` is two arguments, `a"b"` is one
        quoted = true;
        add("");
        i++;
        if (DOUBLE.test(c)) expandable(() => DOUBLE.test(src[i]) && !DOUBLE.test(src[i + 1] ?? ""));
        else for (; i < src.length && !(SINGLE.test(src[i]) && !SINGLE.test(src[i + 1] ?? "")); i++) add(SINGLE.test(src[i]) ? src[++i] : src[i]);
        quoted = false;
        last = c;
        if (opens && /[^\s,;|&(){}<>.=]/.test(src[i + 1] ?? "")) endWord();
        continue;
      }
      if (c === "`") {
        if (next !== "\n") escape();
        else { i++; if (last !== COMMA) endWord(); }
        continue;
      }
      const isBlockComment = c === "<" && next === "#";
      if (isBlockComment || (c === "#" && atToken())) {
        if (last !== COMMA) endWord(); // a list goes on after the comment
        const e = isBlockComment ? src.indexOf("#>", i + 2) : src.indexOf("\n", i);
        if (e < 0) break;
        i = isBlockComment ? e + 1 : e - 1;
        continue;
      }
      if (c === "$" && next === "{") { const e = src.indexOf("}", i); if (e < 0) break; add(`$${src.slice(i + 2, e)}`); i = e; continue; }
      if (c === "(" || ((c === "@" || c === "$") && next === "(")) {
        const isCall = c === "(" && word !== null && last !== COMMA && /[$["(]/.test(head) && !(head === "[" && last === "]"); // `$x.f(…)`
        if (!isCall && c !== "$" && word !== null && last !== ":" && last !== COMMA) endWord();
        const res = nested(i + (c === "(" ? 1 : 2), ")");
        if (isCall) { add("$()"); last = ")"; continue; }
        quoted = true;
        add([...(c === "$" || res.ran || !res.values.length ? ["$()"] : []), ...res.values].join(COMMA));
        quoted = false;
        if (c === "@" && !seg.joins) seg.isList = true;
        last = ")";
        continue;
      }
      if (c === "{" || (c === "@" && next === "{")) {
        endWord();
        const isStatement = (c === "{" && !seg.words.length && !seg.call) || PS_BLOCKS.has(seg.words[0]?.toLowerCase());
        nested(i + (c === "{" ? 1 : 2), "}", c === "@");
        if (isStatement) endSeg();
        else { add("$()"); endWord(); }
        continue;
      }
      if (c === close) { endSeg(); return { i, values, ran }; }
      if (c === "=" && (hash || (seg.expression && !redirect && /^[$[(]/.test(seg.raw[0] ?? word ?? "")))) {
        let end = word?.length ?? 0;
        while (end > 0 && "-+*/%?".includes(word[end - 1])) end--; // `+=`; a regex would try every start
        word = word?.slice(0, end) || null;
        endWord();
        const assigned = hash ? [] : seg.words.flatMap((all) => all.split(/[\0\]] ?/)); // `$a, $b` and `[string]$a`
        for (const w of assigned.filter((name, k) => k === 0 || /^\$env:/i.test(name))) segs.push({ words: [`${w}=`], raw: [`${w}=`], redirects: [] });
        reset();
        continue;
      }
      if (c === "+" && seg.expression && !redirect && next !== "+" && next !== "=" && src[i - 1] !== "+") {
        endWord();
        seg.joins = true;
        last = SUM;
        continue;
      }
      if (c === ">" || c === "<") {
        if (/^(\d|\*)$/.test(word ?? "")) word = null;
        endWord();
        if (next === ">") i++;
        if (src[i + 1] === "&") { i += /\d/.test(src[i + 2] ?? "") ? 2 : 1; continue; }
        redirect = c === ">";
        continue;
      }
      if (c === ":" && next === ":" && head === "[" && last === "]") { add("$()::"); i++; continue; } // a member of a type may run code
      if ((last === COMMA || last === SUM) && /\s/.test(c)) continue; // a list and a sum go on, also on the next line
      if (c === ",") {
        add(COMMA + (/\s/.test(next) ? " " : ""));
        last = COMMA;
        continue;
      }
      if (/[;|&)}\n]/.test(c)) {
        endSeg();
        if (c === "&") seg.call = true;
        continue;
      }
      if (/\s/.test(c)) {
        while (/[^\S\n]/.test(src[i + 1] ?? "")) i++;
        if (word !== null && src[i + 1] === ",") { add(" "); continue; }
        if (word === "--%") { // the rest of the line has no quotes and no escapes
          const e = src.indexOf("\n", i), end = e < 0 ? src.length : e;
          word = null;
          for (const [k, part] of src.slice(i, end).replace(/["']/g, "").split("|").entries()) {
            if (k > 0) endSeg();
            for (const w of part.split(/\s+/)) if (w) { add(w); endWord(); }
          }
          i = end - 1;
          continue;
        }
        endWord();
        if (seg.expression && seg.words.at(-1) === "in") reset(); // foreach ($x in command)
        continue;
      }
      ORDINARY.lastIndex = i;
      const text = ORDINARY.exec(src)?.[0] ?? c;
      add(text);
      i += text.length - 1;
    }
    endSeg();
    return { i, values, ran };
  };
  try {
    run(0, null, 0);
  } catch (err) {
    if (err !== TOO_LARGE) throw err;
    segs.push({ words: [], raw: [], redirects: [], tooDeep: true });
  }
  return segs;
}

const PARAM = /^-([a-z]\w*)(?::(.*))?$/is;
const PARAMS = {
  path: /^(pspath|path?|l\w*|filep\w*)$/i,
  dest: /^(t|des\w*)$/i,
  value: /^(val?|valu|value|ta\w*)$/i,
  type: /^(it\w*|ty\w*)$/i,
  other: /^(var\w*|en\w*|ea|errora\w*|ev|errorv\w*|wa|warninga\w*|wv|warningv\w*|infa|informationa\w*|informationv\w*|ov|outv\w*|ob|outb\w*|pip\w*|proga|pr\w*|filt\w*|inc\w*|ex\w*|cr\w*|str\w*|del\w*|wid\w*|inp\w*|fr\w*|tos\w*)$/i,
  switch: /^(r|rec\w*|f|fo\w*|pas\w*|no[nco]\w*|cf|con\w*|wi|wh\w*|vb|ve\w*|db|deb\w*|a|ap\w*|as\w*|us\w*)$/i
};
const NAME = { "new-item": /^(n|na\w*)$/i, "rename-item": /^(n|ne\w*)$/i };

/** The arguments of a cmdlet by parameter; `rest` has the positional ones. `unknown`: a parameter is not in the lists above, so any word may be its value. */
function cmdletArgs(cmdlet, words) {
  const out = { path: [], dest: [], value: [], type: [], name: [], other: [], rest: [], unknown: false };
  const list = [];
  let open = false; // the word before ends in a comma
  for (const w of words) {
    if (open || (list.length && w.startsWith(COMMA))) list[list.length - 1] += w;
    else list.push(w);
    open = w.endsWith(COMMA) || w.endsWith(JOINED);
  }
  for (let i = 0; i < list.length; i++) {
    const m = PARAM.exec(list[i]);
    if (!m) { if (!list[i].startsWith("-") || list[i].includes(COMMA)) out.rest.push(list[i]); continue; }
    const key = NAME[cmdlet]?.test(m[1]) ? "name" : Object.keys(PARAMS).find((k) => PARAMS[k].test(m[1]));
    if (key === "switch") continue;
    if (!key) out.unknown = true;
    const value = m[2] || (key && i + 1 < list.length && !PARAM.test(list[i + 1]) ? list[++i] : null);
    if (value) out[key ?? "rest"].push(value);
  }
  return out;
}

export const isHookDir = (p) => /(^|\/)\.(claude|codex)(\/?\*)?\/?$/.test(p);

/** What a copy or a move writes. Into `.claude/` it is judged by the resulting file name. Lazy, because a long `dest` is repeated for each source. */
export function* copied(sources, dest, isMove, names = sources.map((p) => path.posix.basename(p))) {
  if (isMove) yield* sources;
  if (!isHookDir(dest)) yield dest;
  else for (const name of names) yield `${dest.replace(/\/$/, "")}/${name}`;
}

/** Write targets of a cmdlet: its paths, not its content (AC-7 of the PowerShell plan). Lazy, because lists multiply: every target is counted. null is no target. */
export function* cmdletTargets(prog, words, ps, spend) {
  const { unknown, rest, ...named } = cmdletArgs(prog, words);
  const list = (all) => all.flatMap((w) => (!ps && w.includes("{") ? [plain(w)] : w.split(/ ?[\0\x01] ?/))).filter(Boolean);
  const join = (dir, name) => {
    const joined = path.posix.join(dir, name);
    spend(Math.max(0, dir.length + name.length - joined.length)); // what `..` took away; the caller counts the rest
    return joined;
  };
  const paths = list(named.path), dest = list(named.dest), names = list(named.name), pos = list(rest);
  if (/^(set|add)-content$|^out-file$/.test(prog)) {
    yield* [...paths, ...dest, ...(unknown ? pos : paths.length ? [] : list(rest.slice(0, 1)))];
  } else if (prog === "rename-item") {
    const [from, ...to] = [...paths, ...pos, ...names, ...dest];
    if (!from) return;
    const dir = from.includes("/") || !from.includes("$") ? path.posix.dirname(from) : "$()"; // an unknown folder
    yield from;
    for (const n of to) {
      yield join(dir, n);
      if (n.includes("/")) yield n;
    }
  } else if (prog === "new-item") {
    const made = [...paths, ...pos, ...dest], isLink = named.type.some((t) => !/^[fd]\w*$/i.test(t));
    const target = (p) => {
      if (isLink || !isHookDir(p)) return p;
      spend(p.length);
      return null;
    };
    for (const p of made.length || !names.length ? made : ["."]) {
      if (!names.length) yield target(p);
      for (const n of names) {
        yield target(join(p, n));
        if (/^([/~$]|[a-z]:)/i.test(n)) yield target(n);
      }
    }
    if (isLink) yield* list(named.value);
  } else if (/^(copy|move)-item$/.test(prog)) {
    const first = paths.length || dest.length ? 0 : 1; // without -Path the first positional word is the source
    const to = new Set(dest.length ? dest : unknown ? pos.slice(first) : pos.slice(Math.max(first, pos.length - 1)));
    const sources = [...paths, ...pos.filter((p) => !to.has(p))];
    if (!to.size && sources.length) to.add("."); // the current folder
    const base = sources.map((p) => path.posix.basename(p));
    for (const d of to) yield* copied(sources, d, prog === "move-item", base);
  } else yield* [...paths, ...dest, ...pos];
}

// PowerShell names of the programs that the rules know. The config accepts these names as wrappers, so they are not in its WRITERS.
const PS_ALIAS = Object.fromEntries(Object.entries({
  "remove-item": "ri rm rmdir rd del erase", "move-item": "mi mv move", "copy-item": "cpi cp copy", "rename-item": "rni ren", "new-item": "ni", "set-content": "sc si set-item",
  "add-content": "ac", "clear-content": "clc", "set-location": "sl cd chdir", pushd: "push-location", popd: "pop-location", tee: "tee-object", iex: "invoke-expression"
}).flatMap(([name, aliases]) => aliases.split(" ").map((a) => [a, name])));
/** The name the rules use for a PowerShell command. `rm.exe` is the program, not the alias. */
export const psProgram = (prog, word) => (Object.hasOwn(PS_ALIAS, prog) && !/\.(exe|cmd)$/i.test(word) ? PS_ALIAS[prog] : prog);
export const PS_DRIVE = /^(env|variable|function|alias|cert|hk[a-z]{2}):/i; // not files

// One command may cause this much work: write targets, and characters in all paths together. Lists and folders multiply, so a short text can name millions.
const MAX_TARGETS = 10_000, MAX_CHARS = 2_000_000, MAX_PATH = 32_767; // no system has a longer path
export const TOO_LARGE = Symbol("too large");
/** A counter for one command: `spend(length of a path, targets)` throws TOO_LARGE beyond the limits. Call it before the path is built. */
export function workLimit() {
  let targets = 0, chars = 0;
  return (length, count = 0) => {
    targets += count;
    chars += length;
    if (length > MAX_PATH || targets > MAX_TARGETS || chars > MAX_CHARS) throw TOO_LARGE;
  };
}

/** Without the `/` and `/*` at the end; a regex would try every start. */
export const trimmed = (p) => {
  let end = p.length;
  while (p[end - 1] === "/" || p.endsWith("/*", end)) end -= p[end - 1] === "/" ? 1 : 2;
  return p.slice(0, end);
};

/** `d3n-swarm update`, also as `node <bundle>/scripts/swarm.mjs update`. */
export function isUpdate(prog, args, at) {
  const rest = prog === "d3n-swarm" ? args : at >= 0 && /(^|[\\/])swarm\.mjs$/.test(args[at]) ? args.slice(at + 1) : [];
  return rest.find((a) => !a.startsWith("-")) === "update";
}
