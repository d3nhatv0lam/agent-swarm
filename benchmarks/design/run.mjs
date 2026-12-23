#!/usr/bin/env node
// Runs a design or plan review on benchmark cases with Claude Code. Spends quota, so a human starts it. See README.md.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { exportAdapters } from "../../scripts/sync-adapters.mjs";
import { git } from "../review/build.mjs";
import { ALLOWED, PARALLEL, REPO_ROOT, runClaude } from "../review/run.mjs";
import { auditLog } from "../review/score.mjs";

const CASES_DIR = fileURLToPath(new URL("./cases", import.meta.url));
/** Each mode is the prompt file of that name. `candidate` is only for design reviews. */
export const MODES = ["baseline", "candidate"];
export const CASE_IDS = fs.existsSync(CASES_DIR) ? fs.readdirSync(CASES_DIR).sort() : [];
const USAGE = `Usage: node benchmarks/design/run.mjs (--all | --case <id> ...) [--mode ${MODES.join("|")}] [--model opus] [--effort high] [--budget 3] [--repeat 1] [--design] [--out <dir>]\nCases: ${CASE_IDS.join(", ")}`;

/** Why a saved run does not count, or null. Needs no answer key. */
export function invalidReason({ kind, work, result, log }) {
  if (result?.subtype !== "success") return "no complete review";
  if (!/^Findings:/m.test(result.result ?? "")) return "no Findings: line in the reply";
  const { outside, readSkill } = auditLog(log, work, "spec/CHALLENGE.md");
  if (outside.length > 0) return `looked outside the case: ${outside.join(", ")}`;
  if (kind === "design" && !readSkill) return "never read the prompt file";
  return null;
}

/** A saved run, or null when the file is not JSON, such as one cut off mid-write. */
export function readRun(file) {
  const content = fs.readFileSync(file, "utf8");
  try {
    return JSON.parse(content);
  } catch {
    return null;
  }
}

/** The message and the flags of one review. A case with contracts.md is a plan audit, the others and `--design` a design review. */
function request(kind, mode, spec, bundle, exportDir) {
  if (kind === "design") {
    const challenge = path.join(bundle, "spec", "CHALLENGE.md");
    fs.mkdirSync(path.dirname(challenge), { recursive: true });
    fs.copyFileSync(fileURLToPath(new URL(`./${mode}.md`, import.meta.url)), challenge);
    const agents = { reader: { description: "Reader", prompt: "You are a helpful assistant.", tools: ["Read", "Glob", "Grep"] } };
    return [`Follow ${challenge} for ${path.join(spec, "design.md")}`, "--agents", JSON.stringify(agents), "--agent", "reader"];
  }
  fs.cpSync(path.join(REPO_ROOT, "skills", "d3n-nfr-audit"), path.join(bundle, "skills", "d3n-nfr-audit"), { recursive: true });
  const { agentsDir } = exportAdapters({ target: "claude", outDir: exportDir, bundleRoot: REPO_ROOT, preferAbsolute: true });
  const role = fs.readFileSync(path.join(agentsDir, "spec-reviewer.md"), "utf8").replace(/^---\n[\s\S]*?\n---\n/, "").replaceAll(REPO_ROOT, bundle);
  const agents = { "spec-reviewer": { description: "Independent Spec Compliance Reviewer", prompt: role, tools: ["Read", "Glob", "Grep", "Write", "Bash"] } };
  // As in a real spec, the plans before the audited one are closed and have a handover.
  const plan = fs.readdirSync(path.join(spec, "plans")).sort().find((id) => !fs.existsSync(path.join(spec, "plans", id, "handover.md")));
  const prompt = `Audit the plan before start: ${path.join(spec, "plans", plan)}
Spec folder: ${spec}
No run exists, and the base is HEAD. This checkout holds only the documents, so do not report that the source files are missing. Do not write a verdict file. Reply with your findings instead, in this block, with nothing after it:
Findings:
- [Critical|Important|Minor] <section or file> — <problem>; <goal or constraint it breaks>
Without problems, the block is \`Findings:\` followed by \`- none\`.`;
  return [prompt, "--agents", JSON.stringify(agents), "--agent", "spec-reviewer", "--permission-mode", "acceptEdits", "--allowedTools", ALLOWED.join(",")];
}

