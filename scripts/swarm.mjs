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

const COMMANDS = {
  start: runStart,
  status: runStatus,
  close: runClose,
  resume: runResume,
  pause: runPause,
  takeover: runTakeover,
  abort: runAbort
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
        ? `Unknown command "${subcmd}". Expected: start|status|close|resume|pause|takeover|abort`
        : "Missing command. Expected: start|status|close|resume|pause|takeover|abort"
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
  process.stderr.write(`${err?.message ?? String(err)}\n`);
  process.exitCode = 1;
}
