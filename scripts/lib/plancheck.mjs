import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MAX_FILE_BYTES, fail } from "./errors.mjs";
import { NO_LESSONS } from "./group-lessons.mjs";
import { globsIntersect, matchesGlob, toPosix } from "./glob.mjs";
import { loadSchemas, readConfig, validate } from "./schema.mjs";

const DEFAULT_BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const MAX_GLOB_LENGTH = 256;

/** The lockfile of each program that may install the `packages` of a task. */
export const LOCKFILES = Object.freeze({
  npm: "package-lock.json",
  pnpm: "pnpm-lock.yaml",
  yarn: "yarn.lock",
  bun: "bun.lock"
});

const ERROR_KIND_ORDER = [
  "schema",
  "missing",
  "plan-id",
  "duplicate",
  "unknown-dep",
  "unknown-ac",
  "cycle",
  "overlap",
  "test-glob",
  "contract",
  "glob-too-long",
  "packages-role",
  "packages-files",
  "open-questions"
];

const KIND_RANK = new Map(ERROR_KIND_ORDER.map((k, i) => [k, i]));

let cachedDefaultSchemas = null;

function getDefaultSchemas() {
  if (!cachedDefaultSchemas) {
    cachedDefaultSchemas = loadSchemas(DEFAULT_BUNDLE_ROOT);
  }
  return cachedDefaultSchemas;
}

function loadDefaultTestGlobs() {
  const schemaPath = path.join(DEFAULT_BUNDLE_ROOT, "scripts", "schemas", "config.schema.json");
  const st = fs.lstatSync(schemaPath);
  if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_FILE_BYTES) {
    throw new Error("Bundled config.schema.json is invalid");
  }
  const parsed = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
  const def = parsed?.properties?.testGlobs?.default;
  return Object.freeze(Array.isArray(def) ? [...def] : []);
}

export const DEFAULT_TEST_GLOBS = loadDefaultTestGlobs();

