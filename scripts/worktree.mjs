#!/usr/bin/env node
/**
 * Optional isolated git worktree helper for parallel overlapping `code-agent` sub-lanes.
 * Manages `<mainRepoRoot>/.swarm/worktrees/<lane>` on branch `swarm/<lane>` using Node built-ins + `git`.
 *
 * Usage:
 *   node scripts/worktree.mjs create --lane <id> [--base <sha>] [--repo <dir>] [--json]
 *   node scripts/worktree.mjs list [--repo <dir>] [--json]
 *   node scripts/worktree.mjs cleanup --lane <id> [--force] [--repo <dir>] [--json]
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { relativeTo, toPosix } from "./lib/glob.mjs";
import { extractBaseCommit, resolveMainRepoRoot, resolveSwarmDir } from "./lib/state.mjs";

export const LANE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/i;

function runGit(cwd, args) {
  return spawnSync("git", ["-c", "core.quotepath=false", ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true
  });
}

function validateLaneId(lane) {
  if (typeof lane !== "string" || !LANE_ID_RE.test(lane)) {
    throw new Error(
      `Invalid lane "${lane ?? ""}". Expected 1-40 ASCII letters, digits, '_' or '-' starting with an alphanumeric character.`
    );
  }
  return lane;
}

function resolveGitMainRoot(repoRoot) {
  const start = path.resolve(repoRoot ?? process.cwd());
  const top = runGit(start, ["rev-parse", "--show-toplevel"]);
  if (top.status !== 0 || !top.stdout.trim()) {
    throw new Error(`Not a git repository: "${start}"`);
  }
  const toplevel = path.resolve(top.stdout.trim());
  const linkedMain = resolveMainRepoRoot(toplevel);
  return linkedMain ? path.resolve(linkedMain) : toplevel;
}

function assertRealDirectoryIfExists(dirPath, label) {
  let st;
  try {
    st = fs.lstatSync(dirPath);
  } catch {
    return;
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error(`Refusing to use "${label}" (${dirPath}): must be a real directory (symlinks are not allowed).`);
  }
}

function resolveWorktreeTarget(mainRepoRoot, lane) {
  validateLaneId(lane);
  const swarmDir = path.join(mainRepoRoot, ".swarm");
  const worktreesRoot = path.join(swarmDir, "worktrees");
  assertRealDirectoryIfExists(swarmDir, ".swarm");
  assertRealDirectoryIfExists(worktreesRoot, ".swarm/worktrees");
  const targetDir = path.resolve(worktreesRoot, lane);
  const rel = relativeTo(targetDir, worktreesRoot);
  if (!rel || rel !== lane || rel.includes("/") || rel.includes("..")) {
    throw new Error(`Worktree target "${targetDir}" escapes "${worktreesRoot}".`);
  }
  return { worktreesRoot, targetDir };
}

function resolveBaseSha(mainRepoRoot, explicitBase) {
  let rawBase = explicitBase ? String(explicitBase).trim() : null;
  if (rawBase && rawBase.startsWith("-")) {
    throw new Error(`Invalid base commit "${rawBase}": base ref cannot start with "-".`);
  }
  if (!rawBase) {
    const swarmDir = resolveSwarmDir(mainRepoRoot);
    try {
      const mem = fs.readFileSync(path.join(swarmDir, "SHARED_MEMORY.md"), "utf8");
      rawBase = extractBaseCommit(mem);
    } catch {}
  }
  const candidate = rawBase || "HEAD";
  if (candidate.startsWith("-")) {
    throw new Error(`Invalid base commit "${candidate}": base ref cannot start with "-".`);
  }
  const rev = runGit(mainRepoRoot, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${candidate}^{commit}`]);
  const sha = rev.status === 0 ? rev.stdout.trim().toLowerCase() : "";
  if (!sha || !/^[0-9a-f]{40,64}$/i.test(sha)) {
    throw new Error(`Cannot resolve base commit "${candidate}" in "${mainRepoRoot}".`);
  }
  return sha;
}

export function createWorktree({ repoRoot = process.cwd(), lane, base = null } = {}) {
  const mainRepoRoot = resolveGitMainRoot(repoRoot);
  const { worktreesRoot, targetDir } = resolveWorktreeTarget(mainRepoRoot, lane);
  if (fs.existsSync(targetDir)) {
    throw new Error(`Worktree path already exists: "${targetDir}"`);
  }
  const baseSha = resolveBaseSha(mainRepoRoot, base);
  const branch = `swarm/${lane}`;
  const branchCheck = runGit(mainRepoRoot, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
  if (branchCheck.status === 0) {
    throw new Error(`Branch "${branch}" already exists; clean up or choose another lane name.`);
  }

  fs.mkdirSync(worktreesRoot, { recursive: true });
  assertRealDirectoryIfExists(worktreesRoot, ".swarm/worktrees");
  const add = runGit(mainRepoRoot, ["worktree", "add", "-b", branch, "--", targetDir, baseSha]);
  if (add.status !== 0) {
    throw new Error(`git worktree add failed: ${(add.stderr || add.stdout || "").trim()}`);
  }
  return {
    lane,
    branch,
    path: targetDir,
    base: baseSha,
    mainRepoRoot
  };
}

export function listWorktrees({ repoRoot = process.cwd() } = {}) {
  const mainRepoRoot = resolveGitMainRoot(repoRoot);
  const worktreesRoot = path.join(mainRepoRoot, ".swarm", "worktrees");
  const realRoot = fs.existsSync(worktreesRoot)
    ? (() => {
        try {
          return fs.realpathSync.native(worktreesRoot);
        } catch {
          return worktreesRoot;
        }
      })()
    : worktreesRoot;

  const res = runGit(mainRepoRoot, ["worktree", "list", "--porcelain"]);
  if (res.status !== 0) {
    throw new Error(`git worktree list failed: ${(res.stderr || res.stdout || "").trim()}`);
  }

  const entries = [];
  const blocks = res.stdout.replace(/\r\n?/g, "\n").split("\n\n");
  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) continue;
    let wtPath = null;
    let head = null;
    let branch = null;
    let detached = false;
    for (const line of lines) {
      if (line.startsWith("worktree ")) wtPath = line.slice("worktree ".length).trim();
      else if (line.startsWith("HEAD ")) head = line.slice("HEAD ".length).trim();
      else if (line.startsWith("branch ")) branch = line.slice("branch ".length).trim().replace(/^refs\/heads\//, "");
      else if (line === "detached") detached = true;
    }
    if (!wtPath) continue;
    let realWt = path.resolve(wtPath);
    try {
      realWt = fs.realpathSync.native(wtPath);
    } catch {}
    const rel = relativeTo(realWt, realRoot) ?? relativeTo(path.resolve(wtPath), worktreesRoot);
    if (!rel || rel.includes("/")) continue;
    entries.push({
      lane: rel,
      path: path.resolve(wtPath),
      branch,
      head,
      detached
    });
  }
  return entries;
}

export function cleanupWorktree({ repoRoot = process.cwd(), lane, force = false } = {}) {
  const mainRepoRoot = resolveGitMainRoot(repoRoot);
  const { targetDir } = resolveWorktreeTarget(mainRepoRoot, lane);

  const existing = listWorktrees({ repoRoot: mainRepoRoot });
  const found = existing.find((e) => e.lane.toLowerCase() === lane.toLowerCase());
  const branch = found?.branch ?? `swarm/${lane}`;
  if (!found && !fs.existsSync(targetDir)) {
    throw new Error(`Worktree lane "${lane}" not found under "${path.join(mainRepoRoot, ".swarm", "worktrees")}".`);
  }

  const removeArgs = ["worktree", "remove", ...(force ? ["--force"] : []), "--", found ? found.path : targetDir];
  const rm = runGit(mainRepoRoot, removeArgs);
  if (rm.status !== 0) {
    throw new Error(`git worktree remove failed: ${(rm.stderr || rm.stdout || "").trim()}`);
  }

  runGit(mainRepoRoot, ["worktree", "prune"]);
  const hasBranch = runGit(mainRepoRoot, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).status === 0;
  let branchDeleted = false;
  if (hasBranch) {
    const br = runGit(mainRepoRoot, ["branch", force ? "-D" : "-d", "--", branch]);
    branchDeleted = br.status === 0;
  }
  return {
    lane,
    branch,
    path: found ? found.path : targetDir,
    removed: true,
    branchDeleted
  };
}

function parseArgs(argv) {
  const cmd = argv[0] ?? null;
  let lane = null;
  let base = null;
  let repo = null;
  let force = false;
  let json = false;
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") {
      json = true;
    } else if (arg === "--force") {
      force = true;
    } else if (arg === "--lane") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) return { error: "Missing value for --lane" };
      lane = next;
      i++;
    } else if (arg === "--base") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) return { error: "Missing value for --base" };
      base = next;
      i++;
    } else if (arg === "--repo") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) return { error: "Missing value for --repo" };
      repo = next;
      i++;
    } else {
      return { error: `Unknown argument "${arg}"` };
    }
  }
  if (!cmd || !["create", "list", "cleanup"].includes(cmd)) {
    return { error: `Unknown or missing subcommand "${cmd ?? ""}" (expected create | list | cleanup)` };
  }
  if ((cmd === "create" || cmd === "cleanup") && !lane) {
    return { error: `Missing required --lane <id> for "${cmd}"` };
  }
  return { cmd, lane, base, repo, force, json, error: null };
}

export function runWorktreeCli(argv = process.argv.slice(2), { stdout = process.stdout, stderr = process.stderr } = {}) {
  const parsed = parseArgs(argv);
  if (parsed.error) {
    stderr.write(
      `Usage: worktree <create|list|cleanup> [--lane <id>] [--base <sha>] [--repo <dir>] [--force] [--json] (${parsed.error})\n`
    );
    return 1;
  }
  const repoRoot = path.resolve(parsed.repo ?? process.cwd());
  try {
    if (parsed.cmd === "create") {
      const res = createWorktree({ repoRoot, lane: parsed.lane, base: parsed.base });
      if (parsed.json) {
        stdout.write(`${JSON.stringify(res, null, 2)}\n`);
      } else {
        stdout.write(`CREATED worktree ${res.lane} (${res.branch} @ ${res.base.slice(0, 12)}) -> ${toPosix(res.path)}\n`);
      }
      return 0;
    }
    if (parsed.cmd === "list") {
      const entries = listWorktrees({ repoRoot });
      if (parsed.json) {
        stdout.write(`${JSON.stringify(entries, null, 2)}\n`);
      } else if (entries.length === 0) {
        stdout.write("No active swarm worktrees.\n");
      } else {
        for (const e of entries) {
          stdout.write(`${e.lane}\t${e.branch ?? "(detached)"}\t${toPosix(e.path)}\n`);
        }
      }
      return 0;
    }
    if (parsed.cmd === "cleanup") {
      const res = cleanupWorktree({ repoRoot, lane: parsed.lane, force: parsed.force });
      if (parsed.json) {
        stdout.write(`${JSON.stringify(res, null, 2)}\n`);
      } else {
        stdout.write(`REMOVED worktree ${res.lane} (${res.branch})\n`);
      }
      return 0;
    }
    return 1;
  } catch (err) {
    stderr.write(`[worktree] ${err.message}\n`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  process.exitCode = runWorktreeCli();
}
