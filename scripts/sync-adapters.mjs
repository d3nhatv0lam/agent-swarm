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
  invoke_subagent: ["Agent"]
};

const SLOW_REASONING_MODEL_REGEX = /\b(reasoner|r1|thinking|qwq)\b/i;
const REVIEWER_TIER = "TIER_2_REVIEWER";
const SPECIALIST_TIER = "TIER_2_SPECIALIST";

export const GENERIC_MARKER_START = "<!-- agent-swarm:start -->";
export const GENERIC_MARKER_END = "<!-- agent-swarm:end -->";
export const EXPORTED_SKILLS = Object.freeze(["plan-intake", "brainstorm", "nfr-audit", "ui-audit"]);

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

export function bundlePathFor(outDir, relBundlePath, bundleRoot = BUNDLE_ROOT, { preferAbsolute = false } = {}) {
  const abs = path.resolve(bundleRoot, ...relBundlePath.split("/"));
  if (preferAbsolute) {
    return toPosix(abs);
  }
  const rel = relativeTo(abs, outDir);
  return rel !== null && rel !== "" ? rel : toPosix(abs);
}

const SHELL_UNSAFE_PATH_RE = /[\s"'$&|;<>()!*?{}[\]~#`]/;

function formatNodeScriptCommand(target) {
  if (!SHELL_UNSAFE_PATH_RE.test(target)) {
    return `node ${target}`;
  }
  const escaped = target.replace(/(["$`])/g, "\\$1");
  return `node "${escaped}"`;
}

export function hookCommandFor(outDir, scriptName, bundleRoot = BUNDLE_ROOT, { preferAbsolute = false } = {}) {
  const target = bundlePathFor(outDir, `scripts/${scriptName}`, bundleRoot, { preferAbsolute });
  return formatNodeScriptCommand(target);
}

export function renderSkill(raw, outDir, bundleRoot = BUNDLE_ROOT, { preferAbsolute = false } = {}) {
  const templatePath = bundlePathFor(outDir, "spec/PLAN.template.md", bundleRoot, { preferAbsolute });
  const checkPlanPath = bundlePathFor(outDir, "scripts/check-plan.mjs", bundleRoot, { preferAbsolute });
  const checkPlanCmd = formatNodeScriptCommand(checkPlanPath);
  const rewritten = String(raw)
    .replace(/\r\n?/g, "\n")
    .replace(/<bundle>\/spec\/PLAN\.template\.md\b|(?<![\w/\\.-])spec\/PLAN\.template\.md\b/g, () => templatePath)
    .replace(
      /node\s+(?:<bundle>\/)?(?:scripts\/)?check-plan\.mjs\b|<bundle>\/scripts\/check-plan\.mjs\b|(?<![\w/\\.-])(?:scripts\/)?check-plan\.mjs\b/g,
      (m) => (m.startsWith("node") ? checkPlanCmd : checkPlanPath)
    );
  return rewriteBundleScriptRefs(rewritten, outDir, bundleRoot, { preferAbsolute });
}

export const renderPlanIntakeSkill = renderSkill;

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

function findMarkerIndices(text, marker) {
  const hits = [];
  let pos = 0;
  while (pos <= text.length) {
    const idx = text.indexOf(marker, pos);
    if (idx === -1) break;
    hits.push(idx);
    pos = idx + marker.length;
  }
  return hits;
}

export function mergeMarkedBlock(existing, blockContent) {
  const cleanBlock = String(blockContent ?? "").replace(/\r\n?/g, "\n").trimEnd();
  const marked = `${GENERIC_MARKER_START}\n${cleanBlock}\n${GENERIC_MARKER_END}`;
  if (existing === null || existing === undefined || String(existing).trim() === "") {
    return `${marked}\n`;
  }
  const text = String(existing);
  const starts = findMarkerIndices(text, GENERIC_MARKER_START);
  const ends = findMarkerIndices(text, GENERIC_MARKER_END);
  if (starts.length === 0 && ends.length === 0) {
    const base = text.replace(/(?:\r?\n)+$/, "");
    return `${base}\n\n${marked}\n`;
  }
  if (starts.length !== 1 || ends.length !== 1 || ends[0] < starts[0]) {
    throw new Error(
      `Malformed agent-swarm markers in AGENTS.md (found ${starts.length} start, ${ends.length} end); refusing to overwrite.`
    );
  }
  const before = text.slice(0, starts[0]);
  const after = text.slice(ends[0] + GENERIC_MARKER_END.length);
  return `${before}${marked}${after || "\n"}`;
}

export function rewriteBundleScriptRefs(raw, outDir, bundleRoot = BUNDLE_ROOT, { preferAbsolute = false } = {}) {
  const rewritten = String(raw)
    .replace(/\r\n?/g, "\n")
    .replace(/node\s+<bundle>\/scripts\/([\w.-]+\.mjs)\b/g, (_m, script) =>
      hookCommandFor(outDir, script, bundleRoot, { preferAbsolute })
    )
    .replace(/<bundle>\/scripts\/([\w.-]+\.mjs)\b/g, (_m, script) =>
      bundlePathFor(outDir, `scripts/${script}`, bundleRoot, { preferAbsolute })
    )
    .replace(/<bundle>\/spec\/([\w.-]+)\b/g, (_m, file) =>
      bundlePathFor(outDir, `spec/${file}`, bundleRoot, { preferAbsolute })
    )
    .replace(/<bundle>\/skills\/([\w.-]+)\/SKILL\.md\b/g, (_m, skill) =>
      bundlePathFor(outDir, `skills/${skill}/SKILL.md`, bundleRoot, { preferAbsolute })
    );
  return rewritten.endsWith("\n") ? rewritten : `${rewritten}\n`;
}

export function renderGenericAgentsBlock(
  outDir,
  bundleRoot = BUNDLE_ROOT,
  agents = [],
  { preferAbsolute = false, skills = EXPORTED_SKILLS } = {}
) {
  const tplPath = bundlePathFor(outDir, "spec/PLAN.template.md", bundleRoot, { preferAbsolute });
  const detectCmd = hookCommandFor(outDir, "detect-presets.mjs", bundleRoot, { preferAbsolute });
  const checkPlanCmd = hookCommandFor(outDir, "check-plan.mjs", bundleRoot, { preferAbsolute });
  const runLockedCmd = hookCommandFor(outDir, "run-locked.mjs", bundleRoot, { preferAbsolute });
  const checkCloseCmd = hookCommandFor(outDir, "check-close.mjs", bundleRoot, { preferAbsolute });
  const roleList = agents.length
    ? agents.map((a) => `\`${a.name}\``).join(", ")
    : "`orchestrator`, `code-agent`, `test-agent`, `docs-agent`, `security-agent`, `ui-agent`, `fast-executor`, `spec-reviewer`, `quality-reviewer`";
  const skillList = skills.map((name) => `\`.agent-swarm/${name}.md\``).join(", ");

  return [
    "## Agent Swarm (Generic / Tier-2 Best-Effort)",
    "",
    "> No runtime hooks are installed in generic mode. Enforce every gate manually via the scripts below.",
    "",
    "### Key Files",
    `- **Exported skills:** ${skillList}`,
    `- **Plan template:** \`${tplPath}\``,
    `- **Role definitions:** \`.agent-swarm/roles/*.md\` (${roleList})`,
    "",
    "### Manual Gate Commands",
    `1. **Detect presets (Phase 0):** \`${detectCmd} --repo . --write\``,
    `2. **Plan readiness gate (Phase 0, hard gate):** \`${checkPlanCmd} --plan <repo-relative-plan-path> --json\` — must exit \`0\` (\`READY\`) before setting \`Status: ACTIVE\` with \`Source Plan:\` and \`Base Commit:\` in \`.swarm/SHARED_MEMORY.md\`. If \`SUGGEST_SINGLE_AGENT\` is reported, ask the user before starting a swarm.`,
    `3. **Single-flight heavy builds/tests (Phase 2–3):** \`${runLockedCmd} --wait 120 -- <cmd>\``,
    `4. **Diff fingerprint for reviews (Phase 2.5):** \`${checkCloseCmd} --repo . --fingerprint\` — \`spec-reviewer\` writes \`.swarm/reviews/spec.md\` first; \`quality-reviewer\` writes \`.swarm/reviews/quality.md\` after spec \`PASS\` (or \`SKIPPED\` below threshold); \`ui-agent\` writes \`.swarm/reviews/ui.md\` when UI review is required. All record \`Reviewed-Diff: sha256:<hex>\` and \`Evidence:\` for \`PASS\`.`,
    `5. **Close gate (Phase 4, hard gate):** \`${checkCloseCmd} --repo . --json\` — must exit \`0\` (\`CLOSE_OK\`) before setting \`Status: CLOSED\`.`,
    "",
    "### Five Non-Negotiable Laws",
    "1. **Single Owner per Lane:** Edit only paths inside your role's `owns` globs; never modify Orchestrator state files or another reviewer's verdict file.",
    "2. **Read-Only Reviewers:** `spec-reviewer`, `quality-reviewer`, and `ui-agent` are read-only on repository code and own only `.swarm/reviews/spec.md` / `.swarm/reviews/quality.md` / `.swarm/reviews/ui.md`.",
    "3. **Verifiable Proof & Test Integrity:** Report `path/to/file:line`, command, exit code, and proof snippet. Never delete, weaken, or skip existing assertions.",
    "4. **Hardware & Retry Cap:** Serialize heavy builds/tests with `run-locked.mjs`; stop and escalate after `N = 2` consecutive failed fix attempts.",
    "5. **No Auto-Deploy:** Never run `git push`, `gh pr merge`, `gh release create`, package publish, or infrastructure deploy without explicit human approval."
  ].join("\n");
}

function exportSkills(outDir, bundleRoot, relSkillsDir, warn, { preferAbsolute = false, flat = false } = {}) {
  const skillsOut = path.join(outDir, ...relSkillsDir.split("/"));
  let skillFile = null;
  const skillFiles = [];
  for (const name of EXPORTED_SKILLS) {
    const skillSrc = path.join(bundleRoot, "skills", name, "SKILL.md");
    if (!fs.existsSync(skillSrc)) {
      warn(`[agent-swarm] Warning: ${name} skill not found at "${toPosix(skillSrc)}"; skipping ${relSkillsDir}/${flat ? `${name}.md` : name} export.`);
      continue;
    }
    const destFile = flat ? path.join(skillsOut, `${name}.md`) : path.join(skillsOut, name, "SKILL.md");
    fs.mkdirSync(path.dirname(destFile), { recursive: true });
    fs.writeFileSync(
      destFile,
      renderSkill(fs.readFileSync(skillSrc, "utf8"), outDir, bundleRoot, { preferAbsolute }),
      "utf8"
    );
    skillFiles.push(destFile);
    if (name === "plan-intake") {
      skillFile = destFile;
    }
  }
  return { skillsDir: skillsOut, skillFile, skillFiles };
}

export function exportAdapters({
  target,
  outDir,
  bundleRoot = BUNDLE_ROOT,
  cheapModel = null,
  experimental = false,
  preferAbsolute = false,
  onWarn = null
}) {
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
      const body = rewriteBundleScriptRefs(
        agent.body.replace(/\binvoke_subagent\b/g, "Agent"),
        outDir,
        bundleRoot,
        { preferAbsolute }
      ).replace(/\n$/, "");
      const lines = ["---", `name: ${agent.name}`, `description: ${JSON.stringify(agent.description)}`, `model: ${claudeModel}`, `tools: ${mappedTools.join(", ")}`, "---", "", body, ""];
      fs.writeFileSync(path.join(agentsOut, `${agent.name}.md`), lines.join("\n"), "utf8");
    }
    if (!hasReviewerAgent) {
      resolveHarnessModel(modelsCfg, swarmCfg, { name: "", tier: REVIEWER_TIER }, "claude", { onWarn: warn });
    }
    const { skillsDir, skillFile, skillFiles } = exportSkills(outDir, bundleRoot, ".claude/skills", warn, { preferAbsolute });
    const settingsPath = path.join(outDir, ".claude", "settings.json");
    const current = readJsonOrEmpty(settingsPath, ".claude/settings.json");
    const merged = mergePreToolUseHook(current, "hook-claude.mjs", {
      matcher: "Bash|Edit|Write|MultiEdit|NotebookEdit",
      hooks: [{ type: "command", command: hookCommandFor(outDir, "hook-claude.mjs", bundleRoot, { preferAbsolute }), timeout: 10 }]
    });
    fs.writeFileSync(settingsPath, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
    return { agentsDir: agentsOut, skillsDir, skillFile, skillFiles, hookConfig: settingsPath, warnings };
  }

  if (target === "codex") {
    const destDir = path.join(outDir, ".codex", "agents");
    fs.mkdirSync(destDir, { recursive: true });
    for (const agent of agents) {
      const codex = resolveHarnessModel(modelsCfg, swarmCfg, agent, "codex", { onWarn: warn });
      const safeName = agent.name.replace(/-/g, "_");
      const body = rewriteBundleScriptRefs(agent.body, outDir, bundleRoot, { preferAbsolute }).replace(/\n$/, "");
      const lines = [
        `name = ${JSON.stringify(safeName)}`,
        `description = ${JSON.stringify(agent.description)}`,
        ...(codex.model ? [`model = ${JSON.stringify(codex.model)}`] : []),
        `model_reasoning_effort = ${JSON.stringify(codex.effort)}`,
        ...(agent.readOnly ? [`sandbox_mode = "read-only"`] : []),
        `developer_instructions = ${formatTomlMultiline(body)}`,
        ""
      ];
      fs.writeFileSync(path.join(destDir, `${safeName}.toml`), lines.join("\n"), "utf8");
    }
    if (!hasReviewerAgent) {
      resolveHarnessModel(modelsCfg, swarmCfg, { name: "", tier: REVIEWER_TIER }, "codex", { onWarn: warn });
    }
    const { skillsDir, skillFile, skillFiles } = exportSkills(outDir, bundleRoot, ".agents/skills", warn, { preferAbsolute });
    const hooksPath = path.join(outDir, ".codex", "hooks.json");
    const currentHooks = readJsonOrEmpty(hooksPath, ".codex/hooks.json");
    const mergedHooks = mergePreToolUseHook(currentHooks, "hook-codex.mjs", {
      matcher: "Bash|shell|local_shell|exec_command|container\\.exec|apply_patch",
      hooks: [{ type: "command", command: hookCommandFor(outDir, "hook-codex.mjs", bundleRoot, { preferAbsolute }), timeout: 10 }]
    });
    fs.writeFileSync(hooksPath, `${JSON.stringify(mergedHooks, null, 2)}\n`, "utf8");
    return {
      agentsDir: destDir,
      skillsDir,
      skillFile,
      skillFiles,
      hookConfig: hooksPath,
      note: "Codex hooks require explicit user trust: run `/hooks` inside Codex CLI to approve `.codex/hooks.json`.",
      warnings
    };
  }

  if (target === "generic") {
    const agentsMdPath = path.join(outDir, "AGENTS.md");
    const existingAgentsMd = fs.existsSync(agentsMdPath) ? fs.readFileSync(agentsMdPath, "utf8") : null;
    // Validate existing markers before writing anything under .agent-swarm
    mergeMarkedBlock(existingAgentsMd, "");

    const genericRoot = path.join(outDir, ".agent-swarm");
    const rolesDir = path.join(genericRoot, "roles");
    fs.mkdirSync(rolesDir, { recursive: true });
    for (const agent of agents) {
      const srcPath = path.join(bundleRoot, "agents", `${agent.name}.md`);
      const rawRole = fs.existsSync(srcPath)
        ? fs.readFileSync(srcPath, "utf8")
        : `---\n${agent.frontmatter}\n---\n\n${agent.body}\n`;
      fs.writeFileSync(
        path.join(rolesDir, `${agent.name}.md`),
        rewriteBundleScriptRefs(rawRole, outDir, bundleRoot, { preferAbsolute }),
        "utf8"
      );
    }

    const { skillFile: planIntakeFile, skillFiles } = exportSkills(outDir, bundleRoot, ".agent-swarm", warn, {
      preferAbsolute,
      flat: true
    });
    const writtenSkills = skillFiles.map((f) => path.basename(f, ".md"));
    const mergedAgentsMd = mergeMarkedBlock(
      existingAgentsMd,
      renderGenericAgentsBlock(outDir, bundleRoot, agents, { preferAbsolute, skills: writtenSkills })
    );

    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(agentsMdPath, mergedAgentsMd, "utf8");
    return {
      agentsMd: agentsMdPath,
      rolesDir,
      planIntakeFile,
      skillFiles,
      note: "Generic target is Tier 2 (best-effort, no hooks): run check-plan.mjs, run-locked.mjs, and check-close.mjs manually.",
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

  throw new Error(`Unsupported --target "${target}". Expected: claude | codex | generic${experimental ? " | byok" : ""}`);
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  const args = process.argv.slice(2);
  const getArg = (flag, fallback) => { const i = args.indexOf(flag); return i !== -1 && args[i + 1] ? args[i + 1] : fallback; };
  const target = getArg("--target", "");
  const outDir = path.resolve(getArg("--out", process.cwd()));
  const cheapModel = getArg("--cheap-model", null);
  const experimental = args.includes("--experimental");
  const preferAbsolute = args.includes("--prefer-absolute");
  const res = exportAdapters({ target, outDir, cheapModel, experimental, preferAbsolute });
  for (const w of res.warnings ?? []) process.stderr.write(`${w}\n`);
  process.stdout.write(`Exported ${target} adapter configs to: ${res.agentsDir ?? res.agentsMd ?? res.routingFile}\n`);
  if (res.note) process.stdout.write(`Note: ${res.note}\n`);
}