function compareCodePoint(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function errorKeyTuple(err) {
  switch (err.kind) {
    case "schema":
      return [err.file ?? "", err.path ?? "", err.message ?? ""];
    case "missing":
      return [err.file ?? ""];
    case "plan-id":
      return [err.id ?? ""];
    case "duplicate":
      return [err.of ?? "", err.id ?? ""];
    case "unknown-dep":
      return [err.from ?? "", err.dep ?? ""];
    case "unknown-ac":
      return [err.task ?? "", err.ac ?? ""];
    case "cycle":
      return [Array.isArray(err.ids) ? err.ids.join("\0") : ""];
    case "overlap":
      return [
        err.group ?? "",
        err.a?.plan ?? "",
        err.a?.task ?? "",
        err.a?.glob ?? "",
        err.b?.plan ?? "",
        err.b?.task ?? "",
        err.b?.glob ?? ""
      ];
    case "test-glob":
      return [err.task ?? "", err.glob ?? "", err.testGlob ?? ""];
    case "contract":
      return [err.path ?? "", err.message ?? ""];
    case "glob-too-long":
      return [err.task ?? "", err.glob ?? ""];
    case "packages-role":
    case "packages-files":
      return [err.task ?? ""];
    case "open-questions":
      return [err.message ?? ""];
    default:
      return [String(err.kind ?? "")];
  }
}

function sortErrors(errors) {
  errors.sort((a, b) => {
    const ra = KIND_RANK.get(a.kind) ?? ERROR_KIND_ORDER.length;
    const rb = KIND_RANK.get(b.kind) ?? ERROR_KIND_ORDER.length;
    if (ra !== rb) return ra - rb;
    const ka = errorKeyTuple(a);
    const kb = errorKeyTuple(b);
    const len = Math.max(ka.length, kb.length);
    for (let i = 0; i < len; i++) {
      const cmp = compareCodePoint(ka[i] ?? "", kb[i] ?? "");
      if (cmp !== 0) return cmp;
    }
    return 0;
  });
  return errors;
}

function readRegularCapped(fsImpl, filePath) {
  let st;
  try {
    st = fsImpl.lstatSync(filePath);
  } catch (err) {
    if (err?.code === "ENOENT" || err?.code === "ENOTDIR") {
      return { status: "missing" };
    }
    return { status: "invalid", message: `file unreadable (${err?.code ?? "stat failed"})` };
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    return { status: "invalid", message: "not a regular file" };
  }
  if (st.size > MAX_FILE_BYTES) {
    return { status: "invalid", message: `file exceeds ${MAX_FILE_BYTES} bytes` };
  }
  try {
    return { status: "ok", text: fsImpl.readFileSync(filePath, "utf8") };
  } catch (err) {
    return { status: "invalid", message: `file unreadable (${err?.code ?? "read failed"})` };
  }
}

function findCyclicSccs(nodes, adj) {
  const sortedNodes = [...nodes].sort(compareCodePoint);
  const indexMap = new Map();
  const lowlinkMap = new Map();
  const onStack = new Set();
  const stack = [];
  let nextIndex = 0;
  const sccs = [];

  function strongConnect(v) {
    indexMap.set(v, nextIndex);
    lowlinkMap.set(v, nextIndex);
    nextIndex++;
    stack.push(v);
    onStack.add(v);

    const neighbors = adj.get(v) ?? [];
    for (const w of neighbors) {
      if (!indexMap.has(w)) {
        strongConnect(w);
        lowlinkMap.set(v, Math.min(lowlinkMap.get(v), lowlinkMap.get(w)));
      } else if (onStack.has(w)) {
        lowlinkMap.set(v, Math.min(lowlinkMap.get(v), indexMap.get(w)));
      }
    }

    if (lowlinkMap.get(v) === indexMap.get(v)) {
      const comp = [];
      while (true) {
        const w = stack.pop();
        onStack.delete(w);
        comp.push(w);
        if (w === v) break;
      }
      if (comp.length > 1 || (adj.get(comp[0]) ?? []).includes(comp[0])) {
        sccs.push(comp);
      }
    }
  }

  for (const v of sortedNodes) {
    if (!indexMap.has(v)) {
      strongConnect(v);
    }
  }

  return sccs;
}

function witnessCycle(comp, adj) {
  const compSet = new Set(comp);
  const sorted = [...comp].sort(compareCodePoint);
  const start = sorted[0];

  const startNeighbors = (adj.get(start) ?? []).filter((w) => compSet.has(w)).sort(compareCodePoint);
  if (startNeighbors.includes(start)) {
    return [start];
  }

  const parent = new Map();
  const queue = [];
  for (const w of startNeighbors) {
    if (!parent.has(w)) {
      parent.set(w, start);
      queue.push(w);
    }
  }

  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head];
    const nexts = (adj.get(cur) ?? []).filter((w) => compSet.has(w)).sort(compareCodePoint);
    for (const nxt of nexts) {
      if (nxt === start) {
        const pathRev = [cur];
        let p = parent.get(cur);
        while (p !== start) {
          pathRev.push(p);
          p = parent.get(p);
        }
        pathRev.push(start);
        return pathRev.reverse();
      }
      if (!parent.has(nxt)) {
        parent.set(nxt, cur);
        queue.push(nxt);
      }
    }
  }

  return sorted;
}

export function loadTestGlobs(paths, { schemas, fs: fsOverride } = {}) {
  const res = readConfig(paths, { schemas: schemas ?? getDefaultSchemas(), fs: fsOverride });
  if (res.status === "missing") {
    return [...DEFAULT_TEST_GLOBS];
  }
  if (res.status === "invalid") {
    const errors = res.errors.map((e) => ({
      kind: "schema",
      file: "config.json",
      path: e.path,
      message: e.message
    }));
    fail("E_PLAN_INVALID", { errors }, "config.json failed schema validation");
  }
  return Array.isArray(res.config.testGlobs) ? [...res.config.testGlobs] : [...DEFAULT_TEST_GLOBS];
}

