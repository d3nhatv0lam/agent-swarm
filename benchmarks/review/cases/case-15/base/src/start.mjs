import { fail } from "./errors.mjs";
import { currentBranch, gitOutput } from "./git.mjs";
import { isProtected } from "./protected.mjs";

/** Checks that work can start here and returns the commit it starts from. */
export function start({ repo, config, runId }) {
  const branch = currentBranch(repo);
  if (branch === null) fail("E_BAD_BASE", "cannot start on a detached HEAD");
  if (isProtected(branch, config)) fail("E_BAD_BASE", `cannot start on the protected branch ${branch}`);
  return { runId, base: gitOutput(repo, ["rev-parse", "--verify", "HEAD"]).trim() };
}
