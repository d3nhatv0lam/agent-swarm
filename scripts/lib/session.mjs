/**
 * One session of `d3n-swarm auto` (docs/specs/2026-12-25-autonomy-full/contracts.md, C-11): starts it, reads its stream,
 * and ends every process that carries its id in SWARM_SESSION_ID. `ctx` is `{ cwd, env, now, sleep, spawn, deadline, signal }`;
 * `deadline` in ms, and `signal` stops a running session.
 */
import { spawn as nodeSpawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { pipeline } from "node:stream/promises";
import { fail } from "./errors.mjs";
import { readEvent } from "./watch-rules.mjs";

const MARKER = "SWARM_SESSION_ID";
const SESSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const isSessionId = (id) => typeof id === "string" && SESSION_ID.test(id);
const LOOK_MS = 30_000;
const SILENCE_MS = 60 * 60_000;
const MAX_LINE = 4 * 1024 * 1024;
const SCAN_MS = 250;
/** How often it looks for processes after each signal: 10 seconds, then 5. */
const KILL_ROUNDS = [["SIGTERM", 40], ["SIGKILL", 20]];
const DRAIN_ROUNDS = 20;
const EXIT_ROUNDS = 4;

const usesProc = () => fs.existsSync("/proc/self/environ");

/** Whether the process carries exactly this id. One whose environment cannot be read is skipped. */
function isMarked(pid, id) {
  if (!usesProc()) return listWithPs(id).includes(pid);
  try {
    return fs.readFileSync(`/proc/${pid}/environ`, "latin1").split("\0").includes(`${MARKER}=${id}`);
  } catch {
    return false;
  }
}

/** For macOS. UNVERIFIED there; `canFindProcesses` refuses the start when it does not work. */
function listWithPs(id) {
  const res = spawnSync("ps", ["axeww", "-o", "pid=,command="], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (res.error || res.status !== 0) throw new Error(`the processes cannot be listed: ps failed (${res.error?.message ?? res.stderr.trim()})`);
  return res.stdout.split("\n").filter((line) => line.split(/\s+/).includes(`${MARKER}=${id}`)).map((line) => Number.parseInt(line, 10));
}

/** The ids of the processes that carry this id, never the watcher itself. */
function findMarked(id) {
  if (!isSessionId(id)) return [];
  const pids = usesProc() ? fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name)).map(Number).filter((pid) => isMarked(pid, id)) : listWithPs(id);
  return pids.filter((pid) => pid > 1 && pid !== process.pid);
}

/** Ends every process that carries this id. False when one is left. */
export async function endSession({ sleep }, id) {
  for (const [signal, rounds] of KILL_ROUNDS) {
    const sent = new Set();
    for (let i = 0; i < rounds; i++) {
      const left = findMarked(id);
      if (left.length === 0) return true;
      for (const pid of left.filter((p) => !sent.has(p))) {
        sent.add(pid);
        if (!isMarked(pid, id)) continue; // it has ended, and its number can belong to another one now
        try {
          process.kill(pid, signal);
        } catch {} // it has just ended, or it stays and is found again
      }
      await sleep(SCAN_MS);
    }
  }
  return findMarked(id).length === 0;
}

/** Whether a process that is started with an id can be found by it on this system. */
export async function canFindProcesses({ env, sleep, spawn = nodeSpawn }) {
  const id = crypto.randomUUID();
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { env: { ...env, [MARKER]: id }, stdio: "ignore" });
  const gone = new Promise((resolve) => ["exit", "error"].forEach((name) => child.once(name, resolve)));
  try {
    for (let i = 0; i < 10; i++) {
      if (findMarked(id).includes(child.pid)) return true;
      await sleep(SCAN_MS);
    }
    return false;
  } catch {
    return false;
  } finally {
    child.kill("SIGKILL");
    await gone;
  }
}

/** Calls `onLine` for each line of a stream of any length. A line above the limit is skipped and not kept. */
function lineReader(onLine) {
  let parts = [];
  let size = 0;
  return (chunk) => {
    for (let start = 0; ; ) {
      const end = chunk.indexOf(10, start);
      const part = chunk.subarray(start, end === -1 ? chunk.length : end);
      size += part.length;
      if (size <= MAX_LINE) parts.push(part);
      else parts = [];
      if (end === -1) return;
      if (size <= MAX_LINE) onLine(Buffer.concat(parts).toString("utf8"));
      parts = [];
      size = 0;
      start = end + 1;
    }
  };
}