async function review({ caseId, mode, n, file }, { model, effort, budget, design }) {
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "work-")));
  const exportDir = fs.mkdtempSync(path.join(os.tmpdir(), "export-"));
  let started = false;
  try {
    const repo = path.join(work, "app");
    const bundle = path.join(work, "bundle");
    fs.cpSync(path.join(CASES_DIR, caseId), repo, { recursive: true });
    git(repo, "init", "-q", "-b", "feat/work");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "docs: spec");
    const specs = path.join(repo, "docs", "specs");
    const spec = path.join(specs, fs.readdirSync(specs)[0]);
    const kind = !design && fs.existsSync(path.join(spec, "contracts.md")) ? "contract" : "design";
    const [prompt, ...flags] = request(kind, mode, spec, bundle, exportDir);
    const run = { caseId, mode, n, kind, model, effort, work, result: null, log: [] };
    const save = () => fs.writeFileSync(file, `${JSON.stringify(run, null, 1)}\n`);
    // Saved before the start, so that a killed or unreadable run still counts as an invalid one.
    save();
    started = true;
    Object.assign(run, await runClaude(work, repo, ["-p", prompt, ...flags, "--model", model, "--effort", effort, "--max-budget-usd", budget, "--add-dir", bundle]));
    save();
    return run;
  } catch (err) {
    // These fail before Claude runs, so no quota was spent.
    const unstarted = !started || err.message === "claude not found on PATH" || /^(spawn|lstat|stat|realpath|scandir)/.test(err.syscall ?? "");
    if (!unstarted) throw new Error(`${err.message}; the cost of this run is unknown`);
    if (started) fs.rmSync(file);
    throw new Error(`nothing was started: ${err.message}`);
  } finally {
    for (const dir of [work, exportDir]) fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** False when the review is already done, or failed twice. Moves an invalid saved run out of the way. */
function due({ file }, label) {
  const stem = file.replace(/json$/, "invalid-");
  let failed = 0;
  while (fs.existsSync(`${stem}${failed + 1}.json`)) failed += 1;
  if (fs.existsSync(file)) {
    const run = readRun(file);
    const reason = run ? invalidReason(run) : "unreadable file";
    if (!reason) {
      console.log(`${label}: already done, skipped`);
      return false;
    }
    failed += 1;
    fs.renameSync(file, `${stem}${failed}.json`);
    console.log(`${label}: saved run is invalid (${reason})`);
  }
  if (failed < 2) return true;
  console.error(`${label}: invalid ${failed} times, a human must decide; not started again`);
  process.exitCode = 1;
  return false;
}

function readArgs() {
  try {
    return parseArgs({
      options: {
        case: { type: "string", multiple: true },
        mode: { type: "string", multiple: true, default: ["baseline"] },
        all: { type: "boolean", default: false },
        model: { type: "string", default: "opus" },
        effort: { type: "string", default: "high" },
        budget: { type: "string", default: "3" },
        repeat: { type: "string", default: "1" },
        design: { type: "boolean", default: false },
        out: { type: "string" }
      }
    }).values;
  } catch (err) {
    console.error(`${err.message}\n${USAGE}`);
    process.exit(2);
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const values = readArgs();
  const cases = [...new Set(values.all ? CASE_IDS : (values.case ?? []))];
  const modes = [...new Set(values.mode)];
  if (cases.length === 0 || cases.some((c) => !CASE_IDS.includes(c)) || modes.some((m) => !MODES.includes(m)) || (modes.includes("candidate") && !values.design) || !/^[1-9]\d*$/.test(values.repeat)) {
    console.error(USAGE);
    process.exit(2);
  }
  const out = path.resolve(values.out ?? fileURLToPath(new URL(`./results/${values.model}-${values.effort}${values.design ? "-design" : ""}`, import.meta.url)));
  fs.mkdirSync(out, { recursive: true });
  const label = (job) => `${job.caseId} ${job.mode} ${job.n}`;
  const queue = cases
    .flatMap((caseId) => modes.flatMap((mode) => Array.from({ length: Number(values.repeat) }, (_, i) => ({ caseId, mode, n: i + 1, file: path.join(out, `${caseId}.${mode}.${i + 1}.json`) }))))
    .filter((job) => due(job, label(job)));
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      try {
        const run = await review(job, values);
        const reason = invalidReason(run);
        const cost = run.result?.total_cost_usd;
        console.log(`${label(job)}: ${reason ? `invalid (${reason})` : "done"}, ${typeof cost === "number" ? `$${cost.toFixed(2)}` : "cost unknown"}, ${Math.round((run.result?.duration_ms ?? 0) / 1000)} s`);
        if (reason) process.exitCode = 1;
      } catch (err) {
        console.error(`${label(job)}: ${err.message}`);
        process.exitCode = 1;
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  console.log(`Score: node benchmarks/design/score.mjs ${out}`);
}
