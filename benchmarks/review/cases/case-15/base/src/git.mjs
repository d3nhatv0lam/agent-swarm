import { spawnSync } from "node:child_process";
import { fail } from "./errors.mjs";

// A calling git hook sets these for its own repository.
const CALLER_VARS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"];

/** Runs git without hooks and without the system config. The caller judges `status`. */
export function git(repo, args) {
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1" };
  for (const name of CALLER_VARS) delete env[name];
  const res = spawnSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd: repo, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (res.error) fail("E_GIT", `cannot run git: ${res.error.message}`);
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

/** What git printed, untrimmed. Any other status than 0 is an error. */
export function gitOutput(repo, args) {
  const { status, stdout, stderr } = git(repo, args);
  if (status !== 0) fail("E_GIT", `git ${args.join(" ")} failed: ${stderr.trim()}`);
  return stdout;
}

/** The name of the checked-out branch, or null on a detached HEAD. */
export function currentBranch(repo) {
  // Not --short: with a tag of the same name it prints `heads/<name>`.
  const { status, stdout, stderr } = git(repo, ["symbolic-ref", "--quiet", "HEAD"]);
  if (status === 1) return null;
  if (status !== 0) fail("E_GIT", `git symbolic-ref failed: ${stderr.trim()}`);
  return stdout.trim().replace(/^refs\/heads\//, "");
}

export function branchExists(repo, name) {
  const { status, stderr } = git(repo, ["show-ref", "--verify", "--quiet", `refs/heads/${name}`]);
  if (status !== 0 && status !== 1) fail("E_GIT", `git show-ref failed: ${stderr.trim()}`);
  return status === 0;
}

/** Untracked files count as changes, ignored files do not. */
export function isClean(repo) {
  return gitOutput(repo, ["status", "--porcelain", "-z", "--untracked-files=all"]) === "";
}
