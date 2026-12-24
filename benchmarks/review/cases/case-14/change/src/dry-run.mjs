import { fail } from "./errors.mjs";
import { branchExists, git, gitOutput } from "./git.mjs";

// The commits of the dry run are never on a branch, so they need no real author.
const DRY_RUN_AUTHOR = ["-c", "user.name=dry-run", "-c", "user.email=dry-run@localhost"];

/** Merges the plans one after the other in memory. A plan with a conflict is left out of the later merges. */
function findConflicts(repo, into, plans) {
  const conflicts = [];
  let ours = `refs/heads/${into}`;
  for (const { id, branch } of plans) {
    const theirs = `refs/heads/${branch}`;
    const { status, stdout, stderr } = git(repo, ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", ours, theirs]);
    if (status !== 0 && status !== 1) fail("E_GIT", `git merge-tree failed: ${stderr.trim()}`);
    const [tree, ...paths] = stdout.split("\0").filter(Boolean);
    if (status === 1) {
      conflicts.push({ id, paths: paths.sort() });
      continue;
    }
    // A commit, not only the tree: the next merge needs the history to find its merge base.
    ours = gitOutput(repo, [...DRY_RUN_AUTHOR, "commit-tree", tree, "-p", ours, "-p", theirs, "-m", "dry run"]).trim();
  }
  return conflicts;
}

/** The files that a branch changes, compared with the commit where it left `into`. */
function changedFiles(repo, into, branch) {
  const base = gitOutput(repo, ["merge-base", `refs/heads/${into}`, `refs/heads/${branch}`]).trim();
  return gitOutput(repo, ["diff", "--name-only", "-M", "-z", base, `refs/heads/${branch}`]).split("\0").filter(Boolean).sort();
}

/** The files that more than one plan changes. */
function findOverlaps(filesByPlan) {
  const owners = new Map();
  for (const [id, files] of Object.entries(filesByPlan)) {
    for (const file of files) owners.set(file, [...(owners.get(file) ?? []), id]);
  }
  return [...owners.keys()].sort().filter((file) => owners.get(file).length > 1).map((file) => ({ path: file, plans: owners.get(file).sort() }));
}

/** Says whether the plans can be merged into `into` and which files they share. Changes no ref and no file of the working tree. */
export function dryRun({ repo, into, plans }) {
  for (const branch of [into, ...plans.map((plan) => plan.branch)]) {
    if (!branchExists(repo, branch)) fail("E_BAD_BASE", `no such branch: ${branch}`);
  }
  const conflicts = findConflicts(repo, into, plans);
  const filesByPlan = Object.fromEntries(plans.map(({ id, branch }) => [id, changedFiles(repo, into, branch)]));
  const overlaps = findOverlaps(filesByPlan);
  return { clean: conflicts.length === 0 && overlaps.length === 0, conflicts, filesByPlan, overlaps };
}
