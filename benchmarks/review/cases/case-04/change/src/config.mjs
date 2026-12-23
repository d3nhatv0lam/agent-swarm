const RULES = {
  protectedBranches: (v) => Array.isArray(v) && v.every((b) => typeof b === "string"),
  autonomy: (v) => v === "manual" || v === "auto"
};

export function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

/** Parses the config text. No text means no config. Unknown keys and wrong values are refused. */
export function readConfig(text) {
  if (text === null) return {};
  let config;
  try {
    config = JSON.parse(text);
  } catch {
    fail("E_CONFIG_INVALID", "config is not valid JSON");
  }
  if (config === null || typeof config !== "object" || Array.isArray(config)) fail("E_CONFIG_INVALID", "config must be an object");
  for (const [key, value] of Object.entries(config)) {
    if (!Object.hasOwn(RULES, key) || !RULES[key](value)) fail("E_CONFIG_INVALID", `invalid config key: ${key}`);
  }
  return config;
}
