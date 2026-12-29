import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { changedPaths, hashFileChunked, planFp } from "../git.mjs";
import { matchesAny, toPosix } from "../glob.mjs";
import { attribute, specDirOf } from "../perm.mjs";
import { loadTestGlobs } from "../plancheck.mjs";
import { readRun } from "../run.mjs";
import { SwarmError, checkToken, fail, planDirAbs, readJsonCapped } from "./common.mjs";

export function snapshotPlan(snapshot) {
  const raw = snapshot?.planJson;
  if (raw === undefined || raw === null) return null;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return typeof raw === "object" && !Array.isArray(raw) ? raw : null;
}

export function resolveContractPaths(absPlanDir, snapshot, fsImpl = fs) {
  const parsed = snapshotPlan(snapshot);
  if (Array.isArray(parsed?.contracts)) {
    return parsed.contracts;
  }
  if (
    snapshot?.contracts &&
    typeof snapshot.contracts === "object" &&
    !Array.isArray(snapshot.contracts)
  ) {
    return Object.keys(snapshot.contracts);
  }
  const planObj = readJsonCapped(fsImpl, path.join(absPlanDir, "plan.json"));
  return Array.isArray(planObj?.contracts) ? planObj.contracts : [];
}

/** Once `park` has begun, only `status`, `resume`, `abort` and `park` may touch the run. */
export function assertNotParking(run) {
  if (!run.parking) return;
  fail(
    "E_BAD_TASK_STATE",
    { parking: parkingInfo(run), hint: "parking this plan has begun: run d3n-swarm park --token <token> again to finish it (d3n-swarm resume returns a token)" },
    "Parking this plan has begun"
  );
}

/** `parking` in the results of `status` and `resume`. */
export const parkingInfo = (run) => (run.parking ? { at: run.parking.at, reason: run.parking.reason } : null);

export function loadActive(
  paths,
  token,
  { bundleRoot, fs: fsOverride, needToken = true, allowPaused = false, allowParking = false } = {}
) {
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  const { run } = readRun(paths, { bundleRoot });
  if (needToken) {
    checkToken(run, token);
  }
  if (!allowPaused && run.status === "PAUSED") {
    fail("E_PAUSED", {}, "Run is PAUSED");
  }
  if (!allowParking) assertNotParking(run);
  const snapshot = readJsonCapped(fsImpl, path.join(paths.currentDir, "plan.snapshot.json"));
  return { run, snapshot };
}

export function assertPlanUnchanged(paths, run, snapshot, { fs: fsOverride } = {}) {
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  const absPlanDir = planDirAbs(paths, run, fsImpl);
  const contractPaths = resolveContractPaths(absPlanDir, snapshot, fsImpl);

  let actual;
  try {
    actual = planFp(absPlanDir, contractPaths);
  } catch (err) {
    if (err instanceof SwarmError && err.code === "E_PLAN_INVALID") {
      fail(
        "E_PLAN_CHANGED",
        { expected: run.planFp, actual: null },
        "Plan files changed or became invalid"
      );
    }
    throw err;
  }

  if (actual !== run.planFp) {
    fail(
      "E_PLAN_CHANGED",
      { expected: run.planFp, actual },
      "Plan changed since run start; run d3n-swarm plan amend"
    );
  }
}

export function hashOf(repoRoot, { fs: fsOverride } = {}) {
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  return (rel) => {
    const abs = path.join(repoRoot, rel);
    let st;
    try {
      st = fsImpl.lstatSync(abs);
    } catch (err) {
      if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return null;
      throw err;
    }
    if (st.isSymbolicLink()) {
      let target;
      try {
        target = fsImpl.readlinkSync(abs);
      } catch (err) {
        if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return null;
        throw err;
      }
      return `sha256:${crypto.createHash("sha256").update(Buffer.from(target, "utf8")).digest("hex")}`;
    }
    if (st.isFile()) {
      const hex = hashFileChunked(abs, fsImpl);
      return hex === null ? null : `sha256:${hex}`;
    }
    return null;
  };
}

export function diffGate(paths, run, { fs: fsImpl, gitOpts = {}, schemas } = {}) {
  const swarmRel = toPosix(path.relative(paths.repoRoot, paths.swarmDir)).replace(/\/+$/, "");
  const changed = changedPaths(paths.repoRoot, run.base, gitOpts).filter(
    (p) => p !== swarmRel && !p.startsWith(`${swarmRel}/`)
  );
  const testGlobs = loadTestGlobs(paths, { schemas, fs: fsImpl });
  const hashFn = hashOf(paths.repoRoot, { fs: fsImpl });
  const { strays, byTask } = attribute(run, changed, {
    specDir: specDirOf(run),
    hashOf: hashFn,
    testGlobs
  });
  return { changed, strays, byTask, hashFn };
}

/** The review kinds that `close` asks for: those of the run, and `ui` when a changed path matches `uiGlobs`. */
export function requiredReviews(run, changed, config) {
  const kinds = [...run.requiredReviews];
  const uiGlobs = config?.uiGlobs;
  if (!Array.isArray(uiGlobs) || uiGlobs.length === 0 || kinds.includes("ui")) return kinds;
  const specRel = toPosix(specDirOf(run)).replace(/^\.\//, "").replace(/\/+$/, "");
  const inSpec = (p) => specRel && specRel !== "." && (p === specRel || p.startsWith(`${specRel}/`));
  return changed.some((p) => !inSpec(p) && matchesAny(p, uiGlobs)) ? [...kinds, "ui"] : kinds;
}

export function findTask(run, id) {
  const task = Array.isArray(run?.tasks) ? run.tasks.find((t) => t && t.id === id) : undefined;
  if (!task) {
    fail("E_USAGE", { task: id ?? null }, `Unknown task "${id}"`);
  }
  return task;
}
