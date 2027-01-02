#!/usr/bin/env node
/**
 * Cross-platform adapter exporter.
 * Reads canonical `agents/*.md` and generates native agent definitions
 * and non-destructive `PreToolUse` hook configs.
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
  run_command: ["Bash", "PowerShell"],
  search_web: ["WebSearch"],
  invoke_subagent: ["Agent"]
};

/** Shared tool names in agent bodies and what Claude Code calls them. Order matters: the spawn call before the bare name. */
const CLAUDE_BODY_NAMES = [
  [/\binvoke_subagent\(TypeName=/g, "Agent(subagent_type="],
  [/\binvoke_subagent\b/g, "Agent"],
  [/\bread_file\b/g, "Read"],
  [/\bedit_file\b/g, "Edit"],
  [/\bwrite_file\b/g, "Write"]
];

export const GENERIC_MARKER_START = "<!-- agent-swarm:start -->";
export const GENERIC_MARKER_END = "<!-- agent-swarm:end -->";
export const EXPORTED_SKILLS = Object.freeze(["agent-swarm", "d3n-plan-intake", "d3n-brainstorm", "d3n-nfr-audit", "d3n-ui-audit", "d3n-ui-design", "d3n-test-audit", "d3n-light"]);
/** Skill names used up to 0.1.x; our copies are removed on upgrade. */
export const RETIRED_SKILLS = Object.freeze(["plan-intake", "brainstorm", "nfr-audit", "ui-audit"]);
/** Agent dropped in v3; older installs still have it. */
const RETIRED_AGENT = "fast-executor";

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
  const rewritten = String(raw)
    .replace(/\r\n?/g, "\n")
    .replace(/<bundle>\/spec\/PLAN\.template\.md\b|(?<![\w/\\.-])spec\/PLAN\.template\.md\b/g, () => templatePath);
  return rewriteBundleScriptRefs(rewritten, outDir, bundleRoot, { preferAbsolute });
}

export const renderPlanIntakeSkill = renderSkill;

function mergeHookEvent(existing, eventName, scriptName, entry) {
  const next = { ...existing };
  const hooks = next.hooks && typeof next.hooks === "object" && !Array.isArray(next.hooks) ? { ...next.hooks } : {};
  const prev = Array.isArray(hooks[eventName]) ? hooks[eventName] : [];
  const kept = prev.filter((item) => {
    const inner = Array.isArray(item?.hooks) ? item.hooks : [item];
    return !inner.some((h) => typeof h?.command === "string" && h.command.includes(scriptName));
  });
  hooks[eventName] = [...kept, entry];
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
  const swarmCmd = hookCommandFor(outDir, "swarm.mjs", bundleRoot, { preferAbsolute });
  const roleList = agents.map((a) => `\`${a.name}\``).join(", ");
  const skillList = skills.map((name) => `\`.agent-swarm/${name}.md\``).join(", ");

  return [
    "## Agent Swarm (Generic / Best-Effort)",
    "",
    "> No runtime hooks are installed in generic mode. Enforce every gate via the CLI commands below.",
    "",
    "### Key Files",
    ...(skills.length > 0 ? [`- **Exported skills:** ${skillList}`] : []),
    `- **Plan template:** \`${tplPath}\``,
    `- **Role definitions:** \`.agent-swarm/roles/*.md\` (${roleList})`,
    "",
    "### CLI Gate Commands",
    `1. **Plan check:** \`${swarmCmd} plan check <planDir> --json\` — must exit \`0\` before \`${swarmCmd} start <planDir> --as <harness>\`.`,
    `2. **Task lifecycle & verify:** \`${swarmCmd} task start <id> --model <m> --token <t>\`, \`${swarmCmd} task brief <id>\`, \`${swarmCmd} task done <id> --token <t>\`, \`${swarmCmd} task reopen <id> [--reason <text>] --token <t>\`, \`${swarmCmd} verify --token <t>\`.`,
    `3. **Reviews (after all tasks are done):** \`${swarmCmd} review start <kind> --model <m> --token <t>\` (\`spec\` first, then \`quality\`, \`security\`/\`ui\` when required); reviewers write verdicts to \`.swarm/current/reviews/<kind>.md\`.`,
    `4. **Close gate:** \`${swarmCmd} close --token <t>\` — must exit \`0\`.`,
    "",
    "### Core Rules",
    "1. **Single Owner per Lane:** Edit only paths inside your task's globs; never modify `.swarm/current/run.json` directly.",
    "2. **Read-Only Reviewers:** `spec-reviewer`, `quality-reviewer`, `security-agent`, and `ui-agent` are read-only on repository code and write only their `.swarm/current/reviews/<kind>.md` file.",
    "3. **Verifiable Proof & Test Integrity:** Report `path/to/file:line`, command, exit code, and proof snippet. Never delete, weaken, or skip existing assertions.",
    "4. **No Commits During Run & No Auto-Deploy:** Never run `git commit` or `git push` during a run, whatever `autonomy` says. After `close`, commit, push the feature branch or open a draft PR only with explicit human approval, or, as the orchestrator, when `autonomy` is `\"auto\"` or `\"full\"`. Never run `gh pr merge`, `gh release create`, package publish, deploy, or a protected-branch push without explicit human approval; `autonomy` never covers these."
  ].join("\n");
}

