#!/usr/bin/env node
/**
 * check-task: read-only validator for v2.2 task folders (C-01, C-02, C-03, C-11).
 * Usage: node scripts/check-task.mjs --task <repo-rel task folder> [--repo <dir>] [--json]
 * Exit: 0 READY · 2 TASK_NOT_READY · 1 usage / escaping path / nonexistent folder.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadAgents } from "./lib/agents.mjs";
import { relativeTo, toPosix } from "./lib/glob.mjs";
import {
  analyzePlan,
  DEFAULT_SINGLE_AGENT,
  extractScopePaths,
  globsOverlap,
  parsePlanMetadata,
  PLAN_ID_RE,
  resolvePlanPath,
  SECTIONS,
  splitSections,
  TASK_ID_RE
} from "./lib/plan.mjs";
import { resolveSwarmDir } from "./lib/state.mjs";

const DEFAULT_AGENTS_DIR = fileURLToPath(new URL("../agents", import.meta.url));
const VALID_LIFECYCLES = new Set(["DRAFT", "READY", "IN_PROGRESS", "COMPLETED", "ARCHIVED", "CANCELLED"]);
const VALID_PLAN_STATUSES = new Set(["DRAFT", "READY", "IN_PROGRESS", "CLOSED", "CANCELLED"]);
const CHECKED_STATUSES = new Set(["READY", "IN_PROGRESS"]);
const PIPE_SEP_RE = /^\s*\|[\s:|-]+\|?\s*$/;
const SCOPE_SECTION = SECTIONS.find((s) => s.key === "scope");

function stripBackticks(val) {
  const s = String(val ?? "").trim();
  const m = s.match(/^`([^`]*)`$/);
  return (m ? m[1] : s).trim();
}

function normalizeFolderRel(p) {
  return toPosix(stripBackticks(p)).replace(/^\.\//, "").replace(/\/+$/, "");
}

function parseHeaderKey(text, key) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^[ \\t*-]*\\**${escaped}\\**\\s*:\\**\\s*(.*?)\\s*$`, "i");
  let fence = null;
  for (const line of String(text ?? "").replace(/\r\n?/g, "\n").split("\n")) {
    const f = line.match(/^\s*(```|~~~)/);
    if (f) {
      fence = fence === f[1] ? null : fence ?? f[1];
      continue;
    }
    if (fence) continue;
    const m = line.match(re);
    if (m) return stripBackticks(m[1]);
  }
  return null;
}

function parsePlansTable(taskText) {
  const block = splitSections(taskText).find((b) => /^plans$/i.test(b.heading));
  if (!block) return [];
  const rows = [];
  let inBody = false;
  let fence = null;
  for (const line of block.lines) {
    const f = line.match(/^\s*(```|~~~)/);
    if (f) {
      fence = fence === f[1] ? null : fence ?? f[1];
      continue;
    }
    if (fence) continue;
    if (!/^\s*\|/.test(line)) {
      if (inBody && line.trim()) break;
      continue;
    }
    if (!inBody) {
      if (PIPE_SEP_RE.test(line)) inBody = true;
      continue;
    }
    const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
    if (cells.length < 2) continue;
    const planRel = stripBackticks(cells[0]);
    const status = stripBackticks(cells[1]);
    if (!planRel && !status) continue;
    rows.push({ planRel, status });
  }
  return rows;
}

function readRegularInside(parentReal, targetAbs) {
  const rel = relativeTo(targetAbs, parentReal);
  if (rel === null || rel === "") return null;
  let realFile;
  try {
    realFile = fs.realpathSync.native(targetAbs);
  } catch {
    return null;
  }
  if (relativeTo(realFile, parentReal) === null) return null;
  try {
    if (!fs.statSync(realFile).isFile()) return null;
    return fs.readFileSync(realFile, "utf8");
  } catch {
    return null;
  }
}

function findDependencyCycles(plans, byId) {
  const order = new Map(plans.map((p, idx) => [p.id, idx]));
  const color = new Map();
  const stack = [];
  const stackPos = new Map();
  const seen = new Set();
  const cycles = [];

  for (const start of plans) {
    if (color.get(start.id)) continue;
    color.set(start.id, 1);
    stack.push(start.id);
    stackPos.set(start.id, 0);
    const frames = [{ id: start.id, nextIdx: 0 }];

    while (frames.length > 0) {
      const top = frames[frames.length - 1];
      const deps = byId.get(top.id)?.dependsOn ?? [];
      if (top.nextIdx >= deps.length) {
        frames.pop();
        stack.pop();
        stackPos.delete(top.id);
        color.set(top.id, 2);
        continue;
      }
      const dep = deps[top.nextIdx++];
      if (!byId.has(dep)) continue;
      const c = color.get(dep) ?? 0;
      if (c === 0) {
        color.set(dep, 1);
        stackPos.set(dep, stack.length);
        stack.push(dep);
        frames.push({ id: dep, nextIdx: 0 });
      } else if (c === 1) {
        const rawCycle = stack.slice(stackPos.get(dep));
        let minPos = 0;
        for (let i = 1; i < rawCycle.length; i++) {
          if (order.get(rawCycle[i]) < order.get(rawCycle[minPos])) {
            minPos = i;
          }
        }
        const rotated = [...rawCycle.slice(minPos), ...rawCycle.slice(0, minPos)];
        const key = `${rotated.join(" -> ")} -> ${rotated[0]}`;
        if (!seen.has(key)) {
          seen.add(key);
          cycles.push(`dependency cycle: ${key}`);
        }
      }
    }
  }
  return cycles;
}

function loadSingleAgent(repoRoot) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(resolveSwarmDir(repoRoot), "swarm.config.json"), "utf8"));
    return { ...DEFAULT_SINGLE_AGENT, ...(cfg?.plan?.singleAgent ?? {}) };
  } catch {
    return DEFAULT_SINGLE_AGENT;
  }
}

/**
 * Validates a v2.2 task folder (read-only). Throws for escaping/nonexistent folders (CLI exit 1).
 * @returns {{ task: string, lifecycle: string|null, ready: boolean, missing: string[], plans: Array<{ id: string, path: string, status: string, dependsOn: string[], parallelGroup: string|null, ready: boolean }>, nextRunnable: string[] }}
 */
