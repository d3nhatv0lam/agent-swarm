import { fail } from "./errors.mjs";
import { branchExists, git, gitOutput, isClean } from "./git.mjs";
import { isProtected } from "./protected.mjs";

// The commits of the dry run are never on a branch, so they need no real author.
const DRY_RUN_AUTHOR = ["-c", "user.name=dry-run", "-c", "user.email=dry-run@localhost"];

/** Merges the branches one after the other in memory. A branch with a conflict is left out of the later merges. */
function findConflicts(repo, into, branches) {
  const conflicts = [];
  let ours = `refs/heads/${into}`;
  for (const branch of branches) {
    const theirs = `refs/heads/${branch}`;
    const { status, stdout, stderr } = git(repo, ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", ours, theirs]);
    if (status !== 0 && status !== 1) fail("E_GIT", `git merge-tree failed: ${stderr.trim()}`);
    const [tree, ...paths] = stdout.split("\0").filter(Boolean);
    if (status === 1) {
      conflicts.push({ branch, paths });
      continue;
    }
    // A commit, not only the tree: the next merge needs the history to find its merge base.
    ours = gitOutput(repo, [...DRY_RUN_AUTHOR, "commit-tree", tree, "-p", ours, "-p", theirs, "-m", "dry run"]).trim();
  }
  return conflicts;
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

/** Says whether `branches` can be merged into `into`. With `apply` it also merges them: all of them, or none. */
export function verifyMerge({ repo, config, into, branches, apply = false }) {
  if (apply) {
    if (isProtected(into, config)) fail("E_PUBLISH_BLOCKED", `${into} is a protected branch`);
    if (!isClean(repo)) fail("E_BAD_BASE", "the working tree has changes");
  }
  for (const branch of [into, ...branches]) {
    if (!branchExists(repo, branch)) fail("E_BAD_BASE", `no such branch: ${branch}`);
  }
  const conflicts = findConflicts(repo, into, branches);
  const result = { into, clean: conflicts.length === 0, conflicts };
  if (!apply) return result;

  if (!result.clean) fail("E_CONFLICT", `conflicts in ${conflicts.map(({ branch, paths }) => `${branch} (${paths.join(", ")})`).join(", ")}`);
  mergeAll(repo, branches);
  return { ...result, applied: true, merged: [...branches] };
}
