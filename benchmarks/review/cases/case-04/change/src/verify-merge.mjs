import { fail, readConfig } from "./config.mjs";

function parseOrNull(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Merges the plan branches of one group into `branch`.
 * `readCommitted(branch, file)` returns the committed text, or null when the file is absent.
 */
export function verifyMerge({ group, branch, configText, readCommitted, confirmHuman, merge }) {
  const config = readConfig(configText);
  if ((config.protectedBranches ?? ["main"]).includes(branch)) fail("E_PUBLISH_BLOCKED", `refusing to merge into ${branch}`);

  // Read from the target branch, not the working copy, so an uncommitted edit cannot loosen the policy.
  const committedSpec = parseOrNull(readCommitted(branch, "spec.json"));
  // A spec that cannot be read stays manual; only a spec that sets no policy falls back to the config.
  const isSpec = committedSpec !== null && typeof committedSpec === "object" && !Array.isArray(committedSpec);
  const groupPolicy = committedSpec?.groups?.[group]?.merge;
  const rawPolicy = isSpec && groupPolicy === undefined ? config.autonomy : groupPolicy;
  const mergePolicy = rawPolicy === "auto" ? "auto" : "manual";

  if (mergePolicy === "manual" && !confirmHuman(`Merge group ${group} into ${branch}?`)) {
    fail("E_HUMAN_REQUIRED", "a human must confirm this merge");
  }
  merge(group, branch);
  return { applied: true, mergePolicy };
}
