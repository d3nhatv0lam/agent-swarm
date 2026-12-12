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
import { ACTIVE_LINE, CLOSED_LINE, SOURCE_PLAN_LINE, extractSourcePlan, resolveRole } from "./state.mjs";
import {
  HOOK_CONFIG_FILES,
  checkLaneEdits,
  checkReviewEdits,
  effectiveRepoRels,
  inspectShellSwarmWrites,
  isProtectedPath,
  shellWritesProtected,
  shellWritesReviews,
  shellWritesStateFiles
} from "./lanes.mjs";
import { checkClose, validatePlanFile } from "./review.mjs";
import { RUN_LOCKED_PREFIX, compilePatterns, expandShellSegments, hasCommandSubstitution, hasShellWrite, splitShellSegments, stripLeadingEnv } from "./shell.mjs";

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

function validateSourcePlan(repoRoot, rawPlan) {
  if (!rawPlan) {
    return "[PLAN_NOT_READY] Cannot set Status: ACTIVE without a Source Plan in .swarm/SHARED_MEMORY.md; run check-plan.";
  }
  const err = validatePlanFile(repoRoot, rawPlan);
  return err ? `[PLAN_NOT_READY] ${err}; run check-plan.` : null;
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
  const res = checkClose(state.repoRoot, { config: state.config });
  if (!res.ok) {
    return `[CLOSE_BLOCKED] Cannot set Status: CLOSED (${res.reasons.join("; ")}); run check-close.`;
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

    if (nowActive && nowClosed) {
      return "[CLOSE_BLOCKED] .swarm/SHARED_MEMORY.md cannot contain both Status: ACTIVE and Status: CLOSED; replace ACTIVE with CLOSED.";
    }

    if (change.full) {
      if (nowActive) {
        const err = validateSourcePlan(state.repoRoot, extractSourcePlan(nextMemory));
        if (err) return err;
      }
    } else {
      const planChanged = extractSourcePlan(nextMemory) !== extractSourcePlan(currentMemory);
      if (nowActive && (!state.active || !wasActive || ACTIVE_LINE.test(change.content) || planChanged)) {
        const err = validateSourcePlan(state.repoRoot, extractSourcePlan(nextMemory));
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
    const memHit = checkSharedMemoryGate(ctx, state);
    return memHit ? deny(memHit) : PASS;
  }

  const swarmHit = firstRuleHit(ctx.commands, SWARM_RULES);
  if (swarmHit) {
    return deny(swarmHit);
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
  const memHit = checkSharedMemoryGate(ctx, state);
  if (memHit) {
    return deny(memHit);
  }
  return PASS;
}
