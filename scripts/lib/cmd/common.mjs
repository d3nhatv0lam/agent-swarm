import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const MAX_FILE_BYTES = 1024 * 1024;

const CONSTITUTION_PATH = new URL("../../schemas/constitution.json", import.meta.url);

let cachedRuleMap = null;

function getRuleMap() {
  if (cachedRuleMap) return cachedRuleMap;
  const ruleMap = {
    E_USAGE: null,
    E_LOCK_BUSY: null,
    E_STALE_REV: null,
    E_NO_RUN: null,
    E_NO_REPO: null,
    E_MODELS_INVALID: null,
    E_SHIM_FOREIGN: null,
    E_INTERNAL: null,
    E_TAKEOVER_REQUIRED: "R-025"
  };
  try {
    const st = fs.lstatSync(CONSTITUTION_PATH);
    if (st.isFile() && st.size <= MAX_FILE_BYTES) {
      const constitution = JSON.parse(fs.readFileSync(CONSTITUTION_PATH, "utf8"));
      for (const entry of constitution?.rules ?? []) {
        if (entry?.code && entry.code !== "-") {
          ruleMap[entry.code] = entry.id;
        }
      }
    }
  } catch {}
  cachedRuleMap = Object.freeze(ruleMap);
  return cachedRuleMap;
}

export const RULE_OF = new Proxy(
  {},
  {
    get(_t, prop) {
      return getRuleMap()[prop];
    },
    has(_t, prop) {
      return prop in getRuleMap();
    },
    ownKeys() {
      return Reflect.ownKeys(getRuleMap());
    },
    getOwnPropertyDescriptor(_t, prop) {
      const desc = Reflect.getOwnPropertyDescriptor(getRuleMap(), prop);
      return desc ? { ...desc, configurable: true } : undefined;
    },
    set() {
      return false;
    },
    defineProperty() {
      return false;
    },
    deleteProperty() {
      return false;
    }
  }
);

export class SwarmError extends Error {
  constructor(code, details = {}, message) {
    super(message ?? code);
    this.name = "SwarmError";
    this.code = code;
    this.rule = RULE_OF[code] ?? null;
    this.details = details ?? {};
  }
}

export function fail(code, details = {}, message) {
  throw new SwarmError(code, details, message);
}

export function parseFlags(args = [], spec = {}) {
  const valueFlags = new Set(spec.value ?? []);
  const repeatableFlags = new Set(spec.repeatable ?? []);
  const boolFlags = new Set(spec.bool ?? ["--json"]);
  const allowEmpty = new Set(spec.allowEmpty ?? []);
  const maxPositionals = spec.maxPositionals ?? 0;

  const flags = {};
  for (const f of boolFlags) {
    flags[f.replace(/^--/, "")] = false;
  }
  for (const f of repeatableFlags) {
    flags[f.replace(/^--/, "")] = [];
  }
  const positionals = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith("-")) {
      const eqIdx = arg.indexOf("=");
      if (eqIdx !== -1) {
        const flag = arg.slice(0, eqIdx);
        const val = arg.slice(eqIdx + 1);
        const isValue = valueFlags.has(flag);
        const isRepeatable = repeatableFlags.has(flag);
        if (!isValue && !isRepeatable) {
          fail("E_USAGE", { arg }, `Unknown argument: ${arg}`);
        }
        const key = flag.replace(/^--/, "");
        if (isValue && Object.hasOwn(flags, key)) {
          fail("E_USAGE", { flag }, `Duplicate ${flag} flag`);
        }
        if (val === "" && !allowEmpty.has(flag)) {
          fail("E_USAGE", { flag }, `Missing value for ${flag}`);
        }
        if (isRepeatable) {
          flags[key].push(val);
        } else {
          flags[key] = val;
        }
        continue;
      }

      if (boolFlags.has(arg)) {
        flags[arg.replace(/^--/, "")] = true;
        continue;
      }

      const isValue = valueFlags.has(arg);
      const isRepeatable = repeatableFlags.has(arg);
      if (isValue || isRepeatable) {
        const key = arg.replace(/^--/, "");
        if (isValue && Object.hasOwn(flags, key)) {
          fail("E_USAGE", { flag: arg }, `Duplicate ${arg} flag`);
        }
        const next = args[++i];
        if (next === undefined || next.startsWith("-") || (next === "" && !allowEmpty.has(arg))) {
          fail("E_USAGE", { flag: arg }, `Missing value for ${arg}`);
        }
        if (isRepeatable) {
          flags[key].push(next);
        } else {
          flags[key] = next;
        }
        continue;
      }

      fail("E_USAGE", { arg }, `Unknown argument: ${arg}`);
    }

    if (positionals.length >= maxPositionals) {
      fail("E_USAGE", { arg }, `Unexpected argument: ${arg}`);
    }
    positionals.push(arg);
  }

  return { flags, positionals };
}

