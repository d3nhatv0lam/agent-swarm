import fs from "node:fs";
import path from "node:path";
import { MAX_FILE_BYTES, fail } from "./cmd/common.mjs";
import { globToRegExp, toPosix } from "./glob.mjs";

const RUNNABLE_RES = [globToRegExp("**/*.test.*"), globToRegExp("**/*.spec.*")];

export function planAcIds(snapPlan) {
  const ids = Array.isArray(snapPlan?.acs)
    ? snapPlan.acs.map((a) => a?.id).filter((id) => typeof id === "string" && id.length > 0)
    : [];
  if (!snapPlan || ids.length === 0) {
    fail(
      "E_STATE_CORRUPT",
      { reason: "plan.snapshot.json missing or has no ACs" },
      "plan.snapshot.json is missing, corrupt, or has no ACs"
    );
  }
  return ids;
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compileAcRegexes(acIds = []) {
  return acIds.map((id) => ({ id, re: new RegExp(`\\b${escapeRegExp(id)}\\b`) }));
}

export function isBuilder(task) {
  return Boolean(task && task.role !== "test-agent" && Array.isArray(task.globs) && task.globs.length > 0);
}

export function splitTestFiles(changed = [], testGlobs = [], exists) {
  const testRes = testGlobs.map((g) => globToRegExp(g));
  const runnable = [];
  const support = [];
  const deleted = [];

  for (const rel of changed) {
    const posix = toPosix(rel);
    if (!testRes.some((re) => re.test(posix))) continue;
    if (!exists(rel)) {
      deleted.push(rel);
    } else if (RUNNABLE_RES.some((re) => re.test(posix))) {
      runnable.push(rel);
    } else {
      support.push(rel);
    }
  }

  return { runnable, support, deleted };
}

export function redChecked(runnable = [], acIds = [], read) {
  if (runnable.length === 0 || acIds.length === 0) return [];
  const regexes = compileAcRegexes(acIds);
  const selected = [];
  for (const rel of runnable) {
    const text = read(rel);
    if (typeof text !== "string") continue;
    if (regexes.some(({ re }) => re.test(text))) {
      selected.push(rel);
    }
  }
  return selected;
}

export function unreferencedAcs(acIds = [], files = [], read) {
  if (acIds.length === 0) return [];
  if (files.length === 0) return [...acIds];
  let remaining = compileAcRegexes(acIds);
  for (const rel of files) {
    if (remaining.length === 0) break;
    const text = read(rel);
    if (typeof text !== "string") continue;
    remaining = remaining.filter(({ re }) => !re.test(text));
  }
  return remaining.map(({ id }) => id);
}

export function readCapped(repoRoot, rel) {
  const full = path.resolve(repoRoot, rel);
  let st;
  try {
    st = fs.lstatSync(full);
  } catch {
    return null;
  }
  if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_FILE_BYTES) {
    return null;
  }
  try {
    return fs.readFileSync(full, "utf8");
  } catch {
    return null;
  }
}

export function latestEntry(run, mode) {
  const list = Array.isArray(run?.verify) ? run.verify : [];
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i]?.mode === mode) return list[i];
  }
  return null;
}

export function recordEntry(run, entry) {
  const list = Array.isArray(run?.verify) ? run.verify : [];
  return [...list.filter((e) => e?.mode !== entry.mode), entry];
}

export function checkGreen(run, fp) {
  const entry = latestEntry(run, "green");
  if (!entry) {
    return { code: "E_NO_EVIDENCE", details: { reason: "MISSING" } };
  }
  if (!entry.ok) {
    return { code: "E_NO_EVIDENCE", details: { reason: "NOT_OK" } };
  }
  if (entry.contentFp !== fp) {
    return {
      code: "E_NO_EVIDENCE",
      details: { reason: "STALE", expected: entry.contentFp, actual: fp }
    };
  }
  return null;
}

export function checkRed(run, redCheckedNow = []) {
  const entry = latestEntry(run, "red");
  if (!entry) {
    return { code: "E_RED_REQUIRED", details: { reason: "MISSING" } };
  }
  if (!entry.ok) {
    return { code: "E_RED_REQUIRED", details: { reason: "NOT_OK" } };
  }
  const prevSet = new Set(Array.isArray(entry.files) ? entry.files : []);
  const nowSet = new Set(redCheckedNow);
  const added = [...nowSet].filter((f) => !prevSet.has(f)).sort();
  const removed = [...prevSet].filter((f) => !nowSet.has(f)).sort();
  if (added.length > 0 || removed.length > 0) {
    return {
      code: "E_RED_REQUIRED",
      details: { reason: "FILES_CHANGED", added, removed }
    };
  }
  const tasks = Array.isArray(run?.tasks) ? run.tasks : [];
  if (tasks.some((t) => t?.role === "test-agent" && t?.state === "running")) {
    return { code: "E_RED_REQUIRED", details: { reason: "TEST_TASK_RUNNING" } };
  }
  return null;
}
