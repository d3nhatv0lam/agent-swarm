import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_FILE_BYTES,
  SwarmError,
  envelope,
  exitFor,
  fail,
  formatUtcStamp,
  generateToken,
  hashToken
} from "./common.mjs";
import { branch, head, isClean, planFp } from "../git.mjs";
import { DEFAULT_TEST_GLOBS, checkPlan, isClosed, validateSpecObject } from "../plancheck.mjs";
import { createRun, resolveRun } from "../run.mjs";
import { loadSchemas, validate } from "../schema.mjs";

const DEFAULT_BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const VALID_HARNESSES = new Set(["claude", "agy", "codex", "generic"]);
const SPEC_ID_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}-[a-z0-9][a-z0-9.-]*$/;
const MAX_SPEC_ID_LEN = 64;

function parseArgs(args) {
  let planDir = null;
  let harness = null;
  let json = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--json") {
      json = true;
    } else if (arg === "--as") {
      if (i + 1 >= args.length) {
        fail("E_USAGE", { flag: "--as" }, "Missing value for --as");
      }
      harness = args[++i];
    } else if (arg.startsWith("--as=")) {
      harness = arg.slice("--as=".length);
    } else if (arg.startsWith("-")) {
      fail("E_USAGE", { flag: arg }, `Unknown flag: ${arg}`);
    } else if (planDir === null) {
      planDir = arg;
    } else {
      fail("E_USAGE", { arg }, `Unexpected argument: ${arg}`);
    }
  }

  if (!planDir) {
    fail("E_USAGE", { missing: "planDir" }, "Missing required <planDir> argument");
  }
  if (!harness) {
    fail("E_USAGE", { missing: "--as" }, "Missing required --as <harness> option");
  }
  if (!VALID_HARNESSES.has(harness)) {
    fail("E_USAGE", { harness }, `Invalid harness "${harness}"; expected claude, agy, codex, or generic`);
  }

  return { planDir, harness, json };
}

function readRegularCappedFile(fsImpl, filePath, label, errors) {
  let st;
  try {
    st = fsImpl.lstatSync(filePath);
  } catch {
    errors.push({ path: label, message: "file missing or unreadable" });
    return null;
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    errors.push({ path: label, message: "not a regular file" });
    return null;
  }
  if (st.size > MAX_FILE_BYTES) {
    errors.push({ path: label, message: `file exceeds ${MAX_FILE_BYTES} bytes` });
    return null;
  }
  try {
    return fsImpl.readFileSync(filePath, "utf8");
  } catch {
    errors.push({ path: label, message: "file unreadable" });
    return null;
  }
}

