import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SwarmError, envelope, exitFor, fail, parseFlags } from "./common.mjs";
import {
  checkPlan,
  checkSpec,
  loadTestGlobs,
  specStatus as computeSpecStatus
} from "../plancheck.mjs";
import { readRun, resolveRun } from "../run.mjs";
import { loadSchemas } from "../schema.mjs";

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
    spawn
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

    if (errors.length > 0) {
      const allTestGlob = errors.every((e) => e.kind === "test-glob");
      const code = allTestGlob ? "E_TEST_GLOB_IN_BUILDER" : "E_PLAN_INVALID";
      fail(
        code,
        { planId, errors, warnings },
        allTestGlob ? "Builder task has test-shaped glob" : "Plan check failed"
      );
    }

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

    const { specId, errors, plans } = checkSpec(absSpecDir, {
      schemas,
      testGlobs,
      fs: fsImpl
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
      result: envelope({ specId, plans })
    };
  } catch (err) {
    if (err instanceof SwarmError) {
      return { exitCode: exitFor(err.code), result: envelope(err) };
    }
    throw err;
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

    const statusObj = computeSpecStatus(absSpecDir, {
      schemas,
      testGlobs,
      fs: fsImpl,
      run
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
