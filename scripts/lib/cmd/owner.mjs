import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isFull } from "../baseline.mjs";
import { readReviewVerdict } from "../evidence.mjs";
import { head } from "../git.mjs";
import { confirmHuman, createDefaultIo } from "../human.mjs";
import { readRun, resolveRun, writeRun } from "../run.mjs";
import { readConfig } from "../schema.mjs";
import { SwarmError, envelope, exitFor, fail, generateToken, hashToken, readJsonCapped } from "./common.mjs";
import { assertNotParking, assertPlanUnchanged, parkingInfo } from "./guards.mjs";

const DEFAULT_BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const VALID_HARNESSES = new Set(["claude", "agy", "codex", "generic"]);

function parseOwnerArgs(args = [], { allowAs = false, requireAs = false } = {}) {
  let harness = null;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--json") {
      continue;
    }
    if (allowAs && arg === "--as") {
      const val = args[++i];
      if (!val || val.startsWith("-")) {
        fail("E_USAGE", { flag: "--as" }, "Missing value for --as");
      }
      if (harness !== null) {
        fail("E_USAGE", { flag: "--as" }, "Duplicate --as flag");
      }
      harness = val;
      continue;
    }
    if (allowAs && arg.startsWith("--as=")) {
      const val = arg.slice("--as=".length);
      if (!val) {
        fail("E_USAGE", { flag: "--as" }, "Missing value for --as");
      }
      if (harness !== null) {
        fail("E_USAGE", { flag: "--as" }, "Duplicate --as flag");
      }
      harness = val;
      continue;
    }
    fail("E_USAGE", { arg }, `Unknown or unexpected argument: ${arg}`);
  }

  if (requireAs && !harness) {
    fail("E_USAGE", { flag: "--as" }, "Missing required --as <harness>");
  }
  if (harness !== null && !VALID_HARNESSES.has(harness)) {
    fail("E_USAGE", { harness }, `Invalid harness: ${harness}`);
  }
  return { harness };
}

async function requireHuman(expect, io, action) {
  const ok = await confirmHuman({
    expect,
    io,
    prompt: `Type ${expect} to confirm ${action}: `
  });
  if (!ok) {
    fail("E_HUMAN_REQUIRED", { action }, `${action} requires an interactive TTY and typing "${expect}"`);
  }
}

/** What a new session must know: `reviews` are the kinds that were started and have no verdict; `guide` is there only with autonomy "full". */
function openWork(paths, run, fsImpl, bundleRoot = DEFAULT_BUNDLE_ROOT) {
  const verdictOf = (kind) => readReviewVerdict(fsImpl, paths.currentDir, kind)?.verdict ?? null;
  let planChanged = false;
  try {
    assertPlanUnchanged(paths, run, readJsonCapped(fsImpl, path.join(paths.currentDir, "plan.snapshot.json")), { fs: fsImpl });
  } catch (err) {
    if (!(err instanceof SwarmError)) throw err;
    planChanged = true;
  }
  return {
    running: run.tasks.filter((t) => t.state === "running").map((t) => t.id),
    reviews: Object.keys(run.reviews).filter((kind) => verdictOf(kind) === null),
    proposal: run.proposal ? { verdict: verdictOf("amend") } : null,
    planChanged,
    parking: parkingInfo(run),
    ...(isFull(readConfig(paths, { bundleRoot, fs: fsImpl }).config) ? { guide: path.resolve(bundleRoot, "spec", "AUTONOMY_FULL.md") } : {})
  };
}

export async function pause(args = [], ctx = {}) {
  const {
    cwd = process.cwd(),
    io = createDefaultIo(),
    bundleRoot,
    spawn
  } = ctx;
  const gitOpts = spawn ? { spawn } : {};

  try {
    parseOwnerArgs(args, { allowAs: false, requireAs: false });
    const paths = resolveRun(cwd, gitOpts);
    const { run } = readRun(paths, { bundleRoot });
    assertNotParking(run);
    if (run.status === "PAUSED") {
      return { exitCode: 0, result: envelope({ status: "PAUSED" }) };
    }
    await requireHuman(run.planId, io, "pause");
    writeRun(paths, { ...run, status: "PAUSED" }, run.rev, { bundleRoot });
    return { exitCode: 0, result: envelope({ status: "PAUSED" }) };
  } catch (err) {
    if (err instanceof SwarmError) {
      return { exitCode: exitFor(err.code), result: envelope(err) };
    }
    throw err;
  }
}

