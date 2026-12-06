#!/usr/bin/env node
/**
 * Cross-Platform Adapter Generator for `agent-swarm`.
 * Translates canonical `agent-swarm/agents/*.md` definitions into:
 *   - Claude Code (`.claude/agents/*.md` with `opus` / `sonnet` / `haiku` & Claude tool names)
 *   - OpenAI Codex (`.codex/agents/*.toml` with `model_reasoning_effort = "high"|"medium"|"low"`)
 *   - BYOK / OpenRouter (`.swarm/adapters/byok-routing.json` with fast non-thinking DeepSeek / Kimi executors)
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AGENTS_DIR = path.join(__dirname, "..", "agents");

const CLAUDE_TOOL_MAP = {
  read_file: ["Read", "Glob", "Grep"],
  edit_file: ["Edit"],
  write_file: ["Write"],
  run_command: ["Bash"],
  search_web: ["WebSearch"]
};

const SLOW_REASONING_MODEL_REGEX = /\b(reasoner|r1|thinking|qwq)\b/i;

function parseAgentMarkdown(filePath) {
  const raw = fs.readFileSync(filePath, "utf8");
  const fmMatch = raw.match(/^---\r?\n([\s\S]+?)\r?\n---\r?\n([\s\S]*)$/);
  if (!fmMatch) {
    throw new Error(`Missing YAML frontmatter in ${filePath}`);
  }
  const [, fmText, bodyRaw] = fmMatch;
  const name = fmText.match(/^name:\s*(.+)$/m)?.[1]?.trim() ?? path.basename(filePath, ".md");
  const description = fmText.match(/^description:\s*(.+)$/m)?.[1]?.trim() ?? "";

  const tools = [];
  const toolsBlock = fmText.match(/^tools:\s*\r?\n((?:\s*-\s*.+\r?\n?)+)/m);
  if (toolsBlock) {
    for (const line of toolsBlock[1].split(/\r?\n/)) {
      const m = line.match(/^\s*-\s*(\S+)/);
      if (m) {
        tools.push(m[1]);
      }
    }
  }

  const metaLine = bodyRaw.match(/<!--\s*CAPABILITY_TIER:\s*([^>]+?)-->/)?.[1] ?? "";
  const meta = {};
  for (const part of metaLine.split("|")) {
    const idx = part.indexOf(":");
    if (idx === -1) {
      meta.TIER = part.trim();
    } else {
      meta[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
    }
  }

  const cleanBody = bodyRaw.replace(/<!--\s*CAPABILITY_TIER:[^>]+-->\s*/, "").trim();
  return { name, description, tools, meta, body: cleanBody };
}

