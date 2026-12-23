import fs from "node:fs";

export const MAX_FILE_BYTES = 1024 * 1024;

const CONSTITUTION_PATH = new URL("../schemas/constitution.json", import.meta.url);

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
    E_UPDATE_FAILED: null,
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
