import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SwarmError, envelope, exitFor, fail, parseFlags } from "./common.mjs";
import { isFull, readBaseline } from "../baseline.mjs";
import { relativeTo, resolveRealPath } from "../glob.mjs";
import {
  checkPlan,
  checkSpec,
  loadTestGlobs,
  specIdErrors,
  specStatus as computeSpecStatus
} from "../plancheck.mjs";
import { readRun, resolveRun } from "../run.mjs";
import { loadSchemas, readConfig } from "../schema.mjs";
import { testCommandProblem } from "../test-command.mjs";
import { listWorktrees } from "../worktree.mjs";

const DEFAULT_BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));

function parseDirArg(args, label) {
  const { positionals } = parseFlags(args, { maxPositionals: 1 });
  const dir = positionals[0];
  if (!dir) {
    fail("E_USAGE", { missing: label }, `Missing required <${label}> argument`);
  }
  return dir;
}

export async function planCheck(args = [], ctx = {}) {
  const {
    cwd = process.cwd(),
    bundleRoot = DEFAULT_BUNDLE_ROOT,
    fs: fsOverride,
    spawn,
    env,
    platform
  } = ctx;
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  const gitOpts = spawn ? { spawn } : {};

  try {
    const rawPlanDir = parseDirArg(args, "planDir");
    const paths = resolveRun(cwd, gitOpts);
    const schemas = loadSchemas(bundleRoot);
    const testGlobs = loadTestGlobs(paths, { schemas, fs: fsImpl });
    const absPlanDir = path.resolve(cwd, rawPlanDir);

    const { planId, errors, warnings } = checkPlan(absPlanDir, {
      schemas,
      testGlobs,
      fs: fsImpl
    });
    errors.push(...specIdErrors(absPlanDir, fsImpl));

    if (errors.length > 0) {
      const allTestGlob = errors.every((e) => e.kind === "test-glob");
      const code = allTestGlob ? "E_TEST_GLOB_IN_BUILDER" : "E_PLAN_INVALID";
      fail(
        code,
        { planId, errors, warnings },
        allTestGlob ? "Builder task has test-shaped glob" : "Plan check failed"
      );
    }

    const planObj = JSON.parse(fsImpl.readFileSync(path.join(absPlanDir, "plan.json"), "utf8"));
    const { config } = readConfig(paths, { bundleRoot, schemas, fs: fsImpl });
    const problem = testCommandProblem({ planObj, config, repoRoot: paths.repoRoot, env, platform, fs: fsImpl });
    if (problem) warnings.push({ kind: "no-test-command", message: problem });

    return {
      exitCode: 0,
      result: envelope({ planId, warnings })
    };
  } catch (err) {
    if (err instanceof SwarmError) {
      return { exitCode: exitFor(err.code), result: envelope(err) };
    }
    throw err;
  }
}

/** The parked plans of the baseline, which only a spec with autonomy "full" has. */
function parkedPlans(ctx, specDir) {
  if (!isFull(readConfig(ctx.paths, { bundleRoot: ctx.bundleRoot, fs: ctx.fs }).config)) return [];
  if (relativeTo(resolveRealPath(specDir), resolveRealPath(ctx.paths.repoRoot)) === null) return [];
  return Object.keys(readBaseline(ctx, specDir)?.parked ?? {});
}

export async function specCheck(args = [], ctx = {}) {
  const {
    cwd = process.cwd(),
    bundleRoot = DEFAULT_BUNDLE_ROOT,
    fs: fsOverride,
    spawn
  } = ctx;
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  const gitOpts = spawn ? { spawn } : {};

  try {
    const rawSpecDir = parseDirArg(args, "specDir");
    const paths = resolveRun(cwd, gitOpts);
    const schemas = loadSchemas(bundleRoot);
    const testGlobs = loadTestGlobs(paths, { schemas, fs: fsImpl });
    const absSpecDir = path.resolve(cwd, rawSpecDir);

    const { specId, errors, plans, warnings } = checkSpec(absSpecDir, {
      schemas,
      testGlobs,
      fs: fsImpl,
      parked: parkedPlans({ paths, bundleRoot, fs: fsImpl, gitOpts }, absSpecDir)
    });

    const allErrors = [...errors, ...plans.flatMap((p) => p.errors ?? [])];
    if (allErrors.length > 0) {
      const allTestGlob = allErrors.every((e) => e.kind === "test-glob");
      const code = allTestGlob ? "E_TEST_GLOB_IN_BUILDER" : "E_PLAN_INVALID";
      fail(
        code,
        { specId, errors, plans },
        allTestGlob ? "Builder task has test-shaped glob" : "Spec check failed"
      );
    }

    return {
      exitCode: 0,
      result: envelope({ specId, plans, warnings })
    };
  } catch (err) {
    if (err instanceof SwarmError) {
      return { exitCode: exitFor(err.code), result: envelope(err) };
    }
    throw err;
  }
}

function hasLinkedWorktrees(repoRoot, fsImpl) {
  try {
    const dotGit = path.join(repoRoot, ".git");
    const st = fsImpl.lstatSync(dotGit);
    if (st.isFile()) return true;
    if (!st.isDirectory()) return false;
    const wtDir = path.join(dotGit, "worktrees");
    const entries = fsImpl.readdirSync(wtDir);
    return entries.length > 0;
  } catch {
    return false;
  }
}

export async function specStatus(args = [], ctx = {}) {
  const {
    cwd = process.cwd(),
    bundleRoot = DEFAULT_BUNDLE_ROOT,
    fs: fsOverride,
    spawn
  } = ctx;
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  const gitOpts = spawn ? { spawn } : {};

  try {
    const rawSpecDir = parseDirArg(args, "specDir");
    const paths = resolveRun(cwd, gitOpts);
    const schemas = loadSchemas(bundleRoot);
    const testGlobs = loadTestGlobs(paths, { schemas, fs: fsImpl });
    const absSpecDir = path.resolve(cwd, rawSpecDir);

    let run = null;
    try {
      ({ run } = readRun(paths, { bundleRoot }));
    } catch (err) {
      if (err instanceof SwarmError) {
        if (err.code === "E_NO_RUN") {
          run = null;
        } else if (err.code === "E_STATE_CORRUPT") {
          run = { corrupt: true };
        } else {
          throw err;
        }
      } else {
        throw err;
      }
    }

    const runs = [];
    if (hasLinkedWorktrees(paths.repoRoot, fsImpl)) {
      try {
        const wts = listWorktrees(paths.repoRoot, gitOpts);
        for (const wt of wts) {
          if (!wt?.path || path.resolve(wt.path) === path.resolve(paths.repoRoot)) continue;
          try {
            const wtPaths = resolveRun(wt.path, gitOpts);
            const { run: wtRun } = readRun(wtPaths, { bundleRoot });
            runs.push({
              specId: wtRun.specId,
              planId: wtRun.planId,
              status: wtRun.status,
              worktree: wt.path,
              branch: wt.branch ?? wtRun.branch ?? null
            });
          } catch {}
        }
      } catch {}
    }

    const statusObj = computeSpecStatus(absSpecDir, {
      schemas,
      testGlobs,
      fs: fsImpl,
      run,
      runs,
      parked: parkedPlans({ paths, bundleRoot, fs: fsImpl, gitOpts }, absSpecDir)
    });

    return {
      exitCode: 0,
      result: envelope(statusObj)
    };
  } catch (err) {
    if (err instanceof SwarmError) {
      return { exitCode: exitFor(err.code), result: envelope(err) };
    }
    throw err;
  }
}
