/**
 * Git linked worktree primitives and read-only merge verification for parallel spec groups (Tier 2).
 */
import fs from "node:fs";
import path from "node:path";
import { branch as gitBranch, changedPaths, git, isClean } from "./git.mjs";
import { matchesAny, relativeTo, resolveRealPath, toPosix } from "./glob.mjs";
import { LESSONS_FILE } from "./group-lessons.mjs";
import { runArgv } from "./proc.mjs";
import { resolveRun } from "./run.mjs";
import { SwarmError, fail } from "./errors.mjs";

export function worktreeBranchFor(specId, planId) {
  return `swarm/${specId}/${planId}`;
}

export function protectedBranchSet(config = null) {
  const set = new Set(["main", "master"]);
  if (typeof config?.defaultBranch === "string" && config.defaultBranch.trim()) {
    set.add(config.defaultBranch.trim());
  }
  const extra = config?.publish?.protectedBranches;
  if (Array.isArray(extra)) {
    for (const b of extra) {
      if (typeof b === "string" && b.trim()) set.add(b.trim());
    }
  }
  return set;
}

/** The names are patterns such as `release/*`, as in the publish gate (publish.mjs). */
export function isProtectedBranch(branchName, config = null) {
  return matchesAny(branchName, [...protectedBranchSet(config)]);
}

export function defaultWorktreeRoot(primaryRoot, configWorktreeDir = null) {
  if (typeof configWorktreeDir === "string" && configWorktreeDir.trim()) {
    return path.resolve(primaryRoot, configWorktreeDir.trim());
  }
  return path.resolve(primaryRoot, "..", ".swarm-worktrees", path.basename(primaryRoot));
}

export function listWorktrees(repoRoot, gitOpts = {}) {
  const res = git(repoRoot, ["worktree", "list", "--porcelain"], gitOpts);
  if (res.error || res.status !== 0) {
    fail("E_NO_REPO", { repoRoot }, `git worktree list failed: ${res.stderr || res.error?.message || res.status}`);
  }
  const entries = [];
  let cur = null;
  const flush = () => {
    if (cur && cur.path) {
      entries.push(cur);
    }
    cur = null;
  };
  for (const rawLine of String(res.stdout ?? "").replace(/\r\n/g, "\n").split("\n")) {
    const line = rawLine.trimEnd();
    if (!line) {
      flush();
      continue;
    }
    if (line.startsWith("worktree ")) {
      flush();
      cur = {
        path: path.resolve(line.slice("worktree ".length)),
        head: null,
        branch: null,
        bare: false,
        detached: false
      };
      continue;
    }
    if (!cur) continue;
    if (line.startsWith("HEAD ")) {
      cur.head = line.slice("HEAD ".length).trim();
    } else if (line.startsWith("branch ")) {
      const ref = line.slice("branch ".length).trim();
      cur.branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
    } else if (line === "bare") {
      cur.bare = true;
    } else if (line === "detached") {
      cur.detached = true;
    }
  }
  flush();
  return entries;
}

/** Native, because only that turns a short Windows name (RUNNER~1) or another case into the one name that git gives too. */
export function realOrNull(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
}

/**
 * The worktree around `cwd`, the primary one, and every worktree folder that exists. All empty outside a repository.
 * git's list names the git folder, not the checkout, for a submodule or `--separate-git-dir`, so `root` is asked for separately.
 */
export function findTrees(cwd, env) {
  let listed;
  try {
    listed = listWorktrees(cwd, { env: { ...env, LC_ALL: "C" } }).map((w) => (w.bare ? null : realOrNull(w.path)));
  } catch (err) {
    if (/not a git repository/i.test(err?.message)) return { root: null, primary: null, trees: [] };
    // Any other git problem may hide a run
    fail("E_UPDATE_FAILED", {}, `Cannot check for active runs: ${err.message}`);
  }
  let root = null;
  try {
    root = realOrNull(resolveRun(cwd).repoRoot);
  } catch (err) {
    if (err?.code !== "E_NO_REPO") throw err; // the folder of a bare repository has no worktree of its own
  }
  return { root, primary: listed[0], trees: [...new Set([root, ...listed])].filter(Boolean) };
}

export function resolvePrimaryWorktree(repoRoot, gitOpts = {}) {
  const list = listWorktrees(repoRoot, gitOpts);
  return list.length > 0 ? list[0].path : path.resolve(repoRoot);
}

