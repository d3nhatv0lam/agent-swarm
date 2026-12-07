#!/usr/bin/env node
/**
 * Cross-platform adapter exporter (`P4`).
 * Reads canonical `agents/*.md` + `models.json` (+ optional `<outDir>/.swarm/swarm.config.json` overrides)
 * and generates native agent definitions and non-destructive `PreToolUse` hook configs.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadAgents } from "./lib/agents.mjs";
import { relativeTo, toPosix } from "./lib/glob.mjs";

const BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

const CLAUDE_TOOL_MAP = {
  read_file: ["Read", "Glob", "Grep"],
  edit_file: ["Edit"],
  write_file: ["Write"],
  run_command: ["Bash"],
  search_web: ["WebSearch"],
  invoke_subagent: ["Task"]
};

const SLOW_REASONING_MODEL_REGEX = /\b(reasoner|r1|thinking|qwq)\b/i;

function readJsonOrEmpty(file, label) {
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`Invalid JSON in ${label} (${file}): ${err.message}`);
  }
}

export function hookCommandFor(outDir, scriptName, bundleRoot = BUNDLE_ROOT) {
  const absScript = path.join(bundleRoot, "scripts", scriptName);
  const rel = relativeTo(absScript, outDir);
  const target = rel !== null && rel !== "" ? rel : toPosix(absScript);
  return /\s/.test(target) ? `node "${target}"` : `node ${target}`;
}

export function resolveHarnessModel(modelsCfg, swarmCfg, agent, harness) {
  const tierBase = modelsCfg.tiers?.[agent.tier]?.[harness];
  const roleBase = modelsCfg.roleOverrides?.[agent.name]?.[harness];
  const tierUser = swarmCfg.models?.tiers?.[agent.tier]?.[harness] ?? swarmCfg.models?.[agent.tier]?.[harness];
  const roleUser = swarmCfg.models?.roleOverrides?.[agent.name]?.[harness] ?? swarmCfg.models?.roles?.[agent.name]?.[harness];

  if (harness === "codex") {
    return {
      model: null,
      effort: "medium",
      ...(typeof tierBase === "object" ? tierBase : {}),
      ...(typeof roleBase === "object" ? roleBase : {}),
      ...(typeof tierUser === "object" ? tierUser : {}),
      ...(typeof roleUser === "object" ? roleUser : {})
    };
  }
  const pick = (v) => (typeof v === "string" ? v : typeof v?.model === "string" ? v.model : null);
  return pick(roleUser) ?? pick(tierUser) ?? pick(roleBase) ?? pick(tierBase);
}

function mergePreToolUseHook(existing, scriptName, entry) {
  const next = { ...existing };
  const hooks = next.hooks && typeof next.hooks === "object" && !Array.isArray(next.hooks) ? { ...next.hooks } : {};
  const prevPre = Array.isArray(hooks.PreToolUse) ? hooks.PreToolUse : [];
  const kept = prevPre.filter((item) => {
    const inner = Array.isArray(item?.hooks) ? item.hooks : [item];
    return !inner.some((h) => typeof h?.command === "string" && h.command.includes(scriptName));
  });
  hooks.PreToolUse = [...kept, entry];
  next.hooks = hooks;
  return next;
}

export function formatTomlMultiline(text) {
  const clean = String(text).replace(/\r\n/g, "\n");
  return clean.includes("'''") ? JSON.stringify(clean) : `'''\n${clean}\n'''`;
}

export function exportAdapters({ target, outDir, bundleRoot = BUNDLE_ROOT, cheapModel = null, experimental = false }) {
  const agents = [...loadAgents(path.join(bundleRoot, "agents")).values()];
  const modelsCfg = JSON.parse(fs.readFileSync(path.join(bundleRoot, "models.json"), "utf8"));
  const swarmCfg = readJsonOrEmpty(path.join(outDir, ".swarm", "swarm.config.json"), "swarm.config.json");

  if (target === "claude") {
    const agentsOut = path.join(outDir, ".claude", "agents");
    fs.mkdirSync(agentsOut, { recursive: true });
    for (const agent of agents) {
      const claudeModel = resolveHarnessModel(modelsCfg, swarmCfg, agent, "claude") || "sonnet";
      const mappedTools = [...new Set(agent.tools.flatMap((t) => CLAUDE_TOOL_MAP[t] ?? []))];
      const body = agent.body.replace(/\binvoke_subagent\b/g, "Task");
      const lines = ["---", `name: ${agent.name}`, `description: ${JSON.stringify(agent.description)}`, `model: ${claudeModel}`, `tools: ${mappedTools.join(", ")}`, "---", "", body, ""];
      fs.writeFileSync(path.join(agentsOut, `${agent.name}.md`), lines.join("\n"), "utf8");
    }
    const settingsPath = path.join(outDir, ".claude", "settings.json");
    const current = readJsonOrEmpty(settingsPath, ".claude/settings.json");
    const merged = mergePreToolUseHook(current, "hook-claude.mjs", {
      matcher: "Bash|Edit|Write|MultiEdit|NotebookEdit",
      hooks: [{ type: "command", command: hookCommandFor(outDir, "hook-claude.mjs", bundleRoot), timeout: 10 }]
    });
    fs.writeFileSync(settingsPath, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
    return { agentsDir: agentsOut, hookConfig: settingsPath };
  }

  if (target === "codex") {
    const destDir = path.join(outDir, ".codex", "agents");
    fs.mkdirSync(destDir, { recursive: true });
    for (const agent of agents) {
      const codex = resolveHarnessModel(modelsCfg, swarmCfg, agent, "codex");
      const safeName = agent.name.replace(/-/g, "_");
      const lines = [
        `name = ${JSON.stringify(safeName)}`,
        `description = ${JSON.stringify(agent.description)}`,
        ...(codex.model ? [`model = ${JSON.stringify(codex.model)}`] : []),
        `model_reasoning_effort = ${JSON.stringify(codex.effort)}`,
        ...(agent.readOnly ? [`sandbox_mode = "read-only"`] : []),
        `developer_instructions = ${formatTomlMultiline(agent.body)}`,
        ""
      ];
      fs.writeFileSync(path.join(destDir, `${safeName}.toml`), lines.join("\n"), "utf8");
    }
    const hooksPath = path.join(outDir, ".codex", "hooks.json");
    const currentHooks = readJsonOrEmpty(hooksPath, ".codex/hooks.json");
    const mergedHooks = mergePreToolUseHook(currentHooks, "hook-codex.mjs", {
      matcher: "Bash|shell|local_shell|exec_command|container\\.exec|apply_patch",
      hooks: [{ type: "command", command: hookCommandFor(outDir, "hook-codex.mjs", bundleRoot), timeout: 10 }]
    });
    fs.writeFileSync(hooksPath, `${JSON.stringify(mergedHooks, null, 2)}\n`, "utf8");
    return {
      agentsDir: destDir,
      hookConfig: hooksPath,
      note: "Codex hooks require explicit user trust: run `/hooks` inside Codex CLI to approve `.codex/hooks.json`."
    };
  }

  if (target === "byok") {
    if (!experimental) {
      throw new Error('Target "byok" is gated behind --experimental.');
    }
    const tier3Model = cheapModel || resolveHarnessModel(modelsCfg, swarmCfg, { name: "fast-executor", tier: "TIER_3_FAST_CHEAP" }, "byok");
    if (SLOW_REASONING_MODEL_REGEX.test(tier3Model)) {
      throw new Error(`[Guardrail] "${tier3Model}" is a slow reasoning model. Layer-3 Executor requires a fast non-thinking model.`);
    }
    const destDir = path.join(outDir, ".swarm", "adapters");
    fs.mkdirSync(destDir, { recursive: true });
    const routing = {
      dataPolicy: { requireZeroDataRetention: true, forbidSecretsAndEnvFiles: true },
      roles: Object.fromEntries(
        agents.map((a) => [
          a.name,
          { tier: a.tier, model: a.tier === "TIER_3_FAST_CHEAP" ? tier3Model : resolveHarnessModel(modelsCfg, swarmCfg, a, "byok") }
        ])
      )
    };
    const outFile = path.join(destDir, "byok-routing.json");
    fs.writeFileSync(outFile, `${JSON.stringify(routing, null, 2)}\n`, "utf8");
    return { routingFile: outFile };
  }

  throw new Error(`Unsupported --target "${target}". Expected: claude | codex${experimental ? " | byok" : ""}`);
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  const args = process.argv.slice(2);
  const getArg = (flag, fallback) => { const i = args.indexOf(flag); return i !== -1 && args[i + 1] ? args[i + 1] : fallback; };
  const target = getArg("--target", "");
  const outDir = path.resolve(getArg("--out", process.cwd()));
  const cheapModel = getArg("--cheap-model", null);
  const experimental = args.includes("--experimental");
  const res = exportAdapters({ target, outDir, cheapModel, experimental });
  process.stdout.write(`Exported ${target} adapter configs to: ${res.agentsDir ?? res.routingFile}\n`);
  if (res.note) process.stdout.write(`Note: ${res.note}\n`);
}
