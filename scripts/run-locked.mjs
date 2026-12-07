#!/usr/bin/env node
/**
 * Cross-harness single-flight command wrapper (D4).
 * Acquires `<repoRoot>/.swarm/.runner.lock` via atomic `wx`, reclaims dead-PID locks,
 * optionally waits `--wait <sec>`, forwards signals, and exits with the child status.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FRESH_WRITE_MS = 250;
export const LOCK_BUSY_EXIT = 73;

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (err) { return err?.code === "EPERM"; }
}

function isFreshFile(lockPath) {
  try { return Date.now() - fs.statSync(lockPath).mtimeMs < FRESH_WRITE_MS; } catch { return false; }
}

function readLock(lockPath) {
  try {
    const raw = fs.readFileSync(lockPath, "utf8");
    if (!raw.trim()) return isFreshFile(lockPath) ? { initializing: true } : { corrupt: true };
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? parsed : { corrupt: true };
  } catch (err) {
    if (err?.code === "ENOENT") return null;
    return isFreshFile(lockPath) ? { initializing: true } : { corrupt: true };
  }
}

function reclaimStale(lockPath) {
  const staleTmp = `${lockPath}.stale.${process.pid}.${Date.now()}`;
  try {
    fs.renameSync(lockPath, staleTmp);
  } catch {
    return;
  }
  const moved = readLock(staleTmp);
  if (moved && !moved.corrupt && (moved.initializing || isPidAlive(moved.pid))) {
    try { fs.renameSync(staleTmp, lockPath); } catch {}
    return;
  }
  try { fs.unlinkSync(staleTmp); } catch {}
}

export function tryAcquire(lockPath, meta = {}) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const payload = `${JSON.stringify({ pid: meta.pid ?? process.pid, harness: meta.harness ?? "cli", role: meta.role ?? "unknown", cmd: meta.cmd ?? "", startedAt: new Date().toISOString() })}\n`;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(lockPath, payload, { flag: "wx" });
      return { acquired: true, holder: null };
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      const holder = readLock(lockPath);
      if (holder === null) continue;
      if (!holder.initializing && (holder.corrupt || !isPidAlive(holder.pid))) {
        reclaimStale(lockPath);
        continue;
      }
      return { acquired: false, holder };
    }
  }
  return { acquired: false, holder: readLock(lockPath) };
}

export async function acquireLock(lockPath, meta, { waitMs = 0, pollMs = 100 } = {}) {
  const deadline = Date.now() + Math.max(0, waitMs);
  while (true) {
    const res = tryAcquire(lockPath, meta);
    if (res.acquired || Date.now() >= deadline) return res;
    await new Promise((r) => setTimeout(r, Math.min(pollMs, Math.max(10, deadline - Date.now()))));
  }
}

export function releaseLock(lockPath, ownerPid = process.pid) {
  if (readLock(lockPath)?.pid === ownerPid) {
    try { fs.unlinkSync(lockPath); } catch {}
  }
}

function isWinBatch(bin) {
  if (process.platform !== "win32" || /\.[a-z0-9]+$/i.test(bin)) {
    return /\.(cmd|bat)$/i.test(bin);
  }
  if (bin.includes("/") || bin.includes("\\")) {
    return !fs.existsSync(`${bin}.exe`) && (fs.existsSync(`${bin}.cmd`) || fs.existsSync(`${bin}.bat`));
  }
  for (const dir of (process.env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
    if (fs.existsSync(path.join(dir, `${bin}.exe`))) return false;
    if (fs.existsSync(path.join(dir, `${bin}.cmd`)) || fs.existsSync(path.join(dir, `${bin}.bat`))) return true;
  }
  return false;
}

function spawnCommand(cmdArgs) {
  if (cmdArgs.length === 1) {
    return spawn(cmdArgs[0], { stdio: "inherit", shell: true });
  }
  if (isWinBatch(cmdArgs[0])) {
    const cmd = cmdArgs.map((a) => (/[\s"&|<>^()]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)).join(" ");
    return spawn(cmd, { stdio: "inherit", shell: true });
  }
  return spawn(cmdArgs[0], cmdArgs.slice(1), { stdio: "inherit" });
}

export function parseArgs(argv, env = process.env) {
  const cfg = { repo: env.SWARM_REPO_ROOT || process.cwd(), lock: null, wait: "0", role: env.SWARM_ROLE || "unknown", harness: env.SWARM_HARNESS || "cli" };
  let i = 0;
  for (; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") { i++; break; }
    const key = a.startsWith("--") ? a.slice(2) : null;
    if (key && Object.hasOwn(cfg, key) && argv[i + 1]) {
      cfg[key] = argv[++i];
    } else if (a.startsWith("-")) {
      throw new Error(`Unknown option "${a}"`);
    } else {
      break;
    }
  }
  const waitSec = Number(cfg.wait);
  if (!Number.isFinite(waitSec) || waitSec < 0) {
    throw new Error(`Invalid --wait "${cfg.wait}"`);
  }
  return {
    lockPath: cfg.lock ? path.resolve(cfg.lock) : path.join(path.resolve(cfg.repo), ".swarm", ".runner.lock"),
    waitMs: Math.round(waitSec * 1000),
    role: cfg.role,
    harness: cfg.harness,
    cmdArgs: argv.slice(i)
  };
}

export async function runCli(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    process.stderr.write(`[run-locked] ${err.message}\n`);
    return 2;
  }
  if (opts.cmdArgs.length === 0) {
    process.stderr.write("Usage: node scripts/run-locked.mjs [--wait <sec>] [--lock <file>] -- <cmd> [args...]\n");
    return 2;
  }
  const res = await acquireLock(opts.lockPath, { pid: process.pid, harness: opts.harness, role: opts.role, cmd: opts.cmdArgs.join(" ") }, { waitMs: opts.waitMs });
  if (!res.acquired) {
    const h = res.holder;
    const detail = h?.pid ? `pid=${h.pid} role=${h.role ?? "?"} cmd="${h.cmd ?? ""}"` : "active holder";
    process.stderr.write(`[run-locked] Lock busy (${opts.lockPath}; held by ${detail}).\n`);
    return LOCK_BUSY_EXIT;
  }
  let cleaned = false;
  const cleanup = () => { if (!cleaned) { cleaned = true; releaseLock(opts.lockPath, process.pid); } };
  process.once("exit", cleanup);

  return new Promise((resolve) => {
    const child = spawnCommand(opts.cmdArgs);
    const forward = (sig) => { try { child.kill(sig); } catch {} };
    process.on("SIGINT", forward);
    process.on("SIGTERM", forward);
    child.on("error", (err) => { cleanup(); process.stderr.write(`[run-locked] Failed to spawn "${opts.cmdArgs[0]}": ${err.message}\n`); resolve(127); });
    child.on("exit", (code, signal) => { process.off("SIGINT", forward); process.off("SIGTERM", forward); cleanup(); resolve(code ?? (signal ? 128 : 1)); });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  runCli().then((code) => { process.exitCode = code; });
}
