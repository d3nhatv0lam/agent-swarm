import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MAX_FILE_BYTES, SwarmError, envelope, exitFor, fail } from "./common.mjs";
import { head, planFp } from "../git.mjs";
import { readRun, resolveRun } from "../run.mjs";

const DEFAULT_BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));

function parseArgs(args) {
  let json = false;
  for (const arg of args) {
    if (arg === "--json") {
      json = true;
    } else {
      fail("E_USAGE", { arg }, `Unknown argument: ${arg}`);
    }
  }
  return { json };
}

function readJsonCapped(fsImpl, filePath) {
  let st;
  try {
    st = fsImpl.lstatSync(filePath);
  } catch {
    return null;
  }
  if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_FILE_BYTES) {
    return null;
  }
  try {
    return JSON.parse(fsImpl.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function readContractPaths(paths, planDirAbs, fsImpl) {
  const snapshot = readJsonCapped(fsImpl, path.join(paths.currentDir, "plan.snapshot.json"));
  if (snapshot && typeof snapshot.contracts === "object" && snapshot.contracts !== null) {
    return Object.keys(snapshot.contracts);
  }
  const planObj = readJsonCapped(fsImpl, path.join(planDirAbs, "plan.json"));
  if (planObj && Array.isArray(planObj.contracts)) {
    return planObj.contracts;
  }
  return [];
}

export async function run(args = [], ctx = {}) {
  const {
    cwd = process.cwd(),
    bundleRoot = DEFAULT_BUNDLE_ROOT,
    fs: fsOverride,
    spawn
  } = ctx;
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  const gitOpts = spawn ? { spawn } : {};

  try {
    parseArgs(args);
    const paths = resolveRun(cwd, gitOpts);

    let runObj;
    try {
      ({ run: runObj } = readRun(paths, { bundleRoot }));
    } catch (err) {
      if (err instanceof SwarmError) {
        if (err.code === "E_NO_RUN") {
          return { exitCode: 0, result: envelope({ active: false }) };
        }
        if (err.code === "E_STATE_CORRUPT") {
          return {
            exitCode: 0,
            result: envelope({ active: true, corrupt: true, error: err.message })
          };
        }
      }
      throw err;
    }

    const headMoved = head(paths.repoRoot, gitOpts) !== runObj.base;
    const planDirAbs = path.join(paths.repoRoot, runObj.planDir);

    let planChanged = false;
    try {
      const contractPaths = readContractPaths(paths, planDirAbs, fsImpl);
      planChanged = planFp(planDirAbs, contractPaths) !== runObj.planFp;
    } catch (err) {
      if (err instanceof SwarmError && err.code === "E_PLAN_INVALID") {
        planChanged = true;
      } else {
        throw err;
      }
    }

    return {
      exitCode: 0,
      result: envelope({
        active: true,
        corrupt: false,
        status: runObj.status,
        runId: runObj.runId,
        planId: runObj.planId,
        ownerHarness: runObj.owner.harness,
        base: runObj.base,
        headMoved,
        planChanged,
        tasks: runObj.tasks.map((t) => ({
          id: t.id,
          state: t.state,
          attempts: t.attempts,
          quotaRetries: t.quotaRetries,
          model: t.model
        })),
        reviews: runObj.reviews
      })
    };
  } catch (err) {
    if (err instanceof SwarmError) {
      return { exitCode: exitFor(err.code), result: envelope(err) };
    }
    throw err;
  }
}
