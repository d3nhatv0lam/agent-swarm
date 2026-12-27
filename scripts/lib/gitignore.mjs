/** True when a line is a rule for the root `.swarm`, plain or negated. A comment never matches. */
export function hasSwarmRule(text) {
  return text.split(/\r?\n/).some((line) => /^!?(?:\*\*\/|\/)?\.swarm(?:\*|\/.*)?$/.test(line.trim()));
}

/** `.swarm` as a whole folder, so git cannot re-include a file below it. */
export const isWholeRule = (line) => /^(?:\*\*\/|\/)?\.swarm(?:\/\*{0,2})?$/.test(line.trim());

const isKept = (line) => line.trim() === "!.swarm/config.json";

/** The new text of `.gitignore`; lines that stay keep their line endings. */
export function nextGitignore(text, { share = false, patterns = [] } = {}) {
  const old = text ?? "";
  const cr = old.includes("\r\n") ? "\r" : "";
  const lines = old.split("\n");
  // Without a last line break, the last line gets the ending of the others.
  if (lines.at(-1) === "") lines.pop();
  else lines[lines.length - 1] += cr;

  const own = lines.findIndex(isKept);
  let next = lines;
  if (share || (own !== -1 && lines.slice(own + 1).some(isWholeRule))) {
    const drop = (l) => isWholeRule(l) || isKept(l);
    const at = lines.findIndex(drop);
    next = lines.filter((l) => !drop(l));
    next.splice(at === -1 ? next.length : at, 0, `.swarm/*${cr}`, `!.swarm/config.json${cr}`);
  } else if (!hasSwarmRule(old)) {
    next = [...lines, `.swarm/${cr}`];
  }
  next = [...next, ...patterns.map((p) => p + cr)];
  const result = `${next.join("\n")}\n`;
  // Unchanged rules leave the file as it is, also without a last line break.
  return next.join("\n") === lines.join("\n") ? old : result;
}
