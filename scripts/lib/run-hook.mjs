/**
 * Shared hook runner: stdin JSON -> normalize -> loadState -> evaluate -> harness-specific output.
 * Fail-open to PASS on any internal error (a broken hook must never brick the agent),
 * and PASS is always "no output" for Antigravity (stdout `{}` is a deny there, see probe 2026-12-06).
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalize } from "./normalize.mjs";
import { loadState } from "./state.mjs";
import { evaluate, PASS } from "./policy-core.mjs";

export const BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
export const MIN_NODE_MAJOR = 22;

export function decide(harness, raw, { env = process.env, bundleRoot = BUNDLE_ROOT } = {}) {
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return PASS;
  }
  try {
    const ctx = normalize(harness, payload, env);
    if (ctx.event !== "PreToolUse") {
      return PASS;
    }
    return evaluate(ctx, loadState(ctx.repoRoot, { env, bundleRoot }));
  } catch {
    return PASS;
  }
}

/** Returns { stdout, stderr, exitCode } for a verdict, per harness hook contract. */
export function render(harness, result) {
  const denied = result.verdict === "deny";
  const reason = `[agent-swarm] ${result.reason}`;
  switch (harness) {
    case "agy":
      return { stdout: denied ? JSON.stringify({ decision: "deny", reason }) : "", stderr: "", exitCode: 0 };
    case "claude":
      return {
        stdout: denied
          ? JSON.stringify({
              hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason }
            })
          : "",
        stderr: "",
        exitCode: 0
      };
    case "codex":
      return { stdout: "", stderr: denied ? reason : "", exitCode: denied ? 2 : 0 };
    default:
      return { stdout: "", stderr: `[agent-swarm] unknown harness ${harness}`, exitCode: 0 };
  }
}

export function runCli(harness) {
  const major = Number(process.versions.node.split(".")[0]);
  if (major < MIN_NODE_MAJOR) {
    process.stderr.write(`[agent-swarm] Node >= ${MIN_NODE_MAJOR} required (found ${process.versions.node}); policy hook disabled.\n`);
    return;
  }
  let raw = "";
  try {
    raw = fs.readFileSync(0, "utf8");
  } catch {
    raw = "";
  }
  const out = render(harness, decide(harness, raw));
  if (out.stdout) {
    process.stdout.write(out.stdout);
  }
  if (out.stderr) {
    process.stderr.write(out.stderr);
  }
  process.exitCode = out.exitCode;
}