export function branchExists(repoRoot, branchName, gitOpts = {}) {
  const res = git(repoRoot, ["show-ref", "--verify", "--quiet", `refs/heads/${branchName}`], gitOpts);
  return !res.error && res.status === 0;
}

export function copyWorktreeFiles(primaryRoot, targetDir, copyFiles = [], fsImpl = fs) {
  const copied = [];
  const skipped = [];
  if (!Array.isArray(copyFiles) || copyFiles.length === 0) {
    return { copied, skipped };
  }
  const primaryReal = resolveRealPath(primaryRoot);
  const swarmReal = resolveRealPath(path.join(primaryReal, ".swarm"));

  for (const raw of copyFiles) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    const norm = toPosix(raw.trim());
    if (
      path.isAbsolute(raw) ||
      norm.startsWith("/") ||
      norm.split("/").includes("..") ||
      norm === ".swarm" ||
      norm.startsWith(".swarm/")
    ) {
      fail("E_PLAN_INVALID", { path: raw }, `worktree.copyFiles path must stay inside repo outside .swarm: ${raw}`);
    }
    const src = path.resolve(primaryReal, raw);
    let lst;
    try {
      lst = fsImpl.lstatSync(src);
    } catch (err) {
      if (err?.code === "ENOENT") {
        skipped.push(norm);
        continue;
      }
      throw err;
    }
    if (lst.isSymbolicLink() || !lst.isFile()) {
      fail("E_PLAN_INVALID", { path: raw }, `worktree.copyFiles entry must be a regular non-symlink file: ${raw}`);
    }
    const srcReal = resolveRealPath(src);
    if (relativeTo(srcReal, primaryReal) === null || relativeTo(srcReal, swarmReal) !== null) {
      fail("E_PLAN_INVALID", { path: raw }, `worktree.copyFiles entry escapes repo or enters .swarm: ${raw}`);
    }
    const dest = path.resolve(targetDir, raw);
    fsImpl.mkdirSync(path.dirname(dest), { recursive: true });
    fsImpl.copyFileSync(srcReal, dest);
    copied.push(norm);
  }
  return { copied, skipped };
}

export async function addWorktree(
  primaryRoot,
  { targetDir, branchName, baseRef, config = null, env = process.env, gitOpts = {}, fsImpl = fs }
) {
  const primaryReal = resolveRealPath(primaryRoot);
  const swarmReal = resolveRealPath(path.join(primaryReal, ".swarm"));
  const targetAbs = path.resolve(targetDir);
  const targetReal = resolveRealPath(targetAbs);

  if (relativeTo(targetReal, swarmReal) !== null) {
    fail("E_USAGE", { targetDir: targetAbs }, "Worktree target directory must not be inside .swarm/");
  }
  if (fsImpl.existsSync(targetAbs)) {
    fail("E_RUN_EXISTS", { targetDir: targetAbs }, `Worktree directory already exists: ${targetAbs}`);
  }
  if (isProtectedBranch(branchName, config)) {
    fail("E_BAD_BASE", { branch: branchName }, `Cannot create worktree on protected branch "${branchName}"`);
  }
  if (branchExists(primaryRoot, branchName, gitOpts)) {
    fail("E_RUN_EXISTS", { branch: branchName }, `Branch already exists: ${branchName}`);
  }

  fsImpl.mkdirSync(path.dirname(targetAbs), { recursive: true });
  const addRes = git(primaryRoot, ["worktree", "add", "-b", branchName, targetAbs, baseRef], gitOpts);
  if (addRes.error || addRes.status !== 0) {
    fail(
      "E_BAD_BASE",
      { targetDir: targetAbs, branch: branchName, baseRef },
      `git worktree add failed: ${String(addRes.stderr || addRes.error?.message || addRes.status).trim()}`
    );
  }

  try {
    const { copied, skipped } = copyWorktreeFiles(primaryRoot, targetAbs, config?.worktree?.copyFiles ?? [], fsImpl);
    let bootstrapRan = false;
    if (Array.isArray(config?.worktree?.bootstrap) && config.worktree.bootstrap.length > 0) {
      const timeoutSec = config.worktree.bootstrapTimeoutSec ?? 300;
      const timeoutMs = Math.min(timeoutSec * 1000, 2 ** 31 - 1);
      const bRes = await runArgv(config.worktree.bootstrap, {
        cwd: targetAbs,
        env,
        timeoutMs
      });
      if (bRes.exit !== 0 || bRes.timedOut) {
        fail(
          "E_BAD_BASE",
          { targetDir: targetAbs, exit: bRes.exit, timedOut: bRes.timedOut },
          `worktree.bootstrap failed (exit=${bRes.exit}, timedOut=${bRes.timedOut})`
        );
      }
      bootstrapRan = true;
    }
    return { path: targetAbs, branch: branchName, copied, skipped, bootstrapRan };
  } catch (err) {
    // Rollback created worktree and branch on bootstrap/copy failure
    try {
      git(primaryRoot, ["worktree", "remove", "--force", targetAbs], gitOpts);
    } catch {}
    try {
      git(primaryRoot, ["branch", "-D", branchName], gitOpts);
    } catch {}
    try {
      if (fsImpl.existsSync(targetAbs)) {
        fsImpl.rmSync(targetAbs, { recursive: true, force: true });
      }
    } catch {}
    throw err;
  }
}

