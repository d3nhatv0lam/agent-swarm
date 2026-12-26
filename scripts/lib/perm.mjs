import path from "node:path";
import { matchesAny, relativeTo, resolveRealPath, toPosix } from "./glob.mjs";
import { normalizeRoleName } from "./normalize.mjs";

export const ROLE_TO_REVIEW_KIND = Object.freeze({
  "spec-reviewer": "spec",
  "quality-reviewer": "quality",
  "ui-agent": "ui",
  "security-agent": "security"
});

const WORKER_WRITE_ROLES = new Set([
  "code-agent",
  "test-agent",
  "docs-agent",
  "security-agent",
  "ui-agent"
]);

function compareCodePoint(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function hasWorkerRole(workerRoles, role) {
  if (!role || !workerRoles) return false;
  if (workerRoles instanceof Set) return workerRoles.has(role);
  if (Array.isArray(workerRoles)) return workerRoles.includes(role);
  if (typeof workerRoles === "object") return Object.hasOwn(workerRoles, role);
  return false;
}

export function specDirOf(run) {
  const norm = String(run?.planDir ?? "").replace(/\\/g, "/");
  return path.posix.dirname(path.posix.dirname(norm));
}

function validTaskForRole(run, role, rawTaskId) {
  if (typeof rawTaskId !== "string" || !rawTaskId || !role) return null;
  const tasks = Array.isArray(run?.tasks) ? run.tasks : [];
  return tasks.some((t) => t && t.id === rawTaskId && t.role === role) ? rawTaskId : null;
}

export function resolveV3Session(ctx, { run, sessions, env = {}, workerRoles } = {}) {
  let role = null;
  let sessionEntry = null;

  const sessMap = sessions?.sessions;
  if (
    ctx?.sessionId &&
    sessMap &&
    typeof sessMap === "object" &&
    Object.hasOwn(sessMap, ctx.sessionId)
  ) {
    sessionEntry = sessMap[ctx.sessionId];
  }

  const at = normalizeRoleName(ctx?.agentType);
  if (hasWorkerRole(workerRoles, at)) {
    role = at;
  } else if (sessionEntry) {
    const sr = normalizeRoleName(sessionEntry?.role);
    if (hasWorkerRole(workerRoles, sr)) role = sr;
  }

  const hasEnvRole = typeof env?.SWARM_ROLE === "string" && env.SWARM_ROLE.length > 0;
  if (!role && hasEnvRole) {
    const er = normalizeRoleName(env.SWARM_ROLE);
    if (hasWorkerRole(workerRoles, er)) role = er;
  }

  if (
    !role &&
    !ctx?.isSubagent &&
    !hasEnvRole &&
    run?.owner?.harness &&
    ctx?.harness === run.owner.harness
  ) {
    return { role: "orchestrator", taskId: null };
  }

  if (!role) {
    return { role: null, taskId: null };
  }

  let candidateTaskId = null;
  if (sessionEntry && normalizeRoleName(sessionEntry?.role) === role && typeof sessionEntry?.taskId === "string") {
    candidateTaskId = sessionEntry.taskId;
  } else if (ctx?.promptTaskId) {
    candidateTaskId = ctx.promptTaskId;
  } else if (typeof env?.SWARM_TASK === "string" && env.SWARM_TASK.length > 0) {
    candidateTaskId = env.SWARM_TASK.trim();
  }

  return {
    role,
    taskId: validTaskForRole(run, role, candidateTaskId)
  };
}

export function resolveV3Role(ctx, opts = {}) {
  return resolveV3Session(ctx, opts).role;
}

export function isAmbiguousUnpinned(run, role, taskId = null) {
  if (!run || !role || !WORKER_WRITE_ROLES.has(role) || taskId) return false;
  const runningForRole = (run.tasks ?? []).filter((t) => t && t.role === role && t.state === "running");
  return runningForRole.length >= 2;
}

function isGlobAncestorDir(relRepo, globs = []) {
  const norm = toPosix(relRepo).replace(/^\.\//, "").replace(/\/+$/, "");
  if (!norm || norm === ".") return false;
  for (const raw of globs) {
    if (typeof raw !== "string" || !raw) continue;
    const g = toPosix(raw).replace(/^\.\//, "");
    const wildIdx = g.search(/[*?[{]/);
    const staticPart = (wildIdx === -1 ? g : g.slice(0, wildIdx)).replace(/\/+$/, "");
    if (!staticPart) continue;
    if (norm === staticPart || staticPart.startsWith(`${norm}/`)) {
      return true;
    }
  }
  return false;
}

export function allowedWrite(
  run,
  role,
  absPath,
  { paths, specDir, taskId = null, allowGlobParents = false } = {}
) {
  if (!run || !role || !absPath || !paths?.repoRoot || !paths?.currentDir) {
    return false;
  }

  const realTarget = resolveRealPath(absPath);
  const realRepo = resolveRealPath(paths.repoRoot);
  const realCurrent = resolveRealPath(paths.currentDir);
  const realSwarm = paths.swarmDir ? resolveRealPath(paths.swarmDir) : path.dirname(realCurrent);
  const effSpecDir = specDir ?? specDirOf(run);

  if (role === "orchestrator") {
    const normSpecDir = toPosix(effSpecDir).replace(/^\.\//, "").replace(/\/+$/, "");
    if (normSpecDir && normSpecDir !== ".") {
      const specAbs = resolveRealPath(path.resolve(realRepo, normSpecDir));
      const relSpec = relativeTo(realTarget, specAbs);
      if (relSpec !== null && relSpec !== "" && relativeTo(realTarget, realSwarm) === null) {
        return true;
      }
    }

    const relOrch = relativeTo(realTarget, path.join(realCurrent, "orchestrator"));
    if (relOrch !== null && relOrch !== "") return true;

    if (
      relativeTo(realTarget, path.join(realRepo, "docs", "LESSONS.md")) === "" &&
      relativeTo(realTarget, realSwarm) === null
    ) {
      return true;
    }

    return false;
  }

  if (Object.hasOwn(ROLE_TO_REVIEW_KIND, role)) {
    const kind = ROLE_TO_REVIEW_KIND[role];
    if (relativeTo(realTarget, path.join(realCurrent, "reviews", `${kind}.md`)) === "") {
      return true;
    }
    if (role === "spec-reviewer" && run.proposal && relativeTo(realTarget, path.join(realCurrent, "reviews", "amend.md")) === "") {
      return true;
    }
    const relScratch = relativeTo(realTarget, path.join(realCurrent, "scratch", kind));
    if (relScratch !== null && relScratch !== "") {
      return true;
    }
  }

  if (WORKER_WRITE_ROLES.has(role)) {
    const relRepo = relativeTo(realTarget, realRepo);
    const inSwarm = relativeTo(realTarget, realSwarm) !== null;
    const runningForRole = (run.tasks ?? []).filter((t) => t && t.role === role && t.state === "running");
    let candidates;
    if (taskId) {
      candidates = runningForRole.filter((t) => t.id === taskId);
    } else if (runningForRole.length === 1) {
      candidates = runningForRole;
    } else {
      // Hybrid fail-closed: 0 running tasks or >=2 concurrent same-role tasks without taskId binding.
      candidates = [];
    }
    for (const t of candidates) {
      const relTask = relativeTo(realTarget, path.join(realCurrent, "tasks", t.id));
      if (relTask !== null && (relTask !== "" || allowGlobParents)) return true; // "" is the folder itself, for mkdir
      if (relRepo !== null && relRepo !== "" && !inSwarm) {
        if (matchesAny(relRepo, t.globs ?? [])) return true;
        if (allowGlobParents && isGlobAncestorDir(relRepo, t.globs ?? [])) return true;
      }
    }
  }

  return false;
}

export function attribute(
  run,
  changed = [],
  { specDir, hashOf, testGlobs = [], orchestratorFiles = ["docs/LESSONS.md"] } = {}
) {
  const tasks = Array.isArray(run?.tasks) ? run.tasks : [];
  const byTask = {};
  const compiledTasks = tasks.map((task) => {
    byTask[task.id] = [];
    const globs = Array.isArray(task.globs) ? task.globs : [];
    return { task, globs };
  });

  const effSpecDir = toPosix(specDir ?? specDirOf(run))
    .replace(/^\.\//, "")
    .replace(/\/+$/, "");

  const orchSet = new Set(
    (Array.isArray(orchestratorFiles) ? orchestratorFiles : []).map((f) =>
      toPosix(f).replace(/^\.\//, "")
    )
  );
  const testGlobList = Array.isArray(testGlobs) ? testGlobs : [];

  const pathSet = new Set();
  for (const p of changed ?? []) {
    pathSet.add(toPosix(p));
  }
  for (const task of tasks) {
    if (task.state === "done" && task.files && typeof task.files === "object") {
      for (const k of Object.keys(task.files)) {
        pathSet.add(toPosix(k));
      }
    }
  }

  const allPaths = Array.from(pathSet).sort(compareCodePoint);
  const strays = [];

  for (const p of allPaths) {
    if (
      (effSpecDir && effSpecDir !== "." && (p === effSpecDir || p.startsWith(`${effSpecDir}/`))) ||
      orchSet.has(p)
    ) {
      continue;
    }

    const isTestPath = testGlobList.length > 0 && matchesAny(p, testGlobList);
    const matching = [];
    for (const entry of compiledTasks) {
      if (isTestPath && entry.task.role !== "test-agent") continue;
      if (matchesAny(p, entry.globs)) {
        matching.push(entry.task);
      }
    }

    if (matching.length >= 2) {
      strays.push({ path: p, reason: "ambiguous" });
      continue;
    }

    if (matching.length === 0) {
      strays.push({ path: p, reason: "unowned" });
      continue;
    }

    const task = matching[0];
    if (task.state === "done") {
      const files = task.files && typeof task.files === "object" ? task.files : null;
      if (!files || !Object.hasOwn(files, p)) {
        strays.push({ path: p, reason: "done-task-changed" });
      } else {
        const actualHash = typeof hashOf === "function" ? hashOf(p) : null;
        if (actualHash !== files[p]) {
          strays.push({ path: p, reason: "done-task-changed" });
        }
      }
      continue;
    }

    if (task.state === "running") {
      byTask[task.id].push(p);
      continue;
    }

    // Untouched output of an earlier attempt is not a stray; otherwise two reopened tasks wait on each other forever.
    const left = task.leftover;
    if (left && Object.hasOwn(left, p) && typeof hashOf === "function" && hashOf(p) === left[p]) continue;

    strays.push({ path: p, reason: "pending-task" });
  }

  return { strays, byTask };
}