export function checkTask(repoRoot, taskRel, { roles = null, singleAgent = null } = {}) {
  const resolvedRoot = path.resolve(repoRoot);
  const cleanedTask = toPosix(stripBackticks(taskRel));
  if (!cleanedTask) {
    throw new Error("missing task folder path");
  }
  const resolvedTask = resolvePlanPath(resolvedRoot, cleanedTask);
  if (!resolvedTask) {
    throw new Error(`task "${taskRel}" escapes the repository`);
  }

  let realRoot;
  try {
    realRoot = fs.realpathSync.native(resolvedRoot);
  } catch {
    realRoot = resolvedRoot;
  }
  let realTask;
  try {
    realTask = fs.realpathSync.native(resolvedTask);
  } catch (err) {
    throw new Error(`task folder not found "${taskRel}": ${err.code ?? err.message}`);
  }
  const realRelTask = relativeTo(realTask, realRoot);
  if (realRelTask === null || realRelTask === "") {
    throw new Error(`task "${taskRel}" escapes the repository`);
  }
  let taskStat;
  try {
    taskStat = fs.statSync(realTask);
  } catch (err) {
    throw new Error(`cannot stat task folder "${taskRel}": ${err.code ?? err.message}`);
  }
  if (!taskStat.isDirectory()) {
    throw new Error(`task path "${taskRel}" is not a directory`);
  }

  const normTask = toPosix(relativeTo(resolvedTask, resolvedRoot));
  const folderName = path.posix.basename(normTask);
  const missing = [];

  if (!TASK_ID_RE.test(folderName)) {
    missing.push(`task folder name "${folderName}" does not match YYYY-MM-DD-slug`);
  }

  const taskText = readRegularInside(realTask, path.join(realTask, "TASK.md"));
  if (taskText === null) {
    missing.push("TASK.md not found");
    return {
      task: normTask,
      lifecycle: null,
      ready: false,
      missing,
      plans: [],
      nextRunnable: []
    };
  }

  const taskId = parseHeaderKey(taskText, "Task-Id");
  if (taskId !== folderName) {
    missing.push(`TASK.md Task-Id "${taskId ?? ""}" must equal folder name "${folderName}"`);
  }

  const lifecycle = parseHeaderKey(taskText, "Lifecycle");
  if (!lifecycle || !VALID_LIFECYCLES.has(lifecycle)) {
    missing.push(`TASK.md Lifecycle "${lifecycle ?? ""}" is not a C-02 value`);
  }

  const effectiveRoles = roles ?? loadAgents(DEFAULT_AGENTS_DIR);
  const effectiveSingleAgent = singleAgent ?? loadSingleAgent(resolvedRoot);
  const rows = parsePlansTable(taskText);
  const plans = [];
  const scopePathsById = new Map();

  for (const row of rows) {
    const normPlanRel = toPosix(row.planRel).replace(/^\.\//, "");
    const planId = path.posix.basename(normPlanRel, ".md");
    const repoPlanPath = path.posix.normalize(`${normTask}/${normPlanRel}`);

    if (!PLAN_ID_RE.test(planId)) {
      missing.push(`invalid plan id "${planId}"`);
    }
    if (!VALID_PLAN_STATUSES.has(row.status)) {
      missing.push(`plan ${planId}: invalid status "${row.status}"`);
    }

    const absPlan = path.resolve(realTask, normPlanRel);
    const planText = readRegularInside(realTask, absPlan);
    if (planText === null) {
      missing.push(`plan file not found: ${repoPlanPath}`);
      plans.push({
        id: planId,
        path: repoPlanPath,
        status: row.status,
        dependsOn: [],
        parallelGroup: null,
        ready: false
      });
      continue;
    }

    const meta = parsePlanMetadata(planText, { planId });
    if (meta.taskFolder !== null && normalizeFolderRel(meta.taskFolder) !== normTask) {
      missing.push(`plan ${planId}: Task-Folder "${meta.taskFolder}" does not match "${normTask}"`);
    }

    let planReady = row.status === "CLOSED";
    if (CHECKED_STATUSES.has(row.status)) {
      const analysis = analyzePlan(planText, {
        singleAgent: effectiveSingleAgent,
        roles: effectiveRoles,
        planId
      });
      planReady = analysis.ready;
      if (!analysis.ready) {
        missing.push(`plan ${planId}: not ready (${analysis.missing[0]})`);
      }
    }

    if (meta.parallelGroup !== null) {
      const scopeBlocks = splitSections(planText).filter(
        (b) => SCOPE_SECTION.match.test(b.heading) && !(SCOPE_SECTION.exclude && SCOPE_SECTION.exclude.test(b.heading))
      );
      scopePathsById.set(planId, extractScopePaths(scopeBlocks.flatMap((b) => b.lines)));
    }

    plans.push({
      id: planId,
      path: repoPlanPath,
      status: row.status,
      dependsOn: meta.dependsOn,
      parallelGroup: meta.parallelGroup,
      ready: planReady
    });
  }

  const byId = new Map();
  for (const p of plans) {
    if (!byId.has(p.id)) byId.set(p.id, p);
  }

  for (const p of plans) {
    for (const dep of p.dependsOn) {
      if (!byId.has(dep)) {
        missing.push(`unknown dependency "${dep}" in ${p.id}`);
      }
    }
  }

  missing.push(...findDependencyCycles(plans, byId));

  const groups = new Map();
  for (const p of plans) {
    if (!p.parallelGroup) continue;
    if (!groups.has(p.parallelGroup)) groups.set(p.parallelGroup, []);
    groups.get(p.parallelGroup).push(p);
  }

  for (const [group, members] of groups.entries()) {
    const memberIds = new Set(members.map((m) => m.id));
    for (const a of members) {
      for (const dep of a.dependsOn) {
        if (dep !== a.id && memberIds.has(dep)) {
          missing.push(`parallel group "${group}": ${a.id} depends on ${dep}`);
        }
      }
    }
    for (let i = 0; i < members.length; i++) {
      for (let j = i + 1; j < members.length; j++) {
        const a = members[i];
        const b = members[j];
        const pathsA = scopePathsById.get(a.id) ?? [];
        const pathsB = scopePathsById.get(b.id) ?? [];
        let foundOverlap = false;
        for (const globA of pathsA) {
          for (const globB of pathsB) {
            if (globsOverlap(globA, globB)) {
              missing.push(`parallel group "${group}": ${a.id} overlaps ${b.id} ("${globA}" vs "${globB}")`);
              foundOverlap = true;
              break;
            }
          }
          if (foundOverlap) break;
        }
      }
    }
  }

  const nextRunnable = plans
    .filter((p) => p.status === "READY" && p.dependsOn.every((dep) => byId.get(dep)?.status === "CLOSED"))
    .map((p) => p.id);

  return {
    task: normTask,
    lifecycle,
    ready: missing.length === 0,
    missing,
    plans,
    nextRunnable
  };
}

function parseArgs(argv) {
  let task = null;
  let repo = null;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") {
      json = true;
    } else if (arg === "--task") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) return { error: "Missing value for --task" };
      task = next;
      i++;
    } else if (arg === "--repo") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) return { error: "Missing value for --repo" };
      repo = next;
      i++;
    } else {
      return { error: `Unknown argument "${arg}"` };
    }
  }
  if (!task) return { error: "Missing required --task <repo-rel task folder>" };
  return { task, repo, json, error: null };
}

export function runCli(argv = process.argv.slice(2), { stdout = process.stdout, stderr = process.stderr } = {}) {
  const parsed = parseArgs(argv);
  if (parsed.error) {
    stderr.write(`Usage: check-task --task <repo-rel task folder> [--repo <dir>] [--json] (${parsed.error})\n`);
    return 1;
  }
  const repoRoot = path.resolve(parsed.repo ?? process.cwd());
  let result;
  try {
    result = checkTask(repoRoot, parsed.task, {
      roles: loadAgents(DEFAULT_AGENTS_DIR),
      singleAgent: loadSingleAgent(repoRoot)
    });
  } catch (err) {
    stderr.write(`[check-task] ${err.message}\n`);
    return 1;
  }
  if (parsed.json) {
    stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else if (result.ready) {
    stdout.write(
      `READY_TASK ${result.task} (lifecycle: ${result.lifecycle}, plans: ${result.plans.length}, nextRunnable: ${result.nextRunnable.join(", ") || "none"})\n`
    );
  } else {
    stdout.write(`TASK_NOT_READY ${result.task}\n${result.missing.map((m) => `  - ${m}`).join("\n")}\n`);
  }
  return result.ready ? 0 : 2;
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  process.exitCode = runCli();
}
