import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { MAX_FILE_BYTES, fail } from "./errors.mjs";

const NULL_DEV = process.platform === "win32" ? "NUL" : "/dev/null";
const OPTIONS_WITH_VALUE = new Set(["-c", "-C", "--git-dir", "--work-tree", "--namespace"]);
const TEXTCONV_SUBCOMMANDS = new Set(["diff", "log", "show"]);
const EOL_SUBCOMMANDS = new Set(["status", "diff", "merge", "add", "commit", "reset", "checkout", "restore", "read-tree", "write-tree"]);
const eolFlagsCache = new Map();

// Note: repo clean/smudge `filter.*` drivers can still run under `git status`.
// This limit is documented here and hardened in P5.

function compareCodePoint(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizePosix(p) {
  return p.replace(/\\/g, "/");
}

function normalizeExcludeDirs(repoRoot, excludeDirs = []) {
  const rootAbs = path.resolve(repoRoot);
  const out = [];
  for (const raw of excludeDirs) {
    if (!raw) continue;
    const rel = path.isAbsolute(raw) ? path.relative(rootAbs, raw) : raw;
    const norm = normalizePosix(rel).replace(/^\.\//, "").replace(/\/+$/, "");
    if (norm && norm !== "." && !norm.startsWith("..")) {
      out.push(norm);
    }
  }
  return out;
}

function isExcluded(posixPath, normDirs) {
  return normDirs.some((d) => posixPath === d || posixPath.startsWith(`${d}/`));
}

function lf(str) {
  return str.replace(/\r\n/g, "\n");
}

function readCappedPlanFile(filePath, label) {
  let st;
  try {
    st = fs.lstatSync(filePath);
  } catch {
    fail("E_PLAN_INVALID", { errors: [{ path: label, message: "file missing or unreadable" }] });
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    fail("E_PLAN_INVALID", { errors: [{ path: label, message: "not a regular file" }] });
  }
  if (st.size > MAX_FILE_BYTES) {
    fail("E_PLAN_INVALID", { errors: [{ path: label, message: `file exceeds ${MAX_FILE_BYTES} bytes` }] });
  }
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    fail("E_PLAN_INVALID", { errors: [{ path: label, message: "file unreadable" }] });
  }
}

/** `-c` pairs for the line-ending keys that only the system config sets. A failed lookup gives none. */
function lookupEolFlags(run) {
  const query = ["-z", "--get-regexp", "^core\\.(autocrlf|eol)$"];
  // An entry is `key\nvalue`, or the key alone when it has no value. The last entry of a key wins.
  const read = (res) =>
    new Map(String(res.stdout ?? "").split("\0").filter(Boolean).map((e) => [e.split("\n")[0], e.replace("\n", "=")]));
  const system = run(["config", "--system", "--includes", ...query]);
  if (system.error || system.status !== 0) return [];
  const flags = read(system);
  if (flags.size === 0) return [];
  const own = run(["config", ...query]);
  // Exit 1: no other config sets either key.
  if (own.error || (own.status !== 0 && own.status !== 1)) return [];
  for (const key of read(own).keys()) flags.delete(key);
  return [...flags.values()].flatMap((flag) => ["-c", flag]);
}

/** GIT_CONFIG_NOSYSTEM hides the system's line endings from git's own commands, so put them back. */
function systemEolFlags(repoRoot, env, run) {
  const off = env.GIT_CONFIG_NOSYSTEM ?? "";
  if (/^(true|yes|on)$/i.test(off) || (/^[+-]?\d+$/.test(off) && Number(off) !== 0)) return [];
  const key = `${repoRoot}\0${env.GIT_CONFIG_SYSTEM ?? ""}`;
  let flags = eolFlagsCache.get(key);
  if (!flags) eolFlagsCache.set(key, (flags = lookupEolFlags(run)));
  return flags;
}

/** `indexFile`: use this index instead of the one of the checkout. `hooks: true`: run the git hooks of the repo. `input`: the text for stdin. */
export function git(repoRoot, args, { spawn = spawnSync, env = process.env, encoding = "utf8", indexFile, hooks = false, input } = {}) {
  const prefix = ["-c", "core.fsmonitor=false", ...(hooks ? [] : ["-c", `core.hooksPath=${NULL_DEV}`])];
  let subcmdIndex = -1;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (OPTIONS_WITH_VALUE.has(a)) {
      i++;
      continue;
    }
    if (a.startsWith("-")) continue;
    subcmdIndex = i;
    break;
  }

  let normalizedArgs;
  if (subcmdIndex !== -1 && TEXTCONV_SUBCOMMANDS.has(args[subcmdIndex])) {
    normalizedArgs = [
      ...args.slice(0, subcmdIndex + 1),
      "--no-textconv",
      "--no-ext-diff",
      ...args.slice(subcmdIndex + 1)
    ];
  } else {
    normalizedArgs = [...args];
  }

  const cleanEnv = { ...env };
  delete cleanEnv.GIT_DIR;
  delete cleanEnv.GIT_WORK_TREE;
  delete cleanEnv.GIT_INDEX_FILE;
  delete cleanEnv.GIT_COMMON_DIR;
  delete cleanEnv.GIT_OBJECT_DIRECTORY;
  delete cleanEnv.GIT_ALTERNATE_OBJECT_DIRECTORIES;
  cleanEnv.GIT_CONFIG_NOSYSTEM = "1";
  if (indexFile) cleanEnv.GIT_INDEX_FILE = indexFile;

  const run = (argv, enc = "utf8", stdin) =>
    spawn("git", [...prefix, ...argv], {
      cwd: repoRoot,
      env: cleanEnv,
      encoding: enc,
      ...(stdin === undefined ? {} : { input: stdin }),
      maxBuffer: 64 * 1024 * 1024
    });

  const [sub, action] = subcmdIndex === -1 ? [] : args.slice(subcmdIndex);
  const touchesWorkingFiles = EOL_SUBCOMMANDS.has(sub) || (sub === "worktree" && (action === "add" || action === "remove"));
  const eolFlags = touchesWorkingFiles ? systemEolFlags(repoRoot, env, run) : [];

  return run([...eolFlags, ...normalizedArgs], encoding, input);
}

