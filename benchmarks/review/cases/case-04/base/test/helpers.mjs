import { verifyMerge } from "../src/verify-merge.mjs";

/** Runs verifyMerge for group "g"; returns its result, or the error code, with the number of merges done. */
export function run({ spec, specText = JSON.stringify(spec), config = null, branch = "feat/epic", human = false }) {
  let merges = 0;
  try {
    const result = verifyMerge({
      group: "g",
      branch,
      configText: config === null ? null : JSON.stringify(config),
      readCommitted: () => specText,
      confirmHuman: () => human,
      merge: () => merges++
    });
    return { ...result, merges };
  } catch (err) {
    if (!err.code) throw err;
    return { code: err.code, merges };
  }
}