/** True when SKILL.md text is one of our skills, from any release, and not a user's skill with the same name. */
export function isAgentSwarmSkill(skillName, raw) {
  const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n([\s\S]*))?$/);
  if (!fmMatch) return false;
  const [, fmText, body = ""] = fmMatch;
  let fmName = null;
  let fmDesc = "";
  let inDesc = false;
  for (const line of fmText.split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*?)\s*$/);
    if (kv) {
      inDesc = false;
      const [, key, val] = kv;
      if (key === "name" && fmName === null) {
        fmName = val.replace(/^(['"])(.*)\1$/, "$2").trim();
      } else if (key === "description") {
        fmDesc = val;
        inDesc = true;
      }
    } else if (inDesc && /^\s+/.test(line)) {
      fmDesc += ` ${line.trim()}`;
    } else {
      inDesc = false;
    }
  }
  if (fmName !== skillName) return false;
  return (
    fmDesc.includes("agent-swarm") ||
    body.includes("npx github:d3nhatv0lam/agent-swarm") ||
    body.includes("npx @d3nhatv0lam/agent-swarm")
  );
}

// Every agent we ever exported mentions the .swarm/ run folder.
const isAgentSwarmAgent = (raw) => raw.includes(".swarm/");

function writeUnlessForeign(destFile, content, isOurs, warn) {
  const existing = fs.existsSync(destFile) ? fs.readFileSync(destFile, "utf8") : "";
  if (existing.trim() !== "" && !isOurs(existing)) {
    warn(`[agent-swarm] Warning: kept your existing "${toPosix(destFile)}" (not an agent-swarm file); rename it and reinstall to get the agent-swarm version.`);
    return false;
  }
  fs.mkdirSync(path.dirname(destFile), { recursive: true });
  fs.writeFileSync(destFile, content, "utf8");
  return true;
}

function removeOurFile(file, isOurs) {
  if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() || !isOurs(fs.readFileSync(file, "utf8"))) return false;
  fs.rmSync(file);
  return true;
}

const removeRetiredAgent = (file) => removeOurFile(file, (raw) => raw.includes("# Layer 3 — Fast & Cheap Executor") && isAgentSwarmAgent(raw));

