import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_FILE_BYTES,
  SwarmError,
  checkToken,
  envelope,
  exitFor,
  fail,
  parseFlags,
  planDirAbs,
  readJsonCapped
} from "./common.mjs";
import { snapshotPlan } from "./guards.mjs";
import { changesBetween, show } from "../config-edit.mjs";
import { confirmHuman } from "../human.mjs";
import { checkPlan, loadTestGlobs } from "../plancheck.mjs";
import { readRun, resolveRun, writeRun } from "../run.mjs";
import { loadSchemas, readConfig } from "../schema.mjs";

const DEFAULT_BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));

function parseArgs(args) {
  const { flags } = parseFlags(args, {
    value: ["--reason", "--token"],
    repeatable: ["--reset-task"],
    allowEmpty: ["--token"],
    maxPositionals: 0
  });

  const rawReason = flags.reason;
  if (typeof rawReason !== "string" || rawReason.trim().length === 0) {
    fail("E_USAGE", { missing: "--reason" }, "Missing or empty --reason option");
  }

  return {
    reason: rawReason.trim(),
    resetTasks: flags["reset-task"],
    token: flags.token,
    json: flags.json
  };
}

function compareCodePoint(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function makeReadCacheFs(fsImpl) {
  const lstatCache = new Map();
  const realpathCache = new Map();
  const readCache = new Map();

  function cached(map, key, fn) {
    if (map.has(key)) {
      const entry = map.get(key);
      if (!entry.ok) throw entry.err;
      return entry.val;
    }
    try {
      const val = fn();
      map.set(key, { ok: true, val });
      return val;
    } catch (err) {
      map.set(key, { ok: false, err });
      throw err;
    }
  }

  return {
    ...fsImpl,
    lstatSync(p, opts) {
      if (opts !== undefined) return fsImpl.lstatSync(p, opts);
      return cached(lstatCache, path.resolve(String(p)), () => fsImpl.lstatSync(p));
    },
    realpathSync(p, opts) {
      if (opts !== undefined) return fsImpl.realpathSync(p, opts);
      return cached(realpathCache, path.resolve(String(p)), () => fsImpl.realpathSync(p));
    },
    readFileSync(p, opts) {
      const isUtf8 = opts === "utf8" || opts === "utf-8";
      if (!isUtf8) return fsImpl.readFileSync(p, opts);
      return cached(readCache, path.resolve(String(p)), () => fsImpl.readFileSync(p, "utf8"));
    }
  };
}

// Hashes already-read plan bytes for a single-read amend; must stay identical to planFp (contract C-03).
function hashPlanContents(rawPlanJson, rawPlanMd, contractPaths, contractsMap) {
  const uniqueSorted = Array.from(new Set(contractPaths ?? [])).sort(compareCodePoint);
  const hash = crypto.createHash("sha256");
  hash.update(`${lf(rawPlanJson)}\0${lf(rawPlanMd)}`, "utf8");
  for (const cp of uniqueSorted) {
    hash.update(`\0${cp}\0${lf(contractsMap[cp])}`, "utf8");
  }
  return `sha256:${hash.digest("hex")}`;
}

function lf(s) {
  return String(s ?? "").replace(/\r\n/g, "\n");
}

function canonicalize(v) {
  if (Array.isArray(v)) {
    return v.map(canonicalize);
  }
  if (v !== null && typeof v === "object") {
    const out = {};
    for (const k of Object.keys(v).sort()) {
      if (v[k] !== undefined) {
        out[k] = canonicalize(v[k]);
      }
    }
    return out;
  }
  return v;
}

function canonical(v) {
  return JSON.stringify(canonicalize(v));
}

const byId = (list, valueOf) => Object.fromEntries((list ?? []).map((x) => [x.id, valueOf(x)]));

function listChanges(before, after, label) {
  const [a, b] = [before ?? [], after ?? []].map(canonicalize);
  const [aIds, bIds] = [a, b].map((list) => list.map((x) => x.id));
  // A repeated id (allowed for invariants) would hide an entry from a comparison by id.
  if ([aIds, bIds].some((ids) => new Set(ids).size < ids.length)) return changesBetween(a, b, label);
  const changes = changesBetween(byId(a, (x) => x), byId(b, (x) => x), label);
  const common = (ids, others) => canonical(ids.filter((id) => others.includes(id)));
  if (common(aIds, bIds) !== common(bIds, aIds)) changes.push(`${label}: order changed`);
  return changes;
}

// Keyed by task id, so moving a list to another task is a change too.
const packagesByTask = (plan) => byId((plan.tasks ?? []).filter((t) => t.packages), (t) => t.packages);

/** What needs a human in this amendment, one line per change; empty when nothing does. */
function riskyChanges(run, snapshot, planObj, newContracts) {
  const isMap = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  const oldPlan = isMap(snapshot) ? snapshotPlan(snapshot) : null;
  const amendedBefore = Array.isArray(run.amendments) && run.amendments.length > 0;
  const fpFits = typeof snapshot?.planFp === "string" ? snapshot.planFp === run.planFp : !amendedBefore;
  if (!oldPlan || !fpFits) {
    return [
      "the stored copy of the approved plan is missing or out of date, so the changes cannot be compared; read the whole plan",
      ...Object.entries(packagesByTask(planObj)).map(([id, list]) => `packages.${id} ${show(list)}`)
    ];
  }

  const between = (a, b, label) => changesBetween(canonicalize(a), canonicalize(b), label);
  const oldContracts = isMap(snapshot.contracts) ? snapshot.contracts : {};
  const oldList = oldPlan.contracts ?? [];
  return [
    ...listChanges(oldPlan.acs, planObj.acs, "acs"),
    ...between(packagesByTask(oldPlan), packagesByTask(planObj), "packages"),
    ...listChanges(oldPlan.invariants, planObj.invariants, "invariants"),
    ...between(oldPlan.reviews ?? ["spec", "quality"], planObj.reviews ?? ["spec", "quality"], "reviews"),
    ...between(oldPlan.verify, planObj.verify, "verify"),
    ...between(oldPlan.models, planObj.models, "models"),
    ...between(oldList, planObj.contracts ?? [], "contracts"),
    ...(planObj.contracts ?? [])
      .filter((cp) => oldList.includes(cp) && (!Object.hasOwn(oldContracts, cp) || lf(oldContracts[cp]) !== lf(newContracts[cp])))
      .map((cp) => `contract ${show(cp)}: content changed`)
  ];
}

function writeSnapshotAtomic(fsImpl, snapshotPath, snapshotObj) {
  const tmpPath = `${snapshotPath}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  const content = `${JSON.stringify(snapshotObj, null, 2)}\n`;
  try {
    const fd = fsImpl.openSync(tmpPath, "wx");
    try {
      fsImpl.writeFileSync(fd, content, "utf8");
      fsImpl.fsyncSync(fd);
    } finally {
      fsImpl.closeSync(fd);
    }
    fsImpl.renameSync(tmpPath, snapshotPath);
  } catch (err) {
    try {
      fsImpl.unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
}

export async function amend(args = [], ctx = {}) {
  const {
    cwd = process.cwd(),
    io,
    now = () => new Date(),
    bundleRoot = DEFAULT_BUNDLE_ROOT,
    fs: fsOverride,
    spawn
  } = ctx;
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  const gitOpts = spawn ? { spawn } : {};

  try {
    const { reason, resetTasks, token } = parseArgs(args);

    // Pre-checks in AC-7 order (exempt from E_PLAN_CHANGED)
    const paths = resolveRun(cwd, gitOpts);
    const { run } = readRun(paths, { bundleRoot });
    if (run.status === "PAUSED") {
      fail("E_PAUSED", {}, "Run is PAUSED");
    }

    // Re-validate current plan.json, plan.md, and referenced contracts (single-read via cache)
    const absPlanDir = planDirAbs(paths, run, fsImpl);
    const schemas = loadSchemas(bundleRoot);
    const testGlobs = loadTestGlobs(paths, { schemas, fs: fsImpl });
    const cachedFs = makeReadCacheFs(fsImpl);

    const checkRes = checkPlan(absPlanDir, { schemas, testGlobs, fs: cachedFs });
    if (checkRes.errors.some((e) => e.kind === "schema" || e.kind === "missing")) {
      fail("E_PLAN_INVALID", { errors: checkRes.errors }, "Plan validation failed");
    }

    const rawPlanJson = cachedFs.readFileSync(path.join(absPlanDir, "plan.json"), "utf8");
    const planObj = JSON.parse(rawPlanJson);

    const newIdSet = new Set(planObj.tasks.map((t) => t.id));
    for (const oldTask of run.tasks) {
      if (!newIdSet.has(oldTask.id) && oldTask.state !== "pending") {
        fail(
          "E_BAD_TASK_STATE",
          { task: oldTask.id, state: oldTask.state },
          "Cannot remove non-pending task"
        );
      }
    }

    if (checkRes.errors.length > 0) {
      fail("E_PLAN_INVALID", { errors: checkRes.errors }, "Plan validation failed");
    }

    const rawPlanMd = cachedFs.readFileSync(path.join(absPlanDir, "plan.md"), "utf8");

    const contractPaths = Array.isArray(planObj.contracts) ? planObj.contracts : [];
    const newContracts = {};
    if (contractPaths.length > 0) {
      const specReal = cachedFs.realpathSync(path.resolve(absPlanDir, "..", ".."));
      for (const cp of contractPaths) {
        const real = cachedFs.realpathSync(path.resolve(specReal, cp));
        try {
          newContracts[cp] = cachedFs.readFileSync(real, "utf8");
        } catch {
          fail(
            "E_PLAN_INVALID",
            { errors: [{ kind: "contract", path: cp, message: "contract file unreadable" }] },
            "Plan validation failed"
          );
        }
      }
    }

    const newFp = hashPlanContents(rawPlanJson, rawPlanMd, contractPaths, newContracts);

    // Risk detection against plan.snapshot.json
    const snapshotPath = path.join(paths.currentDir, "plan.snapshot.json");
    const snapshot = readJsonCapped(fsImpl, snapshotPath);
    const changes = riskyChanges(run, snapshot, planObj, newContracts);
    const isRisky = changes.length > 0;
    // Agents always pass the token; without it, someone at a terminal can confirm any amendment to reset the retry counts.
    const byHuman = isRisky || (token === undefined && io?.isTTY === true);

    // Approval
    if (byHuman) {
      const ok = await confirmHuman({
        expect: run.planId,
        io,
        prompt: `${
          isRisky ? `This amendment changes:\n${changes.map((c) => `  ${c}`).join("\n")}\n` : "Nothing in this amendment is risky.\n"
        }It also clears all reviews, which must run again, and resets the review and reopen counts.\n${
          resetTasks.length > 0 ? `It resets the retry counts of ${show(resetTasks)}.\n` : ""
        }Type ${run.planId} to confirm ${isRisky ? "risky " : ""}plan amend: `
      });
      if (!ok) {
        fail(
          "E_AMEND_NEEDS_HUMAN",
          { planId: run.planId, changes },
          "This plan amendment requires human TTY confirmation"
        );
      }
    } else {
      checkToken(run, token);
    }

    // Task merge by id
    const oldById = new Map(run.tasks.map((t) => [t.id, t]));

    const mergedTasks = planObj.tasks.map((pt) => {
      if (oldById.has(pt.id)) {
        const prev = oldById.get(pt.id);
        const merged = {
          id: pt.id,
          role: pt.role,
          globs: pt.globs,
          ...(pt.packages ? { packages: pt.packages } : {}),
          weight: pt.weight,
          deps: pt.deps ?? [],
          state: prev.state,
          attempts: prev.attempts,
          quotaRetries: prev.quotaRetries,
          model: prev.model,
          history: Array.isArray(prev.history) ? [...prev.history] : []
        };
        if (prev.reopens !== undefined) {
          merged.reopens = byHuman ? 0 : prev.reopens;
        }
        if (prev.effort !== undefined) {
          merged.effort = prev.effort;
        }
        if (prev.files !== undefined) {
          merged.files = prev.files;
        }
        if (prev.leftover !== undefined) {
          merged.leftover = prev.leftover;
        }
        return merged;
      }
      return {
        id: pt.id,
        role: pt.role,
        globs: pt.globs,
        ...(pt.packages ? { packages: pt.packages } : {}),
        weight: pt.weight,
        deps: pt.deps ?? [],
        state: "pending",
        attempts: 0,
        quotaRetries: 0,
        model: null,
        history: []
      };
    });

    // --reset-task handling
    const iso = now().toISOString();
    const resetIds = [];
    for (const tid of resetTasks) {
      const task = mergedTasks.find((t) => t.id === tid);
      if (!task) {
        fail("E_USAGE", { task: tid }, `Unknown task "${tid}"`);
      }
      if (task.state !== "blocked") {
        fail(
          "E_BAD_TASK_STATE",
          { task: tid, state: task.state },
          `Cannot reset task "${tid}" in state "${task.state}"; must be blocked`
        );
      }
      // Without a human, one reset per task and run.
      if (!byHuman && task.history.some((h) => h.event === "reset" && !h.human)) {
        fail("E_ATTEMPTS_EXHAUSTED", { task: tid }, `Task "${tid}" was already reset once without a human`);
      }
      task.state = "pending";
      task.attempts = 0;
      task.quotaRetries = 0;
      if (task.reopens !== undefined) task.reopens = 0;
      task.history = [...task.history, { at: iso, event: "reset", ...(byHuman ? { human: true } : {}) }];
      resetIds.push(tid);
    }

    const requiredReviews = planObj.reviews ?? ["spec", "quality"];
    const cfgRes = readConfig(paths, { schemas, fs: fsImpl });
    const configObj = cfgRes.status === "ok" ? cfgRes.config : null;
    const verifyCmd = planObj.verify?.test ?? configObj?.verify?.test ?? run.verifyCmd;

    const nextSnapshot = {
      planJson: rawPlanJson,
      planMd: rawPlanMd,
      contracts: newContracts,
      planFp: newFp
    };
    const snapshotBytes = Buffer.byteLength(`${JSON.stringify(nextSnapshot, null, 2)}\n`, "utf8");
    if (snapshotBytes > MAX_FILE_BYTES) {
      fail(
        "E_PLAN_INVALID",
        { errors: [{ path: "plan.snapshot.json", message: `plan.snapshot.json exceeds ${MAX_FILE_BYTES} bytes` }] },
        `Serialized plan.snapshot.json exceeds ${MAX_FILE_BYTES} bytes`
      );
    }

    // Writes in exact AC-7 order:
    // 1. writeRun
    const nextRun = {
      ...run,
      planFp: newFp,
      requiredReviews,
      verifyCmd,
      tasks: mergedTasks,
      // Kept for the retry count: once the plan changed, their planFp no longer fits, so close and the next review ignore the verdict.
      reviews: byHuman ? {} : run.reviews,
      // A result of another test command proves nothing about this one.
      verify: isRisky || canonical(verifyCmd) !== canonical(run.verifyCmd) ? null : (run.verify ?? null),
      amendments: [
        ...run.amendments,
        {
          at: iso,
          oldFp: run.planFp,
          newFp,
          reason,
          human: byHuman
        }
      ]
    };
    writeRun(paths, nextRun, run.rev, { bundleRoot });

    // 2. Atomically write plan.snapshot.json
    writeSnapshotAtomic(fsImpl, snapshotPath, nextSnapshot);

    return {
      exitCode: 0,
      result: envelope({
        planFp: newFp,
        human: byHuman,
        reset: resetIds
      })
    };
  } catch (err) {
    if (err instanceof SwarmError) {
      return { exitCode: exitFor(err.code), result: envelope(err) };
    }
    throw err;
  }
}
