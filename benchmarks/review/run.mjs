#!/usr/bin/env node
// Runs quality-reviewer on benchmark cases with Claude Code. Spends quota, so a human starts it. See README.md.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { exportAdapters } from "../../scripts/sync-adapters.mjs";
import { buildCase, CASE_IDS } from "./build.mjs";

export const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url)).replace(/\/$/, "");
export const MODES = ["with", "without"];
export const PARALLEL = 10; // each review is its own process and repo
export const ALLOWED = ["diff", "log", "show", "status", "rev-parse", "ls-files"].flatMap((sub) => [`Bash(git ${sub}:*)`, `Bash(git ${sub})`]);

/** The exported Claude role. "with" adds the one sentence that pointed to d3n-test-audit until 0.5.0, and nothing else. */
export function reviewerPrompt(mode, bundle, exportDir) {
  const { agentsDir } = exportAdapters({ target: "claude", outDir: exportDir, bundleRoot: REPO_ROOT, preferAbsolute: true });
  const role = fs.readFileSync(path.join(agentsDir, "quality-reviewer.md"), "utf8").replace(/^---\n[\s\S]*?\n---\n/, "").replaceAll(REPO_ROOT, bundle);
  const step = "**5-Point Test Audit (Anti-Vacuous / Anti-Tautology):**";
  if (role.split(step).length !== 2 || role.includes("d3n-test-audit")) throw new Error("step 4 of quality-reviewer.md changed; update run.mjs");
  return mode === "with" ? role.replace(step, `${step} Follow \`${bundle}/skills/d3n-test-audit/SKILL.md\`: list the risks before reading the plan's Test Matrix, then report each as \`risk → test path:line\` or \`GAP\`.`) : role;
}

function copySkills(mode, bundle) {
  for (const name of ["d3n-nfr-audit", ...(mode === "with" ? ["d3n-test-audit"] : [])]) {
    fs.cpSync(path.join(REPO_ROOT, "skills", name), path.join(bundle, "skills", name), { recursive: true });
  }
}

/** Hides the home folder, /tmp and this repo, except what Claude needs to start and the case itself. */
export function sandbox(work, cwd, claude) {
  const home = os.homedir();
  const config = path.join(home, ".claude");
  const args = ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", home, "--tmpfs", "/tmp"];
  if (!REPO_ROOT.startsWith(`${home}/`) && !REPO_ROOT.startsWith("/tmp/")) args.push("--tmpfs", REPO_ROOT);
  // The whole folder stays writable, so that a refreshed login is saved. Transcripts, memory and skills are hidden.
  args.push("--bind", config, config);
  for (const entry of fs.readdirSync(config, { withFileTypes: true })) {
    if (entry.isDirectory()) args.push("--tmpfs", path.join(config, entry.name));
  }
  if (fs.existsSync(path.join(config, "history.jsonl"))) args.push("--ro-bind", "/dev/null", path.join(config, "history.jsonl"));
  return [...args, "--ro-bind", claude, claude, "--bind", work, work, "--chdir", cwd, "--die-with-parent", claude];
}

/** Runs Claude in the sandbox, without this machine's settings, and returns its event stream. */
export async function runClaude(work, cwd, args) {
  const found = spawnSync("sh", ["-c", "command -v claude"], { encoding: "utf8" }).stdout.trim();
  if (!found) throw new Error("claude not found on PATH"); // realpathSync("") is the current folder
  const claude = fs.realpathSync(found);
  // Settings of an outer Claude session must not reach the reviewer.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CLAUDE")));
  const child = spawn("bwrap", [
    ...sandbox(work, cwd, claude), ...args,
    "--setting-sources", "project", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence",
    "--output-format", "stream-json", "--verbose"
  ], { env, stdio: ["ignore", "pipe", "pipe"] });
  const failed = new Promise((_, reject) => child.once("error", reject));
  const [stdout, stderr] = await Promise.race([Promise.all([text(child.stdout), text(child.stderr)]), failed]);
  const log = stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const result = log.findLast((event) => event.type === "result") ?? null;
  if (!result) console.error(stderr);
  return { log, result };
}