export async function takeover(args = [], ctx = {}) {
  const {
    cwd = process.cwd(),
    io = createDefaultIo(),
    now = () => new Date(),
    bundleRoot,
    spawn
  } = ctx;
  const gitOpts = spawn ? { spawn } : {};

  try {
    const { harness } = parseOwnerArgs(args, { allowAs: true, requireAs: true });
    const paths = resolveRun(cwd, gitOpts);
    const { run } = readRun(paths, { bundleRoot });
    assertNotParking(run);
    await requireHuman(run.planId, io, "takeover");
    const token = generateToken();
    const nextOwner = {
      harness,
      tokenHash: hashToken(token),
      since: now().toISOString()
    };
    writeRun(paths, { ...run, owner: nextOwner }, run.rev, { bundleRoot });
    return { exitCode: 0, result: envelope({ token }) };
  } catch (err) {
    if (err instanceof SwarmError) {
      return { exitCode: exitFor(err.code), result: envelope(err) };
    }
    throw err;
  }
}

export async function resume(args = [], ctx = {}) {
  const {
    cwd = process.cwd(),
    io = createDefaultIo(),
    now = () => new Date(),
    bundleRoot,
    fs: fsOverride,
    spawn
  } = ctx;
  const fsImpl = fsOverride ? { ...fs, ...fsOverride } : fs;
  const gitOpts = spawn ? { spawn } : {};

  try {
    const { harness } = parseOwnerArgs(args, { allowAs: true, requireAs: false });
    const paths = resolveRun(cwd, gitOpts);
    const { run } = readRun(paths, { bundleRoot });

    if (run.status === "ACTIVE") {
      if (!harness) {
        fail("E_USAGE", { flag: "--as" }, "resume on an ACTIVE run requires --as <harness>");
      }
      if (harness !== run.owner.harness) {
        fail(
          "E_TAKEOVER_REQUIRED",
          { currentOwner: run.owner.harness, requested: harness },
          `run owned by ${run.owner.harness}; use takeover --as ${harness}`
        );
      }
      const token = generateToken();
      const nextOwner = {
        harness: run.owner.harness,
        tokenHash: hashToken(token),
        since: now().toISOString()
      };
      const open = openWork(paths, run, fsImpl, bundleRoot); // before the write: an error after it would lose the token
      writeRun(paths, { ...run, owner: nextOwner }, run.rev, { bundleRoot });
      return { exitCode: 0, result: envelope({ token, ...open }) };
    }

    if (harness && harness !== run.owner.harness) {
      fail(
        "E_TAKEOVER_REQUIRED",
        { currentOwner: run.owner.harness, requested: harness },
        `run owned by ${run.owner.harness}; use takeover --as ${harness}`
      );
    }

    await requireHuman(run.planId, io, "resume");
    const curHead = head(paths.repoRoot, gitOpts);
    let nextRun = { ...run, status: "ACTIVE" };
    if (curHead !== run.base) {
      const ans = await io.readLine("rebase base to HEAD? [y/N] ");
      if (String(ans ?? "").trim() === "y") {
        nextRun = {
          ...nextRun,
          base: curHead,
          reviews: {},
          verify: null,
          amendments: [
            ...run.amendments,
            {
              at: now().toISOString(),
              oldFp: run.planFp,
              newFp: run.planFp,
              reason: "rebase",
              human: true,
              rebasedFrom: run.base
            }
          ]
        };
      } else {
        fail("E_HEAD_MOVED", { base: run.base, head: curHead }, "HEAD moved while PAUSED; run stays PAUSED");
      }
    }

    const token = generateToken();
    nextRun.owner = {
      harness: run.owner.harness,
      tokenHash: hashToken(token),
      since: now().toISOString()
    };
    const open = openWork(paths, nextRun, fsImpl, bundleRoot);
    writeRun(paths, nextRun, run.rev, { bundleRoot });
    return { exitCode: 0, result: envelope({ token, ...open }) };
  } catch (err) {
    if (err instanceof SwarmError) {
      return { exitCode: exitFor(err.code), result: envelope(err) };
    }
    throw err;
  }
}
