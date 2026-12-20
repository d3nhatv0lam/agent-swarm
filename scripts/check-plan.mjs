#!/usr/bin/env node
/**
 * check-plan: hard gate for swarm activation (v2.1, E4) + soft single-agent hint (E10).
 * Usage: node scripts/check-plan.mjs --plan <path> [--repo <root>] [--json | --fingerprint]
 * Exit: 0 READY / fingerprint · 2 PLAN_NOT_READY · 1 usage / unreadable plan.
 * Thresholds: `.swarm/swarm.config.json` -> `plan.singleAgent.{maxScopeFiles,maxCriteria}`.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadAgents } from "./lib/agents.mjs";
import { relativeTo } from "./lib/glob.mjs";
import { analyzePlan, computePlanFingerprint, DEFAULT_SINGLE_AGENT, resolvePlanPath } from "./lib/plan.mjs";
import { resolveSwarmDir } from "./lib/state.mjs";

const DEFAULT_AGENTS_DIR = fileURLToPath(new URL("../agents", import.meta.url));

function parseArgs(argv) {
  let plan = null;
  let repo = null;
  let json = false;
  let fingerprint = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") {
      json = true;
    } else if (arg === "--fingerprint") {
      fingerprint = true;
    } else if (arg === "--plan") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) return { error: "Missing value for --plan" };
      plan = next;
      i++;
    } else if (arg === "--repo") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) return { error: "Missing value for --repo" };
      repo = next;
      i++;
    } else {
      return { error: `Unknown argument "${arg}"` };
    }
  }
  if (!plan) {
    return { error: "Missing required --plan <path>" };
  }
  if (json && fingerprint) {
    return { error: "--fingerprint and --json are mutually exclusive" };
  }
  return { plan, repo, json, fingerprint, error: null };
}

function loadSingleAgent(repoRoot) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(resolveSwarmDir(repoRoot), "swarm.config.json"), "utf8"));
    return { ...DEFAULT_SINGLE_AGENT, ...(cfg?.plan?.singleAgent ?? {}) };
  } catch {
    return DEFAULT_SINGLE_AGENT;
  }
}

export function runCli(argv = process.argv.slice(2), { stdout = process.stdout, stderr = process.stderr } = {}) {
  const parsed = parseArgs(argv);
  if (parsed.error) {
    stderr.write(`Usage: check-plan --plan <path> [--repo <root>] [--json | --fingerprint] (${parsed.error})\n`);
    return 1;
  }
  const planArg = parsed.plan;
  const repoRoot = path.resolve(parsed.repo ?? process.cwd());
  const json = parsed.json;
  const resolvedPlan = resolvePlanPath(repoRoot, planArg);
  if (!resolvedPlan) {
    stderr.write(`[check-plan] plan "${planArg}" escapes the repository\n`);
    return 1;
  }
  let realRoot;
  try {
    realRoot = fs.realpathSync.native(repoRoot);
  } catch {
    realRoot = repoRoot;
  }
  let realPlan;
  try {
    realPlan = fs.realpathSync.native(resolvedPlan);
  } catch (err) {
    stderr.write(`[check-plan] cannot read plan "${planArg}": ${err.code ?? err.message}\n`);
    return 1;
  }
  if (!relativeTo(realPlan, realRoot)) {
    stderr.write(`[check-plan] plan "${planArg}" escapes the repository\n`);
    return 1;
  }
  let text;
  try {
    text = fs.readFileSync(realPlan, "utf8");
  } catch (err) {
    stderr.write(`[check-plan] cannot read plan "${planArg}": ${err.code ?? err.message}\n`);
    return 1;
  }
  if (parsed.fingerprint) {
    stdout.write(`${computePlanFingerprint(text)}\n`);
    return 0;
  }
  const planId = path.basename(resolvedPlan, ".md");
  const result = analyzePlan(text, {
    singleAgent: loadSingleAgent(repoRoot),
    roles: loadAgents(DEFAULT_AGENTS_DIR),
    planId
  });
  if (json) {
    stdout.write(`${JSON.stringify({ plan: planArg, ...result }, null, 2)}\n`);
  } else if (result.ready) {
    stdout.write(`READY ${planArg} (criteria: ${result.criteria}, scope files: ${result.scopeFiles})\n`);
    if (result.suggestSingleAgent) {
      stdout.write("SUGGEST_SINGLE_AGENT: small plan; ask the user before starting a swarm.\n");
    } else {
      stdout.write(
        "STRUCTURAL_GATE_PASSED: format and lane boundaries verified; run Phase-0 semantic [plan-audit] via spec-reviewer before setting Status: ACTIVE.\n"
      );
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
