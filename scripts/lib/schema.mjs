import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MAX_FILE_BYTES } from "./errors.mjs";
import { CHECKED, LAUNCHERS } from "./hook-rules.mjs";
import { progOf } from "./wrappers.mjs";

const DEFAULT_BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));

const META_KEYWORDS = new Set([
  "$schema",
  "$id",
  "title",
  "description",
  "default",
  "examples",
  "$defs"
]);

const VALIDATION_KEYWORDS = new Set([
  "type",
  "const",
  "enum",
  "pattern",
  "format",
  "required",
  "properties",
  "patternProperties",
  "additionalProperties",
  "items",
  "contains",
  "anyOf",
  "minItems",
  "maxItems",
  "minimum",
  "maximum",
  "minLength",
  "$ref"
]);

const DATE_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function isPlainObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (const k of keysA) {
      if (!Object.hasOwn(b, k) || !deepEqual(a[k], b[k])) return false;
    }
    return true;
  }
  return false;
}

function matchesType(value, typeName) {
  switch (typeName) {
    case "null":
      return value === null;
    case "boolean":
      return typeof value === "boolean";
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "array":
      return Array.isArray(value);
    case "object":
      return isPlainObject(value);
    default:
      return false;
  }
}

function childPath(base, key) {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? `${base}.${key}` : `${base}[${JSON.stringify(key)}]`;
}

function resolveRef(ref, currentRoot, schemas) {
  if (typeof ref !== "string" || !ref) {
    return { error: `Invalid $ref "${String(ref)}"` };
  }
  const hashIdx = ref.indexOf("#");
  const filePart = hashIdx === -1 ? ref : ref.slice(0, hashIdx);
  const fragPart = hashIdx === -1 ? "" : ref.slice(hashIdx + 1);

  const targetRoot = filePart ? schemas[filePart] : currentRoot;
  if (!isPlainObject(targetRoot)) {
    return { error: `Unresolved $ref "${ref}" (missing schema "${filePart}")` };
  }
  if (!fragPart || fragPart === "/") {
    return { schema: targetRoot, root: targetRoot };
  }
  if (!fragPart.startsWith("/")) {
    return { error: `Unsupported $ref fragment "${ref}"` };
  }
  const segments = fragPart
    .slice(1)
    .split("/")
    .map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"));
  let cur = targetRoot;
  for (const seg of segments) {
    if (!isPlainObject(cur) || !Object.hasOwn(cur, seg)) {
      return { error: `Unresolved $ref "${ref}"` };
    }
    cur = cur[seg];
  }
  if (!isPlainObject(cur)) {
    return { error: `Unresolved $ref "${ref}" (target is not a schema object)` };
  }
  return { schema: cur, root: targetRoot };
}

