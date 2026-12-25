import path from "node:path";
import { fileURLToPath } from "node:url";
import { relativeTo, toPosix } from "../glob.mjs";
import { specDirOf } from "../perm.mjs";
import { resolveRun } from "../run.mjs";
import { roleSkills } from "../skills.mjs";
import { SwarmError, envelope, exitFor, fail, parseFlags } from "./common.mjs";
import { findTask, loadActive, snapshotPlan } from "./guards.mjs";

const DEFAULT_BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));

const RULES_BY_ROLE = {
  "test-agent": ["R-004", "R-011", "R-020", "R-021"],
  default: ["R-001", "R-004", "R-011", "R-020", "R-021"]
};

function compareCodePoint(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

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

function resolveTestFiles(run) {
  const files = new Set();
  for (const t of Array.isArray(run?.tasks) ? run.tasks : []) {
    if (!t || t.role !== "test-agent" || t.state !== "done") continue;
    if (!t.files || typeof t.files !== "object" || Array.isArray(t.files)) continue;
    for (const [rel, hash] of Object.entries(t.files)) {
      if (hash !== null) {
        files.add(rel);
      }
    }
  }
  return Array.from(files).sort(compareCodePoint);
}

export function extractContractNotes(planMd) {
  if (typeof planMd !== "string") return "";
  const lines = planMd.replace(/\r\n?/g, "\n").split("\n");
  const startIdx = lines.findIndex((line) => /^##\s+Contracts\s*$/i.test(line.trim()));
  if (startIdx === -1) return "";
  const body = [];
  for (let i = startIdx + 1; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i])) break;
    body.push(lines[i]);
  }
  return body.join("\n").trim();
}

function oneLine(val) {
  return String(val ?? "").replace(/\r?\n/g, " ").trim();
}

export function formatBrief(result) {
  const deps = Array.isArray(result?.deps) ? result.deps : [];
  const globs = Array.isArray(result?.globs) ? result.globs : [];
  const acs = Array.isArray(result?.acs) ? result.acs : [];
  const packages = Array.isArray(result?.packages) ? result.packages : [];
  const packageLines = packages.length
    ? [
        "## packages",
        ...packages.map((p) => `- ${oneLine(p)}`),
        `Install them from the repo root, spelled exactly like this, for example: npm install "${oneLine(packages[0])}". Nothing else may be installed.`,
        ""
      ]
    : [];
  const contracts = Array.isArray(result?.contracts) ? result.contracts : [];
  const testFiles = Array.isArray(result?.testFiles) ? result.testFiles : [];
  const contractNotes = typeof result?.contractNotes === "string" ? result.contractNotes.trim() : "";
  const rules = Array.isArray(result?.rules) ? result.rules : [];
  const skills = result?.skills && typeof result.skills === "object" ? result.skills : null;
  const skillLines = skills
    ? [
        "## skills",
        ...(typeof skills.note === "string" && skills.note ? [oneLine(skills.note)] : []),
        ...(Array.isArray(skills.read) ? skills.read.map((r) => `- ${oneLine(r)}`) : []),
        ...(Array.isArray(skills.missing)
          ? skills.missing.map((m) => `- ${oneLine(m?.path)} is missing: go on without it and list it under GAPS`)
          : []),
        ""
      ]
    : [];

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
    ...packageLines,
    "## acs",
    ...(acs.length ? acs.map((ac) => `- ${oneLine(ac?.id)}: ${oneLine(ac?.ears)}`) : ["(none)"]),
    "",
    "## contracts",
    ...(contracts.length ? contracts.map((c) => `- ${oneLine(c)}`) : ["(none)"]),
    "",
    "## contractNotes",
    ...(contractNotes ? [contractNotes] : ["(none)"]),
    "",
    "## testFiles",
    ...(testFiles.length ? testFiles.map((t) => `- ${oneLine(t)}`) : ["(none)"]),
    "",
    ...skillLines,
    "## exitRecord",
    oneLine(result?.exitRecord),
    "Create it with your file-writing or file-editing tool, never with a shell command (no `cat >`, `tee`, `touch` or heredoc), because a shell write there can be refused. Without such a tool, put the record in your final reply.",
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
    if (!planObj || !Array.isArray(planObj.acs) || planObj.acs.length === 0) {
      fail(
        "E_STATE_CORRUPT",
        { reason: "plan.snapshot.json missing or has no ACs" },
        "plan.snapshot.json is missing, corrupt, or has no ACs"
      );
    }
    const task = findTask(runObj, id);
    const taskAcIds = getTaskAcIds(task, planObj);
    const acs = resolveTaskAcs(taskAcIds, planObj);
    const contracts = resolveContracts(runObj, planObj);
    const contractNotes = extractContractNotes(snapshot?.planMd);
    const testFiles = resolveTestFiles(runObj);
    const skills = roleSkills(paths, task.role, { bundleRoot, fs: fsImpl });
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
        ...(task.packages ? { packages: [...task.packages] } : {}),
        acs,
        contracts,
        contractNotes,
        testFiles,
        ...(skills ? { skills } : {}),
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
