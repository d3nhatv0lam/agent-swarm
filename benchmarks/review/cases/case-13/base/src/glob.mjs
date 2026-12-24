const WILDCARDS = { "**/": "(?:.*/)?", "**": ".*", "*": "[^/]*", "?": "[^/]" };

/** `*` and `?` stay within one path segment, `**` crosses segments, everything else is literal. */
export function matchesGlob(text, glob) {
  const source = glob.replace(/(?<![^/])\*\*\/|\*\*|[*?]|[.+^${}()|[\]\\]/g, (token) => WILDCARDS[token] ?? `\\${token}`);
  return new RegExp(`^${source}$`, "su").test(text);
}
