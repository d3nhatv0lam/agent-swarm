import path from "node:path";
import { globToRegExp, matchesAny, relativeTo, toPosix } from "./glob.mjs";
import { resolveRealPath } from "./lanes.mjs";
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

export function resolveV3Role(ctx, { run, sessions, env = {}, workerRoles } = {}) {
  const at = normalizeRoleName(ctx?.agentType);
  if (hasWorkerRole(workerRoles, at)) return at;

  const sessMap = sessions?.sessions;
  if (
    ctx?.sessionId &&
    sessMap &&
    typeof sessMap === "object" &&
    Object.hasOwn(sessMap, ctx.sessionId)
  ) {
    const sr = normalizeRoleName(sessMap[ctx.sessionId]?.role);
    if (hasWorkerRole(workerRoles, sr)) return sr;
  }

  const hasEnvRole = typeof env?.SWARM_ROLE === "string" && env.SWARM_ROLE.length > 0;
  if (hasEnvRole) {
    const er = normalizeRoleName(env.SWARM_ROLE);
    if (hasWorkerRole(workerRoles, er)) return er;
  }

  if (
    !ctx?.isSubagent &&
    !hasEnvRole &&
    run?.owner?.harness &&
    ctx?.harness === run.owner.harness
  ) {
    return "orchestrator";
  }

  return null;
}

export function allowedWrite(run, role, absPath, { paths, specDir } = {}) {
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
    const relScratch = relativeTo(realTarget, path.join(realCurrent, "scratch", kind));
    if (relScratch !== null && relScratch !== "") {
      return true;
    }
  }

  if (WORKER_WRITE_ROLES.has(role)) {
    const relRepo = relativeTo(realTarget, realRepo);
    const inSwarm = relativeTo(realTarget, realSwarm) !== null;
    for (const t of run.tasks ?? []) {
      if (!t || t.role !== role || t.state !== "running") continue;
      const relTask = relativeTo(realTarget, path.join(realCurrent, "tasks", t.id));
      if (relTask !== null && relTask !== "") return true;
      if (relRepo !== null && relRepo !== "" && !inSwarm && matchesAny(relRepo, t.globs ?? [])) {
        return true;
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
    return {
      task,
      regexes: globs.map((g) => globToRegExp(g))
    };
  });

  const effSpecDir = toPosix(specDir ?? specDirOf(run))
    .replace(/^\.\//, "")
    .replace(/\/+$/, "");

  const orchSet = new Set(
    (Array.isArray(orchestratorFiles) ? orchestratorFiles : []).map((f) =>
      toPosix(f).replace(/^\.\//, "")
    )
  );
  const testRegexes = (Array.isArray(testGlobs) ? testGlobs : []).map((g) => globToRegExp(g));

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

    const isTestPath = testRegexes.length > 0 && testRegexes.some((re) => re.test(p));
    const matching = [];
    for (const entry of compiledTasks) {
      if (isTestPath && entry.task.role !== "test-agent") continue;
      if (entry.regexes.some((re) => re.test(p))) {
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

    strays.push({ path: p, reason: "pending-task" });
  }

  return { strays, byTask };
}
