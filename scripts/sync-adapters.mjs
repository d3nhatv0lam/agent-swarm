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
const REVIEWER_TIER = "TIER_2_REVIEWER";
const SPECIALIST_TIER = "TIER_2_SPECIALIST";

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function readJsonOrEmpty(file, label) {
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`Invalid JSON in ${label} (${file}): ${err.message}`);
  }
}

export function bundlePathFor(outDir, relBundlePath, bundleRoot = BUNDLE_ROOT) {
  const abs = path.join(bundleRoot, ...relBundlePath.split("/"));
  const rel = relativeTo(abs, outDir);
  return rel !== null && rel !== "" ? rel : toPosix(abs);
}

export function hookCommandFor(outDir, scriptName, bundleRoot = BUNDLE_ROOT) {
  const target = bundlePathFor(outDir, `scripts/${scriptName}`, bundleRoot);
  return /\s/.test(target) ? `node "${target}"` : `node ${target}`;
}

export function renderPlanIntakeSkill(raw, outDir, bundleRoot = BUNDLE_ROOT) {
  const templatePath = bundlePathFor(outDir, "spec/PLAN.template.md", bundleRoot);
  const checkPlanPath = bundlePathFor(outDir, "scripts/check-plan.mjs", bundleRoot);
  const checkPlanCmd = /\s/.test(checkPlanPath) ? `node "${checkPlanPath}"` : `node ${checkPlanPath}`;
  const rewritten = String(raw)
    .replace(/\r\n?/g, "\n")
    .replace(/<bundle>\/spec\/PLAN\.template\.md\b|(?<![\w/\\.-])spec\/PLAN\.template\.md\b/g, () => templatePath)
    .replace(
      /node\s+(?:<bundle>\/)?(?:scripts\/)?check-plan\.mjs\b|<bundle>\/scripts\/check-plan\.mjs\b|(?<![\w/\\.-])(?:scripts\/)?check-plan\.mjs\b/g,
      (m) => (m.startsWith("node") ? checkPlanCmd : checkPlanPath)
    );
  return rewritten.endsWith("\n") ? rewritten : `${rewritten}\n`;
}

function hasSpecialistConfig(modelsCfg, swarmCfg, harness) {
  return Boolean(
    modelsCfg?.tiers?.[SPECIALIST_TIER]?.[harness] !== undefined ||
    swarmCfg?.models?.tiers?.[SPECIALIST_TIER]?.[harness] !== undefined ||
    swarmCfg?.models?.[SPECIALIST_TIER]?.[harness] !== undefined
  );
}

function resolveRawHarnessModel(modelsCfg, swarmCfg, agent, harness) {
  const tierBase = modelsCfg?.tiers?.[agent?.tier]?.[harness];
  const roleBase = agent?.name ? modelsCfg?.roleOverrides?.[agent.name]?.[harness] : undefined;
  const tierUser = swarmCfg?.models?.tiers?.[agent?.tier]?.[harness] ?? swarmCfg?.models?.[agent?.tier]?.[harness];
  const roleUser = agent?.name
    ? swarmCfg?.models?.roleOverrides?.[agent.name]?.[harness] ?? swarmCfg?.models?.roles?.[agent.name]?.[harness]
    : undefined;

  if (harness === "codex") {
    return {
      model: null,
      effort: "medium",
      ...(isPlainObject(tierBase) ? tierBase : {}),
      ...(isPlainObject(roleBase) ? roleBase : {}),
      ...(isPlainObject(tierUser) ? tierUser : {}),
      ...(isPlainObject(roleUser) ? roleUser : {})
    };
  }
  if (harness === "agy") {
    return {
      subagentModel: null,
      swarmPin: null,
      ...(isPlainObject(tierBase) ? tierBase : {}),
      ...(isPlainObject(roleBase) ? roleBase : {}),
      ...(isPlainObject(tierUser) ? tierUser : {}),
      ...(isPlainObject(roleUser) ? roleUser : {})
    };
  }
  const pick = (v) => (typeof v === "string" ? v : typeof v?.model === "string" ? v.model : null);
  return pick(roleUser) ?? pick(tierUser) ?? pick(roleBase) ?? pick(tierBase);
}

