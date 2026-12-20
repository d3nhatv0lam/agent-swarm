#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { abort as runAbort } from "./lib/cmd/abort.mjs";
import { run as runClose } from "./lib/cmd/close.mjs";
import { SwarmError, envelope, exitFor, formatRefusal } from "./lib/cmd/common.mjs";
import { pause as runPause, resume as runResume, takeover as runTakeover } from "./lib/cmd/owner.mjs";
import { run as runStart } from "./lib/cmd/start.mjs";
import { run as runStatus } from "./lib/cmd/status.mjs";
import { createDefaultIo } from "./lib/human.mjs";

const BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

async function runTask(rest, ctx) {
  const sub = rest[0];
  if (sub !== "start" && sub !== "done" && sub !== "fail") {
    const err = new SwarmError(
      "E_USAGE",
      { subcommand: sub ?? null },
      "Expected: task start|done|fail"
    );
    return { exitCode: exitFor(err.code), result: envelope(err) };
  }
  const mod = await import("./lib/cmd/task.mjs");
  return mod[sub](rest.slice(1), ctx);
}

async function runReview(rest, ctx) {
  const sub = rest[0];
  if (sub !== "start") {
    const err = new SwarmError(
      "E_USAGE",
      { subcommand: sub ?? null },
      "Expected: review start"
    );
    return { exitCode: exitFor(err.code), result: envelope(err) };
  }
  const mod = await import("./lib/cmd/review.mjs");
  return mod.start(rest.slice(1), ctx);
}

async function runPlan(rest, ctx) {
  const sub = rest[0];
  if (sub !== "amend") {
    const err = new SwarmError(
      "E_USAGE",
      { subcommand: sub ?? null },
      "Expected: plan amend"
    );
    return { exitCode: exitFor(err.code), result: envelope(err) };
  }
  const mod = await import("./lib/cmd/amend.mjs");
  return mod.amend(rest.slice(1), ctx);
}

const COMMANDS = {
  start: runStart,
  status: runStatus,
  close: runClose,
  resume: runResume,
  pause: runPause,
  takeover: runTakeover,
  abort: runAbort,
  task: runTask,
  review: runReview,
  plan: runPlan
};

function formatHumanSuccess(subcmd, result) {
  switch (subcmd) {
    case "start":
      return `runId: ${result.runId}\ntoken: ${result.token}\n`;
    case "status":
      if (!result.active) return "active: false\n";
      if (result.corrupt) {
        return `active: true\ncorrupt: true\nerror: ${result.error}\n`;
      }
      return [
        `status: ${result.status}`,
        `runId: ${result.runId}`,
        `planId: ${result.planId}`,
        `owner: ${result.ownerHarness}`,
        `base: ${result.base}`,
        `headMoved: ${result.headMoved}`,
        `planChanged: ${result.planChanged}`,
        `tasks: ${Array.isArray(result.tasks) ? result.tasks.length : 0}`
      ].join("\n") + "\n";
    case "close":
      return `archived: ${result.archived}\nhandover: ${result.handover}\n`;
    case "pause":
      return `status: ${result.status}\n`;
    case "resume": {
      const running = Array.isArray(result.running) && result.running.length > 0
        ? result.running.join(", ")
        : "none";
      return `token: ${result.token}\nrunning: ${running}\n`;
    }
    case "takeover":
      return `token: ${result.token}\n`;
    case "abort":
      return `archived: ${result.archived}\n`;
    case "task": {
      const lines = [];
      if (result.task !== undefined) lines.push(`task: ${result.task}`);
      if (result.state !== undefined) lines.push(`state: ${result.state}`);
      if (typeof result.attempts === "number") lines.push(`attempts: ${result.attempts}`);
      if (result.model !== undefined) lines.push(`model: ${result.model}`);
      if (typeof result.files === "number") {
        lines.push(`files: ${result.files}`);
      } else if (result.files && typeof result.files === "object") {
        lines.push(`files: ${Object.keys(result.files).length}`);
      }
      return lines.length > 0 ? `${lines.join("\n")}\n` : `${JSON.stringify(result)}\n`;
    }
    case "review": {
      const lines = [];
      if (result.kind !== undefined) lines.push(`kind: ${result.kind}`);
      if (result.model !== undefined) lines.push(`model: ${result.model}`);
      if (result.contentFp !== undefined) lines.push(`contentFp: ${result.contentFp}`);
      return lines.length > 0 ? `${lines.join("\n")}\n` : `${JSON.stringify(result)}\n`;
    }
    case "plan": {
      const lines = [];
      if (result.planFp !== undefined) lines.push(`planFp: ${result.planFp}`);
      if (result.rev !== undefined) lines.push(`rev: ${result.rev}`);
      return lines.length > 0 ? `${lines.join("\n")}\n` : `${JSON.stringify(result)}\n`;
    }
    default:
      return `${JSON.stringify(result)}\n`;
  }
}

async function main(argv = process.argv.slice(2)) {
  const subcmd = argv[0];
  const rest = argv.slice(1);
  const wantsJson = argv.includes("--json");

  if (!subcmd || !Object.hasOwn(COMMANDS, subcmd)) {
    const err = new SwarmError(
      "E_USAGE",
      { command: subcmd ?? null },
      subcmd
        ? `Unknown command "${subcmd}". Expected: start|status|close|resume|pause|takeover|abort|task|review|plan`
        : "Missing command. Expected: start|status|close|resume|pause|takeover|abort|task|review|plan"
    );
    const res = envelope(err);
    if (wantsJson) {
      process.stdout.write(`${JSON.stringify(res)}\n`);
    } else {
      process.stderr.write(`${formatRefusal(err)}\n`);
    }
    process.exitCode = exitFor(err.code);
    return;
  }

  const ctx = {
    cwd: process.cwd(),
    env: process.env,
    io: createDefaultIo(),
    now: () => new Date(),
    bundleRoot: BUNDLE_ROOT,
    fs
  };

  const { exitCode, result } = await COMMANDS[subcmd](rest, ctx);

  if (wantsJson) {
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } else if (!result.ok) {
    process.stderr.write(`${formatRefusal(result)}\n`);
  } else {
    process.stdout.write(formatHumanSuccess(subcmd, result));
  }

  process.exitCode = exitCode;
}

try {
  await main();
} catch (err) {
  if (process.argv.slice(2).includes("--json")) {
    process.stdout.write(
      `${JSON.stringify({
        ok: false,
        code: "E_INTERNAL",
        rule: null,
        message: err?.message ?? String(err),
        details: {}
      })}\n`
    );
  } else {
    process.stderr.write(`${err?.message ?? String(err)}\n`);
  }
  process.exitCode = 1;
}
