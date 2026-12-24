import { matchesGlob } from "./glob.mjs";

/** The names in the config are patterns, such as `release/*`. */
export function isProtected(branch, config) {
  const patterns = ["main", "master", config.defaultBranch, ...(config.publish?.protectedBranches ?? [])];
  return patterns.some((pattern) => pattern && matchesGlob(branch, pattern));
}
