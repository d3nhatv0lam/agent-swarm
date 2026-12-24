import { fail } from "./errors.mjs";
import { currentBranch, gitOutput, isClean } from "./git.mjs";
import { isProtected } from "./protected.mjs";

/** Checks that work can start here and returns the commit it starts from. */
export function start({ repo, config, runId }) {
  if (!isClean(repo)) fail("E_BAD_BASE", "cannot start on a working tree with changes");
  const branch = currentBranch(repo);
  if (branch === null) fail("E_BAD_BASE", "cannot start on a detached HEAD");
  if (isProtected(branch, config)) fail("E_BAD_BASE", `cannot start on the protected branch ${branch}`);
  return { runId, base: gitOutput(repo, ["rev-parse", "--verify", "HEAD"]).trim() };
}
