import { currentBranch } from "./git.mjs";
import { matchesGlob } from "./glob.mjs";

// Options of git itself that take the next word as their value.
const VALUE_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--attr-source"]);

const deny = (reason) => ({ verdict: "deny", reason });

function subcommandIndex(argv) {
  let i = 1;
  while (argv[i]?.startsWith("-")) i += VALUE_OPTIONS.has(argv[i]) ? 2 : 1;
  return i;
}

/** The branch that a refspec updates, or null when the text does not say it plainly. */
function targetOf(refspec) {
  const parts = refspec.replace(/^\+/, "").split(":");
  if (parts.length > 2) return null;
  const name = parts.at(-1).replace(/^refs\/heads\//, "");
  if (name === "" || name === "HEAD" || name === "@" || /^refs\/|[\s~^?*[\\]|\.\.|@\{/.test(name)) return null;
  // Git completes `heads/main` to `refs/heads/main`.
  return parts.at(-1).startsWith("heads/") ? null : name;
}

/** Decides about a command before it runs: null lets it pass. */
export function pushDecision(argv, { repo, config }) {
  if (argv[0] !== "git") return null;
  const at = subcommandIndex(argv);
  if (argv[at] !== "push") return null;
  if (at > 1) return deny("git push with options before `push` is not allowed");

  const words = argv.slice(2);
  const option = words.find((word) => word.startsWith("-"));
  if (option !== undefined) return deny(`git push with ${option} is not allowed`);

  const refspecs = words.slice(1);
  const targets = refspecs.length > 0 ? refspecs.map(targetOf) : [currentBranch(repo)];
  if (targets.includes(null)) return deny("cannot tell which branch this push updates");

  const patterns = ["main", "master", config.defaultBranch, ...(config.publish?.protectedBranches ?? [])];
  const blocked = targets.find((target) => patterns.some((pattern) => pattern && matchesGlob(target, pattern)));
  return blocked === undefined ? null : deny(`${blocked} is a protected branch`);
}