export function isTestShaped(glob, testGlobs = DEFAULT_TEST_GLOBS) {
  if (typeof glob !== "string" || !Array.isArray(testGlobs)) {
    return null;
  }
  const normalized = toPosix(glob).replace(/^\.\//, "");
  for (const t of testGlobs) {
    if (matchesGlob(normalized, t)) {
      return t;
    }
  }
  return null;
}

function handoverStartsWith(line, specDir, planId, fsOverride) {
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  if (typeof specDir !== "string" || !specDir || typeof planId !== "string" || !planId) {
    return false;
  }
  const handoverPath = path.join(specDir, "plans", planId, "handover.md");
  const read = readRegularCapped(fsImpl, handoverPath);
  return read.status === "ok" && read.text.split(/\r?\n/, 1)[0] === line;
}

export const isClosed = (specDir, planId, fsOverride) => handoverStartsWith("Outcome: closed", specDir, planId, fsOverride);
export const parkedOutcome = (specDir, planId, fsOverride) => handoverStartsWith("Outcome: parked", specDir, planId, fsOverride);

/** The ids of the plans that need a parked plan, directly or through others. The parked ones are not in it. */
export function blockedByParked(plans, parkedIds) {
  const stuck = new Set(parkedIds);
  for (let before = -1; before < stuck.size; ) {
    before = stuck.size;
    for (const p of plans) if ((p.deps ?? []).some((d) => stuck.has(d))) stuck.add(p.id);
  }
  return [...stuck].filter((id) => !parkedIds.includes(id));
}

export function lessonsFailure(handoverText, changedPaths = []) {
  if (typeof handoverText !== "string") {
    return "NO_HANDOVER";
  }

  const lines = handoverText.split(/\r?\n/);
  const sectionIdx = lines.findIndex((line) => line.trimEnd() === "## Pitfalls & Lessons");
  if (sectionIdx === -1) {
    return "NO_SECTION";
  }

  let hasContent = false;
  for (let i = sectionIdx + 1; i < lines.length; i++) {
    if (lines[i].startsWith("## ")) break;
    if (lines[i].trim().length > 0) {
      hasContent = true;
      break;
    }
  }
  if (!hasContent) {
    return "EMPTY_SECTION";
  }

  const hasLessonsChange =
    Array.isArray(changedPaths) &&
    changedPaths.some((p) => toPosix(p).replace(/^\.\//, "") === "docs/LESSONS.md");
  if (hasLessonsChange) {
    return null;
  }

  const hasNoneLine = lines.some((line) => NO_LESSONS.test(line));
  if (!hasNoneLine) {
    return "NO_LESSONS_CHANGE";
  }

  return null;
}

function checkPlanInternal(planDir, { schemas, testGlobs = DEFAULT_TEST_GLOBS, fs: fsOverride } = {}) {
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  const activeSchemas = schemas ?? getDefaultSchemas();
  const absPlanDir = path.resolve(planDir);
  const dirBase = path.basename(absPlanDir);
  const errors = [];
  const warnings = [];

  const planJsonRead = readRegularCapped(fsImpl, path.join(absPlanDir, "plan.json"));
  let planObj = null;
  let planParsed = false;
  if (planJsonRead.status === "missing") {
    errors.push({ kind: "missing", file: "plan.json" });
  } else if (planJsonRead.status === "invalid") {
    errors.push({ kind: "schema", file: "plan.json", path: "$", message: planJsonRead.message });
  } else {
    try {
      planObj = JSON.parse(planJsonRead.text);
      planParsed = true;
    } catch {
      errors.push({ kind: "schema", file: "plan.json", path: "$", message: "plan.json is not valid JSON" });
    }
  }

  const planMdRead = readRegularCapped(fsImpl, path.join(absPlanDir, "plan.md"));
  if (planMdRead.status === "missing") {
    errors.push({ kind: "missing", file: "plan.md" });
  } else if (planMdRead.status === "invalid") {
    errors.push({ kind: "schema", file: "plan.md", path: "$", message: planMdRead.message });
  } else {
    if (planMdRead.text.includes("[NEEDS CLARIFICATION]")) {
      errors.push({
        kind: "open-questions",
        message: "plan.md contains unresolved [NEEDS CLARIFICATION] marker"
      });
    }
    const mdLines = planMdRead.text.replace(/\r\n?/g, "\n").split("\n");
    const oqIdx = mdLines.findIndex((line) => /^##\s+Open Questions\s*$/i.test(line.trim()));
    if (oqIdx !== -1) {
      const oqLines = [];
      for (let i = oqIdx + 1; i < mdLines.length; i++) {
        if (/^##\s+/.test(mdLines[i])) break;
        const trimmed = mdLines[i].trim();
        if (trimmed.length > 0) oqLines.push(trimmed);
      }
      const oqBody = oqLines.join("\n").trim();
      if (oqBody.length > 0 && !/^(?:[-*]\s+)?none\.?$/i.test(oqBody)) {
        errors.push({
          kind: "open-questions",
          message: "plan.md ## Open Questions must be None."
        });
      }
    }
  }

  const isPlanObject = planParsed && planObj !== null && typeof planObj === "object" && !Array.isArray(planObj);
  const planId = isPlanObject && typeof planObj.id === "string" && planObj.id ? planObj.id : dirBase;

  if (planParsed) {
    const schemaRes = validate(activeSchemas["plan.schema.json"], planObj, { schemas: activeSchemas });
    if (!schemaRes.ok) {
      for (const e of schemaRes.errors) {
        errors.push({ kind: "schema", file: "plan.json", path: e.path, message: e.message });
      }
    }
  }

  if (isPlanObject) {
    if (typeof planObj.id === "string" && planObj.id !== dirBase) {
      errors.push({ kind: "plan-id", id: planObj.id, expected: dirBase });
    }

    const acs = Array.isArray(planObj.acs) ? planObj.acs : [];
    if (acs.length >= 11 && acs.length <= 15) {
      warnings.push({ kind: "ac-count", count: acs.length });
    }

    const acIds = new Set();
    const dupAcs = new Set();
    for (const ac of acs) {
      if (!ac || typeof ac !== "object" || typeof ac.id !== "string") continue;
      if (acIds.has(ac.id)) {
        if (!dupAcs.has(ac.id)) {
          dupAcs.add(ac.id);
          errors.push({ kind: "duplicate", of: "ac", id: ac.id });
        }
      } else {
        acIds.add(ac.id);
      }
    }

    const tasks = Array.isArray(planObj.tasks) ? planObj.tasks : [];
    const testedAcs = new Set(
      tasks.filter((t) => t?.role === "test-agent" && Array.isArray(t.acs)).flatMap((t) => t.acs)
    );
    const untestedAcs = [...acIds].filter((id) => !testedAcs.has(id));
    if (untestedAcs.length > 0 && tasks.some((t) => t?.role === "code-agent")) {
      warnings.push({ kind: "ac-untested", acs: untestedAcs });
    }

    const taskIds = new Set();
    const dupTasks = new Set();
    for (const t of tasks) {
      if (!t || typeof t !== "object" || typeof t.id !== "string") continue;
      if (taskIds.has(t.id)) {
        if (!dupTasks.has(t.id)) {
          dupTasks.add(t.id);
          errors.push({ kind: "duplicate", of: "task", id: t.id });
        }
      } else {
        taskIds.add(t.id);
      }
    }

    const adj = new Map();
    for (const id of taskIds) {
      adj.set(id, []);
    }

    const seenUnknownDeps = new Set();
    const seenUnknownAcs = new Set();
    for (const t of tasks) {
      if (!t || typeof t !== "object" || typeof t.id !== "string") continue;
      if (Array.isArray(t.deps)) {
        for (const dep of t.deps) {
          if (typeof dep !== "string") continue;
          if (!taskIds.has(dep)) {
            const key = `${t.id}\0${dep}`;
            if (!seenUnknownDeps.has(key)) {
              seenUnknownDeps.add(key);
              errors.push({ kind: "unknown-dep", from: t.id, dep });
            }
          } else {
            adj.get(t.id).push(dep);
          }
        }
      }
      if (Array.isArray(t.acs)) {
        for (const ac of t.acs) {
          if (typeof ac !== "string") continue;
          if (!acIds.has(ac)) {
            const key = `${t.id}\0${ac}`;
            if (!seenUnknownAcs.has(key)) {
              seenUnknownAcs.add(key);
              errors.push({ kind: "unknown-ac", task: t.id, ac });
            }
          }
        }
      }
    }

    for (const t of tasks) {
      if (t?.role !== "code-agent" || !Array.isArray(t.acs) || !adj.has(t.id)) continue;
      const upstream = new Set(adj.get(t.id));
      for (const id of upstream) for (const dep of adj.get(id)) upstream.add(dep); // a Set also visits ids added meanwhile
      const testedFirst = new Set(
        tasks
          .filter((x) => x?.role === "test-agent" && upstream.has(x.id) && Array.isArray(x.acs))
          .flatMap((x) => x.acs)
      );
      // An AC without any test task is already in ac-untested
      const acs = [...new Set(t.acs)].filter((ac) => testedAcs.has(ac) && !testedFirst.has(ac));
      if (acs.length > 0) {
        warnings.push({ kind: "code-before-tests", task: t.id, acs });
      }
    }

    for (const comp of findCyclicSccs(taskIds, adj)) {
      errors.push({ kind: "cycle", ids: witnessCycle(comp, adj) });
    }

    // Globs length, test-glob, and pairwise overlap
    for (const t of tasks) {
      if (!t || typeof t !== "object" || typeof t.id !== "string" || !Array.isArray(t.globs)) continue;
      const isBuilder = t.role !== "test-agent";
      for (const g of t.globs) {
        if (typeof g !== "string") continue;
        if (g.length > MAX_GLOB_LENGTH) {
          errors.push({ kind: "glob-too-long", task: t.id, glob: g });
          continue;
        }
        if (isBuilder) {
          const hit = isTestShaped(g, testGlobs);
          if (hit !== null) {
            errors.push({ kind: "test-glob", task: t.id, glob: g, testGlob: hit });
          }
        }
      }
    }

    for (const t of tasks) {
      if (typeof t?.id !== "string" || t.packages === undefined) continue;
      if (t.role !== "code-agent" && t.role !== "test-agent") {
        errors.push({ kind: "packages-role", task: t.id, role: t.role });
      }
      const globs = (Array.isArray(t.globs) ? t.globs : []).filter(
        (g) => typeof g === "string" && g.length <= MAX_GLOB_LENGTH
      );
      const writes = (file) => globs.some((g) => matchesGlob(file, g));
      const missing = [];
      if (!writes("package.json")) missing.push("package.json");
      if (!Object.values(LOCKFILES).some(writes)) missing.push("lockfile");
      if (missing.length > 0) errors.push({ kind: "packages-files", task: t.id, missing });
    }

    for (let i = 0; i < tasks.length; i++) {
      const ti = tasks[i];
      if (!ti || typeof ti !== "object" || typeof ti.id !== "string" || !Array.isArray(ti.globs)) continue;
      for (let j = i + 1; j < tasks.length; j++) {
        const tj = tasks[j];
        if (!tj || typeof tj !== "object" || typeof tj.id !== "string" || !Array.isArray(tj.globs)) continue;
        if (ti.id === tj.id) continue;
        for (const ga of ti.globs) {
          if (typeof ga !== "string" || ga.length > MAX_GLOB_LENGTH) continue;
          for (const gb of tj.globs) {
            if (typeof gb !== "string" || gb.length > MAX_GLOB_LENGTH) continue;
            if (globsIntersect(ga, gb)) {
              const cmp = compareCodePoint(ti.id, tj.id);
              const pair =
                cmp <= 0
                  ? { a: { task: ti.id, glob: ga }, b: { task: tj.id, glob: gb } }
                  : { a: { task: tj.id, glob: gb }, b: { task: ti.id, glob: ga } };
              errors.push({ kind: "overlap", ...pair });
            }
          }
        }
      }
    }

    // Contracts validation
    const contractPaths = Array.isArray(planObj.contracts) ? planObj.contracts : [];
    if (contractPaths.length > 0) {
      const specDir = path.resolve(absPlanDir, "..", "..");
      let specReal = null;
      try {
        specReal = fsImpl.realpathSync(specDir);
      } catch {
        specReal = null;
      }

      for (const cp of contractPaths) {
        if (
          typeof cp !== "string" ||
          !cp ||
          path.isAbsolute(cp) ||
          cp.startsWith("/") ||
          cp.startsWith("\\")
        ) {
          errors.push({ kind: "contract", path: String(cp), message: "contract path must be relative" });
          continue;
        }
        if (!specReal) {
          errors.push({ kind: "contract", path: cp, message: "spec directory unreadable" });
          continue;
        }
        let real;
        try {
          real = fsImpl.realpathSync(path.resolve(specReal, cp));
        } catch {
          errors.push({ kind: "contract", path: cp, message: "contract file missing or unreadable" });
          continue;
        }
        if (real !== specReal && !real.startsWith(specReal + path.sep)) {
          errors.push({ kind: "contract", path: cp, message: "contract path escapes spec directory" });
          continue;
        }
        let st;
        try {
          st = fsImpl.lstatSync(real);
        } catch {
          errors.push({ kind: "contract", path: cp, message: "contract file unreadable" });
          continue;
        }
        if (!st.isFile() || st.size > MAX_FILE_BYTES) {
          errors.push({
            kind: "contract",
            path: cp,
            message: `contract file invalid or exceeds ${MAX_FILE_BYTES} bytes`
          });
        }
      }
    }
  }

  sortErrors(errors);
  return { planId, errors, warnings, planObj };
}

export function checkPlan(planDir, opts = {}) {
  const { planId, errors, warnings } = checkPlanInternal(planDir, opts);
  return { planId, errors, warnings };
}

const SPEC_ID_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}-[a-z0-9][a-z0-9.-]*$/;
export const MAX_SPEC_ID_LEN = 64;

export function isValidSpecId(id) {
  return typeof id === "string" && id.length <= MAX_SPEC_ID_LEN && SPEC_ID_RE.test(id);
}

/** Errors for the spec id that `start` would use for this plan: spec.json `id`, else the spec folder name. */
export function specIdErrors(planDir, fsOverride) {
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  let specDir;
  try {
    specDir = path.resolve(fsImpl.realpathSync(planDir), "..", "..");
  } catch {
    return []; // checkPlan already reports a missing plan folder
  }
  const error = (file, path, message) => [{ kind: "schema", file, path, message }];
  const read = readRegularCapped(fsImpl, path.join(specDir, "spec.json"));
  const rule = `must look like YYYY-MM-DD-<slug> (lowercase, at most ${MAX_SPEC_ID_LEN} characters)`;
  if (read.status === "missing") {
    const name = path.basename(specDir);
    return isValidSpecId(name) ? [] : error(name, "specId", `spec folder name "${name}" ${rule}`);
  }
  if (read.status === "invalid") return error("spec.json", "$", read.message);
  try {
    return isValidSpecId(JSON.parse(read.text)?.id) ? [] : error("spec.json", "$.id", `spec.json id ${rule}`);
  } catch {
    return error("spec.json", "$", "spec.json is not valid JSON");
  }
}

export function validateSpecObject(specObj, { schemas } = {}) {
  const activeSchemas = schemas ?? getDefaultSchemas();
  const errors = [];
  const res = validate(activeSchemas["spec.schema.json"], specObj, { schemas: activeSchemas });
  if (!res.ok) {
    for (const e of res.errors) {
      errors.push({ kind: "schema", file: "spec.json", path: e.path, message: e.message });
    }
  }

  const planIds = new Set();
  const dupPlans = new Set();
  const uniqueEntries = [];
  if (specObj && typeof specObj === "object" && Array.isArray(specObj.plans)) {
    for (const p of specObj.plans) {
      if (!p || typeof p !== "object" || typeof p.id !== "string") continue;
      if (planIds.has(p.id)) {
        if (!dupPlans.has(p.id)) {
          dupPlans.add(p.id);
          errors.push({ kind: "duplicate", of: "plan", id: p.id });
        }
      } else {
        planIds.add(p.id);
        uniqueEntries.push(p);
      }
    }
  }

  sortErrors(errors);
  return { errors, planIds, uniqueEntries };
}

function readSpecJson(absSpecDir, activeSchemas, fsImpl) {
  const specJsonRead = readRegularCapped(fsImpl, path.join(absSpecDir, "spec.json"));
  if (specJsonRead.status === "missing") {
    return { specObj: null, errors: [{ kind: "missing", file: "spec.json" }], planIds: new Set(), uniqueEntries: [] };
  }
  if (specJsonRead.status === "invalid") {
    return {
      specObj: null,
      errors: [{ kind: "schema", file: "spec.json", path: "$", message: specJsonRead.message }],
      planIds: new Set(),
      uniqueEntries: []
    };
  }

  let specObj;
  try {
    specObj = JSON.parse(specJsonRead.text);
  } catch {
    return {
      specObj: null,
      errors: [{ kind: "schema", file: "spec.json", path: "$", message: "spec.json is not valid JSON" }],
      planIds: new Set(),
      uniqueEntries: []
    };
  }

  const { errors, planIds, uniqueEntries } = validateSpecObject(specObj, { schemas: activeSchemas });
  return { specObj, errors, planIds, uniqueEntries };
}

/** `parked` holds the ids that the baseline has as parked; a parked handover counts as well. */
export function checkSpec(specDir, { schemas, testGlobs = DEFAULT_TEST_GLOBS, fs: fsOverride, parked = [] } = {}) {
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  const activeSchemas = schemas ?? getDefaultSchemas();
  const absSpecDir = path.resolve(specDir);

  const { specObj, errors, planIds, uniqueEntries } = readSpecJson(absSpecDir, activeSchemas, fsImpl);
  const specId = typeof specObj?.id === "string" && specObj.id ? specObj.id : path.basename(absSpecDir);
  const plans = [];
  const warnings = [];
  if (typeof specObj?.id === "string" && specObj.id.length > MAX_SPEC_ID_LEN) {
    errors.push({ kind: "schema", file: "spec.json", path: "$.id", message: `longer than ${MAX_SPEC_ID_LEN} characters` });
  }

  if (specObj && Array.isArray(specObj.plans)) {
    const adj = new Map();
    for (const id of planIds) {
      adj.set(id, []);
    }

    const seenUnknown = new Set();
    for (const p of specObj.plans) {
      if (!p || typeof p !== "object" || typeof p.id !== "string" || !Array.isArray(p.deps)) continue;
      for (const dep of p.deps) {
        if (typeof dep !== "string") continue;
        if (!planIds.has(dep)) {
          const key = `${p.id}\0${dep}`;
          if (!seenUnknown.has(key)) {
            seenUnknown.add(key);
            errors.push({ kind: "unknown-dep", from: p.id, dep });
          }
        } else {
          adj.get(p.id).push(dep);
        }
      }
    }

    for (const comp of findCyclicSccs(planIds, adj)) {
      errors.push({ kind: "cycle", ids: witnessCycle(comp, adj) });
    }

    // `verify-merge` then trusts no policy in this spec
    const unused = Object.keys(specObj.groups ?? {}).filter((g) => !specObj.plans.some((p) => p?.group === g));
    if (unused.length > 0) {
      warnings.push({ kind: "group-unused", groups: unused, effect: "every group of this spec needs a human to merge it" });
    }

    const groupPlans = new Map();
    for (const p of uniqueEntries) {
      const closed = isClosed(absSpecDir, p.id, fsImpl);
      if (closed) {
        plans.push({ id: p.id, closed: true, errors: [], warnings: [] });
        continue;
      }
      if (parked.includes(p.id) || parkedOutcome(absSpecDir, p.id, fsImpl)) {
        plans.push({ id: p.id, closed: false, parked: true, errors: [], warnings: [] });
        continue;
      }
      const planPath = path.join(absSpecDir, "plans", p.id);
      const res = checkPlanInternal(planPath, { schemas: activeSchemas, testGlobs, fs: fsImpl });
      plans.push({ id: p.id, closed: false, errors: res.errors, warnings: res.warnings });

      if (typeof p.group === "string" && p.group && res.planObj && Array.isArray(res.planObj.tasks)) {
        let bucket = groupPlans.get(p.group);
        if (!bucket) {
          bucket = [];
          groupPlans.set(p.group, bucket);
        }
        bucket.push({ id: p.id, tasks: res.planObj.tasks });
      }
    }

    for (const [group, members] of groupPlans.entries()) {
      for (let i = 0; i < members.length; i++) {
        const pA = members[i];
        for (let j = i + 1; j < members.length; j++) {
          const pB = members[j];
          for (const tA of pA.tasks) {
            if (!tA || typeof tA !== "object" || typeof tA.id !== "string" || !Array.isArray(tA.globs)) continue;
            for (const gA of tA.globs) {
              if (typeof gA !== "string" || gA.length > MAX_GLOB_LENGTH) continue;
              for (const tB of pB.tasks) {
                if (!tB || typeof tB !== "object" || typeof tB.id !== "string" || !Array.isArray(tB.globs)) continue;
                for (const gB of tB.globs) {
                  if (typeof gB !== "string" || gB.length > MAX_GLOB_LENGTH) continue;
                  if (globsIntersect(gA, gB)) {
                    const cmp = compareCodePoint(pA.id, pB.id);
                    const pair =
                      cmp <= 0
                        ? { a: { plan: pA.id, task: tA.id, glob: gA }, b: { plan: pB.id, task: tB.id, glob: gB } }
                        : { a: { plan: pB.id, task: tB.id, glob: gB }, b: { plan: pA.id, task: tA.id, glob: gA } };
                    errors.push({ kind: "overlap", group, ...pair });
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  sortErrors(errors);
  return { specId, errors, plans, warnings };
}

export function specStatus(
  specDir,
  { schemas, testGlobs = DEFAULT_TEST_GLOBS, fs: fsOverride, run = null, runs = null, parked = [] } = {}
) {
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  const activeSchemas = schemas ?? getDefaultSchemas();
  const absSpecDir = path.resolve(specDir);

  const { specObj, errors, planIds } = readSpecJson(absSpecDir, activeSchemas, fsImpl);
  if (!specObj || errors.length > 0) {
    sortErrors(errors);
    fail("E_PLAN_INVALID", { errors }, "spec.json is missing or invalid");
  }

  const specId = specObj.id;

  const adj = new Map();
  for (const id of planIds) {
    adj.set(id, []);
  }
  const hasUnknownDep = new Set();
  for (const p of specObj.plans) {
    for (const dep of p.deps ?? []) {
      if (!planIds.has(dep)) {
        hasUnknownDep.add(p.id);
      } else {
        adj.get(p.id).push(dep);
      }
    }
  }

  const inCycle = new Set();
  for (const comp of findCyclicSccs(planIds, adj)) {
    for (const id of comp) {
      inCycle.add(id);
    }
  }

  let runSummary = null;
  const activeByPlan = new Map();
  if (run && typeof run === "object") {
    if (run.corrupt === true) {
      runSummary = { corrupt: true };
    } else if (typeof run.planId === "string" && typeof run.status === "string") {
      runSummary = { planId: run.planId, status: run.status };
      if (run.specId === specId) {
        activeByPlan.set(run.planId, { status: run.status, worktree: run.worktree ?? null, branch: run.branch ?? null });
      }
    }
  }
  const activeRuns = [];
  if (Array.isArray(runs)) {
    for (const r of runs) {
      if (!r || typeof r !== "object" || r.corrupt === true) continue;
      if (r.specId === specId && typeof r.planId === "string" && typeof r.status === "string") {
        activeByPlan.set(r.planId, { status: r.status, worktree: r.worktree ?? null, branch: r.branch ?? null });
        activeRuns.push({
          planId: r.planId,
          status: r.status,
          worktree: r.worktree ?? null,
          branch: r.branch ?? null
        });
      }
    }
  }

  const closedMap = new Map();
  for (const p of specObj.plans) {
    closedMap.set(p.id, isClosed(absSpecDir, p.id, fsImpl));
  }

  const planRows = [];
  for (const p of specObj.plans) {
    const deps = Array.isArray(p.deps) ? [...p.deps] : [];
    const activeInfo = activeByPlan.get(p.id) ?? null;
    let status;
    if (closedMap.get(p.id)) {
      status = "CLOSED";
    } else if (parked.includes(p.id) || parkedOutcome(absSpecDir, p.id, fsImpl)) {
      status = "PARKED";
    } else if (activeInfo) {
      status = activeInfo.status;
    } else if (inCycle.has(p.id) || hasUnknownDep.has(p.id)) {
      status = "INVALID";
    } else {
      const checkRes = checkPlan(path.join(absSpecDir, "plans", p.id), {
        schemas: activeSchemas,
        testGlobs,
        fs: fsImpl
      });
      if (checkRes.errors.length > 0) {
        status = "INVALID";
      } else if (deps.some((d) => !closedMap.get(d))) {
        status = "BLOCKED";
      } else {
        status = "READY";
      }
    }
    const row = { id: p.id, status, deps, wave: null };
    if (p.group) row.group = p.group;
    if (activeInfo?.worktree) row.worktree = activeInfo.worktree;
    if (activeInfo?.branch) row.branch = activeInfo.branch;
    planRows.push(row);
  }

  // Kahn levels (0-based) over non-INVALID plans
  const validIds = new Set(planRows.filter((p) => p.status !== "INVALID").map((p) => p.id));
  const orderIndex = new Map(planRows.map((p, i) => [p.id, i]));
  const inDegree = new Map();
  const dependents = new Map();
  for (const id of validIds) {
    inDegree.set(id, 0);
    dependents.set(id, []);
  }
  for (const p of planRows) {
    if (!validIds.has(p.id)) continue;
    const seenDeps = new Set();
    for (const d of p.deps) {
      if (validIds.has(d) && !seenDeps.has(d)) {
        seenDeps.add(d);
        inDegree.set(p.id, inDegree.get(p.id) + 1);
        dependents.get(d).push(p.id);
      }
    }
  }

  const waves = [];
  const waveOf = new Map();
  let frontier = [...validIds]
    .filter((id) => inDegree.get(id) === 0)
    .sort((a, b) => orderIndex.get(a) - orderIndex.get(b));
  let level = 0;

  while (frontier.length > 0) {
    waves.push(frontier);
    const next = [];
    for (const id of frontier) {
      waveOf.set(id, level);
      for (const child of dependents.get(id)) {
        const deg = inDegree.get(child) - 1;
        inDegree.set(child, deg);
        if (deg === 0) {
          next.push(child);
        }
      }
    }
    next.sort((a, b) => orderIndex.get(a) - orderIndex.get(b));
    frontier = next;
    level++;
  }

  for (const p of planRows) {
    p.wave = waveOf.has(p.id) ? waveOf.get(p.id) : null;
  }

  return {
    specId,
    plans: planRows,
    waves,
    run: runSummary,
    ...(activeRuns.length > 0 ? { runs: activeRuns } : {})
  };
}
