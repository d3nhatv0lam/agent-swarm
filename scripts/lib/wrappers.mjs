/** Matching of `commands.wrappers` from the repo config. */

/** Program name without path, version and Windows extension. */
export const progOf = (word) => word.split(/[/\\]/).pop().replace(/(?<=.)@.*/, "").replace(/\.(exe|cmd)$/i, "").toLowerCase();

/** Word count of the longest `commands.wrappers` entry at list[i], or 0. */
export function wrapperLength(list, i, wrappers, same = (a, b) => a === b) {
  let best = 0;
  for (const entry of wrappers) {
    const w = entry.split(" ");
    if (w.length > best && same(list[i] ?? "", w[0]) && w.every((x, k) => k === 0 || list[i + k] === x)) best = w.length;
  }
  return best;
}

/**
 * Index of the real command after NAME=value words and wrappers, for roles limited to a command list.
 * Exact spellings only: an option or a path before the command could change what runs.
 */
export function commandStart(list, wrappers = []) {
  const known = ["rtk", "rtk bypass", ...wrappers]; // the rtk plugin rewrites `git diff` to `rtk git diff` before the hook sees it
  for (let i = 0; ;) {
    const n = /^\w+\+?=/.test(list[i] ?? "") ? 1 : wrapperLength(list, i, known);
    if (n === 0) return i;
    i += n;
  }
}
