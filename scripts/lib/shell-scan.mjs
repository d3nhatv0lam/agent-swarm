const MAX_NEST = 20;

/** Segments {words, redirects}; text of $(…) and `…` is scanned as commands, heredoc bodies are dropped. */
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