/** Deletes our own skills under their old names. Keeps user skills, extra files in the folder, and anything reached through a symlink. */
function removeRetiredSkills(skillsOut, flat) {
  for (const name of RETIRED_SKILLS) {
    const dir = path.join(skillsOut, name);
    const file = flat ? `${dir}.md` : path.join(dir, "SKILL.md");
    if (!flat && !fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue;
    if (removeOurFile(file, (raw) => isAgentSwarmSkill(name, raw)) && !flat && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  }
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
    const content = renderSkill(fs.readFileSync(skillSrc, "utf8"), outDir, bundleRoot, { preferAbsolute });
    if (!writeUnlessForeign(destFile, content, (raw) => isAgentSwarmSkill(name, raw), warn)) continue;
    skillFiles.push(destFile);
    if (name === "d3n-plan-intake") {
      skillFile = destFile;
    }
  }
  removeRetiredSkills(skillsOut, flat);
  return { skillsDir: skillsOut, skillFile, skillFiles };
}

export function exportAdapters({
  target,
  outDir,
  bundleRoot = BUNDLE_ROOT,
  preferAbsolute = false,
  onWarn = null
}) {
  const agents = [...loadAgents(path.join(bundleRoot, "agents")).values()];
  const warnings = [];
  const warn = (msg) => {
    if (!warnings.includes(msg)) {
      warnings.push(msg);
      if (typeof onWarn === "function") onWarn(msg);
    }
  };

  if (target === "claude") {
    const agentsOut = path.join(outDir, ".claude", "agents");
    fs.mkdirSync(agentsOut, { recursive: true });
    for (const agent of agents) {
      const mappedTools = [...new Set(agent.tools.flatMap((t) => CLAUDE_TOOL_MAP[t] ?? []))];
      const body = rewriteBundleScriptRefs(
        CLAUDE_BODY_NAMES.reduce((text, [from, to]) => text.replace(from, to), agent.body),
        outDir,
        bundleRoot,
        { preferAbsolute }
      ).replace(/\n$/, "");
      const lines = ["---", `name: ${agent.name}`, `description: ${JSON.stringify(agent.description)}`, `tools: ${mappedTools.join(", ")}`, "---", "", body, ""];
      writeUnlessForeign(path.join(agentsOut, `${agent.name}.md`), lines.join("\n"), isAgentSwarmAgent, warn);
    }
    removeRetiredAgent(path.join(agentsOut, `${RETIRED_AGENT}.md`));
    const { skillsDir, skillFile, skillFiles } = exportSkills(outDir, bundleRoot, ".claude/skills", warn, { preferAbsolute });
    const settingsPath = path.join(outDir, ".claude", "settings.json");
    const current = readJsonOrEmpty(settingsPath, ".claude/settings.json");
    // Absolute: hooks run in the session's current directory, and a hook that is not found lets everything through.
    const claudeHookCmd = hookCommandFor(outDir, "hook-claude.mjs", bundleRoot, { preferAbsolute: true });
    let merged = mergeHookEvent(current, "PreToolUse", "hook-claude.mjs", {
      matcher: "Bash|PowerShell|Edit|Write|MultiEdit|NotebookEdit",
      hooks: [{ type: "command", command: claudeHookCmd, timeout: 10 }]
    });
    merged = mergeHookEvent(merged, "PostToolUse", "hook-claude.mjs", {
      matcher: "Agent|Task",
      hooks: [{ type: "command", command: claudeHookCmd, timeout: 10 }]
    });
    fs.writeFileSync(settingsPath, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
    return { agentsDir: agentsOut, skillsDir, skillFile, skillFiles, hookConfig: settingsPath, warnings };
  }

  if (target === "codex") {
    const destDir = path.join(outDir, ".codex", "agents");
    fs.mkdirSync(destDir, { recursive: true });
    for (const agent of agents) {
      const safeName = agent.name.replace(/-/g, "_");
      const body = rewriteBundleScriptRefs(agent.body, outDir, bundleRoot, { preferAbsolute }).replace(/\n$/, "");
      const lines = [
        `name = ${JSON.stringify(safeName)}`,
        `description = ${JSON.stringify(agent.description)}`,
        ...(agent.readOnly ? [`sandbox_mode = "read-only"`] : []),
        `developer_instructions = ${formatTomlMultiline(body)}`,
        ""
      ];
      writeUnlessForeign(path.join(destDir, `${safeName}.toml`), lines.join("\n"), isAgentSwarmAgent, warn);
    }
    removeRetiredAgent(path.join(destDir, `${RETIRED_AGENT.replace(/-/g, "_")}.toml`));
    const { skillsDir, skillFile, skillFiles } = exportSkills(outDir, bundleRoot, ".agents/skills", warn, { preferAbsolute });
    const hooksPath = path.join(outDir, ".codex", "hooks.json");
    const currentHooks = readJsonOrEmpty(hooksPath, ".codex/hooks.json");
    const mergedHooks = mergeHookEvent(currentHooks, "PreToolUse", "hook-codex.mjs", {
      matcher: "Bash|shell|local_shell|exec_command|container\\.exec|apply_patch",
      hooks: [{ type: "command", command: hookCommandFor(outDir, "hook-codex.mjs", bundleRoot, { preferAbsolute: true }), timeout: 10 }]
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

    removeRetiredAgent(path.join(rolesDir, `${RETIRED_AGENT}.md`));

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
      note: "Generic target is best-effort (no hooks): run swarm.mjs plan check, verify, and close manually.",
      warnings
    };
  }

  throw new Error(`Unsupported --target "${target}". Expected: claude | codex | generic`);
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  const args = process.argv.slice(2);
  const getArg = (flag, fallback) => { const i = args.indexOf(flag); return i !== -1 && args[i + 1] ? args[i + 1] : fallback; };
  const target = getArg("--target", "");
  const outDir = path.resolve(getArg("--out", process.cwd()));
  const preferAbsolute = args.includes("--prefer-absolute");
  const res = exportAdapters({ target, outDir, preferAbsolute });
  for (const w of res.warnings ?? []) process.stderr.write(`${w}\n`);
  process.stdout.write(`Exported ${target} adapter configs to: ${res.agentsDir ?? res.agentsMd}\n`);
  if (res.note) process.stdout.write(`Note: ${res.note}\n`);
}
