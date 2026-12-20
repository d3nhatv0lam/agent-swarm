import fs from "node:fs";
import { confirmHuman, createDefaultIo } from "../human.mjs";
import { archiveRun, readRun, resolveRun } from "../run.mjs";
import { SwarmError, envelope, exitFor, fail } from "./common.mjs";

function parseAbortArgs(args = []) {
  for (const arg of args) {
    if (arg === "--json") {
      continue;
    }
    fail("E_USAGE", { arg }, `Unknown or unexpected argument: ${arg}`);
  }
}

export async function abort(args = [], ctx = {}) {
  const {
    cwd = process.cwd(),
    io = createDefaultIo(),
    now = () => new Date(),
    bundleRoot,
    fs: fsImpl = fs,
    spawn
  } = ctx;
  const gitOpts = spawn ? { spawn } : {};

  try {
    parseAbortArgs(args);
    const paths = resolveRun(cwd, gitOpts);

    let currentRun = null;
    let corrupt = false;
    try {
      currentRun = readRun(paths, { bundleRoot }).run;
    } catch (err) {
      if (err instanceof SwarmError && err.code === "E_STATE_CORRUPT") {
        corrupt = true;
      } else {
        throw err;
      }
    }

    const expect = corrupt ? "abort" : currentRun.planId;
    const ok = await confirmHuman({
      expect,
      io,
      prompt: `Type ${expect} to confirm abort: `
    });
    if (!ok) {
      fail("E_HUMAN_REQUIRED", { action: "abort" }, `abort requires an interactive TTY and typing "${expect}"`);
    }

    const renameSync = fsImpl?.renameSync ?? fs.renameSync;
    const archived = corrupt
      ? archiveRun(paths, { corrupt: true, renameSync, now, bundleRoot })
      : archiveRun(paths, {
          outcome: "aborted",
          specId: currentRun.specId,
          runId: currentRun.runId,
          expectedRev: currentRun.rev,
          renameSync,
          now,
          bundleRoot
        });

    return { exitCode: 0, result: envelope({ archived }) };
  } catch (err) {
    if (err instanceof SwarmError) {
      return { exitCode: exitFor(err.code), result: envelope(err) };
    }
    throw err;
  }
}

export const run = abort;
