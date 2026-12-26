/**
 * `d3n-swarm escalate`: with `autonomy: "full"`, a run that reaches a retry cap gets one more round, once.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isFull } from "../baseline.mjs";
import { resolveRun, writeRun } from "../run.mjs";
import { readConfig } from "../schema.mjs";
import { SwarmError, capHint, envelope, exitFor, fail, parseFlags } from "./common.mjs";
import { loadActive } from "./guards.mjs";

const DEFAULT_BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));

export async function run(args = [], ctx = {}) {
  const { cwd = process.cwd(), now = () => new Date(), bundleRoot = DEFAULT_BUNDLE_ROOT, fs: fsImpl, spawn } = ctx;
  const gitOpts = spawn ? { spawn } : {};

  try {
    const { flags } = parseFlags(args, { value: ["--reason", "--token"], allowEmpty: ["--token"] });
    const reason = flags.reason?.trim();
    if (!reason) fail("E_USAGE", { missing: "--reason" }, "Missing required --reason <text> flag");

    const paths = resolveRun(cwd, gitOpts);
    const { run: current } = loadActive(paths, flags.token, { bundleRoot, fs: fsImpl });
    if (!isFull(readConfig(paths, { bundleRoot, fs: fsImpl }).config)) {
      fail("E_HUMAN_REQUIRED", { hint: 'escalate works only with autonomy "full"; stop and tell the user instead' }, 'escalate works only with autonomy "full"');
    }
    if (current.escalated) {
      fail("E_ATTEMPTS_EXHAUSTED", capHint(paths, current, { bundleRoot, fs: fsImpl }), "The run was already escalated");
    }

    const unblocked = current.tasks.filter((t) => t.state === "blocked").map((t) => t.id);
    writeRun(
      paths,
      {
        ...current,
        escalated: { at: now().toISOString(), reason },
        tasks: current.tasks.map((t) => (t.state === "blocked" ? { ...t, state: "failed" } : t))
      },
      current.rev,
      { bundleRoot }
    );
    return { exitCode: 0, result: envelope({ escalated: true, unblocked }) };
  } catch (err) {
    if (err instanceof SwarmError) {
      return { exitCode: exitFor(err.code), result: envelope(err) };
    }
    throw err;
  }
}