export async function run(args = [], ctx = {}) {
  const {
    cwd = process.cwd(),
    now = () => new Date(),
    bundleRoot = DEFAULT_BUNDLE_ROOT,
    fs: fsOverride,
    spawn
  } = ctx;
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  const gitOpts = spawn ? { spawn } : {};

  try {
    const { planDir: rawPlanDir, harness } = parseArgs(args);
    const paths = resolveRun(cwd, gitOpts);

    // 1. Refuse if currentDir already exists (even with a corrupt run.json)
    let currentExists = false;
    try {
      fsImpl.lstatSync(paths.currentDir);
      currentExists = true;
    } catch (err) {
      if (err?.code !== "ENOENT") currentExists = true;
    }
    if (currentExists) {
      fail("E_RUN_EXISTS", { currentDir: paths.currentDir }, "A run already exists in this worktree");
    }

    // 2. Refuse if working tree is dirty outside swarmDir
    if (!isClean(paths.repoRoot, { excludeDirs: [paths.swarmDir], ...gitOpts })) {
      fail("E_BAD_BASE", { reason: "dirty working tree" }, "Working tree has uncommitted changes");
    }

    // Read config.json safely to extract defaultBranch if valid; defer schema errors to step 4
    let defaultBranch = "main";
    let configPresent = false;
    let configObj = null;
    let configReadError = null;
    let configStat = null;
    try {
      configStat = fsImpl.lstatSync(paths.configFile);
      configPresent = true;
    } catch (err) {
      if (err?.code !== "ENOENT") {
        configPresent = true;
        configReadError = `config.json unreadable (${err?.code ?? "stat failed"})`;
      }
    }
    if (configPresent && !configReadError) {
      if (configStat.isSymbolicLink() || !configStat.isFile()) {
        configReadError = "config.json is not a regular file";
      } else if (configStat.size > MAX_FILE_BYTES) {
        configReadError = `config.json exceeds ${MAX_FILE_BYTES} bytes`;
      } else {
        try {
          configObj = JSON.parse(fsImpl.readFileSync(paths.configFile, "utf8"));
          if (typeof configObj?.defaultBranch === "string" && configObj.defaultBranch.length > 0) {
            defaultBranch = configObj.defaultBranch;
          }
        } catch {
          configReadError = "config.json is not valid JSON";
        }
      }
    }

    // 3. Refuse detached HEAD, main, master, or config.defaultBranch
    const curBranch = branch(paths.repoRoot, gitOpts);
    if (!curBranch) {
      fail("E_BAD_BASE", { reason: "detached HEAD" }, "Cannot start a run on detached HEAD");
    }
    if (curBranch === "main" || curBranch === "master" || curBranch === defaultBranch) {
      fail(
        "E_BAD_BASE",
        { reason: "default branch", branch: curBranch },
        `Cannot start a run on protected branch "${curBranch}"`
      );
    }

    // 4. Plan / specId / config / contracts validation
    const errors = [];
    const schemas = loadSchemas(bundleRoot);
    const realRepo = fsImpl.realpathSync(paths.repoRoot);

    if (configPresent) {
      if (configReadError) {
        errors.push({ path: "config.json", message: configReadError });
      } else {
        const cfgRes = validate(schemas["config.schema.json"], configObj, { schemas });
        if (!cfgRes.ok) {
          for (const e of cfgRes.errors) {
            errors.push({
              path: e.path === "$" ? "config.json" : `config.json:${e.path}`,
              message: e.message
            });
          }
        }
      }
    }

    const resolvedPlanDir = path.resolve(cwd, rawPlanDir);
    let planDirReal = null;
    try {
      const st = fsImpl.statSync(resolvedPlanDir);
      if (!st.isDirectory()) {
        errors.push({ path: rawPlanDir, message: "planDir is not a directory" });
      } else {
        const real = fsImpl.realpathSync(resolvedPlanDir);
        if (real !== realRepo && !real.startsWith(realRepo + path.sep)) {
          errors.push({ path: rawPlanDir, message: "planDir resolves outside repoRoot" });
        } else {
          planDirReal = real;
        }
      }
    } catch {
      errors.push({ path: rawPlanDir, message: "planDir resolves outside repoRoot or does not exist" });
    }

    let rawPlanJson = null;
    let rawPlanMd = null;
    let planObj = null;
    let specDir = null;
    let specJsonExists = false;
    let specObj = null;
    let specId = null;
    const contracts = {};
    let computedPlanFp = null;

    if (planDirReal) {
      rawPlanJson = readRegularCappedFile(fsImpl, path.join(planDirReal, "plan.json"), "plan.json", errors);
      if (rawPlanJson !== null) {
        try {
          planObj = JSON.parse(rawPlanJson);
        } catch {
          errors.push({ path: "plan.json", message: "plan.json is not valid JSON" });
        }
      }

      if (planObj !== null) {
        const planRes = validate(schemas["plan.schema.json"], planObj, { schemas });
        if (!planRes.ok) {
          for (const e of planRes.errors) {
            errors.push({
              path: e.path === "$" ? "plan.json" : `plan.json:${e.path}`,
              message: e.message
            });
          }
        }
        const dirBase = path.basename(planDirReal);
        if (typeof planObj.id === "string" && planObj.id !== dirBase) {
          errors.push({
            path: "plan.json.id",
            message: `plan.json id "${planObj.id}" must match directory name "${dirBase}"`
          });
        }
      }

      rawPlanMd = readRegularCappedFile(fsImpl, path.join(planDirReal, "plan.md"), "plan.md", errors);

      // specId check
      specDir = path.resolve(planDirReal, "..", "..");
      const specJsonPath = path.join(specDir, "spec.json");
      try {
        fsImpl.lstatSync(specJsonPath);
        specJsonExists = true;
      } catch (err) {
        if (err?.code !== "ENOENT") specJsonExists = true;
      }

      if (specJsonExists) {
        const rawSpec = readRegularCappedFile(fsImpl, specJsonPath, "spec.json", errors);
        if (rawSpec !== null) {
          try {
            specObj = JSON.parse(rawSpec);
          } catch {
            errors.push({ path: "spec.json", message: "spec.json is not valid JSON" });
          }
          if (specObj !== null) {
            if (
              typeof specObj.id !== "string" ||
              !SPEC_ID_RE.test(specObj.id) ||
              specObj.id.length > MAX_SPEC_ID_LEN
            ) {
              errors.push({
                path: "spec.json.id",
                message: `spec.json id does not match required pattern or exceeds ${MAX_SPEC_ID_LEN} chars`
              });
            } else {
              specId = specObj.id;
            }
          }
        }
      } else {
        const inferred = path.basename(specDir);
        if (!SPEC_ID_RE.test(inferred) || inferred.length > MAX_SPEC_ID_LEN) {
          errors.push({
            path: "specId",
            message: `Inferred specId "${inferred}" does not match required pattern or exceeds ${MAX_SPEC_ID_LEN} chars`
          });
        } else {
          specId = inferred;
        }
      }

      // Referenced contracts validation & snapshot capture
      const contractPaths = Array.isArray(planObj?.contracts) ? planObj.contracts : [];
      let specReal = null;
      try {
        specReal = fsImpl.realpathSync(specDir);
      } catch {
        if (contractPaths.length > 0) {
          errors.push({ path: "planDir", message: "spec directory unreadable" });
        }
      }

      if (specReal && contractPaths.length > 0) {
        for (const cp of contractPaths) {
          if (typeof cp !== "string" || !cp || path.isAbsolute(cp)) {
            errors.push({ path: String(cp), message: "invalid contract path" });
            continue;
          }
          let real;
          try {
            real = fsImpl.realpathSync(path.resolve(specReal, cp));
          } catch {
            errors.push({ path: cp, message: "contract file missing or unreadable" });
            continue;
          }
          if (real !== specReal && !real.startsWith(specReal + path.sep)) {
            errors.push({ path: cp, message: "contract escapes spec directory" });
            continue;
          }
          let st;
          try {
            st = fsImpl.statSync(real);
          } catch {
            errors.push({ path: cp, message: "contract file unreadable" });
            continue;
          }
          if (!st.isFile() || st.size > MAX_FILE_BYTES) {
            errors.push({ path: cp, message: `contract file invalid or exceeds ${MAX_FILE_BYTES} bytes` });
            continue;
          }
          try {
            contracts[cp] = fsImpl.readFileSync(real, "utf8");
          } catch {
            errors.push({ path: cp, message: "contract file unreadable" });
          }
        }
      }

      if (errors.length === 0) {
        try {
          computedPlanFp = planFp(planDirReal, contractPaths);
        } catch (err) {
          if (err instanceof SwarmError && err.code === "E_PLAN_INVALID") {
            const sub = Array.isArray(err.details?.errors) ? err.details.errors : [{ path: "planDir", message: err.message }];
            errors.push(...sub);
          } else {
            throw err;
          }
        }
      }
    }

    if (errors.length > 0) {
      fail("E_PLAN_INVALID", { errors }, "Plan validation failed");
    }

    // 4a. Full plan check (cycles, overlaps, test-shaped builder globs, warnings)
    const testGlobs = Array.isArray(configObj?.testGlobs)
      ? [...configObj.testGlobs]
      : [...DEFAULT_TEST_GLOBS];
    const checkRes = checkPlan(planDirReal, { schemas, testGlobs, fs: fsImpl });
    if (checkRes.errors.length > 0) {
      const allTestGlob = checkRes.errors.every((e) => e.kind === "test-glob");
      fail(
        allTestGlob ? "E_TEST_GLOB_IN_BUILDER" : "E_PLAN_INVALID",
        { errors: checkRes.errors },
        allTestGlob ? "Builder task has test-shaped glob" : "Plan check failed"
      );
    }

    // 4b. spec.json schema, duplicate-id, membership, and open dependency gate
    if (specJsonExists) {
      const { errors: specErrors } = validateSpecObject(specObj, { schemas });
      if (specErrors.length > 0) {
        fail("E_PLAN_INVALID", { errors: specErrors }, "spec.json is invalid");
      }
      const specEntry = specObj.plans.find((p) => p.id === planObj.id);
      if (!specEntry) {
        fail(
          "E_PLAN_INVALID",
          { errors: [{ kind: "missing", file: "spec.json#plans" }] },
          `Plan "${planObj.id}" is not listed in spec.json`
        );
      }
      const openDeps = (specEntry.deps ?? []).filter(
        (depId) => !isClosed(specDir, depId, fsImpl)
      );
      if (openDeps.length > 0) {
        fail(
          "E_DEPS_OPEN",
          { open: openDeps },
          `Plan "${planObj.id}" has open dependencies: ${openDeps.join(", ")}`
        );
      }
    }

    // 5. Refuse if bundleRoot is equal to or inside repoRoot
    let realBundle;
    try {
      realBundle = fsImpl.realpathSync(bundleRoot);
    } catch {
      realBundle = path.resolve(bundleRoot);
    }
    if (realBundle === realRepo || realBundle.startsWith(realRepo + path.sep)) {
      fail("E_BUNDLE_WRITE", { bundleRoot: realBundle }, "Bundle root must be outside repository root");
    }

    // Build run object (AC-1 literal fields)
    const ts = now();
    const iso = ts.toISOString();
    const token = generateToken();
    const relPlanDir = path.relative(realRepo, planDirReal).split(path.sep).join("/");
    const baseSha = head(paths.repoRoot, gitOpts);

    const runObj = {
      schema: "d3n-swarm/run@1",
      rev: 1,
      runId: `${planObj.id}-${formatUtcStamp(ts)}`,
      specId,
      planId: planObj.id,
      planDir: relPlanDir,
      planFp: computedPlanFp,
      base: baseSha,
      branch: curBranch,
      status: "ACTIVE",
      owner: {
        harness,
        tokenHash: hashToken(token),
        since: iso
      },
      createdAt: iso,
      tasks: planObj.tasks.map((t) => ({
        id: t.id,
        role: t.role,
        globs: t.globs,
        weight: t.weight,
        deps: t.deps ?? [],
        state: "pending",
        attempts: 0,
        quotaRetries: 0,
        model: null,
        history: []
      })),
      reviews: {},
      amendments: [],
      requiredReviews: planObj.reviews ?? ["spec", "quality"],
      verifyCmd: planObj.verify?.test ?? configObj?.verify?.test ?? ["npm", "test"]
    };

    const snapshot = {
      planJson: rawPlanJson,
      planMd: rawPlanMd,
      contracts
    };

    createRun(paths, runObj, snapshot, { bundleRoot });
    return {
      exitCode: 0,
      result: envelope({ runId: runObj.runId, token, warnings: checkRes.warnings })
    };
  } catch (err) {
    if (err instanceof SwarmError) {
      return { exitCode: exitFor(err.code), result: envelope(err) };
    }
    throw err;
  }
}