export function exitFor(code) {
  if (code === "E_USAGE") return 64;
  if (code === "E_LOCK_BUSY") return 73;
  return 2;
}

export function generateToken() {
  return crypto.randomBytes(32).toString("hex");
}

export function hashToken(token) {
  return `sha256:${crypto.createHash("sha256").update(token, "utf8").digest("hex")}`;
}

export function checkToken(run, token) {
  if (typeof token !== "string" || !/^[0-9a-f]{64}$/.test(token)) {
    fail("E_NOT_OWNER", { reason: "invalid token format" }, "Owner token missing or invalid");
  }
  const expected = typeof run?.owner?.tokenHash === "string" ? run.owner.tokenHash : "";
  const actualBuf = Buffer.from(hashToken(token), "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    fail("E_NOT_OWNER", { reason: "token mismatch" }, "Owner token does not match current run owner");
  }
}

export function envelope(resultOrError) {
  if (resultOrError instanceof SwarmError) {
    return {
      ok: false,
      code: resultOrError.code,
      rule: resultOrError.rule ?? null,
      message: resultOrError.message,
      details: resultOrError.details ?? {}
    };
  }
  return {
    ok: true,
    ...(resultOrError ?? {})
  };
}

export function formatUtcStamp(date = new Date()) {
  const pad = (n, len = 2) => String(n).padStart(len, "0");
  return (
    `${pad(date.getUTCFullYear(), 4)}` +
    `${pad(date.getUTCMonth() + 1)}` +
    `${pad(date.getUTCDate())}T` +
    `${pad(date.getUTCHours())}` +
    `${pad(date.getUTCMinutes())}` +
    `${pad(date.getUTCSeconds())}Z`
  );
}