export function head(repoRoot, opts = {}) {
  const res = git(repoRoot, ["rev-parse", "HEAD"], opts);
  if (res.error || res.status !== 0) {
    throw new Error(`git rev-parse HEAD failed: ${res.error?.message ?? res.stderr ?? res.status}`);
  }
  const sha = String(res.stdout ?? "").trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error(`Invalid HEAD sha: "${sha}"`);
  }
  return sha;
}

export function branch(repoRoot, opts = {}) {
  // Not --short: with a tag of the same name it prints `heads/main`, which no branch check recognizes.
  const res = git(repoRoot, ["symbolic-ref", "--quiet", "HEAD"], opts);
  if (res.error || res.status !== 0) return null;
  const name = String(res.stdout ?? "").trim().replace(/^refs\/heads\//, "");
  return name || null;
}

export function isClean(repoRoot, { excludeDirs = [], spawn } = {}) {
  const res = git(repoRoot, ["status", "--porcelain", "-z", "-uall"], { spawn });
  if (res.error || res.status !== 0) {
    throw new Error(`git status failed: ${res.error?.message ?? res.stderr ?? res.status}`);
  }
  const normDirs = normalizeExcludeDirs(repoRoot, excludeDirs);
  const parts = String(res.stdout ?? "").split("\0");
  for (let i = 0; i < parts.length; ) {
    const entry = parts[i++];
    if (!entry) continue;
    const xy = entry.slice(0, 2);
    const p1 = normalizePosix(entry.slice(3));
    if (xy[0] === "R" || xy[0] === "C" || xy[1] === "R" || xy[1] === "C") {
      const p2 = normalizePosix(parts[i++] ?? "");
      if (!isExcluded(p1, normDirs) || (p2 && !isExcluded(p2, normDirs))) {
        return false;
      }
    } else if (!isExcluded(p1, normDirs)) {
      return false;
    }
  }
  return true;
}

export function listFiles(repoRoot, opts = {}) {
  const res = git(repoRoot, ["ls-files", "-co", "--exclude-standard", "-z"], opts);
  if (res.error || res.status !== 0) {
    throw new Error(`git ls-files failed: ${res.error?.message ?? res.stderr ?? res.status}`);
  }
  const seen = new Set();
  for (const raw of String(res.stdout ?? "").split("\0")) {
    if (!raw) continue;
    seen.add(normalizePosix(raw));
  }
  return Array.from(seen).sort(compareCodePoint);
}

export function changedPaths(repoRoot, base, opts = {}) {
  const rDiff = git(repoRoot, ["diff", "--name-only", "--no-renames", "-z", base], opts);
  if (rDiff.error || rDiff.status !== 0) {
    throw new Error(`git diff failed: ${rDiff.error?.message ?? rDiff.stderr ?? rDiff.status}`);
  }
  const rUntracked = git(repoRoot, ["ls-files", "--others", "--exclude-standard", "-z"], opts);
  if (rUntracked.error || rUntracked.status !== 0) {
    throw new Error(`git ls-files --others failed: ${rUntracked.error?.message ?? rUntracked.stderr ?? rUntracked.status}`);
  }
  const seen = new Set();
  for (const out of [rDiff.stdout, rUntracked.stdout]) {
    for (const raw of String(out ?? "").split("\0")) {
      if (!raw) continue;
      seen.add(normalizePosix(raw));
    }
  }
  return Array.from(seen).sort(compareCodePoint);
}

export function hashFileChunked(abs, fsImpl = fs) {
  let fd;
  try {
    fd = fsImpl.openSync(abs, "r");
  } catch (err) {
    if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return null;
    throw err;
  }
  const fileHash = crypto.createHash("sha256");
  const buf = Buffer.allocUnsafe(65536);
  try {
    while (true) {
      const n = fsImpl.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      fileHash.update(n === buf.length ? buf : buf.subarray(0, n));
    }
  } finally {
    fsImpl.closeSync(fd);
  }
  return fileHash.digest("hex");
}

/** `[path, bare sha256 hex]` of every tracked or untracked file outside `excludeDirs`, sorted by path. */
export function hashFiles(repoRoot, { excludeDirs = [], spawn, fs: fsOverride } = {}) {
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  const files = listFiles(repoRoot, { spawn });
  const normDirs = normalizeExcludeDirs(repoRoot, excludeDirs);
  const entries = [];

  for (const p of files) {
    if (isExcluded(p, normDirs)) continue;
    const abs = path.join(repoRoot, p);
    let st;
    try {
      st = fsImpl.lstatSync(abs);
    } catch (err) {
      if (err?.code === "ENOENT" || err?.code === "ENOTDIR") continue;
      throw err;
    }
    let fileHex;
    if (st.isSymbolicLink()) {
      let target;
      try {
        target = fsImpl.readlinkSync(abs);
      } catch (err) {
        if (err?.code === "ENOENT" || err?.code === "ENOTDIR") continue;
        throw err;
      }
      fileHex = crypto.createHash("sha256").update(Buffer.from(target, "utf8")).digest("hex");
    } else if (st.isFile()) {
      fileHex = hashFileChunked(abs, fsImpl);
      if (fileHex === null) continue;
    } else {
      continue;
    }
    entries.push([p, fileHex]);
  }
  return entries;
}

/** The `contentFp` of `hashFiles()` entries, in any order. */
export function fpOfFiles(entries) {
  const hash = crypto.createHash("sha256");
  for (const [p, hex] of [...entries].sort((a, b) => compareCodePoint(a[0], b[0]))) {
    hash.update(`${p}\0${hex}\n`, "utf8");
  }
  return `sha256:${hash.digest("hex")}`;
}

export function contentFp(repoRoot, opts = {}) {
  return fpOfFiles(hashFiles(repoRoot, opts));
}

export function planFp(planDir, contractPaths = []) {
  const planJson = readCappedPlanFile(path.join(planDir, "plan.json"), "plan.json");
  const planMd = readCappedPlanFile(path.join(planDir, "plan.md"), "plan.md");

  let specReal;
  try {
    specReal = fs.realpathSync(path.resolve(planDir, "..", ".."));
  } catch {
    fail("E_PLAN_INVALID", { errors: [{ path: "planDir", message: "spec directory unreadable" }] });
  }

  const uniqueSorted = Array.from(new Set(contractPaths ?? [])).sort(compareCodePoint);
  const hash = crypto.createHash("sha256");
  hash.update(`${lf(planJson)}\0${lf(planMd)}`, "utf8");

  for (const cp of uniqueSorted) {
    if (typeof cp !== "string" || !cp || path.isAbsolute(cp)) {
      fail("E_PLAN_INVALID", { errors: [{ path: String(cp), message: "invalid contract path" }] });
    }
    const full = path.resolve(specReal, cp);
    let real;
    try {
      real = fs.realpathSync(full);
    } catch {
      fail("E_PLAN_INVALID", { errors: [{ path: cp, message: "contract file missing or unreadable" }] });
    }
    if (real !== specReal && !real.startsWith(specReal + path.sep)) {
      fail("E_PLAN_INVALID", { errors: [{ path: cp, message: "contract escapes spec directory" }] });
    }
    let st;
    try {
      st = fs.statSync(real);
    } catch {
      fail("E_PLAN_INVALID", { errors: [{ path: cp, message: "contract file unreadable" }] });
    }
    if (!st.isFile() || st.size > MAX_FILE_BYTES) {
      fail("E_PLAN_INVALID", { errors: [{ path: cp, message: `contract file invalid or exceeds ${MAX_FILE_BYTES} bytes` }] });
    }
    const content = fs.readFileSync(real, "utf8");
    hash.update(`\0${cp}\0${lf(content)}`, "utf8");
  }

  return `sha256:${hash.digest("hex")}`;
}
