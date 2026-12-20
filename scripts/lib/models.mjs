import fs from "node:fs";
import path from "node:path";
import { MAX_FILE_BYTES, fail } from "./cmd/common.mjs";
import { loadSchemas, validate } from "./schema.mjs";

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

export function pickEntry(list, model, effort) {
  if (!Array.isArray(list) || typeof model !== "string") return null;
  for (const entry of list) {
    if (entry && entry.model === model && (effort === undefined || entry.effort === effort)) {
      return entry;
    }
  }
  return null;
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