async function review(caseId, mode, { model, effort, budget, out }) {
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "work-")));
  const exportDir = fs.mkdtempSync(path.join(os.tmpdir(), "export-"));
  try {
    const repo = path.join(work, "app");
    const bundle = path.join(work, "bundle");
    const base = buildCase(caseId, repo);
    copySkills(mode, bundle);
    const agents = { "quality-reviewer": { description: "Independent Code Quality Reviewer", prompt: reviewerPrompt(mode, bundle, exportDir), tools: ["Read", "Glob", "Grep", "Write", "Bash"] } };
    const prompt = `Run the quality review of this repo.\nBase: ${base} (the change is not committed; new files are untracked)\nPlan: docs/plan.md\nScope: full\nThe spec review passed. Write your verdict to .swarm/current/reviews/quality.md.`;
    const { log, result } = await runClaude(work, repo, [
      "-p", prompt, "--agents", JSON.stringify(agents), "--agent", "quality-reviewer",
      "--model", model, "--effort", effort, "--max-budget-usd", budget,
      "--add-dir", bundle, "--permission-mode", "acceptEdits", "--allowedTools", ALLOWED.join(",")
    ]);

    const verdictFile = path.join(repo, ".swarm", "current", "reviews", "quality.md");
    const verdict = fs.existsSync(verdictFile) ? fs.readFileSync(verdictFile, "utf8") : null;
    fs.writeFileSync(path.join(out, `${caseId}.${mode}.json`), `${JSON.stringify({ caseId, mode, model, effort, work, verdict, result, log }, null, 1)}\n`);
    return result;
  } finally {
    for (const dir of [work, exportDir]) fs.rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      case: { type: "string", multiple: true },
      mode: { type: "string", multiple: true, default: MODES },
      all: { type: "boolean", default: false },
      model: { type: "string", default: "opus" },
      effort: { type: "string", default: "high" },
      budget: { type: "string", default: "3" },
      out: { type: "string" }
    }
  });
  const cases = values.all ? CASE_IDS : (values.case ?? []);
  if (cases.length === 0 || cases.some((c) => !CASE_IDS.includes(c)) || values.mode.some((m) => !MODES.includes(m))) {
    console.error(`Usage: node benchmarks/review/run.mjs (--all | --case <id> ...) [--mode with|without] [--model opus] [--effort high] [--budget 3] [--out <dir>]\nCases: ${CASE_IDS.join(", ")}`);
    process.exit(2);
  }
  const out = path.resolve(values.out ?? fileURLToPath(new URL(`./results/${values.model}-${values.effort}`, import.meta.url)));
  fs.mkdirSync(out, { recursive: true });
  const queue = cases.flatMap((caseId) => values.mode.map((mode) => ({ caseId, mode }))).filter(({ caseId, mode }) => {
    const saved = path.join(out, `${caseId}.${mode}.json`);
    const done = fs.existsSync(saved) && JSON.parse(fs.readFileSync(saved, "utf8")).result?.subtype === "success";
    if (done) console.log(`${caseId} ${mode}: already done, skipped`);
    return !done;
  });
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const label = `${job.caseId} ${job.mode}`;
      try {
        const result = await review(job.caseId, job.mode, { ...values, out });
        console.log(`${label}: ${result?.subtype ?? "no result"}, $${(result?.total_cost_usd ?? 0).toFixed(2)}, ${Math.round((result?.duration_ms ?? 0) / 1000)} s`);
        if (result?.subtype !== "success") process.exitCode = 1;
      } catch (err) {
        console.error(`${label}: ${err.message}`);
        process.exitCode = 1;
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  console.log(`Score: node benchmarks/review/score.mjs ${out}`);
}
