/**
 * `d3n-swarm halt` and `d3n-swarm spec approve`: stop a spec that runs with `autonomy: "full"`, and the way back for a human.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isFull, readApproval, specRelOf, writeHalt } from "../baseline.mjs";
import { resolveRealPath } from "../glob.mjs";
import { confirmHuman, createDefaultIo } from "../human.mjs";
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

export function approve(args = [], ctx = {}) {
  const { io = createDefaultIo() } = ctx;
  return command(args, {}, ctx, async (baseCtx, specDir) => {
    const rel = requireSpec(baseCtx, specDir);
    const expect = path.basename(specDir);
    const refuse = () => fail("E_HUMAN_REQUIRED", { action: "spec approve" }, `spec approve requires an interactive TTY and typing "${expect}"`);
    if (io.isTTY !== true) refuse();

    const { problem, startCommit, halt: stored, changes, accept } = readApproval(baseCtx, specDir);
    const lines = [
      ...(problem ? [`The baseline is ${problem}. A new one will start at commit ${startCommit}.`] : []),
      ...(stored ? [`Halted since ${stored.at ?? "an unknown time"}: ${stored.reason}`] : []),
      `Differences: ${changes.length}`,
      ...changes.map((c) => `  ${c}`)
    ];
    io.write(`${lines.map(printable).join("\n")}\n`);
    if (!(await confirmHuman({ expect, io, prompt: `Type ${expect} to approve this: ` }))) refuse();
    await accept();
    return { specDir: rel, accepted: changes, retried: null };
  });
}
