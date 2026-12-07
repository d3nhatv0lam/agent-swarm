/**
 * Harness-neutral policy engine. Input: normalized ctx (normalize.mjs) + state (state.mjs).
 * Output: { verdict: "deny" | "pass", reason }.
 *   - Law #5 (push / publish / deploy / release) is ALWAYS enforced.
 *   - Everything else applies only while the swarm is ACTIVE (D3).
 * Shell-write detection is a heuristic (best-effort); the Orchestrator git-diff audit is the final gate.
 */

import { resolveRole } from "./state.mjs";
import { HOOK_CONFIG_FILES, checkLaneEdits, isProtectedPath, shellWritesProtected, shellWritesStateFiles } from "./lanes.mjs";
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

export function evaluate(ctx, state) {
  const alwaysHit = firstRuleHit(ctx.commands, ALWAYS_RULES);
  if (alwaysHit) {
    return deny(alwaysHit);
  }
  if (!state.active) {
    return PASS;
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
  const roleEntry = resolveRole(state, ctx.sessionId);
  if (ctx.commands.some((c) => shellWritesStateFiles(c, roleEntry))) {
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
  return PASS;
}