export function describeReviewerSpecialistCollision(reviewer, specialist, harness) {
  if (harness === "agy") {
    if (!isPlainObject(reviewer) || !isPlainObject(specialist)) return null;
    const parts = [];
    if (reviewer.subagentModel && specialist.subagentModel && reviewer.subagentModel === specialist.subagentModel) {
      parts.push(`subagentModel=${JSON.stringify(reviewer.subagentModel)}`);
    }
    if (reviewer.swarmPin && specialist.swarmPin && reviewer.swarmPin === specialist.swarmPin) {
      parts.push(`swarmPin=${JSON.stringify(reviewer.swarmPin)}`);
    }
    return parts.length ? parts.join(", ") : null;
  }
  if (harness === "codex") {
    if (!isPlainObject(reviewer) || !isPlainObject(specialist)) return null;
    const revModel = reviewer.model || null;
    const specModel = specialist.model || null;
    if (revModel === specModel && reviewer.effort && specialist.effort && reviewer.effort === specialist.effort) {
      return `model=${JSON.stringify(revModel)}, effort=${JSON.stringify(reviewer.effort)}`;
    }
    return null;
  }
  if (typeof reviewer === "string" && typeof specialist === "string" && reviewer === specialist) {
    return JSON.stringify(reviewer);
  }
  return null;
}