export function removeWorktree(
  primaryRoot,
  targetDir,
  { deleteBranch = false, branchName = null, gitOpts = {}, fsImpl = fs } = {}
) {
  const targetAbs = path.resolve(targetDir);
  const activeRunFile = path.join(targetAbs, ".swarm", "current", "run.json");
  if (fsImpl.existsSync(activeRunFile)) {
    fail("E_RUN_EXISTS", { targetDir: targetAbs }, `Cannot remove worktree with active run: ${targetAbs}`);
  }
  if (fsImpl.existsSync(targetAbs) && !isClean(targetAbs, { excludeDirs: [".swarm"], ...gitOpts })) {
    fail("E_BAD_BASE", { targetDir: targetAbs }, `Cannot remove dirty worktree (uncommitted changes): ${targetAbs}`);
  }

  const rmRes = git(primaryRoot, ["worktree", "remove", targetAbs], gitOpts);
  if (rmRes.error || rmRes.status !== 0) {
    fail(
      "E_BAD_BASE",
      { targetDir: targetAbs },
      `git worktree remove failed: ${String(rmRes.stderr || rmRes.error?.message || rmRes.status).trim()}`
    );
  }

  let branchDeleted = false;
  if (deleteBranch && branchName && branchExists(primaryRoot, branchName, gitOpts)) {
    const delRes = git(primaryRoot, ["branch", "-d", branchName], gitOpts);
    if (delRes.error || delRes.status !== 0) {
      fail(
        "E_BAD_BASE",
        { branch: branchName },
        `Refused to delete unmerged branch "${branchName}": ${String(delRes.stderr || "").trim()}`
      );
    }
    branchDeleted = true;
  }

  return { removed: targetAbs, branchDeleted };
}

export function readCommittedJson(repoRoot, ref, relPosixPath, gitOpts = {}) {
  const res = git(repoRoot, ["show", `${ref}:${relPosixPath}`], gitOpts);
  if (res.error || res.status !== 0) return null;
  try {
    return JSON.parse(String(res.stdout ?? ""));
  } catch {
    return null;
  }
}

/** The text of a committed handover, "" when the branch has none. */
export function handoverOnBranch(repoRoot, branchName, handoverRelPosix, gitOpts = {}) {
  const res = git(repoRoot, ["show", `refs/heads/${branchName}:${handoverRelPosix}`], gitOpts);
  return res.error || res.status !== 0 ? "" : String(res.stdout ?? "");
}

const startsWith = (outcome) => (...args) => handoverOnBranch(...args).split("\n", 1)[0].trim() === outcome;
export const isPlanClosedOnBranch = startsWith("Outcome: closed");
export const isPlanParkedOnBranch = startsWith("Outcome: parked");

function parseMergeTreeConflicts(stdout) {
  const lines = String(stdout ?? "").replace(/\r\n/g, "\n").split("\n");
  const conflicts = [];
  // Format with --write-tree --name-only:
  // line 0: tree oid
  // subsequent non-empty lines before blank line: conflicted filenames
  for (let i = 1; i < lines.length; i++) {
    const l = lines[i].trim();
    if (!l) break;
    conflicts.push(l);
  }
  return conflicts;
}

/**
 * Read-only dry-run merge of all group branches into targetBranch using `git merge-tree --write-tree`.
 * Reads `entry.ref`, the full ref, because the bare `entry.branch` would mean a tag of the same name.
 * Also computes actual committed changed files per branch and detects any cross-plan file overlap.
 */
