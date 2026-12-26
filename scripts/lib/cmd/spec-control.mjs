/**
 * `d3n-swarm halt` and `d3n-swarm spec approve`: stop a spec that runs with `autonomy: "full"`, and the way back for a human.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isFull, readApproval, readBaseline, specRelOf, updateBaseline, writeHalt } from "../baseline.mjs";
import { git, head } from "../git.mjs";
import { resolveRealPath } from "../glob.mjs";
import { confirmHuman, createDefaultIo } from "../human.mjs";
import { parkedOutcome } from "../plancheck.mjs";
import { resolveRun } from "../run.mjs";
import { readConfig } from "../schema.mjs";
import { SwarmError, envelope, exitFor, fail, parseFlags } from "./common.mjs";

const DEFAULT_BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));

/** File names and halt reasons come from agents: no control characters in what a human approves. */
const printable = (text) => String(text).replace(/[\p{Cc}\p{Cf}]+/gu, " ");

/** Parses the arguments, runs `fn` and turns a SwarmError into a result. */
async function command(args, flagSpec, ctx, fn) {
  const { cwd = process.cwd(), now = () => new Date(), sleep, bundleRoot = DEFAULT_BUNDLE_ROOT, fs: fsOverride, spawn } = ctx;
  const gitOpts = spawn ? { spawn } : {};
  try {
    const { flags, positionals } = parseFlags(args, { ...flagSpec, bool: ["--json"], maxPositionals: 1 });
    if (!positionals[0]) fail("E_USAGE", { missing: "specDir" }, "Missing required <specDir> argument");
    const specDir = resolveRealPath(path.resolve(cwd, positionals[0]));
    const baseCtx = { paths: resolveRun(cwd, gitOpts), bundleRoot, fs: fsOverride ? { ...fs, ...fsOverride } : fs, gitOpts, now, sleep };
    return { exitCode: 0, result: envelope(await fn(baseCtx, specDir, flags)) };
  } catch (err) {
    if (err instanceof SwarmError) return { exitCode: exitFor(err.code), result: envelope(err) };
    throw err;
  }
}

/** A plan folder or a typing error would halt or approve nothing. */
function requireSpec(ctx, specDir) {
  const rel = specRelOf(ctx, specDir);
  if (!["spec.json", "plans"].some((name) => ctx.fs.existsSync(path.join(specDir, name)))) {
    fail("E_USAGE", { specDir: rel }, `Not a spec folder: ${rel}`);
  }
  return rel;
}

export function halt(args = [], ctx = {}) {
  return command(args, { value: ["--reason"] }, ctx, async (baseCtx, specDir, flags) => {
    if (!flags.reason?.trim()) fail("E_USAGE", { missing: "--reason" }, "Missing required --reason <text> flag");
    const { config } = readConfig(baseCtx.paths, { bundleRoot: baseCtx.bundleRoot, fs: baseCtx.fs });
    if (!isFull(config)) {
      fail("E_HUMAN_REQUIRED", { hint: 'halt works only with autonomy "full"; stop and tell the user instead' }, 'halt works only with autonomy "full"');
    }
    const rel = requireSpec(baseCtx, specDir);
    const { reason } = await writeHalt(baseCtx, specDir, flags.reason);
    return { specDir: rel, halted: true, reason };
  });
}

/** What `--retry` works on. Refuses a plan that is not parked. */
function parkedPlan(ctx, specDir, planId) {
  let entry;
  try {
    const parked = readBaseline(ctx, specDir)?.parked ?? {};
    if (Object.hasOwn(parked, planId)) entry = parked[planId];
  } catch (err) {
    if (err?.code !== "E_STATE_CORRUPT") throw err; // the approval makes a new baseline
  }
  if (!entry && (!/^[a-z0-9][a-z0-9.-]*$/.test(planId) || !parkedOutcome(specDir, planId, ctx.fs))) {
    fail("E_USAGE", { planId }, `Plan "${planId}" is not parked`);
  }
  if (ctx.fs.existsSync(ctx.paths.currentDir)) {
    fail("E_RUN_EXISTS", { hint: "--retry makes a commit, which would break the run in this checkout: close, park or abort it first" }, "A run exists in this checkout");
  }
  return entry?.branch ?? null;
}

/**
 * Removes the parked handover and takes the plan out of `parked`. Text that HEAD lacks is committed first. Each commit
 * holds only the handover, whatever else is staged.
 */
async function retryPlan(ctx, specDir, planId) {
  const { repoRoot } = ctx.paths;
  const handover = `${specRelOf(ctx, specDir)}/plans/${planId}/handover.md`;
  const file = path.join(repoRoot, handover);
  const run = (args, okStatus = [0]) => {
    const res = git(repoRoot, ["--literal-pathspecs", ...args, "--", handover], ctx.gitOpts);
    if (res.error || !okStatus.includes(res.status)) {
      const text = `git ${args[0]} failed: ${String(res.stderr || res.error?.message || "").trim()}`;
      fail("E_INTERNAL", { hint: `${text}; repair it and run the same command again` }, text);
    }
    return res;
  };
  const commits = [];
  const commit = (message) => {
    run(["commit", "-q", "-m", message]);
    commits.push(head(repoRoot, ctx.gitOpts));
  };

  let text = null;
  if (parkedOutcome(specDir, planId, ctx.fs)) {
    run(["add", "-f"]); // -f: an ignored handover must not be lost either
    if (run(["diff", "--cached", "--quiet", "HEAD"], [0, 1]).status === 1) commit(`chore: handover of the parked plan ${planId}`);
    text = ctx.fs.readFileSync(file);
    ctx.fs.rmSync(file);
  }
  try {
    if (!ctx.fs.existsSync(file) && run(["ls-tree", "--name-only", "HEAD"]).stdout) commit(`chore: retry ${planId}`);
  } catch (err) {
    if (text !== null) ctx.fs.writeFileSync(file, text);
    throw err;
  }
  await updateBaseline(ctx, specDir, (baseline) => {
    delete baseline.parked[planId];
    for (const sha of commits) baseline.ledger.push({ commit: sha, kind: "approve", planId });
  });
}

export function approve(args = [], ctx = {}) {
  const { io = createDefaultIo() } = ctx;
  return command(args, { value: ["--retry"] }, ctx, async (baseCtx, specDir, { retry = null }) => {
    const rel = requireSpec(baseCtx, specDir);
    const expect = path.basename(specDir);
    const refuse = () => fail("E_HUMAN_REQUIRED", { action: "spec approve" }, `spec approve requires an interactive TTY and typing "${expect}"`);
    if (io.isTTY !== true) refuse();
    const branch = retry === null ? null : parkedPlan(baseCtx, specDir, retry);

    const { problem, startCommit, halt: stored, changes, accept } = readApproval(baseCtx, specDir);
    const lines = [
      ...(problem ? [`The baseline is ${problem}. A new one will start at commit ${startCommit}.`] : []),
      ...(stored ? [`Halted since ${stored.at ?? "an unknown time"}: ${stored.reason}`] : []),
      `Differences: ${changes.length}`,
      ...changes.map((c) => `  ${c}`),
      ...(retry === null ? [] : [`The parked plan ${retry} can start again; its handover is removed, but its text stays in git${branch ? `; its earlier work stays in ${branch}` : ""}.`])
    ];
    io.write(`${lines.map(printable).join("\n")}\n`);
    if (!(await confirmHuman({ expect, io, prompt: `Type ${expect} to approve this: ` }))) refuse();
    await accept();
    if (retry !== null) await retryPlan(baseCtx, specDir, retry);
    return { specDir: rel, accepted: changes, retried: retry };
  });
}
