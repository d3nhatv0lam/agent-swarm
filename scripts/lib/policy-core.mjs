/**
 * Harness-neutral policy engine. Input: normalized ctx (normalize.mjs) + state (state.mjs).
 * Output: { verdict: "deny" | "pass", reason }.
 *   - Law #5 (push / publish / deploy / release) is ALWAYS enforced.
 *   - Review verdicts (.swarm/reviews/{spec,quality}.md) are writable ONLY by their matching reviewer role (E9).
 *   - Lifecycle gates on .swarm/SHARED_MEMORY.md block Status: ACTIVE without a ready plan (E4) and Status: CLOSED without passing check-close (E8).
 *   - Everything else applies only while the swarm is ACTIVE (D3).
 * Shell-write detection is a heuristic (best-effort); the Orchestrator git-diff audit is the final gate.
 */

import fs from "node:fs";
import path from "node:path";
import { relativeTo, toPosix } from "./glob.mjs";
import { ACTIVE_LINE, CLOSED_LINE, SOURCE_PLAN_LINE, extractBaseCommit, extractSourcePlan, resolveRole } from "./state.mjs";
import {
  HOOK_CONFIG_FILES,
  REVIEW_ROLE_OWNERS,
  checkLaneEdits,
  checkReviewEdits,
  effectiveRepoRels,
  inspectShellSwarmWrites,
  isProtectedPath,
  isReviewPath,
  resolveRealPath,
  shellWritesProtected,
  shellWritesReviews,
  shellWritesStateFiles
} from "./lanes.mjs";
import { checkClose, validateBaseCommit, validatePlanFile } from "./review.mjs";
import { RUN_LOCKED_PREFIX, compilePatterns, expandShellSegments, hasCommandSubstitution, hasShellWrite, splitShellSegments, stripLeadingEnv, unquoteWhole } from "./shell.mjs";

export { HOOK_CONFIG_FILES, shellWritesProtected, splitShellSegments };

export const PASS = Object.freeze({ verdict: "pass", reason: "" });

const deny = (reason) => ({ verdict: "deny", reason });

export const ALWAYS_RULES = [
  [/\bgit\s+push\b/i, "[Law #5] `git push` is reserved for the human owner."],
  [/\bgh\s+(pr\s+merge|release\s+create)\b/i, "[Law #5] PR merge / release creation is reserved for the human owner."],
  [
    /\b(npm|pnpm|yarn|bun)\s+publish\b|\bdotnet\s+nuget\s+push\b|\bcargo\s+publish\b|\btwine\s+upload\b|\bdocker\s+push\b|\bgradle\w*\s+publish\b|\bmvn\s+deploy\b/i,
    "[Law #5] Package / image publishing is reserved for the human owner."
  ],
  [
    /\b(kubectl\s+(apply|delete)|helm\s+(install|upgrade)|terraform\s+(apply|destroy)|vercel(\s+--prod|\s+deploy)|netlify\s+deploy|firebase\s+deploy|gcloud\s+(run|app)\s+deploy|fly\s+deploy)\b/i,
    "[Law #5] Infrastructure deployment is reserved for the human owner."
  ]
];

export const SWARM_RULES = [
  [/\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f)/i, "[Law #2] Destructive git reset/clean is blocked during a swarm run."],
  [/--no-verify\b/i, "[Law #2] `--no-verify` hook bypass is blocked during a swarm run."],
  [/--passWithNoTests\b|-DskipTests\b|maven\.test\.skip\s*=\s*true|--no-tests\b/i, "[Law #3] Test-skipping flags are blocked."]
];

const NODE_EXE_RE = /^node(?:\.exe)?$/i;
const SHELL_BIN_RE = /^(?:(?:ba|z|da|k|a)?sh|pwsh|powershell|cmd)(?:\.exe)?$/i;
const NODE_SAFE_FLAGS = new Set(["--check", "-c"]);
const NODE_PRELOAD_FLAGS = new Set(["-r", "--require", "--import", "--loader", "--experimental-loader"]);
const NODE_EVAL_FLAGS = new Set(["-e", "--eval", "-p", "--print"]);
const NODE_VALUE_FLAGS = new Set([
  "-e", "--eval", "-p", "--print",
  "-r", "--require", "--import", "--loader", "--experimental-loader",
  "--env-file", "--env-file-if-exists", "--title", "--redirect-warnings",
  "--diagnostic-dir", "--heapsnapshot-signal", "--conditions", "-C",
  "--input-type", "--cpu-prof-dir", "--heap-prof-dir",
  "--test-name-pattern", "--test-reporter", "--test-reporter-destination"
]);
const ENV_VALUE_FLAGS = new Set(["-u", "--unset", "-C", "--chdir", "-a", "--argv0"]);
const ENV_SPLIT_FLAGS = new Set(["-S", "--split-string"]);
const RUN_LOCKED_VALUE_FLAGS = new Set(["--lock", "--repo", "--wait", "--role", "--harness"]);
const SELF_UPDATE_TEXT_RE = /\bself-update\.mjs\b/i;
const MAX_UNWRAP_DEPTH = 5;

