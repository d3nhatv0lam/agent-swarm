import fs from "node:fs";
import path from "node:path";
import { detectExistingInstall, detectGlobalInstalls } from "../../install.mjs";
import { runNpm } from "../proc.mjs";
import { resolveRun, runDirOf } from "../run.mjs";
import { PACKAGE_NAME, compareSemver } from "../update-check.mjs";
import { listWorktrees } from "../worktree.mjs";
import { SwarmError, envelope, exitFor, fail, parseFlags } from "./common.mjs";

/** Native, because only that turns a short Windows name (RUNNER~1) or another case into the one name that git gives too. */
function realOrNull(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
}

/**
 * The worktree around `cwd`, the primary one, and every worktree folder that exists. All empty outside a repository.
 * git's list names the git folder, not the checkout, for a submodule or `--separate-git-dir`, so `root` is asked for separately.
 */
function findTrees(cwd, env) {
  let listed;
  try {
    listed = listWorktrees(cwd, { env: { ...env, LC_ALL: "C" } }).map((w) => (w.bare ? null : realOrNull(w.path)));
  } catch (err) {
    if (/not a git repository/i.test(err?.message)) return { root: null, primary: null, trees: [] };
    // Any other git problem may hide a run
    fail("E_UPDATE_FAILED", {}, `Cannot check for active runs: ${err.message}`);
  }
  let root = null;
  try {
    root = realOrNull(resolveRun(cwd).repoRoot);
  } catch (err) {
    if (err?.code !== "E_NO_REPO") throw err; // the folder of a bare repository has no worktree of its own
  }
  return { root, primary: listed[0], trees: [...new Set([root, ...listed])].filter(Boolean) };
}

/** `cwd` and its parents up to the root of its worktree. */
function foldersUpTo(root, cwd) {
  const folders = [cwd];
  while (root && folders.at(-1) !== root && path.dirname(folders.at(-1)) !== folders.at(-1)) folders.push(path.dirname(folders.at(-1)));
  return folders;
}

const localInstallAt = (projectRoot) => {
  const found = detectExistingInstall({ projectRoot, preferredTarget: "local" });
  return found && { ...found, projectRoot };
};
const versionOf = (root) => JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;

function update(args, ctx) {
  parseFlags(args);
  const must = (tool, argv, opts, what, advice = "") => {
    const res = runNpm(tool, argv, { env: ctx.env, ...opts });
    if (res.error || res.status !== 0) {
      const why = String(res.stderr || res.error?.message || `exit ${res.status}`).trim();
      fail("E_UPDATE_FAILED", { command: [tool, ...argv].join(" ") }, `${what}: ${why}${advice}`);
    }
    return String(res.stdout ?? "").trim();
  };

  const cwd = fs.realpathSync.native(ctx.cwd);
  const { root, primary, trees } = findTrees(cwd, ctx.env);
  const busy = trees.find((tree) => fs.existsSync(runDirOf(tree)));
  if (busy) fail("E_RUN_EXISTS", { path: busy }, `A run exists in ${busy}; close or abort it before updating`);

  const projects = new Set([...foldersUpTo(root, cwd), ...(primary ? [primary] : [])]);
  const installs = [...[...projects].map(localInstallAt).filter(Boolean), ...detectGlobalInstalls()];
  const self = realOrNull(ctx.bundleRoot);
  if (installs.length === 0) {
    fail("E_UPDATE_FAILED", {}, `No agent-swarm installation found here. Install it first: npx ${PACKAGE_NAME}. An installation made with --dest is updated by running the installer again with the same options`);
  }

  const latest = must("npm", ["view", `${PACKAGE_NAME}@latest`, "version"], { capture: true }, "Cannot read the latest version from npm");
  if (compareSemver(latest, latest) !== 0) {
    fail("E_UPDATE_FAILED", { latest }, `npm returned an unexpected version: ${latest}`);
  }
  const isNewer = (version) => compareSemver(version, latest) === 1;
  const isOlder = (version) => !isNewer(version) && compareSemver(version, latest) !== 0;
  const pkg = `${PACKAGE_NAME}@${latest}`;
  const updated = [];
  const done = () => {
    const dests = updated.filter((u) => u.to === latest).map((u) => u.dest);
    return dests.length > 0 ? ` Already updated: ${dests.join(", ")}.` : "";
  };

  // With `npm install -g`, the d3n-swarm on PATH is npm's own copy, which the installer does not touch.
  const isNpmGlobal =
    /[\\/]node_modules[\\/]/.test(self ?? "") &&
    self === realOrNull(path.join(must("npm", ["root", "-g"], { capture: true }, "Cannot find npm's global folder"), PACKAGE_NAME));
  if (isNpmGlobal && isOlder(versionOf(self))) {
    const from = versionOf(self);
    must("npm", ["install", "-g", pkg], {}, "Cannot update the global npm package; hooks and skills were not changed");
    if (versionOf(self) !== latest) {
      fail("E_UPDATE_FAILED", { expected: latest, actual: versionOf(self) }, `npm finished, but the global package is still ${versionOf(self)}; hooks and skills were not changed`);
    }
    updated.push({ target: "npm", dest: self, from, to: latest });
  }

  // Also when the version is current: an earlier update may have stopped after the bundle and before the hooks.
  for (const install of installs) {
    if (isNewer(install.version)) {
      updated.push({ target: install.target, dest: install.dest, from: install.version, to: install.version, harnesses: install.harnesses });
      continue;
    }
    const where = install.target === "local" ? ["--local", "--project", install.projectRoot, "--no-gitignore"] : ["--global", "--dest", install.dest];
    must("npx", ["--yes", pkg, "--update", ...where, "--harness", install.harnesses.join(",")], {}, `The installer failed for ${install.dest}`, `. Fix the problem above and run the update again.${done()}`);
    const now = install.target === "local" ? localInstallAt(install.projectRoot) : detectGlobalInstalls().find((g) => g.dest === install.dest);
    if (now?.version !== latest) {
      fail("E_UPDATE_FAILED", { expected: latest, actual: now?.version ?? null }, `The installer finished, but ${install.dest} has version ${now?.version ?? "unknown"}, not ${latest}.${done()}`);
    }
    updated.push({ target: now.target, dest: now.dest, from: install.version, to: latest, harnesses: now.harnesses });
  }

  const warnings = trees
    .filter((tree) => !projects.has(tree))
    .map(localInstallAt)
    .filter((other) => other && isOlder(other.version))
    .map((other) => `the local install of ${other.projectRoot} is still ${other.version}; run d3n-swarm update there`);
  // An old local bundle that the installer moved no longer exists; the installer repoints its shim.
  if (self && !isNpmGlobal && fs.existsSync(self) && !updated.some((u) => realOrNull(u.dest) === self)) {
    warnings.push(`this d3n-swarm runs from ${self}, which was not updated`);
  }
  return { latest, installs: updated, warnings };
}

export function run(args, ctx) {
  try {
    return { exitCode: 0, result: { ok: true, ...update(args, ctx) } };
  } catch (err) {
    if (!(err instanceof SwarmError)) throw err;
    return { exitCode: exitFor(err.code), result: envelope(err) };
  }
}
