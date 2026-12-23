import fs from "node:fs";
import path from "node:path";
import { detectExistingInstall } from "../../install.mjs";
import { runNpm } from "../proc.mjs";
import { resolveRun } from "../run.mjs";
import { PACKAGE_NAME, compareSemver } from "../update-check.mjs";
import { listWorktrees } from "../worktree.mjs";
import { SwarmError, envelope, exitFor, fail, parseFlags } from "./common.mjs";

function realOrNull(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

/** The current folder, its repository root and every linked worktree, and which of them has a run. */
function lookAround(cwd) {
  let paths;
  try {
    paths = resolveRun(cwd);
  } catch (err) {
    if (err?.code === "E_NO_REPO") return { folders: [cwd] };
    throw err;
  }
  const roots = [paths.repoRoot, ...listWorktrees(paths.repoRoot).map((w) => w.path)];
  const current = path.relative(paths.repoRoot, paths.currentDir);
  return { folders: [cwd, ...roots], busy: roots.find((dir) => fs.existsSync(path.join(dir, current))) };
}

function update(args, ctx) {
  parseFlags(args);
  const must = (tool, argv, opts, what) => {
    const res = runNpm(tool, argv, { env: ctx.env, ...opts });
    if (res.error || res.status !== 0) {
      const why = String(res.stderr || res.error?.message || `exit ${res.status}`).trim();
      fail("E_UPDATE_FAILED", { command: [tool, ...argv].join(" ") }, `${what}: ${why}`);
    }
    return String(res.stdout ?? "").trim();
  };

  const { folders, busy } = lookAround(ctx.cwd);
  if (busy) fail("E_RUN_EXISTS", { path: busy }, `A run exists in ${busy}; close or abort it before updating`);

  const find = () => {
    for (const projectRoot of folders) {
      const local = detectExistingInstall({ projectRoot, preferredTarget: "local" });
      if (local) return { ...local, projectRoot };
    }
    return detectExistingInstall({ preferredTarget: "global" });
  };
  const install = find();
  if (!install) {
    fail("E_UPDATE_FAILED", {}, `No agent-swarm installation found. Install it first: npx ${PACKAGE_NAME}`);
  }

  const latest = must("npm", ["view", `${PACKAGE_NAME}@latest`, "version"], { capture: true }, "Cannot read the latest version from npm");
  if (compareSemver(latest, latest) !== 0) {
    fail("E_UPDATE_FAILED", { latest }, `npm returned an unexpected version: ${latest}`);
  }
  const isOlder = (version) => ![0, 1].includes(compareSemver(version, latest));
  const pkg = `${PACKAGE_NAME}@${latest}`;

  // With `npm install -g`, the d3n-swarm on PATH is npm's own copy, which the installer does not touch.
  const self = realOrNull(ctx.bundleRoot);
  const isNpmGlobal =
    /[\\/]node_modules[\\/]/.test(self ?? "") &&
    self === realOrNull(path.join(must("npm", ["root", "-g"], { capture: true }, "Cannot find npm's global folder"), PACKAGE_NAME));
  const cliVersion = isNpmGlobal ? JSON.parse(fs.readFileSync(path.join(self, "package.json"), "utf8")).version : null;
  const cliOld = isNpmGlobal && isOlder(cliVersion);
  if (cliOld) {
    must("npm", ["install", "-g", pkg], {}, "Cannot update the global npm package; hooks and skills were not changed");
  }

  let now = install;
  if (isOlder(install.version)) {
    const scope = install.target === "local" ? ["--local", "--project", install.projectRoot] : ["--global"];
    must("npx", ["--yes", pkg, "--update", ...scope], {}, "The installer failed");
    now = find();
    if (now?.version !== latest) {
      fail("E_UPDATE_FAILED", { expected: latest, actual: now?.version ?? null }, `The installer finished, but the installed version is ${now?.version ?? "unknown"}, not ${latest}`);
    }
  }

  const warnings = [];
  if (install.target === "local") {
    const other = detectExistingInstall({ preferredTarget: "global" });
    if (other && isOlder(other.version)) {
      warnings.push(`the global install is still ${other.version}; run d3n-swarm update outside this project to update it`);
    }
  }
  // An old local bundle that the installer moved no longer exists; the installer repoints its shim.
  if (!isNpmGlobal && self && fs.existsSync(self) && self !== realOrNull(now.dest)) {
    warnings.push(`this d3n-swarm runs from ${self}, which was not updated`);
  }
  return {
    updated: cliOld || now !== install,
    from: now === install && cliOld ? cliVersion : install.version,
    to: now.version,
    latest,
    target: now.target,
    dest: now.dest,
    harnesses: now.harnesses,
    warnings
  };
}

export function run(args, ctx) {
  try {
    return { exitCode: 0, result: { ok: true, ...update(args, ctx) } };
  } catch (err) {
    if (!(err instanceof SwarmError)) throw err;
    return { exitCode: exitFor(err.code), result: envelope(err) };
  }
}