function unquoteShellToken(raw) {
  const whole = unquoteWhole(raw);
  return whole !== null ? whole : raw.replace(/["']/g, "");
}

function tokenizeCommand(text) {
  return String(text ?? "").match(/(?:"(?:\\"|[^"])*"|'[^']*'|[^\s"']+)+/g) ?? [];
}

function isSelfUpdateScript(token) {
  if (!token) return false;
  return path.posix.basename(toPosix(token)).toLowerCase() === "self-update.mjs";
}

function stripEnvTokens(rawTokens) {
  let tokens = [...rawTokens];
  let idx = 0;
  while (idx < tokens.length) {
    const cur = unquoteShellToken(tokens[idx]);
    if (!cur) {
      idx++;
      continue;
    }
    if (/^[A-Za-z_]\w*=/.test(cur)) {
      if (/^NODE_OPTIONS=/i.test(cur) && SELF_UPDATE_TEXT_RE.test(cur)) {
        return { tokens: [], envForcesSelfUpdate: true };
      }
      idx++;
      continue;
    }
    if (path.posix.basename(toPosix(cur)) === "env") {
      idx++;
      while (idx < tokens.length) {
        const opt = unquoteShellToken(tokens[idx]);
        if (opt === "--") {
          idx++;
          break;
        }
        if (ENV_SPLIT_FLAGS.has(opt)) {
          const splitRaw = tokens[idx + 1] ? unquoteShellToken(tokens[idx + 1]) : "";
          tokens = [...tokenizeCommand(splitRaw), ...tokens.slice(idx + 2)];
          idx = 0;
          break;
        }
        if (opt.startsWith("--split-string=")) {
          const splitRaw = opt.slice("--split-string=".length);
          tokens = [...tokenizeCommand(splitRaw), ...tokens.slice(idx + 1)];
          idx = 0;
          break;
        }
        if (ENV_VALUE_FLAGS.has(opt)) {
          idx += 2;
          continue;
        }
        if (opt.startsWith("-")) {
          idx++;
          continue;
        }
        if (/^[A-Za-z_]\w*=/.test(opt)) {
          if (/^NODE_OPTIONS=/i.test(opt) && SELF_UPDATE_TEXT_RE.test(opt)) {
            return { tokens: [], envForcesSelfUpdate: true };
          }
          idx++;
          continue;
        }
        break;
      }
      continue;
    }
    break;
  }
  return { tokens: tokens.slice(idx), envForcesSelfUpdate: false };
}

function extractNestedWrapperCommand(rawTokens) {
  if (rawTokens.length === 0) return null;
  const firstUnquoted = unquoteShellToken(rawTokens[0]);
  const cmdBase = path.posix.basename(toPosix(firstUnquoted)).toLowerCase();

  if (NODE_EXE_RE.test(cmdBase)) {
    let afterDoubleDash = false;
    for (let i = 1; i < rawTokens.length; i++) {
      const tok = unquoteShellToken(rawTokens[i]);
      if (!afterDoubleDash && tok === "--") {
        afterDoubleDash = true;
        continue;
      }
      if (!afterDoubleDash && tok.startsWith("-")) {
        if (!tok.includes("=") && NODE_VALUE_FLAGS.has(tok)) i++;
        continue;
      }
      if (path.posix.basename(toPosix(tok)).toLowerCase() === "run-locked.mjs") {
        let k = i + 1;
        while (k < rawTokens.length) {
          const rTok = unquoteShellToken(rawTokens[k]);
          if (rTok === "--") {
            k++;
            break;
          }
          if (RUN_LOCKED_VALUE_FLAGS.has(rTok)) {
            k += 2;
            continue;
          }
          if (rTok.startsWith("-")) {
            k++;
            continue;
          }
          break;
        }
        const joined = rawTokens.slice(k).join(" ").trim();
        if (!joined) return null;
        return unquoteWhole(joined) ?? joined;
      }
      return null;
    }
    return null;
  }

  if (SHELL_BIN_RE.test(cmdBase)) {
    if (cmdBase === "cmd" || cmdBase === "cmd.exe") {
      for (let i = 1; i < rawTokens.length; i++) {
        const tok = unquoteShellToken(rawTokens[i]).toLowerCase();
        if (tok === "/c" || tok === "/k") {
          const rest = rawTokens.slice(i + 1).join(" ").trim();
          return rest ? unquoteWhole(rest) ?? rest : null;
        }
      }
      return null;
    }
    if (cmdBase === "pwsh" || cmdBase === "pwsh.exe" || cmdBase === "powershell" || cmdBase === "powershell.exe") {
      for (let i = 1; i < rawTokens.length; i++) {
        const tok = unquoteShellToken(rawTokens[i]).toLowerCase();
        if (tok === "-encodedcommand" || tok === "-ec" || tok === "-enc") {
          const b64 = rawTokens[i + 1] ? unquoteShellToken(rawTokens[i + 1]) : "";
          if (!b64) return null;
          try {
            return Buffer.from(b64, "base64").toString("utf16le").replace(/\0/g, "").trim() || null;
          } catch {
            return null;
          }
        }
        if (tok === "-command" || tok === "-c") {
          let rest = rawTokens.slice(i + 1).join(" ").trim();
          if (!rest) return null;
          rest = unquoteWhole(rest) ?? rest;
          rest = rest.replace(/^&\s*/, "").trim();
          if (rest.startsWith("{") && rest.endsWith("}")) {
            rest = rest.slice(1, -1).trim();
          }
          return rest || null;
        }
      }
      return null;
    }
    for (let i = 1; i < rawTokens.length; i++) {
      const tok = unquoteShellToken(rawTokens[i]);
      if (tok === "--") break;
      if (tok === "-o" || tok === "+o") {
        i++;
        continue;
      }
      if (tok === "--command" || /^-[a-z]*c[a-z]*$/i.test(tok)) {
        const next = rawTokens[i + 1];
        if (!next) return null;
        return unquoteWhole(next) ?? unquoteShellToken(next);
      }
    }
  }
  return null;
}

function segmentRunsSelfUpdate(seg, depth = 0) {
  const { tokens: rawTokens, envForcesSelfUpdate } = stripEnvTokens(tokenizeCommand(seg));
  if (envForcesSelfUpdate) return true;
  if (rawTokens.length === 0) return false;

  if (depth < MAX_UNWRAP_DEPTH) {
    const inner = extractNestedWrapperCommand(rawTokens);
    if (inner) {
      return expandShellSegments(inner).some((sub) => segmentRunsSelfUpdate(sub, depth + 1));
    }
  }

  const tokens = rawTokens.map(unquoteShellToken).filter(Boolean);
  if (tokens.length === 0) return false;
  const cmdTok = tokens[0];
  if (isSelfUpdateScript(cmdTok)) return true;
  if (!NODE_EXE_RE.test(path.posix.basename(toPosix(cmdTok)))) return false;

  let hasSafeFlag = false;
  let afterDoubleDash = false;
  for (let i = 1; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!afterDoubleDash && tok === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && tok.startsWith("-")) {
      if (NODE_SAFE_FLAGS.has(tok)) {
        hasSafeFlag = true;
        continue;
      }
      const eqIdx = tok.indexOf("=");
      if (eqIdx !== -1) {
        const flag = tok.slice(0, eqIdx);
        const val = tok.slice(eqIdx + 1);
        if (NODE_PRELOAD_FLAGS.has(flag) && isSelfUpdateScript(val)) {
          return true;
        }
        if (NODE_EVAL_FLAGS.has(flag) && SELF_UPDATE_TEXT_RE.test(val)) {
          return true;
        }
        continue;
      }
      const isCombinedEval = /^-[cip]*[ep][cip]*$/i.test(tok);
      if (NODE_VALUE_FLAGS.has(tok) || isCombinedEval) {
        const nextVal = tokens[i + 1];
        if (NODE_PRELOAD_FLAGS.has(tok) && isSelfUpdateScript(nextVal)) {
          return true;
        }
        if ((NODE_EVAL_FLAGS.has(tok) || isCombinedEval) && typeof nextVal === "string" && SELF_UPDATE_TEXT_RE.test(nextVal)) {
          return true;
        }
        i++;
        continue;
      }
      continue;
    }
    return !hasSafeFlag && isSelfUpdateScript(tok);
  }
  return false;
}