export function dryRunMergeGroup(repoRoot, targetBranch, entries, gitOpts = {}) {
  const filesByPlan = {};
  const fileOwners = new Map();
  const conflicts = [];

  // 1. Collect committed changed files per branch relative to merge-base with targetBranch
  for (const entry of entries) {
    const mbRes = git(repoRoot, ["merge-base", targetBranch, entry.ref], gitOpts);
    if (mbRes.error || mbRes.status !== 0) {
      fail("E_BAD_BASE", { branch: entry.branch, targetBranch }, `Cannot find merge-base for ${entry.branch}`);
    }
    const mergeBase = String(mbRes.stdout ?? "").trim();
    const diffRes = git(repoRoot, ["diff", "--name-only", "--no-renames", "-z", `${mergeBase}..${entry.ref}`], gitOpts);
    if (diffRes.error || diffRes.status !== 0) {
      fail("E_BAD_BASE", { branch: entry.branch }, `git diff failed for ${entry.branch}`);
    }
    const changed = String(diffRes.stdout ?? "")
      .split("\0")
      .filter(Boolean)
      .map((p) => toPosix(p))
      .sort();
    filesByPlan[entry.planId] = changed;
    for (const p of changed) {
      let set = fileOwners.get(p);
      if (!set) {
        set = [];
        fileOwners.set(p, set);
      }
      set.push(entry.planId);
    }
  }

  const overlaps = [];
  for (const [filePath, plans] of fileOwners.entries()) {
    if (plans.length >= 2) {
      overlaps.push({ path: filePath, plans: [...plans].sort() });
    }
  }
  overlaps.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  // 2. Fold branches sequentially via read-only `git merge-tree --write-tree --name-only`
  let accRef = targetBranch;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const args = ["merge-tree", "--write-tree", "--name-only"];
    if (i > 0) {
      const mbRes = git(repoRoot, ["merge-base", targetBranch, entry.ref], gitOpts);
      const mergeBase = String(mbRes.stdout ?? "").trim();
      args.push(`--merge-base=${mergeBase}`);
    }
    args.push(accRef, entry.ref);
    const mtRes = git(repoRoot, args, gitOpts);
    if (mtRes.error) {
      fail("E_BAD_BASE", { branch: entry.branch }, `git merge-tree failed: ${mtRes.error.message}`);
    }
    const firstLine = String(mtRes.stdout ?? "").replace(/\r\n/g, "\n").split("\n")[0]?.trim() ?? "";
    if (mtRes.status !== 0) {
      const paths = parseMergeTreeConflicts(mtRes.stdout);
      conflicts.push({
        planId: entry.planId,
        branch: entry.branch,
        paths: paths.length > 0 ? paths : ["(merge conflict)"]
      });
      // Still keep accRef as tree oid if emitted, or break if unusable
      if (/^[0-9a-f]{40}$/.test(firstLine)) {
        accRef = firstLine;
      } else {
        break;
      }
    } else if (/^[0-9a-f]{40}$/.test(firstLine)) {
      accRef = firstLine;
    }
  }

  return {
    clean: conflicts.length === 0 && overlaps.length === 0,
    conflicts,
    overlaps,
    filesByPlan
  };
}

/** Runs git and returns its output. Fails with a hint that says what to do next. */
export function gitOrFail(repoRoot, args, gitOpts = {}, okStatus = [0]) {
  const res = git(repoRoot, args, gitOpts);
  if (res.error || !okStatus.includes(res.status)) {
    const text = `git ${args.find((a) => !a.startsWith("-"))} failed: ${String(res.stderr || res.error?.message || res.stdout || "").trim().slice(-2000)}`;
    fail("E_INTERNAL", { hint: `${text}; repair it and run the same command again` }, text);
  }
  return String(res.stdout ?? "");
}

const zList = (text) => text.split("\0").filter(Boolean);

/**
 * Whether the worktree `dir` has a run of this plan, or had one: then an agent was there, whatever `opening` of the
 * baseline says. An archive that cannot be read counts as used.
 */
export function hadRun(dir, planId, fsImpl = fs) {
  const swarmDir = path.join(dir, ".swarm");
  if (fsImpl.existsSync(path.join(swarmDir, "current"))) return true;
  const archive = path.join(swarmDir, "archive");
  try {
    return fsImpl.readdirSync(archive).some((spec) =>
      fsImpl.readdirSync(path.join(archive, spec)).some((name) => {
        const id = JSON.parse(fsImpl.readFileSync(path.join(archive, spec, name, "run.json"), "utf8"))?.planId;
        return typeof id !== "string" || id === planId;
      })
    );
  } catch (err) {
    return !(err?.code === "ENOENT" && err.path === archive); // no archive at all
  }
}