function validateNode(schema, value, p, root, schemas, errors) {
  if (!isPlainObject(schema)) {
    errors.push({ path: p, message: "Schema must be an object" });
    return;
  }

  for (const key of Object.keys(schema)) {
    if (META_KEYWORDS.has(key) || key.startsWith("x-") || VALIDATION_KEYWORDS.has(key)) continue;
    errors.push({ path: p, message: `Unsupported schema keyword "${key}"` });
  }

  if (Object.hasOwn(schema, "$ref")) {
    const resolved = resolveRef(schema.$ref, root, schemas);
    if (resolved.error) {
      errors.push({ path: p, message: resolved.error });
    } else {
      validateNode(resolved.schema, value, p, resolved.root, schemas, errors);
    }
  }

  if (Object.hasOwn(schema, "type")) {
    const allowed = Array.isArray(schema.type) ? schema.type : [schema.type];
    const ok = allowed.some((t) => matchesType(value, t));
    if (!ok) {
      errors.push({ path: p, message: `Expected type ${allowed.join(" | ")}` });
      return;
    }
  }

  if (Object.hasOwn(schema, "const")) {
    if (!deepEqual(value, schema.const)) {
      errors.push({ path: p, message: `Expected const ${JSON.stringify(schema.const)}` });
    }
  }

  if (Object.hasOwn(schema, "enum")) {
    if (!Array.isArray(schema.enum) || !schema.enum.some((entry) => deepEqual(value, entry))) {
      errors.push({ path: p, message: `Value must be one of ${JSON.stringify(schema.enum)}` });
    }
  }

  if (Object.hasOwn(schema, "anyOf")) {
    const matched = Array.isArray(schema.anyOf) && schema.anyOf.some((sub) => {
      const subErrors = [];
      validateNode(sub, value, p, root, schemas, subErrors);
      return subErrors.length === 0;
    });
    if (!matched) {
      errors.push({ path: p, message: "Value does not match any schema in anyOf" });
    }
  }

  if (Object.hasOwn(schema, "format")) {
    if (schema.format !== "date-time") {
      errors.push({ path: p, message: `Unsupported format "${schema.format}"` });
    } else if (typeof value === "string") {
      if (!DATE_TIME_RE.test(value) || Number.isNaN(Date.parse(value))) {
        errors.push({ path: p, message: "Invalid date-time format" });
      }
    }
  }

  if (typeof value === "string") {
    if (Object.hasOwn(schema, "minLength") && value.length < schema.minLength) {
      errors.push({ path: p, message: `String length must be >= ${schema.minLength}` });
    }
    if (Object.hasOwn(schema, "pattern")) {
      const re = new RegExp(schema.pattern);
      if (!re.test(value)) {
        errors.push({ path: p, message: `String does not match pattern ${schema.pattern}` });
      }
    }
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    if (Object.hasOwn(schema, "minimum") && value < schema.minimum) {
      errors.push({ path: p, message: `Number must be >= ${schema.minimum}` });
    }
    if (Object.hasOwn(schema, "maximum") && value > schema.maximum) {
      errors.push({ path: p, message: `Number must be <= ${schema.maximum}` });
    }
  }

  if (Array.isArray(value)) {
    if (Object.hasOwn(schema, "minItems") && value.length < schema.minItems) {
      errors.push({ path: p, message: `Array must have at least ${schema.minItems} item(s)` });
    }
    if (Object.hasOwn(schema, "maxItems") && value.length > schema.maxItems) {
      errors.push({ path: p, message: `Array must have at most ${schema.maxItems} item(s)` });
    }
    if (Object.hasOwn(schema, "items")) {
      for (let i = 0; i < value.length; i++) {
        validateNode(schema.items, value[i], `${p}[${i}]`, root, schemas, errors);
      }
    }
    if (Object.hasOwn(schema, "contains")) {
      const found = value.some((item, i) => {
        const subErrors = [];
        validateNode(schema.contains, item, `${p}[${i}]`, root, schemas, subErrors);
        return subErrors.length === 0;
      });
      if (!found) {
        errors.push({ path: p, message: "Array does not contain a matching item" });
      }
    }
  }

  if (isPlainObject(value)) {
    if (Object.hasOwn(schema, "required") && Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (!Object.hasOwn(value, reqKey)) {
          errors.push({ path: childPath(p, reqKey), message: `Missing required property "${reqKey}"` });
        }
      }
    }

    const props = isPlainObject(schema.properties) ? schema.properties : null;
    if (props) {
      for (const [k, sub] of Object.entries(props)) {
        if (Object.hasOwn(value, k)) {
          validateNode(sub, value[k], childPath(p, k), root, schemas, errors);
        }
      }
    }

    const patternEntries = isPlainObject(schema.patternProperties)
      ? Object.entries(schema.patternProperties).map(([pat, sub]) => [new RegExp(pat), sub])
      : [];

    if (patternEntries.length > 0) {
      for (const k of Object.keys(value)) {
        for (const [re, sub] of patternEntries) {
          if (re.test(k)) {
            validateNode(sub, value[k], childPath(p, k), root, schemas, errors);
          }
        }
      }
    }

    if (Object.hasOwn(schema, "additionalProperties")) {
      for (const k of Object.keys(value)) {
        const inProps = props !== null && Object.hasOwn(props, k);
        const inPattern = patternEntries.some(([re]) => re.test(k));
        if (inProps || inPattern) continue;
        if (schema.additionalProperties === false) {
          errors.push({ path: childPath(p, k), message: `Additional property "${k}" is not allowed` });
        } else if (isPlainObject(schema.additionalProperties)) {
          validateNode(schema.additionalProperties, value[k], childPath(p, k), root, schemas, errors);
        }
      }
    }
  }
}

