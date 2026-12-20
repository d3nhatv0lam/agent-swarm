import crypto from "node:crypto";
import fs from "node:fs";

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
  E_ARCHIVE_FAILED: "resolve the archive/handover conflict and retry"
});

export function formatRefusal(err) {
  return `${err.code} (${err.rule ?? "none"}): ${FIX_HINTS[err.code] ?? err.message}`;
}
