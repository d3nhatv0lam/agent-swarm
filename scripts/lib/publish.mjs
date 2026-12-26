/**
 * Publish-protection policy for the v3 hook (plan 05-thin-hook, Contracts section 4; ADR-0018 rev 2).
 * Decides one publish-type hit of inspect(): null (pass), "ask" or "deny", with a reason.
 */
import fs from "node:fs";
import { isFull } from "./baseline.mjs";
import { branch as gitBranch } from "./git.mjs";
import { matchesGlob } from "./glob.mjs";
import { readConfig } from "./schema.mjs";

export const UNKNOWN = "__UNKNOWN__";
const VALUE_OPTS = /^(-o|--push-option|--receive-pack|--exec)$/;
const FLAGS = /^(-[ufqvd]+|--(set-upstream|force|force-with-lease(=.*)?|force-if-includes|delete|quiet|verbose|progress|no-verify|atomic|porcelain|push-option=.*))$/;
const VERSION_TAG = /^(v?\d+\.\d+|v\d+$|tag$)/; // a tag push often starts a release

/** The config, {} when there is none, null when it cannot be trusted. */
export function readPublishConfig(paths, bundleRoot) {
  const res = readConfig(paths, { bundleRoot });
  if (res.status === "missing") return {};
  if (res.status === "ok") return res.config;
  return null;
}

/** Branch names a `git push` argv updates. UNKNOWN stands for anything that cannot be read from the text. */
export function pushTargets(argv, { branch }) {
  const unknown = new Set([UNKNOWN]);
  if (argv[1] !== "push") return unknown; // `git -C dir push`, `git subtree push`: another repo or form
  const words = [];
  for (let i = 2; i < argv.length; i++) {
    if (VALUE_OPTS.test(argv[i])) i++;
    else if (!argv[i].startsWith("-")) words.push(argv[i]);
    else if (!FLAGS.test(argv[i])) return unknown; // --all, --mirror, --tags, --repo, …
  }
  const specs = words.length > 1 ? words.slice(1) : ["HEAD"];
  const out = new Set();
  for (const spec of specs) {
    let to = spec.replace(/^\+/, "").split(":").pop();
    if (to === "HEAD" || to === "@") to = branch() ?? "";
    to = to.replace(/^(refs\/)?heads\//, "");
    out.add(!to || /[$*()`]/.test(to) || to.startsWith("refs/") || VERSION_TAG.test(to) ? UNKNOWN : to);
  }
  return out;
}

/**
 * @param {{group: string, argv: string[], moved?: boolean}} hit group: optIn | publish | release | deploy; "release" counts only with autonomy full
 * @param {{paths: object|null, cwd: string|null, env: object, bundleRoot: string|null, runExists: boolean, canAsk: boolean, branches?: Map<string, string|null>}} ctx
 * @returns {{verdict: "ask"|"deny", reason: string}|null}
 */
export function publishDecision({ group, argv, moved = false }, { paths, cwd, env, bundleRoot, runExists, canAsk, branches = new Map() }) {
  const said = argv.join(" ").slice(0, 120);
  const deny = (why) => ({ verdict: "deny", reason: `[E_PUBLISH_BLOCKED] [Law #5] ${why}: ${said}` });
  if (group === "optIn") return deny("Agents may not set AGENT_SWARM_ALLOW_PUBLISH");
  const config = paths && readPublishConfig(paths, bundleRoot);
  const full = isFull(config); // then "allow" counts as "pr-only"
  if (group === "release" && !full) return null;
  if (runExists) return deny("Nothing is published during a run; close or abort it first");
  if (!paths || env?.AGENT_SWARM_ALLOW_PUBLISH === "1") return null;
  // Without .swarm the repo does not use the swarm, unless it is a linked worktree of a primary checkout with full.
  if (!full && !fs.existsSync(paths.swarmDir)) return null;
  if (!full && config?.publish?.mode === "allow") return null;
  const onlyFinish = "With autonomy full only `d3n-swarm finish` merges and releases";
  if (group === "publish" && argv[0] === "git") {
    const guarded = [...(config?.publish?.protectedBranches ?? ["main", "master"]), config?.defaultBranch].filter(Boolean);
    const dir = cwd ?? paths.repoRoot;
    const branch = () => {
      if (moved) return null;
      if (!branches.has(dir)) branches.set(dir, gitBranch(dir, { env }));
      return branches.get(dir);
    };
    const targets = [...pushTargets(argv, { branch })];
    if (config && targets.every((t) => t !== UNKNOWN && !guarded.some((g) => matchesGlob(t, g)))) return null;
  }
  if (canAsk) return { verdict: "ask", reason: `[E_PUBLISH_BLOCKED] [Law #5] ${full ? `${onlyFinish}. ` : ""}Needs your confirmation: ${said}` };
  if (full) return deny(`This tool cannot ask the human. ${onlyFinish}`);
  return deny('This tool cannot ask the human. Give them this command to run in their own terminal (or they set publish.mode "allow" in .swarm/config.json)');
}
