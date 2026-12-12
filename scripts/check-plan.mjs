#!/usr/bin/env node
/**
 * check-plan: hard gate for swarm activation (v2.1, E4) + soft single-agent hint (E10).
 * Usage: node scripts/check-plan.mjs --plan <path> [--repo <root>] [--json]
 * Exit: 0 READY · 2 PLAN_NOT_READY · 1 usage / unreadable plan.
 * Thresholds: `.swarm/swarm.config.json` -> `plan.singleAgent.{maxScopeFiles,maxCriteria}`.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyzePlan, DEFAULT_SINGLE_AGENT } from "./lib/plan.mjs";

function argValue(argv, name) {
  const i = argv.indexOf(name);
  return i !== -1 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : null;
}

function loadSingleAgent(repoRoot) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(repoRoot, ".swarm", "swarm.config.json"), "utf8"));
    return { ...DEFAULT_SINGLE_AGENT, ...(cfg?.plan?.singleAgent ?? {}) };
  } catch {
    return DEFAULT_SINGLE_AGENT;
  }
}

export function runCli(argv = process.argv.slice(2), { stdout = process.stdout, stderr = process.stderr } = {}) {
  const planArg = argValue(argv, "--plan");
  const repoRoot = path.resolve(argValue(argv, "--repo") ?? process.cwd());
  const json = argv.includes("--json");
  if (!planArg) {
    stderr.write("Usage: check-plan --plan <path> [--repo <root>] [--json]\n");
    return 1;
  }
  const planPath = path.resolve(repoRoot, planArg);
  let text;
  try {
    text = fs.readFileSync(planPath, "utf8");
  } catch (err) {
    stderr.write(`[check-plan] cannot read plan "${planArg}": ${err.code ?? err.message}\n`);
    return 1;
  }
  const result = analyzePlan(text, { singleAgent: loadSingleAgent(repoRoot) });
  if (json) {
    stdout.write(`${JSON.stringify({ plan: planArg, ...result }, null, 2)}\n`);
  } else if (result.ready) {
    stdout.write(`READY ${planArg} (criteria: ${result.criteria}, scope files: ${result.scopeFiles})\n`);
    if (result.suggestSingleAgent) {
      stdout.write("SUGGEST_SINGLE_AGENT: small plan; ask the user before starting a swarm.\n");
    }
  } else {
    stdout.write(`PLAN_NOT_READY ${planArg}\n${result.missing.map((m) => `  - ${m}`).join("\n")}\n`);
    stdout.write("Fix with spec/PLAN.template.md (or run the plan-intake skill), then re-run check-plan.\n");
  }
  return result.ready ? 0 : 2;
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  process.exitCode = runCli();
}
