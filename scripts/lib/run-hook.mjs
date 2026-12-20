/**
 * Shared hook runner: stdin JSON -> normalize -> loadState -> evaluate -> harness-specific output.
 * Fail-open to PASS on any internal error (a broken hook must never brick the agent),
 * and PASS is always "no output" for Antigravity (stdout `{}` is a deny there, see probe 2026-12-06).
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalize, normalizeRoleName } from "./normalize.mjs";
import { loadRoleDefaults, loadState, resolveSwarmDir } from "./state.mjs";
import { evaluate, PASS } from "./policy-core.mjs";
import { MAX_FILE_BYTES } from "./cmd/common.mjs";
import { guardV3 } from "./guard-v3.mjs";
import { resolveRun } from "./run.mjs";

export const BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
export const MIN_NODE_MAJOR = 22;

function extractChildConversationId(result) {
  if (!result) return null;
  if (typeof result === "object") {
    const id = result.conversationId ?? result.conversation_id;
    return typeof id === "string" && id.trim() ? id.trim() : null;
  }
  if (typeof result === "string") {
    try {
      const parsed = JSON.parse(result);
      const id = parsed?.conversationId ?? parsed?.conversation_id;
      if (typeof id === "string" && id.trim()) return id.trim();
    } catch {}
    const m = result.match(/"conversation(?:Id|_id)"\s*:\s*"([^"]+)"/i);
    if (m && m[1].trim()) return m[1].trim();
  }
  return null;
}

const FORBIDDEN_SESSION_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const LOCK_STALE_MS = 5000;
const LOCK_WAIT_MS = 1500;
const RENAME_RETRIES = 5;
const TRANSIENT_RENAME_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const SLEEP_ARR = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms) {
  Atomics.wait(SLEEP_ARR, 0, 0, ms);
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

function tryRecoverStaleLock(lockPath) {
  let st;
  try {
    st = fs.lstatSync(lockPath);
  } catch (err) {
    return err?.code === "ENOENT";
  }
  if (st.isSymbolicLink() || !st.isFile()) return false;
  let deadOwner = false;
  try {
    const meta = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    if (typeof meta?.pid === "number" && !isPidAlive(meta.pid)) {
      deadOwner = true;
    }
  } catch {}
  const tooOld = Date.now() - st.mtimeMs > LOCK_STALE_MS;
  if (!deadOwner && !tooOld) return false;
  const stalePath = `${lockPath}.stale.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
  try {
    fs.renameSync(lockPath, stalePath);
    try {
      fs.unlinkSync(stalePath);
    } catch {}
    return true;
  } catch {
    return false;
  }
}

function acquireSessionLock(lockPath) {
  const deadline = Date.now() + LOCK_WAIT_MS;
  while (Date.now() < deadline) {
    try {
      const fd = fs.openSync(lockPath, "wx");
      try {
        fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, ts: Date.now() }), "utf8");
      } finally {
        fs.closeSync(fd);
      }
      return true;
    } catch (err) {
      if (err?.code === "EEXIST") {
        if (!tryRecoverStaleLock(lockPath)) {
          sleepSync(15);
        }
        continue;
      }
      return false;
    }
  }
  return false;
}

function renameWithRetry(tmp, target) {
  for (let attempt = 0; attempt < RENAME_RETRIES; attempt++) {
    try {
      fs.renameSync(tmp, target);
      return;
    } catch (err) {
      if (attempt < RENAME_RETRIES - 1 && TRANSIENT_RENAME_CODES.has(err?.code)) {
        sleepSync(10 * (attempt + 1));
        continue;
      }
      throw err;
    }
  }
}

function recordAgySubagentSession(ctx, payload, bundleRoot) {
  if (ctx.event !== "PostToolUse" || ctx.toolName !== "invoke_subagent") return;
  const rawType = payload?.toolCall?.args?.TypeName ?? payload?.toolCall?.args?.typeName;
  const role = normalizeRoleName(rawType);
  const childId = extractChildConversationId(payload?.result);
  if (!role || !childId) return;
  if (FORBIDDEN_SESSION_KEYS.has(childId) || childId === ctx.sessionId || childId === ctx.rootSessionId) return;

  let v3Paths = null;
  try {
    const candidate = resolveRun(ctx.repoRoot);
    const cst = fs.lstatSync(candidate.currentDir);
    if (!cst.isSymbolicLink() && cst.isDirectory()) {
      v3Paths = candidate;
    }
  } catch {}

  if (v3Paths) {
    const defaults = loadRoleDefaults(bundleRoot);
    if (role === "orchestrator" || !Object.hasOwn(defaults, role)) return;
    let swarmStat;
    try {
      swarmStat = fs.lstatSync(v3Paths.swarmDir);
    } catch {
      return;
    }
    if (swarmStat.isSymbolicLink() || !swarmStat.isDirectory()) return;

    const lockPath = path.join(v3Paths.swarmDir, ".sessions.lock");
    if (!acquireSessionLock(lockPath)) return;

    try {
      const target = v3Paths.sessionsFile;
      let existing = { sessions: {} };
      let fileExists = false;
      try {
        const lst = fs.lstatSync(target);
        fileExists = true;
        if (
          lst.isSymbolicLink() ||
          !lst.isFile() ||
          (typeof lst.nlink === "number" && lst.nlink > 1) ||
          lst.size > MAX_FILE_BYTES
        ) {
          return;
        }
      } catch (err) {
        if (err?.code !== "ENOENT") return;
      }

      if (fileExists) {
        try {
          const parsed = JSON.parse(fs.readFileSync(target, "utf8"));
          if (
            parsed &&
            typeof parsed === "object" &&
            !Array.isArray(parsed) &&
            parsed.sessions &&
            typeof parsed.sessions === "object" &&
            !Array.isArray(parsed.sessions)
          ) {
            const clean = {};
            for (const k of Object.keys(parsed.sessions)) {
              if (!FORBIDDEN_SESSION_KEYS.has(k)) {
                clean[k] = parsed.sessions[k];
              }
            }
            existing = { sessions: clean };
          }
        } catch {}
      }

      if (!Object.hasOwn(existing.sessions, childId)) {
        existing.sessions[childId] = {
          role,
          parentId: ctx.sessionId ?? ctx.rootSessionId ?? null,
          ts: new Date().toISOString()
        };
        const tmp = path.join(
          v3Paths.swarmDir,
          `.sessions.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
        );
        try {
          fs.writeFileSync(tmp, `${JSON.stringify(existing, null, 2)}\n`, "utf8");
          renameWithRetry(tmp, target);
        } catch {
          try {
            fs.unlinkSync(tmp);
          } catch {}
        }
      }
    } finally {
      try {
        fs.unlinkSync(lockPath);
      } catch {}
    }
    return;
  }

  const swarmDir = resolveSwarmDir(ctx.repoRoot);
  if (!fs.existsSync(swarmDir)) {
    const defaults = loadRoleDefaults(bundleRoot);
    if (!Object.hasOwn(defaults, role)) return;
    fs.mkdirSync(swarmDir, { recursive: true });
  }
  const swarmStat = fs.lstatSync(swarmDir);
  if (swarmStat.isSymbolicLink() || !swarmStat.isDirectory()) return;

  const lockPath = path.join(swarmDir, ".hook-sessions.lock");
  if (!acquireSessionLock(lockPath)) return;

  try {
    const target = path.join(swarmDir, ".hook-sessions.json");
    let existing = { sessions: {} };
    try {
      const lst = fs.lstatSync(target);
      if (lst.isSymbolicLink() || !lst.isFile() || (typeof lst.nlink === "number" && lst.nlink > 1)) {
        return;
      }
      const parsed = JSON.parse(fs.readFileSync(target, "utf8"));
      if (
        parsed &&
        typeof parsed === "object" &&
        !Array.isArray(parsed) &&
        parsed.sessions &&
        typeof parsed.sessions === "object" &&
        !Array.isArray(parsed.sessions)
      ) {
        existing = { sessions: { ...parsed.sessions } };
      }
    } catch {}

    if (!Object.hasOwn(existing.sessions, childId)) {
      existing.sessions[childId] = {
        role,
        parentId: ctx.sessionId ?? ctx.rootSessionId ?? null,
        ts: new Date().toISOString()
      };
      const tmp = path.join(
        swarmDir,
        `.hook-sessions.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
      );
      try {
        fs.writeFileSync(tmp, `${JSON.stringify(existing, null, 2)}\n`, "utf8");
        renameWithRetry(tmp, target);
      } catch {
        try {
          fs.unlinkSync(tmp);
        } catch {}
      }
    }
  } finally {
    try {
      fs.unlinkSync(lockPath);
    } catch {}
  }
}

export function decide(harness, raw, { env = process.env, bundleRoot = BUNDLE_ROOT, guard = guardV3 } = {}) {
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return PASS;
  }
  try {
    const ctx = normalize(harness, payload, env);
    if (harness === "agy" && ctx.event === "PostToolUse") {
      recordAgySubagentSession(ctx, payload, bundleRoot);
      return PASS;
    }
    if (ctx.event !== "PreToolUse") {
      return PASS;
    }
    let paths = null;
    try {
      paths = resolveRun(ctx.repoRoot);
    } catch {
      paths = null;
    }
    let guardResult = PASS;
    try {
      guardResult = guard(ctx, { paths, bundleRoot, env });
    } catch {
      guardResult =
        paths && fs.existsSync(paths.currentDir)
          ? { verdict: "deny", reason: "[E_STATE_CORRUPT] guard error" }
          : PASS;
    }
    if (guardResult && guardResult.verdict === "deny") {
      return guardResult;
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