export function readJsonCapped(fsImpl, filePath) {
  let st;
  try {
    st = fsImpl.lstatSync(filePath);
  } catch {
    return null;
  }
  if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_FILE_BYTES) {
    return null;
  }
  try {
    return JSON.parse(fsImpl.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

export function planDirAbs(paths, run, fsImpl = fs) {
  const pd = run?.planDir;
  if (
    typeof pd !== "string" ||
    !pd ||
    path.isAbsolute(pd) ||
    pd.startsWith("/") ||
    pd.includes("\\") ||
    pd.split("/").includes("..")
  ) {
    fail("E_STATE_CORRUPT", { planDir: pd }, "Invalid planDir in run.json");
  }

  let repoReal;
  try {
    repoReal = fsImpl.realpathSync(paths.repoRoot);
  } catch {
    fail("E_STATE_CORRUPT", { planDir: pd }, "Invalid planDir in run.json");
  }

  const candidate = path.resolve(paths.repoRoot, pd);
  try {
    const planReal = fsImpl.realpathSync(candidate);
    if (planReal !== repoReal && !planReal.startsWith(repoReal + path.sep)) {
      fail("E_STATE_CORRUPT", { planDir: pd }, "Invalid planDir in run.json");
    }
    return planReal;
  } catch (err) {
    if (err instanceof SwarmError) throw err;
    if (err?.code === "ENOENT") {
      try {
        const lst = fsImpl.lstatSync(candidate);
        if (lst.isSymbolicLink()) {
          fail("E_STATE_CORRUPT", { planDir: pd }, "Invalid planDir in run.json");
        }
      } catch (lErr) {
        if (lErr instanceof SwarmError) throw lErr;
      }

      let ancestor = path.dirname(candidate);
      while (true) {
        try {
          const ancestorReal = fsImpl.realpathSync(ancestor);
          if (ancestorReal !== repoReal && !ancestorReal.startsWith(repoReal + path.sep)) {
            fail("E_STATE_CORRUPT", { planDir: pd }, "Invalid planDir in run.json");
          }
          return candidate;
        } catch (ancErr) {
          if (ancErr instanceof SwarmError) throw ancErr;
          if (ancErr?.code === "ENOENT") {
            try {
              const ancStat = fsImpl.lstatSync(ancestor);
              if (ancStat.isSymbolicLink()) {
                fail("E_STATE_CORRUPT", { planDir: pd }, "Invalid planDir in run.json");
              }
            } catch (lErr) {
              if (lErr instanceof SwarmError) throw lErr;
            }
            const parent = path.dirname(ancestor);
            if (parent === ancestor) {
              fail("E_STATE_CORRUPT", { planDir: pd }, "Invalid planDir in run.json");
            }
            ancestor = parent;
            continue;
          }
          fail("E_STATE_CORRUPT", { planDir: pd }, "Invalid planDir in run.json");
        }
      }
    }
    fail("E_STATE_CORRUPT", { planDir: pd }, "Invalid planDir in run.json");
  }
}

export const FIX_HINTS = Object.freeze({
  E_USAGE: "check command usage and flags",
  E_NO_REPO: "run inside a git repository",
  E_NO_RUN: "run d3n-swarm start <planDir> --as <harness>",
  E_RUN_EXISTS: "run d3n-swarm status or close/abort the active run",
  E_BAD_BASE: "clean the working tree and checkout a non-default branch",
  E_PLAN_INVALID: "fix plan.json, plan.md, config.json, or contract paths and retry",
  E_BUNDLE_WRITE: "move the bundle outside the repo and keep bundle/hook files unmodified",
  E_NOT_OWNER: "run d3n-swarm resume --as <harness> or pass the current --token",
  E_TAKEOVER_REQUIRED: "run d3n-swarm takeover --as <harness> from an interactive TTY",
  E_HUMAN_REQUIRED: "run the command from an interactive TTY and type the confirmation text",
  E_PAUSED: "run d3n-swarm resume from an interactive TTY",
  E_HEAD_MOVED: "restore HEAD to base, or pause and resume to rebase base to HEAD",
  E_PLAN_CHANGED: "restore the frozen plan files or amend the plan",
  E_STATE_CORRUPT: "run d3n-swarm abort from an interactive TTY",
  E_STALE_REV: "run d3n-swarm status to refresh state and retry",
  E_LOCK_BUSY: "wait for the active writer to finish and retry",
  E_ARCHIVE_FAILED: "resolve the archive/handover conflict and retry",
  E_TASKS_OPEN: "complete all open tasks before closing the run",
  E_OUT_OF_SCOPE: "revert or move edits outside the task owns globs",
  E_REVIEW_INVALID: "re-run the review for the current contentFp with a valid reviewer",
  E_AMEND_NEEDS_HUMAN: "run d3n-swarm plan amend from an interactive TTY with human confirmation",
  E_MODEL_NOT_ALLOWED: "select an allowed model from models.json for this role",
  E_MODEL_DIVERSITY: "select a reviewer model different from the implementer model",
  E_BAD_TASK_STATE: "check task state with d3n-swarm status before transitioning",
  E_ATTEMPTS_EXHAUSTED: "escalate to a human; task retry attempts are exhausted",
  E_DEPS_OPEN: "complete all dependency tasks or plans before starting",
  E_TEST_GLOB_IN_BUILDER: "move test-shaped globs from builder tasks to a test-agent task",
  E_NO_EVIDENCE: "run d3n-swarm verify --token <token>",
  E_RED_REQUIRED: "run d3n-swarm verify --red --token <token>",
  E_VACUOUS_TEST: "make the listed tests fail at base",
  E_AC_UNTESTED: "reference the listed AC ids in a new test",
  E_NO_LESSONS: "add a draft handover.md with ## Pitfalls & Lessons and update docs/LESSONS.md or record a Lessons: none reason",
  E_MODELS_INVALID: "fix models.json to satisfy the models schema",
  E_SHIM_FOREIGN: "remove or replace the foreign shim at the target path",
  E_ROLE_UNKNOWN: "specify a valid swarm role name",
  E_INTERNAL: "inspect error details and report an internal swarm error"
});

export function formatRefusal(err) {
  return `${err.code} (${err.rule ?? "none"}): ${FIX_HINTS[err.code] ?? err.message}`;
}
