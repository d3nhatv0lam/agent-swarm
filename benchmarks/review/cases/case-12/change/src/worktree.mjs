import fs from "node:fs";
import path from "node:path";
import { fail } from "./errors.mjs";
import { branchExists, git, gitOutput } from "./git.mjs";
import { isProtected } from "./protected.mjs";

/** Like lstat, but null when there is nothing at `file`. */
function statOrNull(file) {
  try {
    return fs.lstatSync(file);
  } catch (err) {
    if (err.code === "ENOENT" || err.code === "ENOTDIR") return null;
    throw err;
  }
}

function isInside(file, folder) {
  const relative = path.relative(folder, file);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** The entries that exist. Refuses every entry that is not a regular file of the repository. */
function filesToCopy(repo, entries) {
  return entries.filter((entry) => {
    if (path.isAbsolute(entry) || entry.split(/[\\/]/).includes("..")) fail("E_BAD_PATH", `not a path inside the repository: ${entry}`);
    // In a linked worktree, `.git` is a regular file that says which worktree it is.
    if (path.normalize(entry).split(path.sep)[0].toLowerCase() === ".git") fail("E_BAD_PATH", `belongs to git: ${entry}`);
    const source = path.join(repo, entry);
    const stat = statOrNull(source);
    if (stat === null) return false;
    if (!stat.isFile()) fail("E_BAD_PATH", `not a regular file: ${entry}`);
    if (!isInside(fs.realpathSync(source), fs.realpathSync(repo))) fail("E_BAD_PATH", `outside the repository: ${entry}`);
    return true;
  });
}

/** Follows no link in `target`: the commit may hold one that leads out of the new worktree. */
function copyInto(target, repo, entry) {
  const parts = path.normalize(entry).split(path.sep);
  const name = parts.pop();
  let folder = target;
  for (const part of parts) {
    folder = path.join(folder, part);
    const stat = statOrNull(folder);
    if (stat === null) fs.mkdirSync(folder);
    else if (!stat.isDirectory()) fail("E_COPY", `cannot copy ${entry}: ${folder} is not a folder`);
  }
  const file = path.join(folder, name);
  if (statOrNull(file)?.isFile() === false) fail("E_COPY", `cannot copy ${entry}: ${file} is not a regular file`);
  fs.copyFileSync(path.join(repo, entry), file);
}

/** Opens the new branch `name` at HEAD in the new folder `dir`. When that fails, it removes what it made. */
export function openWorktree({ repo, config, name, dir, copyFiles = [] }) {
  const target = path.resolve(dir);
  if (isProtected(name, config)) fail("E_BAD_BASE", `${name} is a protected branch`);
  if (branchExists(repo, name)) fail("E_BRANCH_EXISTS", `the branch ${name} exists`);
  if (statOrNull(target) !== null) fail("E_DIR_EXISTS", `${target} exists`);
  const files = filesToCopy(repo, copyFiles);
  // Git reads names such as `@{-1}` as another branch, so the name must come back unchanged.
  if (git(repo, ["check-ref-format", "--branch", name]).stdout.trim() !== name) fail("E_GIT", `not a branch name: ${name}`);

  const undo = [];
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.mkdirSync(target);
    undo.unshift(() => fs.rmSync(target, { recursive: true, force: true }));
    // The empty old value makes git refuse when someone else has just created the branch.
    gitOutput(repo, ["update-ref", `refs/heads/${name}`, "HEAD", ""]);
    undo.unshift(() => gitOutput(repo, ["update-ref", "-d", `refs/heads/${name}`]));
    gitOutput(repo, ["worktree", "add", target, name]);
    undo.unshift(() => gitOutput(repo, ["worktree", "remove", "--force", target]));
    for (const entry of files) copyInto(target, repo, entry);
  } catch (err) {
    for (const step of undo) {
      try {
        step();
      } catch (undoErr) {
        err.message += `; the rollback failed too: ${undoErr.message}`;
      }
    }
    throw err;
  }
  return { path: target, branch: name };
}
