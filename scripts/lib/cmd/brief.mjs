import path from "node:path";
import { fileURLToPath } from "node:url";
import { latestEntry, planAcIds, readCapped, redChecked } from "../evidence.mjs";
import { relativeTo, toPosix } from "../glob.mjs";
import { specDirOf } from "../perm.mjs";
import { resolveRun } from "../run.mjs";
import { SwarmError, envelope, exitFor, fail, parseFlags } from "./common.mjs";
import { findTask, loadActive, snapshotPlan } from "./guards.mjs";

const DEFAULT_BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));

const RULES_BY_ROLE = {
  "test-agent": ["R-002", "R-003", "R-004", "R-011", "R-020", "R-021"],
  default: ["R-001", "R-004", "R-011", "R-020", "R-021"]
};

function parseBriefArgs(args = []) {
  const { positionals } = parseFlags(args, { maxPositionals: 1 });
  const id = positionals[0];
  if (!id) {
    fail("E_USAGE", { arg: "id" }, "Missing required task id");
  }
  return { id };
}

function getTaskAcIds(task, planObj) {
  if (Array.isArray(task?.acs)) return task.acs;
  const planTasks = Array.isArray(planObj?.tasks) ? planObj.tasks : [];
  const planTask = planTasks.find((t) => t && t.id === task?.id);
  return Array.isArray(planTask?.acs) ? planTask.acs : [];
}

function resolveTaskAcs(taskAcIds, planObj) {
  const allAcs = (Array.isArray(planObj?.acs) ? planObj.acs : []).map((ac) => ({
    id: ac?.id ?? "",
    ears: ac?.ears ?? ""
  }));
  if (taskAcIds.length === 0) return allAcs;
  const byId = new Map(allAcs.map((ac) => [ac.id, ac]));
  return taskAcIds.map((id) => byId.get(id) ?? { id, ears: "" });
}

function resolveContracts(run, planObj) {
  const specDir = specDirOf(run);
  const contracts = Array.isArray(planObj?.contracts) ? planObj.contracts : [];
  return contracts
    .filter((rel) => typeof rel === "string" && rel.length > 0)
    .map((rel) => toPosix(path.posix.join(specDir, toPosix(rel))));
}

function resolveRedTests(paths, run, taskAcIds) {
  const entry = latestEntry(run, "red");
  if (!entry) return { redStatus: "missing", redTests: [] };
  if (!entry.ok) return { redStatus: "failed", redTests: [] };

  const files = Array.isArray(entry.files) ? entry.files : [];
  if (taskAcIds.length === 0) {
    return { redStatus: "ok", redTests: [...files] };
  }
  const filtered = redChecked(files, taskAcIds, (rel) => readCapped(paths.repoRoot, rel));
  return { redStatus: "ok", redTests: filtered };
}

function oneLine(val) {
  return String(val ?? "").replace(/\r?\n/g, " ").trim();
}

export function formatBrief(result) {
  const deps = Array.isArray(result?.deps) ? result.deps : [];
  const globs = Array.isArray(result?.globs) ? result.globs : [];
  const acs = Array.isArray(result?.acs) ? result.acs : [];
  const contracts = Array.isArray(result?.contracts) ? result.contracts : [];
  const redTests = Array.isArray(result?.redTests) ? result.redTests : [];
  const rules = Array.isArray(result?.rules) ? result.rules : [];

  const lines = [
    `# Task Brief: ${oneLine(result?.task)}`,
    "",
    "## role",
    oneLine(result?.role),
    "",
    "## weight",
    oneLine(result?.weight),
    "",
    "## state",
    oneLine(result?.state),
    "",
    "## deps",
    ...(deps.length ? deps.map((d) => `- ${oneLine(d)}`) : ["(none)"]),
    "",
    "## globs",
    ...(globs.length ? globs.map((g) => `- ${oneLine(g)}`) : ["(none)"]),
    "",
    "## acs",
    ...(acs.length ? acs.map((ac) => `- ${oneLine(ac?.id)}: ${oneLine(ac?.ears)}`) : ["(none)"]),
    "",
    "## contracts",
    ...(contracts.length ? contracts.map((c) => `- ${oneLine(c)}`) : ["(none)"]),
    "",
    "## redStatus",
    oneLine(result?.redStatus),
    "",
    "## redTests",
    ...(redTests.length ? redTests.map((t) => `- ${oneLine(t)}`) : ["(none)"]),
    "",
    "## exitRecord",
    oneLine(result?.exitRecord),
    "",
    "## rules",
    ...(rules.length ? rules.map((r) => `- ${oneLine(r)}`) : ["(none)"]),
    ""
  ];
  return lines.join("\n");
}

export async function run(args = [], ctx = {}) {
  const {
    cwd = process.cwd(),
    bundleRoot = DEFAULT_BUNDLE_ROOT,
    fs: fsImpl,
    spawn
  } = ctx;
  const gitOpts = spawn ? { spawn } : {};

  try {
    const { id } = parseBriefArgs(args);
    const paths = resolveRun(cwd, gitOpts);
    const { run: runObj, snapshot } = loadActive(paths, null, {
      bundleRoot,
      fs: fsImpl,
      needToken: false,
      allowPaused: true
    });

    const planObj = snapshotPlan(snapshot);
    planAcIds(planObj);
    const task = findTask(runObj, id);
    const taskAcIds = getTaskAcIds(task, planObj);
    const acs = resolveTaskAcs(taskAcIds, planObj);
    const contracts = resolveContracts(runObj, planObj);
    const { redStatus, redTests } = resolveRedTests(paths, runObj, taskAcIds);
    const exitRecord = relativeTo(path.join(paths.currentDir, "tasks", task.id, "exit.md"), paths.repoRoot);
    const rules = Object.hasOwn(RULES_BY_ROLE, task.role)
      ? RULES_BY_ROLE[task.role]
      : RULES_BY_ROLE.default;

    return {
      exitCode: 0,
      result: envelope({
        task: task.id,
        role: task.role,
        weight: task.weight,
        state: task.state,
        deps: Array.isArray(task.deps) ? [...task.deps] : [],
        globs: Array.isArray(task.globs) ? [...task.globs] : [],
        acs,
        contracts,
        redTests,
        redStatus,
        exitRecord,
        rules
      })
    };
  } catch (err) {
    if (err instanceof SwarmError) {
      return { exitCode: exitFor(err.code), result: envelope(err) };
    }
    throw err;
  }
}
