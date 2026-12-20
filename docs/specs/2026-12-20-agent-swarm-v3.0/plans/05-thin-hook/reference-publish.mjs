/**
 * Reference for scripts/lib/publish.mjs (plan 05-thin-hook, Contracts section 4; ADR-0018 rev 2).
 * Decides one publish-type hit of inspect(): null (pass), "ask" or "deny", with a reason.
 */
import fs from "node:fs";
import path from "node:path";
import { MAX_FILE_BYTES } from "./cmd/common.mjs";
import { git } from "./git.mjs";
import { matchesGlob } from "./glob.mjs";
import { loadSchemas, validate } from "./schema.mjs";

export const UNKNOWN = "__UNKNOWN__";
const VALUE_OPTS = /^(-o|--push-option|--receive-pack|--exec)$/;
const FLAGS = /^(-[ufqvd]+|--(set-upstream|force|force-with-lease(=.*)?|force-if-includes|delete|quiet|verbose|progress|no-verify|atomic|porcelain|push-option=.*))$/;
const VERSION_TAG = /^(v?\d+\.\d+|v\d+$|tag$)/; // a tag push often starts a release

/** The config, {} when there is none, null when it cannot be trusted. */
export function readPublishConfig(paths, bundleRoot) {
  try {
    const st = fs.lstatSync(paths.configFile);
    if (!st.isFile() || st.size > MAX_FILE_BYTES) return null;
    const config = JSON.parse(fs.readFileSync(paths.configFile, "utf8"));
    const schemas = loadSchemas(bundleRoot);
    return validate(schemas["config.schema.json"], config, { schemas }).ok ? config : null;
  } catch (err) {
    return err?.code === "ENOENT" ? {} : null;
  }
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
 * @param {{group: string, argv: string[]}} hit group: optIn | publish | deploy
 * @param {{paths: object|null, cwd: string|null, env: object, bundleRoot: string|null, runExists: boolean, canAsk: boolean}} ctx
 * @returns {{verdict: "ask"|"deny", reason: string}|null}
 */
export function publishDecision({ group, argv, cd = ".", branch: moved }, { paths, cwd, env, bundleRoot, runExists, canAsk }) {
  const said = argv.join(" ").slice(0, 120);
  const deny = (why) => ({ verdict: "deny", reason: `[E_PUBLISH_BLOCKED] [Law #5] ${why}: ${said}` });
  if (group === "optIn") return deny("Agents may not set AGENT_SWARM_ALLOW_PUBLISH");
  if (runExists) return deny("Nothing is published during a run; close or abort it first");
  if (!paths || !fs.existsSync(paths.swarmDir)) return null; // the repo does not use the swarm
  if (env?.AGENT_SWARM_ALLOW_PUBLISH === "1") return null;
  const config = readPublishConfig(paths, bundleRoot);
  if (config?.publish?.mode === "allow") return null;
  if (group === "publish" && argv[0] === "git") {
    const guarded = [...(config?.publish?.protectedBranches ?? ["main", "master"]), config?.defaultBranch].filter(Boolean);
    const branch = () => {
      if (cd === null || moved === null) return null;
      if (moved?.sure) return moved.name;
      const dir = path.resolve(cwd ?? paths.repoRoot, cd);
      if (moved) return git(dir, ["show-ref", "--verify", "--quiet", "refs/heads/" + moved.name], { env }).status === 0 ? moved.name : null; // else a file or a new branch
      const r = git(dir, ["symbolic-ref", "--short", "-q", "HEAD"], { env });
      return r.status === 0 ? String(r.stdout).trim() : null;
    };
    const targets = [...pushTargets(argv, { branch })];
    if (config && targets.every((t) => t !== UNKNOWN && !guarded.some((g) => matchesGlob(t, g)))) return null;
  }
  if (canAsk) return { verdict: "ask", reason: `[E_PUBLISH_BLOCKED] [Law #5] Needs your confirmation: ${said}` };
  return deny('This tool cannot ask the human. Give them this command to run in their own terminal (or they set publish.mode "allow" in .swarm/config.json)');
}