export function exportAdapters({ target, outDir, cheapModel = "deepseek/deepseek-chat" }) {
  const agentFiles = fs
    .readdirSync(AGENTS_DIR)
    .filter((f) => f.endsWith(".md"))
    .sort();
  const parsed = agentFiles.map((f) => parseAgentMarkdown(path.join(AGENTS_DIR, f)));

  if (target === "claude") {
    const destDir = path.join(outDir, ".claude", "agents");
    fs.mkdirSync(destDir, { recursive: true });
    for (const agent of parsed) {
      const claudeModel = agent.meta.CLAUDE || "sonnet";
      const mappedTools = [
        ...new Set(agent.tools.flatMap((t) => CLAUDE_TOOL_MAP[t] ?? []))
      ];
      const content = [
        "---",
        `name: ${agent.name}`,
        `description: ${agent.description}`,
        `model: ${claudeModel}`,
        `tools: ${mappedTools.join(", ")}`,
        "---",
        "",
        agent.body,
        ""
      ].join("\n");
      fs.writeFileSync(path.join(destDir, `${agent.name}.md`), content, "utf8");
    }
    return destDir;
  }

  if (target === "codex") {
    const destDir = path.join(outDir, ".codex", "agents");
    fs.mkdirSync(destDir, { recursive: true });
    for (const agent of parsed) {
      const effort = agent.meta.CODEX_EFFORT || "medium";
      const safeName = agent.name.replace(/-/g, "_");
      const escapedDesc = agent.description.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      const safeBody = agent.body.replace(/'''/g, "'''");
      const content = [
        `name = "${safeName}"`,
        `description = "${escapedDesc}"`,
        `model_reasoning_effort = "${effort}"`,
        `developer_instructions = '''`,
        safeBody,
        `'''`,
        ""
      ].join("\n");
      fs.writeFileSync(path.join(destDir, `${safeName}.toml`), content, "utf8");
    }
    return destDir;
  }

  if (target === "byok") {
    if (SLOW_REASONING_MODEL_REGEX.test(cheapModel)) {
      throw new Error(
        `[Guardrail] "${cheapModel}" is a slow reasoning model. Layer-3 Executor requires a fast non-thinking model (e.g. deepseek/deepseek-chat or moonshotai/kimi-k2-turbo).`
      );
    }
    const destDir = path.join(outDir, ".swarm", "adapters");
    fs.mkdirSync(destDir, { recursive: true });
    const routing = {
      dataPolicy: {
        requireZeroDataRetention: true,
        forbidSecretsAndEnvFiles: true
      },
      roles: Object.fromEntries(
        parsed.map((agent) => {
          let modelId = "google/gemini-4-neon";
          if (agent.meta.TIER === "TIER_1_FRONTIER") {
            modelId = "google/gemini-4-carbon";
          } else if (agent.meta.TIER === "TIER_3_FAST_CHEAP") {
            modelId = cheapModel;
          }
          return [agent.name, { tier: agent.meta.TIER, model: modelId }];
        })
      )
    };
    const outFile = path.join(destDir, "byok-routing.json");
    fs.writeFileSync(outFile, JSON.stringify(routing, null, 2) + "\n", "utf8");
    return outFile;
  }

  throw new Error(`Unsupported --target "${target}". Expected: claude | codex | byok`);
}

function runSelfTest() {
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-adapter-test-"));
  try {
    const claudeDir = exportAdapters({ target: "claude", outDir: tmpOut });
    const orchClaude = fs.readFileSync(path.join(claudeDir, "orchestrator.md"), "utf8");
    const execClaude = fs.readFileSync(path.join(claudeDir, "fast-executor.md"), "utf8");
    const secClaude = fs.readFileSync(path.join(claudeDir, "security-agent.md"), "utf8");
    assert.match(orchClaude, /^model:\s*opus$/m);
    assert.match(execClaude, /^model:\s*haiku$/m);
    assert.doesNotMatch(secClaude, /\bEdit\b|\bWrite\b/);

    const codexDir = exportAdapters({ target: "codex", outDir: tmpOut });
    const orchCodex = fs.readFileSync(path.join(codexDir, "orchestrator.toml"), "utf8");
    const execCodex = fs.readFileSync(path.join(codexDir, "fast_executor.toml"), "utf8");
    assert.match(orchCodex, /model_reasoning_effort = "high"/);
    assert.match(execCodex, /model_reasoning_effort = "low"/);

    const byokFile = exportAdapters({
      target: "byok",
      outDir: tmpOut,
      cheapModel: "moonshotai/kimi-k2-turbo"
    });
    const byokData = JSON.parse(fs.readFileSync(byokFile, "utf8"));
    assert.equal(byokData.roles["fast-executor"].model, "moonshotai/kimi-k2-turbo");
    assert.equal(byokData.dataPolicy.requireZeroDataRetention, true);

    assert.throws(
      () =>
        exportAdapters({
          target: "byok",
          outDir: tmpOut,
          cheapModel: "deepseek/deepseek-reasoner"
        }),
      /non-thinking/
    );

    process.stdout.write("ADAPTER_SELF_TEST_OK: Claude, Codex, and BYOK exports verified.\n");
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
}

if (process.argv.includes("--self-test")) {
  runSelfTest();
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const getArg = (flag, fallback) => {
    const i = args.indexOf(flag);
    return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
  };
  const target = getArg("--target", "");
  const outDir = path.resolve(getArg("--out", process.cwd()));
  const cheapModel = getArg("--cheap-model", "deepseek/deepseek-chat");
  const resultPath = exportAdapters({ target, outDir, cheapModel });
  process.stdout.write(`Exported ${target} adapter configs to: ${resultPath}\n`);
}