export function resolveHarnessModel(modelsCfg, swarmCfg, agent, harness, options = {}) {
  const resolved = resolveRawHarnessModel(modelsCfg, swarmCfg, agent, harness);
  if (agent?.tier === REVIEWER_TIER && hasSpecialistConfig(modelsCfg, swarmCfg, harness)) {
    const specialist = resolveRawHarnessModel(modelsCfg, swarmCfg, { name: "", tier: SPECIALIST_TIER }, harness);
    const detail = describeReviewerSpecialistCollision(resolved, specialist, harness);
    if (detail) {
      const label = agent.name ? `role "${agent.name}" (${REVIEWER_TIER})` : REVIEWER_TIER;
      const msg = `[agent-swarm] Warning: reviewer ${label} on ${harness} collides with ${SPECIALIST_TIER} (${detail}); cross-model review diversity is reduced.`;
      const handled = typeof options.onWarn === "function" || Array.isArray(options.warnings);
      if (typeof options.onWarn === "function") options.onWarn(msg);
      if (Array.isArray(options.warnings)) options.warnings.push(msg);
      if (!handled) process.stderr.write(`${msg}\n`);
    }
  }
  return resolved;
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

function exportPlanIntakeSkill(outDir, bundleRoot, relSkillsDir, warn) {
  const skillSrc = path.join(bundleRoot, "skills", "plan-intake", "SKILL.md");
  const skillsOut = path.join(outDir, ...relSkillsDir.split("/"));
  if (!fs.existsSync(skillSrc)) {
    warn(`[agent-swarm] Warning: plan-intake skill not found at "${toPosix(skillSrc)}"; skipping ${relSkillsDir}/plan-intake export.`);
    return { skillsDir: skillsOut, skillFile: null };
  }
  const skillFile = path.join(skillsOut, "plan-intake", "SKILL.md");
  fs.mkdirSync(path.dirname(skillFile), { recursive: true });
  fs.writeFileSync(skillFile, renderPlanIntakeSkill(fs.readFileSync(skillSrc, "utf8"), outDir, bundleRoot), "utf8");
  return { skillsDir: skillsOut, skillFile };
}

export function exportAdapters({ target, outDir, bundleRoot = BUNDLE_ROOT, cheapModel = null, experimental = false, onWarn = null }) {
  const agents = [...loadAgents(path.join(bundleRoot, "agents")).values()];
  const modelsCfg = JSON.parse(fs.readFileSync(path.join(bundleRoot, "models.json"), "utf8"));
  const swarmCfg = readJsonOrEmpty(path.join(outDir, ".swarm", "swarm.config.json"), "swarm.config.json");
  const warnings = [];
  const warn = (msg) => {
    if (!warnings.includes(msg)) {
      warnings.push(msg);
      if (typeof onWarn === "function") onWarn(msg);
    }
  };
  const hasReviewerAgent = agents.some((a) => a.tier === REVIEWER_TIER);

  if (target === "claude") {
    const agentsOut = path.join(outDir, ".claude", "agents");
    fs.mkdirSync(agentsOut, { recursive: true });
    for (const agent of agents) {
      const claudeModel = resolveHarnessModel(modelsCfg, swarmCfg, agent, "claude", { onWarn: warn }) || "sonnet";
      const mappedTools = [...new Set(agent.tools.flatMap((t) => CLAUDE_TOOL_MAP[t] ?? []))];
      const body = agent.body.replace(/\binvoke_subagent\b/g, "Task");
      const lines = ["---", `name: ${agent.name}`, `description: ${JSON.stringify(agent.description)}`, `model: ${claudeModel}`, `tools: ${mappedTools.join(", ")}`, "---", "", body, ""];
      fs.writeFileSync(path.join(agentsOut, `${agent.name}.md`), lines.join("\n"), "utf8");
    }
    if (!hasReviewerAgent) {
      resolveHarnessModel(modelsCfg, swarmCfg, { name: "", tier: REVIEWER_TIER }, "claude", { onWarn: warn });
    }
    const { skillsDir, skillFile } = exportPlanIntakeSkill(outDir, bundleRoot, ".claude/skills", warn);
    const settingsPath = path.join(outDir, ".claude", "settings.json");
    const current = readJsonOrEmpty(settingsPath, ".claude/settings.json");
    const merged = mergePreToolUseHook(current, "hook-claude.mjs", {
      matcher: "Bash|Edit|Write|MultiEdit|NotebookEdit",
      hooks: [{ type: "command", command: hookCommandFor(outDir, "hook-claude.mjs", bundleRoot), timeout: 10 }]
    });
    fs.writeFileSync(settingsPath, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
    return { agentsDir: agentsOut, skillsDir, skillFile, hookConfig: settingsPath, warnings };
  }

  if (target === "codex") {
    const destDir = path.join(outDir, ".codex", "agents");
    fs.mkdirSync(destDir, { recursive: true });
    for (const agent of agents) {
      const codex = resolveHarnessModel(modelsCfg, swarmCfg, agent, "codex", { onWarn: warn });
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
    if (!hasReviewerAgent) {
      resolveHarnessModel(modelsCfg, swarmCfg, { name: "", tier: REVIEWER_TIER }, "codex", { onWarn: warn });
    }
    const { skillsDir, skillFile } = exportPlanIntakeSkill(outDir, bundleRoot, ".agents/skills", warn);
    const hooksPath = path.join(outDir, ".codex", "hooks.json");
    const currentHooks = readJsonOrEmpty(hooksPath, ".codex/hooks.json");
    const mergedHooks = mergePreToolUseHook(currentHooks, "hook-codex.mjs", {
      matcher: "Bash|shell|local_shell|exec_command|container\\.exec|apply_patch",
      hooks: [{ type: "command", command: hookCommandFor(outDir, "hook-codex.mjs", bundleRoot), timeout: 10 }]
    });
    fs.writeFileSync(hooksPath, `${JSON.stringify(mergedHooks, null, 2)}\n`, "utf8");
    return {
      agentsDir: destDir,
      skillsDir,
      skillFile,
      hookConfig: hooksPath,
      note: "Codex hooks require explicit user trust: run `/hooks` inside Codex CLI to approve `.codex/hooks.json`.",
      warnings
    };
  }

  if (target === "byok") {
    if (!experimental) {
      throw new Error('Target "byok" is gated behind --experimental.');
    }
    const tier3Model = cheapModel || resolveHarnessModel(modelsCfg, swarmCfg, { name: "fast-executor", tier: "TIER_3_FAST_CHEAP" }, "byok", { onWarn: warn });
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
          { tier: a.tier, model: a.tier === "TIER_3_FAST_CHEAP" ? tier3Model : resolveHarnessModel(modelsCfg, swarmCfg, a, "byok", { onWarn: warn }) }
        ])
      )
    };
    if (!hasReviewerAgent) {
      resolveHarnessModel(modelsCfg, swarmCfg, { name: "", tier: REVIEWER_TIER }, "byok", { onWarn: warn });
    }
    const outFile = path.join(destDir, "byok-routing.json");
    fs.writeFileSync(outFile, `${JSON.stringify(routing, null, 2)}\n`, "utf8");
    return { routingFile: outFile, warnings };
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
  for (const w of res.warnings ?? []) process.stderr.write(`${w}\n`);
  process.stdout.write(`Exported ${target} adapter configs to: ${res.agentsDir ?? res.routingFile}\n`);
  if (res.note) process.stdout.write(`Note: ${res.note}\n`);
}