export function shellRunsSelfUpdate(command) {
  return expandShellSegments(command).some((seg) => segmentRunsSelfUpdate(seg, 0));
}

function firstRuleHit(commands, rules) {
  for (const cmd of commands) {
    for (const [pattern, reason] of rules) {
      if (pattern.test(cmd)) {
        return reason;
      }
    }
  }
  return null;
}

function findUnwrappedHeavy(commands, state) {
  const presetCfg = state.presets;
  if (!presetCfg || presetCfg.serialize === false) return null;
  const heavy = compilePatterns(presetCfg.heavyPatterns);
  if (heavy.length === 0) return null;
  for (const cmd of commands) {
    for (const seg of splitShellSegments(cmd)) {
      if (!RUN_LOCKED_PREFIX.test(seg) && heavy.some((re) => re.test(seg))) return seg;
    }
  }
  return null;
}

function checkRoleCommands(commands, roleEntry) {
  if (!roleEntry || commands.length === 0) return null;
  const list = Array.isArray(roleEntry.commandAllowlist) ? roleEntry.commandAllowlist : null;
  if (list && list.length === 0) {
    return `[Law #2] Role "${roleEntry.role}" is not permitted to run shell commands.`;
  }
  const allow = list ? compilePatterns(list) : null;
  if (!allow && !roleEntry.readOnly) return null;

  for (const cmd of commands) {
    for (const seg of expandShellSegments(cmd)) {
      if ((roleEntry.readOnly || allow) && hasCommandSubstitution(seg)) {
        return `[Law #2] Command substitution is blocked for restricted role "${roleEntry.role}" (${seg}).`;
      }
      if (roleEntry.readOnly && hasShellWrite(seg)) {
        return `[Law #2] Read-only role "${roleEntry.role}" cannot run mutating shell command (${seg}).`;
      }
      if (allow && !allow.some((re) => re.test(stripLeadingEnv(seg)))) {
        return `[Law #2] Command "${seg}" is not in commandAllowlist for role "${roleEntry.role}".`;
      }
    }
  }
  return null;
}

function readDiskMemory(repoRoot) {
  if (!repoRoot) return null;
  try {
    return fs.readFileSync(path.join(repoRoot, ".swarm", "SHARED_MEMORY.md"), "utf8");
  } catch {
    return null;
  }
}

