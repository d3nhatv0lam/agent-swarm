import fs from "node:fs";
import { git } from "./git.mjs";

const TAIL_BYTES = 65536;

export const clean = (text) => String(text ?? "").replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, " ");

/** The way out for files that stand in the way, or `null` when there is none or git cannot answer. */
export function ignoreHint(repoRoot, paths, { verify = false } = {}) {
  if (paths.length === 0) return null;
  const ls = git(repoRoot, ["ls-files", "-z"]);
  if (ls.error || ls.status !== 0) return null;
  const tracked = new Set(ls.stdout.split("\0"));
  if (paths.some((p) => !tracked.has(p))) {
    const res = git(repoRoot, ["rev-parse", "--git-path", "info/exclude"]);
    if (res.error || res.status !== 0) return null;
    return `if the tests or tools generated these files: during the run, a human adds a pattern to ${clean(res.stdout.trim())}; after close, add it to .gitignore. A change of .gitignore during the run is out of scope unless a task owns it. If a done task recorded such a file, then also run task reopen <id> and finish that task again. If a worker wrote them, remove them or amend the plan`;
  }
  return verify
    ? "the test command changes tracked files, such as snapshots: the task that owns them must bring them up to date first, or a human changes the test command with plan amend"
    : null;
}

/** The last 10 non-empty lines of the last 64 KB of a log, each safe to print. */
export function logTail(file) {
  let text;
  try {
    const fd = fs.openSync(file, "r");
    try {
      const { size } = fs.fstatSync(fd);
      const buf = Buffer.alloc(Math.min(size, TAIL_BYTES));
      const read = fs.readSync(fd, buf, 0, buf.length, size - buf.length);
      text = buf.toString("utf8", 0, read);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return []; // the refusal or result stands without its log
  }
  return text
    .split("\n")
    .map((line) => line.replace(/\r$/, ""))
    .filter((line) => line.trim() !== "")
    .slice(-10)
    .map((line) => [...clean(line)].slice(0, 300).join(""));
}
