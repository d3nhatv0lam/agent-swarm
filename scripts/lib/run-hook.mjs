/**
 * Shared hook runner: stdin JSON -> normalize -> guardV3 -> harness-specific output.
 * Fail-open to PASS on any internal error when idle (fail-closed during a run),
 * and PASS is always "no output" for Antigravity (stdout `{}` is a deny there, see probe 2026-12-06).
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadRoleDefaults } from "./agents.mjs";
import { matchSubagentTranscript, normalize, normalizeRoleName } from "./normalize.mjs";
import { MAX_FILE_BYTES } from "./errors.mjs";
import { PASS, guardV3 } from "./guard-v3.mjs";
import { isPidAlive } from "./lock.mjs";
import { readRun, resolveRun } from "./run.mjs";

export const BUNDLE_ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
export const MIN_NODE_MAJOR = 22;

export function extractTaskIdFromPrompt(text) {
  if (typeof text !== "string" || !text) return null;
  const ids = new Set([...text.matchAll(/^#\s+Task Brief:\s*([a-z0-9][a-z0-9.-]{0,63})\b/gmi)].map((m) => m[1]));
  return ids.size === 1 ? [...ids][0] : null; // two different briefs: do not guess
}

/**
 * Task id from the first prompt in a Claude subagent's own transcript, or null.
 * PostToolUse(Agent) binds a foreground worker only after it has finished, too late for its writes.
 */
export function taskIdFromTranscript(transcriptPath, agentId) {
  if (typeof transcriptPath !== "string" || !/^[\w-]+$/.test(agentId ?? "")) return null;
  const file = matchSubagentTranscript(transcriptPath)
    ? transcriptPath
    : path.join(transcriptPath.replace(/\.jsonl$/i, ""), "subagents", `agent-${agentId}.jsonl`);
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(MAX_FILE_BYTES);
    const lines = buf.toString("utf8", 0, fs.readSync(fd, buf, 0, buf.length, 0)).split("\n");
    for (const line of lines) {
      const entry = JSON.parse(line);
      if (entry?.type !== "user") continue;
      const content = entry.message?.content;
      return extractTaskIdFromPrompt(Array.isArray(content) ? content.map((c) => c?.text ?? "").join("\n") : content);
    }
  } catch {
    // Missing or cut off: the worker stays unbound and the guard refuses its writes.
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  return null;
}

function extractChildConversationId(result) {
  if (!result) return null;
  if (typeof result === "object") {
    const id =
      result.conversationId ??
      result.conversation_id ??
      result.agentId ??
      result.agent_id ??
      result.subagent_id;
    return typeof id === "string" && id.trim() ? id.trim() : null;
  }
  if (typeof result === "string") {
    try {
      const parsed = JSON.parse(result);
      const id =
        parsed?.conversationId ??
        parsed?.conversation_id ??
        parsed?.agentId ??
        parsed?.agent_id ??
        parsed?.subagent_id;
      if (typeof id === "string" && id.trim()) return id.trim();
    } catch {}
    const m = result.match(/"(?:conversation(?:Id|_id)|(?:sub)?agent(?:Id|_id))"\s*:\s*"([^"]+)"/i);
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

function recordSubagentSession(ctx, { role, childId, prompt }, bundleRoot) {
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

  if (!v3Paths) return;

  const defaults = loadRoleDefaults(bundleRoot);
  if (role === "orchestrator" || !Object.hasOwn(defaults, role)) return;

  // Validate taskId against active run.tasks and ensure task.role === role (anti-spoof).
  let taskId = null;
  const rawTaskId = extractTaskIdFromPrompt(prompt);
  if (rawTaskId) {
    try {
      const { run } = readRun(v3Paths, bundleRoot ? { bundleRoot } : {});
      if (Array.isArray(run?.tasks) && run.tasks.some((t) => t && t.id === rawTaskId && t.role === role)) {
        taskId = rawTaskId;
      }
    } catch {}
  }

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
        ...(taskId ? { taskId } : {}),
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
}

function recordAgySubagentSession(ctx, payload, bundleRoot) {
  if (ctx.event !== "PostToolUse" || ctx.toolName !== "invoke_subagent") return;
  const rawType = payload?.toolCall?.args?.TypeName ?? payload?.toolCall?.args?.typeName;
  const role = normalizeRoleName(rawType);
  const childId = extractChildConversationId(payload?.result);
  const prompt = payload?.toolCall?.args?.Prompt ?? payload?.toolCall?.args?.prompt ?? null;
  recordSubagentSession(ctx, { role, childId, prompt }, bundleRoot);
}

function recordClaudeSubagentSession(ctx, payload, bundleRoot) {
  if (ctx.event !== "PostToolUse" || (ctx.toolName !== "Agent" && ctx.toolName !== "Task")) return;
  const input = payload?.tool_input ?? {};
  const rawType = input.subagent_type ?? input.agent_type ?? input.role;
  const role = normalizeRoleName(rawType);
  const childId = extractChildConversationId(payload?.tool_response ?? payload?.tool_result);
  const prompt = typeof input.prompt === "string" ? input.prompt : null;
  recordSubagentSession(ctx, { role, childId, prompt }, bundleRoot);
}

const ASKING_MODES = new Set(["default", "acceptEdits", "plan", "auto"]);

export function decide(harness, raw, { env = process.env, bundleRoot = BUNDLE_ROOT, guard = guardV3 } = {}) {
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return PASS;
  }
  try {
    const ctx = normalize(harness, payload, env);
    ctx.canAsk = harness === "agy" || (harness === "claude" && ASKING_MODES.has(payload?.permission_mode));
    if (harness === "agy" && ctx.event === "PostToolUse") {
      recordAgySubagentSession(ctx, payload, bundleRoot);
      return PASS;
    }
    if (harness === "claude" && ctx.event === "PostToolUse") {
      recordClaudeSubagentSession(ctx, payload, bundleRoot);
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
    if (harness === "claude" && ctx.agentId && paths && fs.existsSync(paths.currentDir)) {
      ctx.promptTaskId = taskIdFromTranscript(payload.transcript_path, ctx.agentId);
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
    if (guardResult && guardResult.verdict !== "pass") {
      // No human is there to answer a question.
      if (guardResult.verdict === "ask" && env?.SWARM_UNATTENDED === "1") return { ...guardResult, verdict: "deny" };
      return guardResult;
    }
    return PASS;
  } catch {
    return PASS;
  }
}

/** Returns { stdout, stderr, exitCode } for a verdict, per harness hook contract. */
export function render(harness, result) {
  const asks = result.verdict === "ask" && harness !== "codex";
  const denied = result.verdict === "deny" || (result.verdict === "ask" && !asks);
  const reason = `[agent-swarm] ${result.reason}`;
  switch (harness) {
    case "agy":
      return {
        stdout: denied || asks ? JSON.stringify({ decision: asks ? "force_ask" : "deny", reason }) : "",
        stderr: "",
        exitCode: 0
      };
    case "claude":
      return {
        stdout:
          denied || asks
            ? JSON.stringify({
                hookSpecificOutput: {
                  hookEventName: "PreToolUse",
                  permissionDecision: asks ? "ask" : "deny",
                  permissionDecisionReason: reason
                }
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