function lineWindow(text, startLine, endLine) {
  const hasStart = startLine !== undefined && startLine !== null;
  const hasEnd = endLine !== undefined && endLine !== null;
  if (!hasStart && !hasEnd) return { from: 0, to: text.length };
  if (hasStart && (!Number.isInteger(startLine) || startLine < 1)) return null;
  if (hasEnd && (!Number.isInteger(endLine) || endLine < 1)) return null;

  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") lineStarts.push(i + 1);
  }
  const s = hasStart ? startLine : 1;
  const e = hasEnd ? endLine : lineStarts.length;
  if (s > e || s > lineStarts.length) return null;
  return {
    from: lineStarts[s - 1],
    to: e < lineStarts.length ? lineStarts[e] : text.length
  };
}

function findHunkSpans(text, h) {
  if (typeof h?.oldText !== "string" || h.oldText.length === 0) return null;
  const win = lineWindow(text, h.startLine, h.endLine);
  if (!win) return null;
  const oldNorm = h.oldText.replace(/\r\n?/g, "\n");
  const newNorm = String(h.newText ?? "").replace(/\r\n?/g, "\n");
  if (oldNorm.length === 0) return null;
  const slice = text.slice(win.from, win.to);
  const first = slice.indexOf(oldNorm);
  if (first === -1) return null;
  if (!h.replaceAll) {
    if (slice.indexOf(oldNorm, first + 1) !== -1) return null;
    return [{ start: win.from + first, end: win.from + first + oldNorm.length, newText: newNorm }];
  }
  const spans = [];
  let pos = 0;
  while (pos <= slice.length - oldNorm.length) {
    const idx = slice.indexOf(oldNorm, pos);
    if (idx === -1) break;
    spans.push({ start: win.from + idx, end: win.from + idx + oldNorm.length, newText: newNorm });
    pos = idx + oldNorm.length;
  }
  return spans;
}

function countNewlines(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\n") n++;
  }
  return n;
}

function applyHunks(base, hunks, { simultaneous = false } = {}) {
  if (typeof base !== "string" || !Array.isArray(hunks) || hunks.length === 0) return null;
  let cur = base.replace(/\r\n?/g, "\n");

  if (simultaneous) {
    const allSpans = [];
    for (const h of hunks) {
      const spans = findHunkSpans(cur, h);
      if (!spans) return null;
      allSpans.push(...spans);
    }
    allSpans.sort((a, b) => a.start - b.start || a.end - b.end);
    for (let i = 1; i < allSpans.length; i++) {
      if (allSpans[i].start < allSpans[i - 1].end) return null;
    }
    for (let i = allSpans.length - 1; i >= 0; i--) {
      const sp = allSpans[i];
      cur = cur.slice(0, sp.start) + sp.newText + cur.slice(sp.end);
    }
    return cur;
  }

  let lineShifted = false;
  for (const h of hunks) {
    if (lineShifted && (h?.startLine !== undefined || h?.endLine !== undefined)) return null;
    const spans = findHunkSpans(cur, h);
    if (!spans) return null;
    for (let i = spans.length - 1; i >= 0; i--) {
      const sp = spans[i];
      if (countNewlines(sp.newText) !== countNewlines(cur.slice(sp.start, sp.end))) {
        lineShifted = true;
      }
      cur = cur.slice(0, sp.start) + sp.newText + cur.slice(sp.end);
    }
  }
  return cur;
}

const DUP_BASE_HEADER_RE = /^[ \t*-]*\**Base\s+Commit\**\s*:/gim;
const REVIEWER_ROLES = new Set(Object.values(REVIEW_ROLE_OWNERS));
const CANONICAL_WRITE_ROLES = new Set(["orchestrator", "code-agent", "test-agent", "docs-agent"]);
const EXPECTED_REVIEWER_OWNS = Object.freeze({
  "spec-reviewer": ".swarm/reviews/spec.md",
  "quality-reviewer": ".swarm/reviews/quality.md"
});

function validateSourcePlan(repoRoot, rawPlan) {
  if (!rawPlan) {
    return "[PLAN_NOT_READY] Cannot set Status: ACTIVE without a Source Plan in .swarm/SHARED_MEMORY.md; run check-plan.";
  }
  const err = validatePlanFile(repoRoot, rawPlan);
  return err ? `[PLAN_NOT_READY] ${err}; run check-plan.` : null;
}

function validateActivation(repoRoot, memoryText, state = null) {
  if (state?.bundleRoot && repoRoot) {
    const repoReal = resolveRealPath(repoRoot);
    const bundleReal = resolveRealPath(state.bundleRoot);
    if (relativeTo(repoReal, bundleReal) !== null) {
      return "[SELF_HOST_ISOLATION_REQUIRED] Cannot set Status: ACTIVE when active hook bundleRoot contains repoRoot; install an isolated bundle via scripts/self-update.mjs first.";
    }
  }
  const planErr = validateSourcePlan(repoRoot, extractSourcePlan(memoryText));
  if (planErr) return planErr;
  if ([...memoryText.matchAll(DUP_BASE_HEADER_RE)].length > 1) {
    return "[BASE_COMMIT_INVALID] .swarm/SHARED_MEMORY.md cannot contain multiple Base Commit lines.";
  }
  const rawBase = extractBaseCommit(memoryText);
  if (!rawBase) {
    return '[BASE_COMMIT_REQUIRED] Cannot set Status: ACTIVE without a resolvable `- **Base Commit:** \`<sha>\`` in .swarm/SHARED_MEMORY.md (record `git rev-parse HEAD`).';
  }
  const baseErr = validateBaseCommit(repoRoot, rawBase);
  return baseErr ? `[BASE_COMMIT_INVALID] Cannot set Status: ACTIVE (${baseErr}).` : null;
}