/**
 * What `spec worktree open` finds for one member with `autonomy: "full"`: "missing", "kept" (left alone), or the
 * half-made rest of an `open` that was cut off, `{ entry }`. Refuses what is neither, because it may hold work.
 * `opening`: the baseline has the member there, so an `open` did not finish it, or could not note that it did.
 */
export function findMemberWorktree(primaryRoot, { planId, targetDir, branchName, opening, baseRef, gitOpts = {}, fsImpl = fs }) {
  const linked = listWorktrees(primaryRoot, gitOpts).slice(1); // never the primary checkout
  const target = resolveRealPath(path.resolve(targetDir));
  const entry = linked.find((w) => w.branch === branchName) ?? linked.find((w) => resolveRealPath(w.path) === target);
  const hasBranch = branchExists(primaryRoot, branchName, gitOpts);
  const dir = entry?.path ?? target;
  const there = fsImpl.existsSync(dir);
  if (!entry && !hasBranch && !there) return "missing";

  if (opening && !hadRun(dir, planId, fsImpl)) {
    const tips = [hasBranch ? `refs/heads/${branchName}` : null, /[1-9a-f]/.test(entry?.head ?? "") ? entry.head : null].filter(Boolean);
    const own = tips.length > 0 && gitOrFail(primaryRoot, ["rev-list", "-n1", ...tips, "--not", "HEAD", baseRef], gitOpts) !== "";
    // git notes a worktree right after it made the folder, so an unknown folder with files is not from `open`.
    if (!own && (entry || !there || fsImpl.readdirSync(dir).length === 0)) return { entry };
  }
  if (entry && there && hasBranch) return "kept";
  const text = there
    ? `Worktree directory already exists: ${dir}`
    : `Branch already exists: ${branchName}. It has no worktree and may hold work: ${entry ? "run git worktree prune, then " : ""}add one with git worktree add, or let a human delete the branch`;
  fail("E_RUN_EXISTS", { targetDir: dir, branch: branchName, hint: text }, text);
}

/** Removes what `findMemberWorktree` returned as half made. */
export function removeHalfMade(primaryRoot, { entry, targetDir, branchName, gitOpts = {}, fsImpl = fs }) {
  if (entry) {
    const args = ["worktree", "remove", "-f", "-f", entry.path];
    const res = git(primaryRoot, args, gitOpts);
    if (res.error || res.status !== 0) {
      // git refuses a folder whose .git file is missing, but not a missing folder.
      fsImpl.rmSync(entry.path, { recursive: true, force: true });
      gitOrFail(primaryRoot, args, gitOpts);
    }
  } else if (fsImpl.existsSync(targetDir)) {
    fsImpl.rmdirSync(targetDir); // empty
  }
  if (branchExists(primaryRoot, branchName, gitOpts)) gitOrFail(primaryRoot, ["branch", "-D", branchName], gitOpts);
}

/** The paths that a merge of `ref` into HEAD changes. */
function mergePaths(repoRoot, ref, gitOpts) {
  const tree = gitOrFail(repoRoot, ["merge-tree", "--write-tree", "HEAD", ref], gitOpts, [0, 1]).split("\n", 1)[0].trim(); // 1: conflicts
  return zList(gitOrFail(repoRoot, ["diff", "--name-only", "--no-renames", "-z", "HEAD", tree], gitOpts));
}

/**
 * Undoes the step in which `verify-merge --apply` was cut off (C-08): its paths go back to HEAD, and MERGE_HEAD goes.
 * Returns the changed paths that are not from that step; when there are any, nothing was undone.
 */