export function loadSchemas(bundleRoot = DEFAULT_BUNDLE_ROOT) {
  const dir = path.join(bundleRoot, "scripts", "schemas");
  const entries = fs.readdirSync(dir).filter((name) => name.endsWith(".schema.json")).sort();
  const schemas = {};
  for (const name of entries) {
    const filePath = path.join(dir, name);
    const st = fs.lstatSync(filePath);
    if (!st.isFile() || st.size > MAX_FILE_BYTES) {
      throw new Error(`Schema file invalid or exceeds ${MAX_FILE_BYTES} bytes: ${name}`);
    }
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    const id = typeof parsed.$id === "string" && parsed.$id ? parsed.$id : name;
    schemas[id] = parsed;
    if (id !== name) {
      schemas[name] = parsed;
    }
  }
  return schemas;
}

function checkSchemaKeywords(node, p, errors, visited, schemas) {
  if (!isPlainObject(node) || visited.has(node)) return;
  visited.add(node);

  for (const key of Object.keys(node)) {
    if (META_KEYWORDS.has(key) || key.startsWith("x-") || VALIDATION_KEYWORDS.has(key)) continue;
    errors.push({ path: p, message: `Unsupported schema keyword "${key}"` });
  }

  if (typeof node.$ref === "string" && node.$ref) {
    const hashIdx = node.$ref.indexOf("#");
    const filePart = hashIdx === -1 ? node.$ref : node.$ref.slice(0, hashIdx);
    if (filePart && schemas && isPlainObject(schemas[filePart])) {
      checkSchemaKeywords(schemas[filePart], filePart, errors, visited, schemas);
    }
  }

  if (isPlainObject(node.properties)) {
    for (const [k, sub] of Object.entries(node.properties)) {
      checkSchemaKeywords(sub, childPath(p, k), errors, visited, schemas);
    }
  }
  if (isPlainObject(node.patternProperties)) {
    for (const [k, sub] of Object.entries(node.patternProperties)) {
      checkSchemaKeywords(sub, childPath(p, k), errors, visited, schemas);
    }
  }
  if (isPlainObject(node.additionalProperties)) {
    checkSchemaKeywords(node.additionalProperties, `${p}.additionalProperties`, errors, visited, schemas);
  }
  if (isPlainObject(node.items)) {
    checkSchemaKeywords(node.items, `${p}.items`, errors, visited, schemas);
  }
  if (isPlainObject(node.contains)) {
    checkSchemaKeywords(node.contains, `${p}.contains`, errors, visited, schemas);
  }
  if (Array.isArray(node.anyOf)) {
    for (let i = 0; i < node.anyOf.length; i++) {
      checkSchemaKeywords(node.anyOf[i], `${p}.anyOf[${i}]`, errors, visited, schemas);
    }
  }
  if (isPlainObject(node.$defs)) {
    for (const [k, sub] of Object.entries(node.$defs)) {
      checkSchemaKeywords(sub, `${p}.$defs.${k}`, errors, visited, schemas);
    }
  }
}

export function validate(schema, value, { schemas = {} } = {}) {
  const errors = [];
  if (isPlainObject(schema)) {
    checkSchemaKeywords(schema, "$", errors, new Set(), schemas);
  }
  validateNode(schema, value, "$", schema, schemas, errors);
  return { ok: errors.length === 0, errors };
}

/** The primary worktree's config file when `paths` is a linked worktree, else null. */
export function primaryConfigFileForLinkedWorktree(paths, fsImpl = fs) {
  const repoRoot = paths?.repoRoot;
  if (!repoRoot) return null;
  const dotGit = path.join(repoRoot, ".git");
  try {
    const st = fsImpl.lstatSync(dotGit);
    if (!st.isFile()) return null;
    const text = fsImpl.readFileSync(dotGit, "utf8");
    const m = /^gitdir:\s*(.+)$/m.exec(text);
    if (!m) return null;
    const gitDir = path.resolve(repoRoot, m[1].trim());
    const commondirFile = path.join(gitDir, "commondir");
    let commonGitDir = null;
    try {
      const rel = fsImpl.readFileSync(commondirFile, "utf8").trim();
      if (rel) commonGitDir = path.resolve(gitDir, rel);
    } catch {}
    if (!commonGitDir) return null;
    const primaryRoot = path.dirname(commonGitDir);
    if (path.resolve(primaryRoot) === path.resolve(repoRoot)) return null;
    const relConfig = path.relative(repoRoot, paths.configFile);
    if (!relConfig || relConfig.startsWith("..") || path.isAbsolute(relConfig)) return null;
    return path.join(primaryRoot, relConfig);
  } catch {
    return null;
  }
}