function validateSwarmClose(state, currentMemory, nextMemory) {
  if (SOURCE_PLAN_LINE.test(nextMemory)) {
    const planErr = validatePlanFile(state.repoRoot, extractSourcePlan(nextMemory));
    if (planErr) {
      return `[CLOSE_BLOCKED] Cannot set Status: CLOSED (${planErr}); run check-close.`;
    }
  } else if (currentMemory && extractSourcePlan(currentMemory)) {
    return "[CLOSE_BLOCKED] Cannot strip Source Plan from .swarm/SHARED_MEMORY.md when closing; run check-close.";
  }
  const prevBase = currentMemory ? extractBaseCommit(currentMemory) : null;
  const nextBase = extractBaseCommit(nextMemory);
  if (prevBase && nextBase !== prevBase) {
    return "[CLOSE_BLOCKED] Cannot modify or strip Base Commit from .swarm/SHARED_MEMORY.md when closing; run check-close.";
  }
  if ([...nextMemory.matchAll(DUP_BASE_HEADER_RE)].length > 1) {
    return "[CLOSE_BLOCKED] .swarm/SHARED_MEMORY.md cannot contain multiple Base Commit lines; run check-close.";
  }
  const res = checkClose(state.repoRoot, { base: nextBase ?? prevBase, config: state.config });
  if (!res.ok) {
    return `[CLOSE_BLOCKED] Cannot set Status: CLOSED (${res.reasons.join("; ")}); run check-close.`;
  }
  return null;
}

function readDiskRolesText(repoRoot) {
  if (!repoRoot) return null;
  try {
    return fs.readFileSync(path.join(repoRoot, ".swarm", "roles.json"), "utf8");
  } catch {
    return null;
  }
}

