/**
 * v3 hook guard: protects v3 state files, archive, bundle, and hook configs,
 * and enforces active-run history, publish, dependency, and corrupt-state guards.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { loadRoleDefaults } from "./agents.mjs";
import { isFull } from "./baseline.mjs";
import { configEditDecision } from "./config-edit.mjs";
import { MAX_FILE_BYTES } from "./errors.mjs";
import { git } from "./git.mjs";
import { relativeTo, resolveRealPath } from "./glob.mjs";
import { gitSub, inspect, withDrivePaths } from "./hook-rules.mjs";
import { allowedWrite, isAmbiguousUnpinned, resolveV3Session, specDirOf } from "./perm.mjs";
import { LOCKFILES } from "./plancheck.mjs";
import { publishDecision } from "./publish.mjs";
import { readingPaths, readOnlyCommandWrites } from "./readonly-rules.mjs";
import { PROTECTED_STATE_FILES, readRun, runDirOf } from "./run.mjs";
import { loadSchemas, primaryConfigFileForLinkedWorktree, readConfig } from "./schema.mjs";
import { plain, scan, scanPowerShell } from "./shell-scan.mjs";
import { commandStart } from "./wrappers.mjs";

export const PASS = Object.freeze({ verdict: "pass" });

export const HOOK_CONFIG_FILES = [
  ".claude/settings.json",
  ".claude/settings.local.json",
  ".codex/hooks.json",
  ".codex/config.toml",
  ".agents/hooks.json"
];

const IS_WIN = process.platform === "win32";
const FORBIDDEN_SESSION_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const deny = (reason) => ({ verdict: "deny", reason });

/** A real path inside the autonomy baseline folder of any checkout. */
const STATE_DIR = path.basename(path.dirname(runDirOf(".")));
const inAutoDir = (real) => real.toLowerCase().split(/[\\/]/).some((name, i, all) => name === "auto" && all[i - 1] === STATE_DIR);

const isCheckout = (dir) => fs.existsSync(path.join(dir, ".git"));

/** A command of the group "lose" that also takes files which git does not know, such as the autonomy baseline. */
function losesUntracked([prog, ...args]) {
  const [sub, rest] = prog === "git" ? gitSub(args) : [];
  if (sub !== "stash") return sub === "clean";
  const end = rest.indexOf("--");
  return rest.slice(0, end < 0 ? rest.length : end).some((a) => /^(-[^-m]*[ua]|--(all|include-untracked)$)/.test(a)); // after -m comes the message
}

function commandEntriesFor(ctx, repoRoot) {
  if (Array.isArray(ctx.commandEntries) && ctx.commandEntries.length === ctx.commands.length) {
    return ctx.commandEntries;
  }
  const fallbackCwd = ctx.cwd ?? repoRoot;
  return ctx.commands.map((command) => ({ command, cwd: fallbackCwd }));
}