export function undoGroupMerge({ paths, gitOpts = {}, fs: fsImpl = fs }, baseline) {
  const { repoRoot, swarmDir } = paths;
  const swarm = `${path.basename(swarmDir)}/`;
  // The index too: a staged text can be missing in the working files.
  const changed = [...new Set([...changedPaths(repoRoot, "HEAD", gitOpts), ...zList(gitOrFail(repoRoot, ["diff", "--cached", "--name-only", "--no-renames", "-z", "HEAD"], gitOpts))])].filter((p) => !p.startsWith(swarm));
  if (changed.length > 0) {
    const spec = readCommittedJson(repoRoot, "HEAD", `${baseline.specDir}/spec.json`, gitOpts);
    const own = new Set([LESSONS_FILE]);
    for (const { id } of (spec?.plans ?? []).filter((p) => p.group === baseline.merging.group)) {
      const br = worktreeBranchFor(spec.id, id);
      const handover = `${baseline.specDir}/plans/${id}/handover.md`;
      if (Object.hasOwn(baseline.parked, id) || isPlanParkedOnBranch(repoRoot, br, handover, gitOpts)) own.add(handover);
      else if (isPlanClosedOnBranch(repoRoot, br, handover, gitOpts)) for (const p of mergePaths(repoRoot, `refs/heads/${br}`, gitOpts)) own.add(p);
    }
    const foreign = changed.filter((p) => !own.has(p));
    if (foreign.length > 0) return foreign;
  }

  gitOrFail(repoRoot, ["reset", "-q"], gitOpts); // removes MERGE_HEAD too, and works without one
  if (changed.length === 0) return [];
  const inHead = new Set(zList(gitOrFail(repoRoot, ["ls-tree", "-r", "--name-only", "-z", "HEAD"], gitOpts)));
  for (const p of changed.filter((p) => !inHead.has(p))) fsImpl.rmSync(path.join(repoRoot, p), { force: true });
  const restore = changed.filter((p) => inHead.has(p));
  if (restore.length > 0) {
    gitOrFail(repoRoot, ["--literal-pathspecs", "restore", "--source=HEAD", "--worktree", "--pathspec-from-file=-", "--pathspec-file-nul"], { ...gitOpts, input: restore.join("\0") });
  }
  return [];
}

/** Holds the commit from before a group merge until the tests pass. A ref, so every linked worktree sees it. Encoded, because git cannot keep both `feat` and `feat/x`. */
const unverifiedRef = (branchName) => `refs/swarm/unverified/${encodeURIComponent(branchName)}`;

function refCommand(repoRoot, args, gitOpts) {
  const res = git(repoRoot, args, gitOpts);
  if (res.error || res.status !== 0) {
    fail("E_INTERNAL", { command: `git ${args.join(" ")}` }, `Cannot read or write the record of the group merge: ${String(res.stderr || res.error?.message || "").trim()}`);
  }
  return String(res.stdout ?? "").trim();
}

const unverifiedBase = (repoRoot, branchName, gitOpts) =>
  refCommand(repoRoot, ["for-each-ref", "--format=%(objectname)", unverifiedRef(branchName)], gitOpts);

/** Call before the first merge. An older record stays, because its merge is still untested. */
export function markMergeUnverified(repoRoot, branchName, gitOpts = {}) {
  if (!unverifiedBase(repoRoot, branchName, gitOpts)) {
    refCommand(repoRoot, ["update-ref", unverifiedRef(branchName), `refs/heads/${branchName}`], gitOpts);
  }
}

export function clearMergeUnverified(repoRoot, branchName, gitOpts = {}) {
  refCommand(repoRoot, ["update-ref", "-d", unverifiedRef(branchName)], gitOpts);
}

/**
 * Refuses to build on a group merge whose tests failed or never finished. Checks every branch at that commit, so
 * `HEAD`, a SHA or a fresh copy of the branch is caught too. A record without group merges after it (reset branch) is harmless.
 */
export function assertMergeVerified(repoRoot, commitish, gitOpts = {}) {
  if (!refCommand(repoRoot, ["for-each-ref", "--count=1", "refs/swarm/unverified"], gitOpts)) return; // the usual case: one git call
  const res = git(repoRoot, ["rev-parse", "--verify", "--quiet", `${commitish}^{commit}`], gitOpts);
  if (res.error || res.status !== 0) return; // the caller's own checks report a bad base
  const sha = String(res.stdout).trim();
  const branches = refCommand(repoRoot, ["for-each-ref", "--format=%(refname)", `--points-at=${sha}`, "refs/heads"], gitOpts);
  for (const ref of branches.split(/\r?\n/).filter(Boolean)) {
    const name = ref.slice("refs/heads/".length);
    const base = unverifiedBase(repoRoot, name, gitOpts);
    if (!base || !refCommand(repoRoot, ["rev-list", "--merges", "-n1", "--fixed-strings", "--grep=merge(swarm): ", `${base}..${sha}`], gitOpts)) continue;
    fail(
      "E_MERGE_UNVERIFIED",
      { branch: name, beforeMerge: base, record: unverifiedRef(name) },
      `The tests after the last group merge into "${name}" failed or never finished. Run "d3n-swarm spec worktree verify-merge <specDir> --group <group> --apply" again: it repeats the tests. If they fail, a human must decide on the fix`
    );
  }
}

export function currentBranch(repoRoot, gitOpts = {}) {
  return gitBranch(repoRoot, gitOpts);
}

export { SwarmError };