/** Why a `commands.wrappers` entry is refused, or null. Skipping a program the hook checks would hide `git push`. */
function wrapperProblem(entry) {
  const [first, ...rest] = entry.split(" ").map(progOf);
  const rtk = first === "rtk" && rest.length > 0; // `rtk proxy`: rtk itself is skipped already
  // `exec` as a later word is a common subcommand (`aws-vault exec prod`) and takes no options here.
  const bad = [first, ...rest].find((w, i) => (i === 0 ? !rtk && LAUNCHERS.has(w) : w !== "exec" && LAUNCHERS.has(w)) || (CHECKED.has(w) && !(rtk && i === 0)));
  return bad ? `"${entry}" cannot be a wrapper: the hook already checks "${bad}"` : null;
}

/** Schema errors of a parsed config, plus wrappers that would hide a checked program. */
export function configErrors(config, schemas) {
  const { errors } = validate(schemas["config.schema.json"], config, { schemas });
  if (errors.length > 0) return errors;
  return (config.commands?.wrappers ?? []).flatMap((w, i) => {
    const message = wrapperProblem(w);
    return message ? [{ path: `$.commands.wrappers[${i}]`, message }] : [];
  });
}

export function readConfig(paths, { bundleRoot = DEFAULT_BUNDLE_ROOT, schemas, fs: fsOverride } = {}) {
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  let configFile = paths?.configFile;
  if (!configFile) {
    return { status: "missing", config: null, errors: [] };
  }

  let st;
  try {
    st = fsImpl.lstatSync(configFile);
  } catch (err) {
    if (err?.code === "ENOENT" || err?.code === "ENOTDIR") {
      const fallback = primaryConfigFileForLinkedWorktree(paths, fsImpl);
      if (fallback) {
        try {
          st = fsImpl.lstatSync(fallback);
          configFile = fallback;
        } catch (fbErr) {
          if (fbErr?.code === "ENOENT" || fbErr?.code === "ENOTDIR") {
            return { status: "missing", config: null, errors: [] };
          }
          return {
            status: "invalid",
            config: null,
            errors: [{ path: "$", message: `config.json unreadable (${fbErr?.code ?? "stat failed"})` }]
          };
        }
      } else {
        return { status: "missing", config: null, errors: [] };
      }
    } else {
      return {
        status: "invalid",
        config: null,
        errors: [{ path: "$", message: `config.json unreadable (${err?.code ?? "stat failed"})` }]
      };
    }
  }

  if (st.isSymbolicLink() || !st.isFile()) {
    return {
      status: "invalid",
      config: null,
      errors: [{ path: "$", message: "config.json is not a regular file" }]
    };
  }
  if (st.size > MAX_FILE_BYTES) {
    return {
      status: "invalid",
      config: null,
      errors: [{ path: "$", message: `config.json exceeds ${MAX_FILE_BYTES} bytes` }]
    };
  }

  let raw;
  try {
    raw = fsImpl.readFileSync(configFile, "utf8");
  } catch (err) {
    return {
      status: "invalid",
      config: null,
      errors: [{ path: "$", message: `config.json unreadable (${err?.code ?? "read failed"})` }]
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      status: "invalid",
      config: null,
      errors: [{ path: "$", message: "config.json is not valid JSON" }]
    };
  }

  const errors = configErrors(parsed, schemas ?? loadSchemas(bundleRoot));
  if (errors.length > 0) return { status: "invalid", config: null, errors };
  return { status: "ok", config: parsed, errors: [] };
}