/** True when git would run outside the repo or inside the state folder, where a planted .git/config can start programs. */
function gitDirEscapes(dir, repoReal, stateReal) {
  if (!repoReal) return false;
  if (/[$`]|(^|[\\/])-$/.test(dir)) return true; // the shell decides where this is
  const real = normAbs(dir);
  return !isSameOrInside(real, repoReal) || isSameOrInside(real, stateReal);
}

/** The hits and writes of one command, in the readings that its shell needs (contract C-02). */
export function inspectEntry(command, { shell, windows, ...options }) {
  const res = inspect(command, { ...options, shell });
  if (!windows || shell === "powershell" || typeof command !== "string") return res;
  // Paths have more spellings here, and without a shell PowerShell may run this, so what either reading writes to counts.
  const other = inspect(withDrivePaths(command, shell !== "bash"), { ...options, shell });
  if (other.tooLarge) return { ...res, tooLarge: true };
  return {
    hits: [...res.hits, ...other.hits.filter((h) => ["bundle", "hookConfig", "state"].includes(h.group))],
    writes: [...res.writes, ...other.writes],
    writeEntries: [...res.writeEntries, ...other.writeEntries],
    tooLarge: res.tooLarge
  };
}

/** `~`, `$HOME` and `$PWD` at the start of a path, as the shell reads them. */
const resolveFrom = (dir, to) => path.resolve(dir, to.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, () => os.homedir()).replace(/^(\$PWD|\$\{PWD\})(?=\/|$)/, "."));

/** True when the hook cannot tell which file the shell will open. */
function unresolvable(p, isPs) {
  if (p.length > 4096 || /[$`]/.test(p.replace(/^(\$(HOME|PWD)|\$\{(HOME|PWD)\})(?=\/|$)/, "")) || /^~[^/]/.test(p)) return true;
  if (isPs && /^([^/]{2,}:|@)|::/.test(p)) return true; // a drive such as `Env:`, or a splatted variable
  return p.includes("{") && /[{,][/~]|(^|[{,/}])\.\.($|[{,/}])/.test(p);
}

/** Where a role may read through a reading command: the repo and the bundle; of the reviews its own earlier verdict and, for the spec-reviewer, the proposed amendment. */
function readScope({ role, owns }, repoReal, stateReal, bundleReal) {
  const reviews = normAbs(path.join(stateReal, "current", "reviews"));
  const open = (owns ?? []).map((o) => normAbs(path.join(reviews, `${path.basename(o, ".md")}.prev.md`)));
  if (role === "spec-reviewer") open.push(normAbs(path.join(reviews, "amend.diff.md")));
  const inRepo = (abs) => isSameOrInside(normAbs(abs), repoReal);
  return {
    inRepo,
    /** The folder that `cd` or `git -C` leads to, and whether reading may go on there. A `cd` that fails leaves the shell elsewhere. */
    enter(to, from, isPs) {
      const abs = resolveFrom(from, to);
      const ok = to !== "-" && !unresolvable(to, isPs) && inRepo(abs) && Boolean(fs.statSync(abs, { throwIfNoEntry: false })?.isDirectory());
      return { abs, ok };
    },
    mayRead(p, from, isPs) {
      if (unresolvable(p, isPs)) return false;
      const real = normAbs(resolveFrom(from, p));
      if (isSameOrInside(real, reviews)) return real === reviews || open.includes(real);
      return isSameOrInside(real, repoReal) || isSameOrInside(real, bundleReal);
    }
  };
}

function checkRoleCommands(entries, roleEntry, inspected, repoReal, stateReal, wrappers, bundleReal) {
  if (!roleEntry || entries.length === 0) return null;
  const list = Array.isArray(roleEntry.commandAllowlist) ? roleEntry.commandAllowlist : null;
  if (list && list.length === 0) {
    return `[Law #2] Role "${roleEntry.role}" is not permitted to run shell commands.`;
  }
  const allow = list
    ? list
        .map((p) => {
          try {
            return new RegExp(p, "i");
          } catch {
            return null;
          }
        })
        .filter(Boolean)
    : null;
  const declared = (roleEntry.declared ?? []).map((e) => e.split(" ")); // commands.readOnly in the repo config
  if (!allow && !roleEntry.readOnly) return null;
  const scope = readScope(roleEntry, repoReal, stateReal, bundleReal);

  for (let idx = 0; idx < entries.length; idx++) {
    const cmd = entries[idx].command;
    const isPowerShell = entries[idx].shell === "powershell";
    const segs = isPowerShell ? scanPowerShell(cmd).map((s) => ({ words: s.words.map(plain), redirects: s.redirects })) : scan(cmd);
    let dir = inspected[idx]?.cwd ?? repoReal ?? "";
    let left = false; // a later `cd` back may fail or run in a subshell, so once outside counts for the whole command
    // Reading commands follow their own folder: they may read the run state, so `left` does not fit them.
    // On Windows their paths come from the text with `C:\a` and `/c/a` written as `C:/a`.
    const winSegs = IS_WIN && !isPowerShell ? scan(withDrivePaths(cmd, false)) : null;
    let readDir = dir, readLeft = false;
    for (const [n, seg] of segs.entries()) {
      const view = !winSegs ? seg : winSegs.length === segs.length ? winSegs[n] : null;
      const seen = view ? view.words.slice(commandStart(view.words, wrappers)) : [];
      const start = commandStart(seg.words, wrappers);
      const argv = seg.words.slice(start);
      const wrapped = start > commandStart(seg.words); // rtk alone does not count: it never starts a shell
      if (wrapped && allow && (argv.length === 0 || argv.some((w) => /[;&|<>$`\n]/.test(w)) || /\s/.test(argv[0]))) {
        return `[Law #2] Role "${roleEntry.role}" may use a wrapper only with one plain command (${seg.words.join(" ")}).`;
      }
      const isGit = (isPowerShell ? argv[0]?.toLowerCase() : argv[0]) === "git";
      const isCd = argv[0] === "cd" && seg.words.slice(0, start).every((w) => w.includes("=")); // a wrapped cd does not move this shell
      let gitDir = dir;
      let seenTo = null;
      if (isGit && argv[1] === "-C") {
        gitDir = resolveFrom(dir, argv.splice(1, 2)[1] ?? "");
        seenTo = seen.splice(1, 2)[1] ?? "";
      }
      const segText = argv.join(" ");
      if (seg.words.some((w) => w.includes("$()")) || seg.redirects.some((r) => r.includes("$()"))) {
        return `[Law #2] Command substitution is blocked for restricted role "${roleEntry.role}" (${segText || cmd}).`;
      }
      const builtIn = !allow || allow.some((re) => re.test(segText));
      const permitted = builtIn || declared.some((d) => d.every((w, k) => argv[k] === w));
      const viaRtk = seg.words[start - 1] === "rtk";
      const reading = !permitted && roleEntry.readOnly && !isCd ? readingPaths(argv, isPowerShell, viaRtk) : null;
      if (!permitted && !reading && segText && !isCd) {
        return `[Law #2] Command "${segText}" is not in commandAllowlist for role "${roleEntry.role}".`;
      }
      // A declared command may name a relative script, and the role can write its own files under the state folder.
      if (roleEntry.readOnly && segText && !isCd && (wrapped || (!builtIn && !reading)) && (left || gitDirEscapes(dir, repoReal, stateReal))) {
        return `[Law #2] Read-only role "${roleEntry.role}" can run commands from the repo config only inside the repo and outside the run state folder (${segText}).`;
      }
      const cdTarget = (words) => words.slice(1).find((a) => a === "-" || !a.startsWith("-")) ?? "~";
      if (isCd) {
        dir = resolveFrom(dir, cdTarget(argv));
        left ||= gitDirEscapes(dir, repoReal, stateReal);
        const moved = scope.enter(cdTarget(seen), readDir, isPowerShell);
        readDir = moved.abs;
        readLeft ||= !view || !moved.ok;
      }
      if (reading) {
        const found = view && readingPaths(seen, isPowerShell, viaRtk);
        const named = found ? [...found, ...(view.inputs ?? [])] : [];
        const folder = seenTo === null ? { abs: readDir, ok: scope.inRepo(readDir) } : scope.enter(seenTo, readDir, isPowerShell);
        const isPs = isPowerShell || argv[0].includes("-");
        const bad = !found || readLeft || !folder.ok ? named[0] ?? segText : named.find((p) => !scope.mayRead(p, folder.abs, isPs));
        if (bad !== undefined) {
          return `[Law #2] Read-only role "${roleEntry.role}" may read files only inside the repo and the installed bundle, and no verdict of another review (${bad}).`;
        }
      }
      if (roleEntry.readOnly && isGit && (left || gitDirEscapes(gitDir, repoReal, stateReal))) {
        return `[Law #2] Read-only role "${roleEntry.role}" can run git only inside the repo and outside the run state folder (${seg.words.join(" ")}).`;
      }
      if (roleEntry.readOnly && (readOnlyCommandWrites(seg.words, wrappers) || (wrapped && readOnlyCommandWrites(segText.split(/\s+/))))) {
        return `[Law #2] Read-only role "${roleEntry.role}" cannot use options that write files or run programs (${seg.words.join(" ")}).`;
      }
    }
    if (roleEntry.readOnly && (inspected[idx]?.writes?.length ?? 0) > 0) {
      return `[Law #2] Read-only role "${roleEntry.role}" cannot run mutating shell command (${cmd}).`;
    }
  }
  return null;
}

function hasForbiddenOwnKey(obj) {
  if (!obj || typeof obj !== "object") return false;
  for (const k of Object.keys(obj)) {
    if (FORBIDDEN_SESSION_KEYS.has(k)) return true;
  }
  return false;
}

function readV3Sessions(paths) {
  try {
    const dst = fs.lstatSync(paths.currentDir);
    if (dst.isSymbolicLink() || !dst.isDirectory()) return { sessions: {} };
    const target = paths.sessionsFile;
    const lst = fs.lstatSync(target);
    if (lst.isSymbolicLink() || !lst.isFile()) return { sessions: {} };
    if (typeof lst.nlink === "number" && lst.nlink > 1) return { sessions: {} };
    if (lst.size > MAX_FILE_BYTES) return { sessions: {} };
    const realCurrent = fs.realpathSync.native(paths.currentDir);
    const realTarget = fs.realpathSync.native(target);
    if (relativeTo(realTarget, path.join(realCurrent, path.basename(target))) !== "") {
      return { sessions: {} };
    }
    const parsed = JSON.parse(fs.readFileSync(target, "utf8"));
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      hasForbiddenOwnKey(parsed) ||
      !parsed.sessions ||
      typeof parsed.sessions !== "object" ||
      Array.isArray(parsed.sessions) ||
      hasForbiddenOwnKey(parsed.sessions)
    ) {
      return { sessions: {} };
    }
    const clean = {};
    for (const k of Object.keys(parsed.sessions)) {
      const entry = parsed.sessions[k];
      if (hasForbiddenOwnKey(entry)) {
        return { sessions: {} };
      }
      clean[k] = entry;
    }
    return { sessions: clean };
  } catch {
    return { sessions: {} };
  }
}

export function isRootSession(ctx, env = process.env) {
  return !ctx?.isSubagent && !env?.SWARM_ROLE;
}

function normAbs(p) {
  const resolved = resolveRealPath(p);
  return IS_WIN ? resolved.toLowerCase() : resolved;
}

/** The full name of a file or folder that may be written in its short form (`SWARM~1`), or null. A link keeps its name. */
function longName(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink() ? null : path.basename(fs.realpathSync.native(p));
  } catch {
    return null; // no such file, as for the `HEAD~1` of git
  }
}

function isSameOrInside(target, base) {
  if (!target || !base) return false;
  if (target === base) return true;
  const prefix = base.endsWith(path.sep) ? base : `${base}${path.sep}`;
  return target.startsWith(prefix);
}

function said(hit) {
  return hit.argv.join(" ").slice(0, 120);
}

const INSTALL_VERBS = { npm: /^(install|i|add)$/, pnpm: /^(install|i|add)$/, yarn: /^add$/, bun: /^(install|i|add)$/ };
const INSTALL_FLAGS = new Set(["-D", "--save-dev", "-E", "--save-exact", "--save", "--save-prod", "--dev", "-d", "--exact", "--no-audit", "--no-fund", "--ignore-scripts"]);
// The one form of an install that reads the same in each shell: plain or quoted words, redirects to a plain name, then the end of the command.
// A list of what is allowed, because the scanner drops things such as `<(cmd)` that the shell still passes on.
const QUOTED = String.raw`"[\w@./^~<>=*|+-]*"|'[\w@./^~<>=*|+-]*'`;
const REDIRECT = String.raw`[ \t]*(?:\d?>&\d|(?:\d?(?:>>?|<)|&>>?)[ \t]*(?:[\w./~:\\-]+|\$null|"[\w ./~:\\-]+"|'[\w ./~:\\-]+'))`;
const INSTALL_TEXT = new RegExp(String.raw`^[ \t\n]*(?:rtk[ \t]+)?((?:npm|pnpm|yarn|bun)(?:[ \t]+(?!\d+[<>])(?:[\w@./^~=+-]|${QUOTED})+)+)(?:${REDIRECT})*(?:[ \t]*(?:$|[;|\n]|&(?!>))|[ \t]+#)`);
const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
const RESOLUTION_FIELDS = ["overrides", "resolutions", "pnpm", "workspaces"];

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** package.json at the base commit of the run; {} when that commit has none. Throws on any git error. */
function baseManifest(repoRoot, base) {
  const read = (...args) => {
    const res = git(repoRoot, ["--no-replace-objects", ...args]);
    if (res.error || res.status !== 0) throw new Error("git failed");
    return res.stdout;
  };
  return read("ls-tree", base, "--", "package.json") === "" ? {} : JSON.parse(read("cat-file", "blob", `${base}:./package.json`));
}

/** What package.json holds that the plan does not know, or null: an install by name also installs the rest of the file. */
function unplannedInManifest(file, run, repoRoot) {
  let now, base;
  try {
    now = JSON.parse(fs.readFileSync(file, "utf8"));
    base = baseManifest(repoRoot, run.base);
  } catch {
    return "package.json, or its version at the start of the run, cannot be read";
  }
  if (!isObject(now) || !isObject(base)) return "package.json is no JSON object";
  const planned = new Set(run.tasks.flatMap((t) => t.packages ?? []).map((entry) => entry.replace(/(?<=.)@.*/, "")));
  const entry = new RegExp(loadSchemas()["run.schema.json"].$defs.packages.items.pattern);
  for (const field of DEPENDENCY_FIELDS) {
    if (isDeepStrictEqual(now[field], base[field])) continue;
    if (now[field] !== undefined && !isObject(now[field])) return `"${field}" in package.json is no object`;
    const before = isObject(base[field]) ? base[field] : {};
    for (const [name, value] of Object.entries(now[field] ?? {})) {
      if (before[name] === value) continue;
      if (!planned.has(name)) return `"${name.slice(0, 80)}" in package.json is not in the packages of any task`;
      if (typeof value !== "string" || !entry.test(`x@${value}`)) return `the value of "${name}" in package.json is no plain version, tag or range`;
    }
  }
  const changed = RESOLUTION_FIELDS.find((field) => !isDeepStrictEqual(now[field], base[field]));
  return changed ? `"${changed}" in package.json changed during the run` : null;
}

/** Why the dependency commands of a call are refused, or null for one install of planned packages (contract C-04 of the live run fixes, in its order). */
function installRefusal(hits, { entries, inspected, editPaths, paths, repoReal, bundleRoot, sessionOf }) {
  let run, session;
  try {
    ({ run } = readRun(paths, bundleRoot ? { bundleRoot } : {}));
    session = sessionOf(run);
  } catch {
    return "condition 1: the run cannot be read";
  }
  const { role, taskId } = session;
  if (run.status !== "ACTIVE" || !/^(code|test)-agent$/.test(role ?? "")) return "condition 1: only a code-agent or test-agent of an active run may install packages";
  const own = run.tasks.filter((t) => t.role === role && (taskId ? t.id === taskId : t.state === "running"));
  const packages = own.length === 1 && own[0].state === "running" ? own[0].packages : null;
  if (!packages) return "condition 2: this session has no single running task with packages in the plan";

  const refuse = (reason) => `${reason}; may install: ${packages.join(", ")}`;
  const [prog, verb, ...rest] = hits[0].argv;
  const names = rest.filter((w) => !w.startsWith("-"));
  if (!Object.hasOwn(INSTALL_VERBS, prog) || !INSTALL_VERBS[prog].test(verb ?? "") || names.length === 0) {
    return refuse("condition 3: only npm, pnpm or bun with install, i or add, or yarn add, each with package names, may run");
  }
  const listed = new Set(packages);
  if (names.some((w) => !listed.has(w))) return refuse("condition 4: a package is not spelled exactly as in the plan");
  const flag = rest.find((w) => w.startsWith("-") && !INSTALL_FLAGS.has(w));
  if (flag !== undefined) return refuse(`condition 5: the flag ${flag.slice(0, 80)} is not allowed`);

  const text = INSTALL_TEXT.exec(entries[0].command)?.[1].replace(/["']/g, "").split(/[ \t]+/);
  if (hits.length > 1 || editPaths.length > 0 || inspected[0].cwd !== repoReal || !isDeepStrictEqual(text, hits[0].argv)) {
    return refuse("condition 6: the install must be the first command of the call and its only dependency change, start in the repo root, have nothing but rtk in front, and stand on one line in plain words, with quotes around special characters");
  }
  const manifest = path.join(paths.repoRoot, "package.json");
  const mayWrite = (file) => allowedWrite(run, role, file, { paths, taskId });
  if (!fs.existsSync(manifest) || !mayWrite(manifest) || !mayWrite(path.join(paths.repoRoot, LOCKFILES[prog]))) {
    return refuse(`condition 7: package.json must exist in the repo root, and the task must own it and ${LOCKFILES[prog]}`);
  }
  const unplanned = unplannedInManifest(manifest, run, paths.repoRoot);
  return unplanned && refuse(`condition 8: ${unplanned}`);
}

export function guardV3(ctx, { paths = null, bundleRoot = null, env = process.env } = {}) {
  const editPaths = Array.isArray(ctx?.editPaths) ? ctx.editPaths : [];
  const repoRoot = paths?.repoRoot ?? ctx?.repoRoot ?? null;
  const repoReal = repoRoot ? normAbs(repoRoot) : null;
  const bundleReal = bundleRoot ? normAbs(bundleRoot) : null;
  const homeReal = normAbs(os.homedir());
  // When the home directory is a symlink, commands name the bundle through the unresolved path.
  const viaHome = bundleReal && isSameOrInside(bundleReal, homeReal) ? path.join(os.homedir(), path.relative(homeReal, bundleReal)) : null;
  // A linked worktree without its own config reads the primary one, so its sessions may not change that file.
  const sharedConfig = paths ? primaryConfigFileForLinkedWorktree(paths) : null;
  const protectedRoots = [...new Set([bundleRoot, bundleReal, viaHome, sharedConfig].filter(Boolean))];
  const hookConfigReals = repoReal
    ? HOOK_CONFIG_FILES.map((rel) => normAbs(path.join(repoReal, rel)))
    : [];
  const cmdEntries = Array.isArray(ctx?.commands)
    ? commandEntriesFor(ctx, repoRoot)
    : Array.isArray(ctx?.commandEntries)
      ? ctx.commandEntries
      : [];
  const config = cmdEntries.length > 0 && paths ? readConfig(paths, bundleRoot ? { bundleRoot } : {}).config : null;
  const declared = config?.commands;
  const wrappers = declared?.wrappers ?? [];
  const release = isFull(config) ? config.finish?.release : undefined;
  const inspected = cmdEntries.map((entry) => {
    const entryCwd = entry.cwd ? normAbs(entry.cwd) : repoReal;
    return { cwd: entryCwd, ...inspectEntry(entry.command, { shell: entry.shell, windows: IS_WIN, repoRoot: repoReal, protectedRoots, cwd: entryCwd, wrappers, release, longName, isCheckout }) };
  });
  const findHit = (...groups) => {
    for (const item of inspected) {
      for (const h of item.hits) {
        if (groups.includes(h.group)) return h;
      }
    }
    return null;
  };

  const isBundleOrHookConfig = (real) =>
    (bundleReal !== null && isSameOrInside(real, bundleReal)) ||
    hookConfigReals.some((hc) => real === hc);

  const isRoot = isRootSession(ctx, env);
  const canAsk = Boolean(ctx?.canAsk) && isRoot;
  const asks = []; // reasons to ask the human; any deny below wins over them
  const allowed = () => (asks.length > 0 ? { verdict: "ask", reason: asks.join("; ") } : PASS);

  // 1. File-tool checks: bundle/hook config and any checkout's autonomy baseline (always), protected state/archive and repo config (when paths is present).
  for (const p of editPaths) {
    const real = normAbs(p);
    if (isBundleOrHookConfig(real)) {
      return deny(`[E_BUNDLE_WRITE] Writing to bundle or hook config is forbidden: ${p}`);
    }
    if (inAutoDir(real)) {
      return deny(`[E_STATE_WRITE] Direct edits to the autonomy baseline are forbidden: ${p}`);
    }
  }
  if (paths) {
    const archiveReal = normAbs(paths.archiveDir);
    const configReal = normAbs(paths.configFile);
    const protectedFilesReals = [
      ...PROTECTED_STATE_FILES.map((name) => normAbs(path.join(paths.currentDir, name)))
    ];
    const isConfig = (real) => path.basename(real) === path.basename(configReal) && path.basename(path.dirname(real)) === path.basename(paths.swarmDir) && isCheckout(path.join(path.dirname(real), ".."));
    for (const p of editPaths) {
      const real = normAbs(p);
      if (protectedFilesReals.includes(real) || isSameOrInside(real, archiveReal)) {
        return deny(`[E_STATE_WRITE] Direct edits to v3 state or archive are forbidden: ${p}`);
      }
      if (real !== configReal && isConfig(real)) {
        return deny(`[E_STATE_WRITE] [R-021] This config belongs to another checkout; change it from a session there: ${p}`);
      }
    }
    if (editPaths.some((p) => normAbs(p) === configReal)) {
      const changes = (ctx.fileChanges ?? []).filter((c) => normAbs(c.path) === configReal);
      const d = configEditDecision(changes, { paths, bundleRoot, harness: ctx.harness, isRoot, canAsk });
      if (d.verdict === "deny") return d;
      asks.push(d.reason);
    }
  }

  const sessionOf = (run) => {
    const roleDefaults = loadRoleDefaults(bundleRoot);
    const workerRoles = new Set(Object.keys(roleDefaults).filter((r) => r !== "orchestrator"));
    return { roleDefaults, ...resolveV3Session(ctx, { run, sessions: readV3Sessions(paths), env, workerRoles }) };
  };

  // 2. Shell writes to bundle or hook config.
  let h = findHit("bundle", "hookConfig");
  if (h) {
    return deny(`[E_BUNDLE_WRITE] Writing to bundle or hook config is forbidden (ask the user to run it): ${said(h)}`);
  }

  // 3. Shell writes to run state. A worker may create its own running task's folder, as its Write tool does.
  let worker;
  const makesOwnTaskDir = (hit, base) => {
    if (!hit.mkdir || hit.mkdir.some((p) => /[$`*?[{~]/.test(p)) || !paths) return false;
    if (worker === undefined) {
      worker = null;
      try {
        const { run } = readRun(paths, bundleRoot ? { bundleRoot } : {});
        const s = sessionOf(run);
        if (run.status === "ACTIVE" && s.role && s.role !== "orchestrator" && !s.roleDefaults[s.role]?.readOnly) worker = { run, ...s };
      } catch {} // no run, or a corrupt one: stays denied
    }
    return worker !== null && hit.mkdir.every((p) => allowedWrite(worker.run, worker.role, path.resolve(base ?? repoReal, p), { paths, taskId: worker.taskId, allowGlobParents: true }));
  };
  h = inspected.flatMap((item) => item.hits.filter((hit) => hit.group === "state" && !makesOwnTaskDir(hit, item.cwd)))[0];
  if (h) {
    return deny(`[E_STATE_WRITE] Writing to run state is forbidden (use \`d3n-swarm\` commands to change run state): ${said(h)}`);
  }

  if (inspected.some((item) => item.tooLarge)) {
    return deny("[E_STATE_WRITE] This command is too large to check: too many or too long paths, or too deeply nested. Split it into smaller commands.");
  }

  // 4. Publish, deploy, and self opt-in checks (per command cwd).
  const running = Boolean(paths && fs.existsSync(paths.currentDir));
  const branches = new Map();
  for (const item of inspected) {
    for (const hit of item.hits) {
      if (!["optIn", "publish", "release", "deploy"].includes(hit.group)) continue;
      const d = publishDecision(hit, {
        paths,
        cwd: item.cwd,
        env,
        bundleRoot,
        runExists: running,
        canAsk,
        branches
      });
      if (d?.verdict === "deny") return d;
      if (d?.verdict === "ask") asks.push(d.reason);
    }
  }

  // With autonomy full such a command can take the baseline away; during a run section 5 refuses it.
  if (!running && isFull(config)) {
    h = inspected.flatMap((item) => item.hits).find((hit) => hit.group === "lose" && losesUntracked(hit.argv));
    if (h) {
      return deny(`[E_STATE_WRITE] git clean with force, and git stash with untracked or ignored files, are denied with autonomy full: they can take away the autonomy baseline (use git stash without those options, or ask the user to run it): ${said(h)}`);
    }
  }

  // 5. Active-run checks run only while currentDir exists.
  if (running) {
    if ((h = findHit("history", "lose"))) {
      return deny(`[E_HEAD_MOVED] Git history or worktree mutation is blocked during a run (commit or reset after the run is closed): ${said(h)}`);
    }
    const deps = inspected.flatMap((item) => item.hits.filter((hit) => hit.group === "deps"));
    const refusal = deps.length > 0 ? installRefusal(deps, { entries: cmdEntries, inspected, editPaths, paths, repoReal, bundleRoot, sessionOf }) : null;
    if (refusal) {
      return deny(`[E_PUBLISH_BLOCKED] Dependency change is blocked during a run (use frozen install commands or wait until the run is closed; ${refusal}): ${said(deps[0])}`);
    }
    if ((h = findHit("installer"))) {
      return deny(`[E_BUNDLE_WRITE] Installer is blocked during a run (ask the user to run it after the run is closed): ${said(h)}`);
    }

    // Corrupt run.json fails closed on every file-tool edit and shell write inside repoRoot.
    let run = null;
    if (repoReal !== null) {
      const hasRepoEdit = editPaths.some((p) => isSameOrInside(normAbs(p), repoReal));
      const hasRepoShellWrite =
        !hasRepoEdit &&
        inspected.some((item) => {
          const base = item.cwd ?? repoReal;
          return item.writes.some(
            (tok) =>
              typeof tok === "string" &&
              tok.length > 0 &&
              !/^(~|\$HOME|\$\{HOME\})/.test(tok) &&
              isSameOrInside(normAbs(path.resolve(base, tok)), repoReal)
          );
        });
      if (hasRepoEdit || hasRepoShellWrite) {
        try {
          ({ run } = readRun(paths, bundleRoot ? { bundleRoot } : {}));
        } catch (err) {
          if (err?.code === "E_STATE_CORRUPT") {
            return deny(
              hasRepoEdit
                ? "[E_STATE_CORRUPT] run.json is corrupt; writes inside repo are blocked until human aborts."
                : "[E_STATE_CORRUPT] run.json is corrupt; shell writes inside repo are blocked until human aborts."
            );
          }
          if (err?.code !== "E_NO_RUN") {
            throw err;
          }
        }
      }
    }

    // Role resolution, file-tool write permissions, and role command allowlists.
    if (editPaths.length === 0 && cmdEntries.length === 0) {
      return allowed();
    }
    if (!run) {
      try {
        ({ run } = readRun(paths, bundleRoot ? { bundleRoot } : {}));
      } catch {
        return allowed();
      }
    }

    const { roleDefaults, role, taskId } = sessionOf(run);
    const specDir = specDirOf(run);
    const ambiguousUnpinned = isAmbiguousUnpinned(run, role, taskId);

    if (editPaths.length > 0) {
      const currentReal = normAbs(paths.currentDir);
      const orchDirReal = normAbs(path.join(paths.currentDir, "orchestrator"));
      for (const p of editPaths) {
        const real = normAbs(p);
        if (repoReal === null || !isSameOrInside(real, repoReal)) {
          continue;
        }
        if (run.status === "PAUSED") {
          if (role === "orchestrator") {
            if (isSameOrInside(real, currentReal) && !isSameOrInside(real, orchDirReal)) {
              return deny(`[E_STATE_WRITE] Direct edits under run state outside orchestrator/ are forbidden while PAUSED: ${p}`);
            }
            continue;
          }
          if (!role) {
            return deny("[E_ROLE_UNKNOWN] Unmapped session cannot edit files while run is PAUSED.");
          }
          return deny(`[E_OUT_OF_SCOPE] Role "${role}" cannot edit files while run is PAUSED.`);
        }
        if (run.status === "ACTIVE") {
          if (!role) {
            return deny("[E_ROLE_UNKNOWN] Unmapped session cannot edit files during an active run.");
          }
          if (!allowedWrite(run, role, p, { paths, specDir, taskId })) {
            if (ambiguousUnpinned) {
              return deny(
                `[E_OUT_OF_SCOPE] Multiple "${role}" tasks are running concurrently without taskId binding; pass "# Task Brief: <id>" or SWARM_TASK: ${p}`
              );
            }
            return deny(`[E_OUT_OF_SCOPE] Role "${role}" is not allowed to write: ${p}`);
          }
        }
      }
    }

    if (run.status === "ACTIVE" && cmdEntries.length > 0) {
      if (!role) {
        if (inspected.some((item) => item.writes.length > 0)) {
          return deny("[E_ROLE_UNKNOWN] Unmapped session cannot run shell write commands during an active run.");
        }
      } else {
        const roleDef = roleDefaults[role] ?? {};
        const roleCmdErr = checkRoleCommands(cmdEntries, { role, ...roleDef, declared: declared?.readOnly?.[role] }, inspected, repoReal, normAbs(paths.swarmDir), wrappers, bundleReal);
        if (roleCmdErr !== null) {
          return deny(`[E_OUT_OF_SCOPE] ${roleCmdErr}`);
        }
        if (role !== "orchestrator" && !roleDef.readOnly && repoReal !== null) {
          for (const item of inspected) {
            const base = item.cwd ?? repoReal;
            for (const entry of item.writeEntries) {
              const tok = entry?.target;
              if (
                typeof tok !== "string" ||
                tok.length === 0 ||
                /^(~|\$HOME|\$\{HOME\})/.test(tok) ||
                tok.includes("$") ||
                tok === "/dev/null"
              ) {
                continue;
              }
              const abs = path.isAbsolute(tok) ? tok : path.resolve(base, tok);
              const real = normAbs(abs);
              if (!isSameOrInside(real, repoReal)) continue;
              if (
                !allowedWrite(run, role, abs, {
                  paths,
                  specDir,
                  taskId,
                  allowGlobParents: Boolean(entry.isMaker)
                })
              ) {
                if (ambiguousUnpinned) {
                  return deny(
                    `[E_OUT_OF_SCOPE] Multiple "${role}" tasks are running concurrently without taskId binding; pass "# Task Brief: <id>" or SWARM_TASK: ${tok}`
                  );
                }
                return deny(`[E_OUT_OF_SCOPE] Role "${role}" shell write outside assigned lane: ${tok}`);
              }
            }
          }
        }
      }
    }
  }

  return allowed();
}
