import { fail } from "./errors.mjs";
import { branchExists, currentBranch, git, gitOutput, isClean } from "./git.mjs";

// The commits of the dry run are never on a branch, so they need no real author.
const DRY_RUN_AUTHOR = ["-c", "user.name=dry-run", "-c", "user.email=dry-run@localhost"];

/** Merges the branches one after the other in memory. Changes no ref and no file of the working tree. */
function assertNoConflict(repo, branches) {
  let ours = "HEAD";
  for (const branch of branches) {
    const theirs = `refs/heads/${branch}`;
    const { status, stdout, stderr } = git(repo, ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", ours, theirs]);
    const [tree, ...paths] = stdout.split("\0").filter(Boolean);
    if (status === 1) fail("E_CONFLICT", `${branch} conflicts in ${paths.join(", ")}`);
    if (status !== 0) fail("E_GIT", `git merge-tree failed: ${stderr.trim()}`);
    // A commit, not only the tree: the next merge needs the history to find its merge base.
    ours = gitOutput(repo, [...DRY_RUN_AUTHOR, "commit-tree", tree, "-p", ours, "-p", theirs, "-m", "dry run"]).trim();
  }
}

function mergeAll(repo, branches) {
  const first = gitOutput(repo, ["rev-parse", "--verify", "HEAD"]).trim();
  for (const branch of branches) {
    const merge = git(repo, ["merge", "--no-ff", "--no-edit", `refs/heads/${branch}`]);
    if (merge.status === 0) continue;
    // The tree was clean, so every untracked file is one that the failed merge wrote.
    const undone = [["reset", "--hard", first], ["clean", "-f", "-d"]].every((args) => git(repo, args).status === 0);
    const state = undone ? "nothing was merged" : `and going back failed too, the first commit was ${first}`;
    fail("E_MERGE_FAILED", `merging ${branch} failed, ${state}: ${merge.stderr.trim()}`);
  }
}

/** Merges all `branches` into the checked-out branch, or none of them. */
export function mergeGroup({ repo, config, branches }) {
  const into = currentBranch(repo);
  if (into === null) fail("E_BAD_BASE", "cannot merge on a detached HEAD");
  const protectedNames = new Set(["main", "master", config.defaultBranch, ...(config.publish?.protectedBranches ?? [])]);
  if (protectedNames.has(into)) fail("E_PUBLISH_BLOCKED", `${into} is a protected branch`);
  if (!isClean(repo)) fail("E_BAD_BASE", "the working tree has changes");
  for (const branch of branches) {
    if (!branchExists(repo, branch)) fail("E_BAD_BASE", `no such branch: ${branch}`);
  }
  assertNoConflict(repo, branches);
  mergeAll(repo, branches);
  return { into, merged: [...branches] };
}