function isPlainObject(v) {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

function hasReviewerWriteEscalation(roleName, entry) {
  if (entry.readOnly === false) return true;
  if (entry.commandAllowlist !== undefined) return true;
  if (entry.owns !== undefined) {
    if (!Array.isArray(entry.owns) || entry.owns.length !== 1 || typeof entry.owns[0] !== "string") return true;
    const cleanOwn = toPosix(entry.owns[0]).replace(/^\.\//, "").toLowerCase();
    if (cleanOwn !== EXPECTED_REVIEWER_OWNS[roleName]) return true;
  }
  return false;
}

function isWriteCapableEntry(entry, roleDefaults) {
  if (!isPlainObject(entry)) return false;
  const r = typeof entry.role === "string" ? entry.role : null;
  if (r && REVIEWER_ROLES.has(r)) {
    return hasReviewerWriteEscalation(r, entry);
  }
  if (r && CANONICAL_WRITE_ROLES.has(r)) return true;
  if (r && roleDefaults?.[r]?.readOnly === false) return true;
  if (entry.readOnly === false) return true;
  if (Array.isArray(entry.owns) && entry.owns.length > 0) return true;
  return false;
}

function validateRolesObject(nextRoles, priorSessions, seenWriters, seenReviewers, ctx, state) {
  if (!isPlainObject(nextRoles)) {
    return "[Law #2] .swarm/roles.json must contain a valid JSON object.";
  }
  if (nextRoles.roles !== undefined) {
    if (!isPlainObject(nextRoles.roles)) {
      return '[Law #2] "roles" in .swarm/roles.json must be a JSON object.';
    }
    for (const [r, entry] of Object.entries(nextRoles.roles)) {
      if (!isPlainObject(entry)) {
        return `[Law #2] Role override "${r}" in .swarm/roles.json must be a JSON object.`;
      }
      if (REVIEWER_ROLES.has(r) && hasReviewerWriteEscalation(r, entry)) {
        return `[Law #2] Reviewer role "${r}" cannot be granted write permissions or custom commandAllowlist in .swarm/roles.json.`;
      }
      if (!REVIEWER_ROLES.has(r) && Array.isArray(entry.owns) && entry.owns.some((g) => typeof g === "string" && isReviewPath(g))) {
        return `[Law #2] Non-reviewer role "${r}" cannot claim .swarm/reviews/* ownership in .swarm/roles.json.`;
      }
    }
  }

  if (state.active && priorSessions.size > 0) {
    if (!isPlainObject(nextRoles.sessions)) {
      return "[Law #2] Cannot remove registered sessions from .swarm/roles.json while the swarm is active.";
    }
    for (const [prevSid, prevEntry] of priorSessions.entries()) {
      if (!Object.hasOwn(nextRoles.sessions, prevSid)) {
        return `[Law #2] Cannot remove registered session "${prevSid}" from .swarm/roles.json while the swarm is active.`;
      }
      const prevRole = typeof prevEntry.role === "string" ? prevEntry.role : null;
      const nextEntry = nextRoles.sessions[prevSid];
      const nextRole = isPlainObject(nextEntry) && typeof nextEntry.role === "string" ? nextEntry.role : null;
      if (prevRole !== nextRole) {
        return `[Law #2] Cannot change role of registered session "${prevSid}" ("${prevRole ?? "unassigned"}" -> "${nextRole ?? "unassigned"}") in .swarm/roles.json while the swarm is active.`;
      }
    }
  }

  if (nextRoles.sessions !== undefined) {
    if (!isPlainObject(nextRoles.sessions)) {
      return '[Law #2] "sessions" in .swarm/roles.json must be a JSON object.';
    }
    const callerIds = new Set([ctx.sessionId, ctx.rootSessionId].filter(Boolean));
    for (const [sid, entry] of Object.entries(nextRoles.sessions)) {
      if (!isPlainObject(entry)) {
        return `[Law #2] Session "${sid}" in .swarm/roles.json must map to a JSON object.`;
      }
      if (typeof entry.role !== "string" || !entry.role.trim()) {
        return `[Law #2] Session "${sid}" in .swarm/roles.json must declare a single non-empty string "role".`;
      }
      if ("roles" in entry) {
        return `[Law #2] Session "${sid}" in .swarm/roles.json cannot hold multiple roles.`;
      }
      const roleName = entry.role;
      const isRev = REVIEWER_ROLES.has(roleName);
      if (isRev) {
        if (callerIds.size === 0) {
          return `[Law #2] Cannot assign reviewer role "${roleName}" in .swarm/roles.json without a caller sessionId.`;
        }
        if (callerIds.has(sid)) {
          return `[Law #2] Session "${sid}" cannot self-assign reviewer role "${roleName}" in .swarm/roles.json.`;
        }
        if (hasReviewerWriteEscalation(roleName, entry)) {
          return `[Law #2] Session "${sid}" cannot combine reviewer role "${roleName}" with write permissions in .swarm/roles.json.`;
        }
      } else if (Array.isArray(entry.owns) && entry.owns.some((g) => typeof g === "string" && isReviewPath(g))) {
        return `[Law #2] Session "${sid}" cannot claim .swarm/reviews/* ownership without a matching reviewer role.`;
      }

      const nextIsWriter = isWriteCapableEntry(entry, state.roleDefaults);
      if ((seenWriters.has(sid) && isRev) || (seenReviewers.has(sid) && nextIsWriter)) {
        const prev = priorSessions.get(sid);
        return `[Law #2] Session "${sid}" cannot hold both a reviewer role and a write role ("${prev?.role ?? "prior"}" -> "${roleName}").`;
      }

      if (state.envRole && (sid === ctx.sessionId || sid === ctx.rootSessionId)) {
        const envIsRev = REVIEWER_ROLES.has(state.envRole);
        const envIsWriter = CANONICAL_WRITE_ROLES.has(state.envRole) || state.roleDefaults?.[state.envRole]?.readOnly === false;
        if ((envIsRev && nextIsWriter) || (envIsWriter && isRev)) {
          return `[Law #2] Session "${sid}" cannot hold both SWARM_ROLE="${state.envRole}" and "${roleName}".`;
        }
      }
    }
  }
  return null;
}

function checkRolesGate(ctx, state, roleEntry) {
  const isRolesFile = (p) => effectiveRepoRels(p, state.repoRoot).rels.some((r) => r.toLowerCase() === ".swarm/roles.json");

  for (const entry of commandEntriesFor(ctx, state)) {
    const hits = inspectShellSwarmWrites(entry.command, { cwd: entry.cwd, repoRoot: state.repoRoot });
    if (hits.rolesJson) {
      return "[Law #2] Shell command cannot modify .swarm/roles.json directly; use a file write tool so reviewer role constraints can be verified.";
    }
  }

  const touchesRolesPath = ctx.editPaths.some(isRolesFile);
  const roleChanges = Array.isArray(ctx.fileChanges) ? ctx.fileChanges.filter((c) => isRolesFile(c.path)) : [];
  if (roleChanges.length === 0) {
    if (touchesRolesPath) {
      if (roleEntry && roleEntry.role !== "orchestrator") {
        return `[Law #2] Swarm state file ".swarm/roles.json" is writable only by Orchestrator.`;
      }
      return "[Law #2] Cannot inspect new content for .swarm/roles.json; use a full write.";
    }
    return null;
  }

  if (roleEntry && roleEntry.role !== "orchestrator") {
    return `[Law #2] Swarm state file ".swarm/roles.json" is writable only by Orchestrator.`;
  }

  const priorSessions = new Map();
  const seenWriters = new Set();
  const seenReviewers = new Set();
  const recordSessionHistory = (sid, entry) => {
    if (!isPlainObject(entry)) return;
    priorSessions.set(sid, entry);
    if (typeof entry.role === "string" && REVIEWER_ROLES.has(entry.role)) seenReviewers.add(sid);
    if (isWriteCapableEntry(entry, state.roleDefaults)) seenWriters.add(sid);
  };

  if (isPlainObject(state.roles?.sessions)) {
    for (const [sid, entry] of Object.entries(state.roles.sessions)) {
      recordSessionHistory(sid, entry);
    }
  }
  const diskText = readDiskRolesText(state.repoRoot);
  if (diskText !== null) {
    try {
      const diskParsed = JSON.parse(diskText);
      if (isPlainObject(diskParsed?.sessions)) {
        for (const [sid, entry] of Object.entries(diskParsed.sessions)) {
          if (!priorSessions.has(sid)) recordSessionHistory(sid, entry);
        }
      }
    } catch {}
  }

  let currentText =
    diskText !== null
      ? diskText
      : isPlainObject(state.roles) && Object.keys(state.roles).length > 0
        ? JSON.stringify(state.roles)
        : null;

  for (const change of roleChanges) {
    if (typeof change.content !== "string") {
      return "[Law #2] Cannot inspect new content for .swarm/roles.json; use a full write.";
    }
    const nextText = change.full
      ? change.content
      : change.append
        ? `${currentText ?? ""}${change.content}`
        : applyHunks(currentText, change.hunks, { simultaneous: Boolean(change.simultaneous) });
    if (nextText === null) {
      return "[Law #2] Cannot simulate edit on .swarm/roles.json; use a full write.";
    }

    let nextRoles = {};
    if (change.full && nextText.trim() === "") {
      if (state.active) {
        return "[Law #2] Cannot delete or empty .swarm/roles.json while the swarm is active.";
      }
    } else {
      try {
        nextRoles = JSON.parse(nextText);
      } catch {
        return "[Law #2] .swarm/roles.json must contain valid JSON.";
      }
    }

    const err = validateRolesObject(nextRoles, priorSessions, seenWriters, seenReviewers, ctx, state);
    if (err) return err;

    if (isPlainObject(nextRoles.sessions)) {
      for (const [sid, entry] of Object.entries(nextRoles.sessions)) {
        recordSessionHistory(sid, entry);
      }
    }
    currentText = nextText;
  }
  return null;
}

function commandEntriesFor(ctx, state) {
  if (Array.isArray(ctx.commandEntries) && ctx.commandEntries.length === ctx.commands.length) {
    return ctx.commandEntries;
  }
  const fallbackCwd = ctx.cwd ?? state.repoRoot;
  return ctx.commands.map((command) => ({ command, cwd: fallbackCwd }));
}

function isSharedMemoryPath(absPath, repoRoot) {
  return effectiveRepoRels(absPath, repoRoot).rels.some((r) => r.toLowerCase() === ".swarm/shared_memory.md");
}

function checkSharedMemoryGate(ctx, state) {
  const isSharedMemory = (p) => isSharedMemoryPath(p, state.repoRoot);

  for (const entry of commandEntriesFor(ctx, state)) {
    const hits = inspectShellSwarmWrites(entry.command, { cwd: entry.cwd, repoRoot: state.repoRoot });
    if (hits.swarmDir) {
      return state.active
        ? "[CLOSE_BLOCKED] [Law #2] Shell command cannot delete or move .swarm while the swarm is active; run check-close and use a full write."
        : "[PLAN_NOT_READY] Cannot mutate .swarm directory directly via shell before activation; run check-plan and use a full write.";
    }
    if (hits.sharedMemory) {
      const mentionsClosed = hits.segments.some((s) => /\bCLOSED\b/.test(s));
      const mentionsActive = hits.segments.some((s) => /\bACTIVE\b/.test(s));
      if (mentionsClosed || (state.active && !mentionsActive)) {
        return "[CLOSE_BLOCKED] Cannot verify review gate for shell write to .swarm/SHARED_MEMORY.md; run check-close and use a full write.";
      }
      return "[PLAN_NOT_READY] Cannot verify plan readiness for shell write to .swarm/SHARED_MEMORY.md; run check-plan and use a full write.";
    }
  }

  const memChanges = Array.isArray(ctx.fileChanges) ? ctx.fileChanges.filter((c) => isSharedMemory(c.path)) : [];
  if (memChanges.length === 0) {
    if (ctx.editPaths.some(isSharedMemory)) {
      return state.active
        ? "[CLOSE_BLOCKED] Cannot inspect new content for .swarm/SHARED_MEMORY.md; run check-close and use a full write."
        : "[PLAN_NOT_READY] Cannot inspect new content for .swarm/SHARED_MEMORY.md; run check-plan and use a full write.";
    }
    return null;
  }

  let currentMemory = state.memory !== undefined ? state.memory : readDiskMemory(state.repoRoot);
  for (const change of memChanges) {
    if (typeof change.content !== "string") {
      return state.active
        ? "[CLOSE_BLOCKED] Cannot inspect new content for .swarm/SHARED_MEMORY.md; run check-close and use a full write."
        : "[PLAN_NOT_READY] Cannot inspect new content for .swarm/SHARED_MEMORY.md; run check-plan and use a full write.";
    }

    const nextMemory = change.full
      ? change.content
      : change.append
        ? `${currentMemory ?? ""}${change.content}`
        : applyHunks(currentMemory, change.hunks, { simultaneous: Boolean(change.simultaneous) });
    if (nextMemory === null) {
      return "[PLAN_NOT_READY] [CLOSE_BLOCKED] Cannot simulate edit on .swarm/SHARED_MEMORY.md; run check-plan / check-close and use a full write or unambiguous edit.";
    }

    const wasActive = currentMemory !== null && ACTIVE_LINE.test(currentMemory);
    const nowActive = ACTIVE_LINE.test(nextMemory);
    const nowClosed = CLOSED_LINE.test(nextMemory);
    const deactivating = (state.active || wasActive) && !nowActive;
    const prevBase = currentMemory ? extractBaseCommit(currentMemory) : null;
    const nextBase = extractBaseCommit(nextMemory);

    if (nowActive && nowClosed) {
      return "[CLOSE_BLOCKED] .swarm/SHARED_MEMORY.md cannot contain both Status: ACTIVE and Status: CLOSED; replace ACTIVE with CLOSED.";
    }

    if ([...nextMemory.matchAll(DUP_BASE_HEADER_RE)].length > 1) {
      return nowClosed || deactivating
        ? "[CLOSE_BLOCKED] .swarm/SHARED_MEMORY.md cannot contain multiple Base Commit lines; run check-close."
        : "[BASE_COMMIT_INVALID] .swarm/SHARED_MEMORY.md cannot contain multiple Base Commit lines.";
    }

    const currentlyActive = currentMemory !== null ? wasActive : state.active;
    if (currentlyActive && prevBase && nextBase !== prevBase) {
      return nowClosed || deactivating
        ? "[CLOSE_BLOCKED] Cannot modify or strip Base Commit from .swarm/SHARED_MEMORY.md when closing; run check-close."
        : "[BASE_COMMIT_IMMUTABLE] Cannot modify or strip Base Commit in .swarm/SHARED_MEMORY.md while the swarm is active.";
    }

    if (change.full) {
      if (nowActive) {
        const err = validateActivation(state.repoRoot, nextMemory, state);
        if (err) return err;
      }
    } else {
      const planChanged = extractSourcePlan(nextMemory) !== extractSourcePlan(currentMemory);
      const baseChanged = nextBase !== prevBase;
      if (nowActive && (!state.active || !wasActive || ACTIVE_LINE.test(change.content) || planChanged || baseChanged)) {
        const err = validateActivation(state.repoRoot, nextMemory, state);
        if (err) return err;
      }
    }

    if (nowClosed || deactivating) {
      const closeErr = validateSwarmClose(state, currentMemory, nextMemory);
      if (closeErr) return closeErr;
    }

    currentMemory = nextMemory;
  }
  return null;
}

export function evaluate(ctx, state) {
  const alwaysHit = firstRuleHit(ctx.commands, ALWAYS_RULES);
  if (alwaysHit) {
    return deny(alwaysHit);
  }
  const cmdEntries = commandEntriesFor(ctx, state);
  if (cmdEntries.some((e) => shellWritesReviews(e.command, { cwd: e.cwd, repoRoot: state.repoRoot }))) {
    return deny("[Law #2] Shell command appears to modify reviewer-only verdict files (.swarm/reviews/*).");
  }
  const roleEntry = resolveRole(state, ctx.sessionId);
  if (!state.active) {
    const idleReviewHit = checkReviewEdits(ctx.editPaths, state, roleEntry);
    if (idleReviewHit) {
      return deny(idleReviewHit);
    }
    const idleRolesHit = checkRolesGate(ctx, state, roleEntry);
    if (idleRolesHit) {
      return deny(idleRolesHit);
    }
    const memHit = checkSharedMemoryGate(ctx, state);
    return memHit ? deny(memHit) : PASS;
  }

  const swarmHit = firstRuleHit(ctx.commands, SWARM_RULES);
  if (swarmHit) {
    return deny(swarmHit);
  }
  if (ctx.commands.some((c) => shellRunsSelfUpdate(c))) {
    return deny("[Law #2] Bundle self-update is blocked while a swarm run is ACTIVE.");
  }
  const protectedEdit = ctx.editPaths.find((p) => isProtectedPath(p, state));
  if (protectedEdit) {
    return deny(`[Law #2] Governance files are read-only during a swarm run (${protectedEdit}).`);
  }
  const protectedShell = ctx.commands.find((c) => shellWritesProtected(c, state));
  if (protectedShell) {
    return deny("[Law #2] Shell command appears to modify governance files (bundle or hook config).");
  }
  const heavySeg = findUnwrappedHeavy(ctx.commands, state);
  if (heavySeg) {
    return deny(`[Law #4] Heavy build/test command must run via \`node <bundle>/scripts/run-locked.mjs -- <cmd>\` (${heavySeg}).`);
  }
  if (cmdEntries.some((e) => shellWritesStateFiles(e.command, roleEntry, { cwd: e.cwd, repoRoot: state.repoRoot }))) {
    return deny("[Law #2] Shell command appears to modify Orchestrator-only swarm state files.");
  }
  const laneHit = checkLaneEdits(ctx.editPaths, state, roleEntry);
  if (laneHit) {
    return deny(laneHit);
  }
  const roleCmdHit = checkRoleCommands(ctx.commands, roleEntry);
  if (roleCmdHit) {
    return deny(roleCmdHit);
  }
  const rolesHit = checkRolesGate(ctx, state, roleEntry);
  if (rolesHit) {
    return deny(rolesHit);
  }
  const memHit = checkSharedMemoryGate(ctx, state);
  if (memHit) {
    return deny(memHit);
  }
  return PASS;
}