/**
 * Runs `claude` until it ends, or stops it: at the deadline, after 60 minutes of silence, for paid usage, for a wrong
 * permission mode, or by `ctx.signal`. Every process of the session has ended when it returns, or `endSession` finds it.
 * Writes stdout to `logFile`, which must not exist, and stderr next to it.
 */
export async function runSession(ctx, { id, specDir, logFile }) {
  const { cwd, env, now, sleep, spawn = nodeSpawn, deadline = Infinity, signal } = ctx;
  const { AGENT_SWARM_ALLOW_PUBLISH, SWARM_ROLE, SWARM_TASK, ...kept } = env;
  const { promise: over, resolve: stop, reject: broke } = Promise.withResolvers();
  let state = { quota: null, overage: false, worked: false, denied: [], lastEventAt: now().getTime() };
  const read = lineReader((line) => {
    if (state.overage) return; // it is being stopped, and a later event must not clear its quota
    state = readEvent(line, state);
    if (state.overage || (state.permissionMode !== undefined && state.permissionMode !== "auto")) stop();
  });

  const errFd = fs.openSync(logFile.replace(/\.ndjson$/, ".err"), "wx", 0o600);
  let child;
  try {
    const args = ["-p", `/agent-swarm ${specDir}`, "--permission-mode", "auto", "--permission-prompts", "none", "--output-format", "stream-json", "--verbose"];
    child = spawn("claude", args, {
      cwd,
      env: { ...kept, SWARM_UNATTENDED: "1", [MARKER]: id, CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "0" },
      detached: true,
      stdio: ["ignore", "pipe", errFd]
    });
  } finally {
    fs.closeSync(errFd);
  }
  let ended = false;
  child.once("error", (err) => {
    ended = child.pid === undefined;
    broke(err.code === "ENOENT" ? new Error("claude was not found on PATH", { cause: err }) : err);
  });
  child.once("exit", () => {
    ended = true;
    stop();
  });

  let hidden = false;
  let problem = null; // one that came after the end of the session, when `broke` does nothing any more
  let drained = false;
  const log = async function* (source) {
    for await (const chunk of source) {
      state.lastEventAt = now().getTime();
      read(chunk);
      yield chunk;
    }
    read(Buffer.from("\n")); // the last line may lack its end
  };
  // Not "close": a process of the session that lives on can hold the output open.
  pipeline(child.stdout, log, fs.createWriteStream(logFile, { flags: "wx", mode: 0o600 }))
    .catch((err) => {
      problem ??= err;
      broke(err);
    })
    .finally(() => (drained = true));

  const timer = new AbortController();
  const look = async () => {
    for (;;) {
      await sleep(LOOK_MS, undefined, { signal: timer.signal });
      const at = now().getTime();
      // While the session itself waits for its quota, the 60 minutes begin at the reset.
      if (at >= deadline || at >= Math.max(state.lastEventAt, state.quota?.resetsAt ?? 0) + SILENCE_MS) return stop();
    }
  };
  const looking = look().catch((err) => {
    if (!timer.signal.aborted) broke(err);
  });
  signal?.addEventListener("abort", stop);
  if (signal?.aborted) stop();

  try {
    await over;
  } finally {
    timer.abort();
    signal?.removeEventListener("abort", stop);
    await looking;
    try {
      await endSession(ctx, id);
    } catch (err) {
      problem ??= err; // the session itself can still be ended below
    }
    const waitForExit = async (rounds) => {
      for (let i = 0; i < rounds && !ended; i++) await sleep(SCAN_MS);
    };
    await waitForExit(EXIT_ROUNDS);
    hidden = !ended;
    // Its handle belongs to this very process until it has ended, so no marker is needed.
    for (const [name, rounds] of KILL_ROUNDS) {
      if (!ended) child.kill(name);
      await waitForExit(rounds);
    }
    // What is still in the pipe belongs to the state. A process without the id could hold it open for ever.
    for (let i = 0; i < DRAIN_ROUNDS && !drained; i++) await sleep(SCAN_MS);
    child.stdout?.destroy();
    child.unref();
  }
  if (hidden) {
    const text = `the session (process ${child.pid}) could not be found by its id ${id}${ended ? " and was ended directly" : " and could not be ended"}, so processes that it started may still run`;
    fail("E_UNATTENDED_BLOCKED", { reason: "process-left", hint: `${text}; look for them and end them by hand, then start again` }, text);
  }
  if (problem) throw problem;
  return state;
}
