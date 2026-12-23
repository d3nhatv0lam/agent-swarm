import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { MAX_FILE_BYTES, fail } from "./errors.mjs";
import { loadSchemas, readConfig, validate } from "./schema.mjs";

export function loadModels(bundleRoot) {
  const filePath = path.join(bundleRoot, "models.json");
  let st;
  try {
    st = fs.lstatSync(filePath);
  } catch (err) {
    fail(
      "E_MODELS_INVALID",
      { path: "models.json", reason: err?.code ?? "stat failed" },
      "models.json is missing or unreadable"
    );
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    fail(
      "E_MODELS_INVALID",
      { path: "models.json", reason: "not a regular file" },
      "models.json must be a regular file"
    );
  }
  if (st.size > MAX_FILE_BYTES) {
    fail(
      "E_MODELS_INVALID",
      { path: "models.json", reason: `exceeds ${MAX_FILE_BYTES} bytes` },
      `models.json exceeds ${MAX_FILE_BYTES} bytes`
    );
  }

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    fail(
      "E_MODELS_INVALID",
      { path: "models.json", reason: "invalid JSON" },
      "models.json is not valid JSON"
    );
  }

  const schemas = loadSchemas(bundleRoot);
  const schema = schemas["models.schema.json"];
  const res = validate(schema, parsed, { schemas });
  if (!res.ok) {
    fail("E_MODELS_INVALID", { errors: res.errors }, "models.json failed schema validation");
  }

  return {
    weights: parsed.weights,
    reviewer: parsed.reviewer,
    orchestrator: parsed.orchestrator,
    ...(parsed.agySubagent && typeof parsed.agySubagent === "object" && !Array.isArray(parsed.agySubagent)
      ? { agySubagent: parsed.agySubagent }
      : {})
  };
}

/** The list for a weight or "reviewer": the plan's, else the repo config's, else the bundle's. Lists are not merged. */
export function modelList(key, { plan, models, paths, bundleRoot, fs: fsImpl }) {
  const cfg = readConfig(paths, { bundleRoot, fs: fsImpl });
  if (cfg.status === "invalid") fail("E_PLAN_INVALID", { errors: cfg.errors }, "config.json failed schema validation");
  return plan?.models?.[key] ?? cfg.config?.models?.[key] ?? (key === "reviewer" ? models.reviewer : models.weights[key]);
}

/** `*` in an entry stands for a version (`4-`, `4.1-`, `5-5`, or nothing), so a new release needs no edit. */
export function matchesModel(entry, model) {
  if (typeof entry?.model !== "string") return false;
  const parts = entry.model.split("*").map((s) => s.replace(/[.]/g, "\\."));
  return new RegExp(`^${parts.join("(\\d+([.-]\\d+)*-?)?")}$`).test(model);
}

/** First entry that allows `model`, carrying the real name instead of the pattern. */
export function pickEntry(list, model, effort) {
  if (!Array.isArray(list) || typeof model !== "string") return null;
  const entry = list.find((e) => matchesModel(e, model) && (effort === undefined || e.effort === effort));
  return entry ? { ...entry, model } : null;
}

/** Models this agy account offers, as `agy:<id>` without the effort suffix; null when agy cannot tell. */
export function agyModels() {
  const res = spawnSync("agy", ["models"], { encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] });
  if (res.status !== 0) return null;
  const ids = [...res.stdout.matchAll(/^(\S+)\t/gm)].map((m) => `agy:${m[1].replace(/-(none|low|medium|high|xhigh|max)$/, "")}`);
  return ids.length ? ids : null;
}

export function dispatchFor(entry, { agySubagent } = {}) {
  const rawModel = entry?.model;
  const idx = typeof rawModel === "string" ? rawModel.indexOf(":") : -1;
  if (idx <= 0 || idx === rawModel.length - 1) {
    fail("E_MODELS_INVALID", { model: rawModel ?? null }, "Model entry must use <harness>:<id> format");
  }

  const harness = rawModel.slice(0, idx);
  const id = rawModel.slice(idx + 1);
  const effort = entry.effort;

  switch (harness) {
    case "agy":
      return {
        harness: "agy",
        cliArgs: ["--model", id, ...(effort ? ["--effort", effort] : [])],
        subagentModel: agySubagent && Object.hasOwn(agySubagent, id) ? agySubagent[id] : null,
        subagentModelNote: "unverified, advisory output only"
      };
    case "claude":
      return {
        harness: "claude",
        agentModel: id,
        effort: effort ?? null
      };
    case "codex":
      return {
        harness: "codex",
        model: id,
        effort: effort ?? null
      };
    case "generic":
      return {
        harness: "generic",
        model: id
      };
    default:
      fail("E_MODELS_INVALID", { harness }, `Unsupported model harness "${harness}"`);
  }
}
