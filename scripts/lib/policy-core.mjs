/**
 * Harness-neutral policy engine. Input: normalized ctx (normalize.mjs) + state (state.mjs).
 * Output: { verdict: "deny" | "pass", reason }.
 *   - Law #5 (push / publish / deploy / release) is ALWAYS enforced.
 *   - Review verdicts (.swarm/reviews/{spec,quality,ui}.md) are writable ONLY by their matching reviewer role (E9).
 *   - Lifecycle gates on .swarm/SHARED_MEMORY.md block Status: ACTIVE without a ready plan (E4) and Status: CLOSED without passing check-close (E8).
 *   - Everything else applies only while the swarm is ACTIVE (D3).
 * Shell-write detection is a heuristic (best-effort); the Orchestrator git-diff audit is the final gate.
 */

import fs from "node:fs";
import path from "node:path";
import { matchesAny, matchesGlob, relativeTo, toPosix } from "./glob.mjs";
import { ACTIVE_LINE, CLOSED_LINE, SOURCE_PLAN_LINE, extractBaseCommit, extractSourcePlan, resolveRole, resolveSwarmDir } from "./state.mjs";
import {
  HOOK_CONFIG_FILES,
  REVIEW_ROLE_OWNERS,
  checkHookManagedEdits,
  checkLaneEdits,
  checkOrchestratorStateEdits,
  checkReviewEdits,
  effectiveRepoRels,
  effectiveSwarmRels,
  inspectShellSwarmWrites,
  isProtectedPath,
  isReviewPath,
  resolveRealPath,
  shellWritesHookSessions,
  shellWritesProtected,
  shellWritesReviews,
  shellWritesStateFiles
} from "./lanes.mjs";
import { DEFAULT_SINGLE_AGENT } from "./plan.mjs";
import { checkClose, inspectPlanFile, validateBaseCommit, validatePlanAudit, validatePlanFile } from "./review.mjs";
import {
  PWSH_ENCODED_FLAG_RE,
  RUN_LOCKED_PREFIX,
  compilePatterns,
  executedText,
  expandShellSegments,
  hasCommandSubstitution,
  hasShellWrite,
  splitShellSegments,
  stripLeadingEnv,
  unquoteWhole
} from "./shell.mjs";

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

export const PUBLISH_OPT_IN_ENV = "AGENT_SWARM_ALLOW_PUBLISH";
export const PUBLISH_OPT_IN_SET_RE = /(?<![$\w{])AGENT_SWARM_ALLOW_PUBLISH\s*\+?=(?!=)|\bexport\s+AGENT_SWARM_ALLOW_PUBLISH\b|\bsetx?\s+(?:-[A-Za-z]+\s+)*AGENT_SWARM_ALLOW_PUBLISH\b|\benv:AGENT_SWARM_ALLOW_PUBLISH\b|\benv(?:iron)?\s*(?:\[\s*AGENT_SWARM_ALLOW_PUBLISH\b|\.AGENT_SWARM_ALLOW_PUBLISH\s*=(?!=))|\b(?:SetEnvironmentVariable|putenv|setenv)\s*\(\s*AGENT_SWARM_ALLOW_PUBLISH\b/i;

const PUBLISH_OPT_IN_DENY_SUFFIX = " (human: launch the harness with AGENT_SWARM_ALLOW_PUBLISH=1 outside an ACTIVE run to allow)";
const PUBLISH_OPT_IN_SET_DENY_MSG = "[Law #5] Agents may not set AGENT_SWARM_ALLOW_PUBLISH; only the human launches the harness with it.";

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
const INSTALLER_TEXT_RE = /\binstall\.mjs\b/i;
const AGENT_SWARM_BIN_RE = /^agent-swarm(?:\.(?:cmd|ps1|exe))?$/i;
const AGENT_SWARM_PKG_RE =
  /^(?:(?:npm:(?:@[a-z0-9_.-]+\/)?|@[a-z0-9_.-]+\/|github:[a-z0-9_.-]+\/|file:(?:[^\s]*\/)?|(?:(?:git\+)?(?:https?|ssh)|git):\/\/[^/\s]+[:/][^\s]*\/|[a-z0-9][a-z0-9_.-]*\/)?agent-swarm)(?:[/@#?].*|\.git(?:[#@?].*)?)?$/i;
const DIRECT_RUNNER_BINS = new Set(["npx", "npx.cmd", "npx.exe", "pnpx", "pnpx.cmd", "pnpx.exe", "bunx", "bunx.exe"]);
const NPM_VALUE_FLAGS = new Set([
  "--prefix", "-C", "--userconfig", "--cache", "--registry", "--workspace", "-w",
  "--loglevel", "--fetch-retries", "--fetch-retry-mintimeout", "--fetch-retry-maxtimeout",
  "--fetch-timeout", "--script-shell", "--tag", "--scope", "--otp", "--os", "--cpu", "--libc",
  "--globalconfig", "--ca", "--cafile", "--proxy", "--https-proxy"
]);
const PNPM_VALUE_FLAGS = new Set([
  "--dir", "-C", "--filter", "--prefix", "--store-dir", "--registry", "--config",
  "--loglevel", "--fetch-retries", "--script-shell", "--tag", "--workspace-concurrency",
  "--network-concurrency", "--reporter", "--scope"
]);
const BUN_VALUE_FLAGS = new Set(["--cwd", "--config", "-c", "--env-file", "--preload", "-r", "--port", "--conditions", "--main-fields"]);
const PWSH_VALUE_FLAGS = new Set([
  "-executionpolicy", "-ep", "-windowstyle", "-w", "-workingdirectory", "-wd",
  "-configurationname", "-config", "-settingsfile", "-inputformat", "-if", "-outputformat", "-of"
]);
const RUNNER_VALUE_FLAGS = new Set([
  "-p", "--package", "-c", "--call",
  "--prefix", "-C", "--dir", "--filter", "--workspace", "-w",
  "--registry", "--cache", "--userconfig", "--store-dir", "--cwd",
  "--shell", "--node-options", "--loglevel", "--fetch-retries", "--script-shell", "--tag", "--scope"
]);
const MAX_UNWRAP_DEPTH = 5;

function unquoteShellToken(raw) {
  const whole = unquoteWhole(raw);
  return whole !== null ? whole : raw.replace(/["']/g, "");
}

function unwrapQuotedCommand(raw) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return null;
  const inner = unquoteWhole(trimmed);
  if (inner === null) return trimmed;
  return trimmed.startsWith('"') ? inner.replace(/\\"/g, '"') : inner;
}

function splitRawShellSegments(source, { backslashEscape = true } = {}) {
  const segments = [];
  let cur = "";
  let quote = null;
  const text = String(source ?? "");
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      cur += ch;
      if (quote === '"') {
        if (backslashEscape && ch === "\\" && (text[i + 1] === '"' || text[i + 1] === "\\")) {
          cur += text[++i];
          continue;
        }
        if (!backslashEscape && ch === "`" && (text[i + 1] === '"' || text[i + 1] === "`")) {
          cur += text[++i];
          continue;
        }
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
    } else if (ch === ";" || ch === "\n" || ch === "|") {
      if (text[i + 1] === "|") i++;
      if (cur.trim()) segments.push(cur.trim());
      cur = "";
    } else if (ch === "&") {
      if (text[i + 1] === "&") {
        i++;
      } else if (text[i - 1] === ">" || text[i + 1] === ">") {
        cur += ch;
        continue;
      }
      if (cur.trim()) segments.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) segments.push(cur.trim());
  return segments;
}

function allShellSegments(command) {
  const seen = new Set();
  const out = [];
  const raw = String(command ?? "");
  const list = [
    ...splitRawShellSegments(raw, { backslashEscape: true }),
    ...(raw.includes('\\"') || raw.includes('`"') ? splitRawShellSegments(raw, { backslashEscape: false }) : []),
    ...splitShellSegments(raw),
    ...expandShellSegments(raw)
  ];
  for (const seg of list) {
    if (!seen.has(seg)) {
      seen.add(seg);
      out.push(seg);
    }
  }
  return out;
}

function tokenizeCommand(text) {
  return String(text ?? "").match(/(?:"(?:\\"|[^"])*"|'[^']*'|[^\s"']+)+/g) ?? [];
}

function baseNameLower(token) {
  return token ? path.posix.basename(toPosix(token)).toLowerCase() : "";
}

function isSelfUpdateScript(token) {
  return baseNameLower(token) === "self-update.mjs";
}

function isInstallScript(token) {
  return baseNameLower(token) === "install.mjs";
}

function isAgentSwarmBin(token) {
  return AGENT_SWARM_BIN_RE.test(baseNameLower(token));
}

function isAgentSwarmRepo(repoRoot) {
  if (!repoRoot) return false;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
    return pkg?.name === "agent-swarm" || Boolean(pkg?.bin?.["agent-swarm"]);
  } catch {
    return false;
  }
}

function isLocalAgentSwarmSpec(token, repoRoot) {
  if (!token || !repoRoot) return false;
  const noFile = String(token).trim().replace(/^file:(?:\/\/)?/i, "");
  if (!noFile) return false;
  if (noFile === "." || noFile === "./" || noFile === ".\\") {
    return isAgentSwarmRepo(repoRoot);
  }
  try {
    const resolved = resolveRealPath(path.resolve(repoRoot, noFile));
    const repoReal = resolveRealPath(repoRoot);
    const same = process.platform === "win32" ? resolved.toLowerCase() === repoReal.toLowerCase() : resolved === repoReal;
    if (same) return isAgentSwarmRepo(repoRoot);
  } catch {}
  return false;
}

function isAgentSwarmPackageSpec(token, repoRoot = null) {
  if (!token) return false;
  return AGENT_SWARM_PKG_RE.test(String(token).trim()) || isLocalAgentSwarmSpec(token, repoRoot);
}

function stripEnvTokens(rawTokens, envTextRe) {
  let tokens = [...rawTokens];
  let idx = 0;
  while (idx < tokens.length) {
    const cur = unquoteShellToken(tokens[idx]);
    if (!cur) {
      idx++;
      continue;
    }
    if (/^[A-Za-z_]\w*=/.test(cur)) {
      if (/^NODE_OPTIONS=/i.test(cur) && envTextRe.test(cur)) {
        return { tokens: [], envMatched: true };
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
          if (/^NODE_OPTIONS=/i.test(opt) && envTextRe.test(opt)) {
            return { tokens: [], envMatched: true };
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
  return { tokens: tokens.slice(idx), envMatched: false };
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
        return unwrapQuotedCommand(joined);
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
          let j = i + 1;
          while (j < rawTokens.length && /^\/[a-z](?::\S+)?$/i.test(unquoteShellToken(rawTokens[j]))) {
            j++;
          }
          const rest = rawTokens.slice(j).join(" ").trim();
          return rest ? unwrapQuotedCommand(rest) : null;
        }
      }
      return null;
    }
    if (cmdBase === "pwsh" || cmdBase === "pwsh.exe" || cmdBase === "powershell" || cmdBase === "powershell.exe") {
      for (let i = 1; i < rawTokens.length; i++) {
        const rawTok = unquoteShellToken(rawTokens[i]);
        const tok = rawTok.toLowerCase();
        if (PWSH_VALUE_FLAGS.has(tok)) {
          i++;
          continue;
        }
        const encMatch = rawTok.match(PWSH_ENCODED_FLAG_RE);
        if (encMatch) {
          const inlineVal = encMatch[2];
          const b64 = (
            inlineVal !== undefined && inlineVal !== ""
              ? inlineVal
              : rawTokens[i + 1]
                ? unquoteShellToken(rawTokens[i + 1])
                : ""
          ).trim();
          if (!b64 || !/^[A-Za-z0-9+/=\s]+$/.test(b64)) return null;
          try {
            return Buffer.from(b64, "base64").toString("utf16le").replace(/\0/g, "").trim() || null;
          } catch {
            return null;
          }
        }
        if (tok === "-command" || tok === "-c") {
          let rest = rawTokens.slice(i + 1).join(" ").trim();
          if (!rest) return null;
          rest = unwrapQuotedCommand(rest) ?? rest;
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
        return unwrapQuotedCommand(next);
      }
    }
  }
  return null;
}

function stripGroupDelimiters(tokens) {
  const out = [...tokens];
  while (out.length && (out[0] === "{" || out[0] === "(" || out[0] === "&")) out.shift();
  while (out.length && (out[out.length - 1] === "}" || out[out.length - 1] === ")")) out.pop();
  return out;
}

function inspectRunnerArgs(args, mode, depth, repoRoot) {
  let afterDoubleDash = false;
  for (let i = 0; i < args.length; i++) {
    const tok = args[i];
    if (!afterDoubleDash && tok === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && tok.startsWith("-")) {
      const eqIdx = tok.indexOf("=");
      if (eqIdx !== -1) {
        const flag = tok.slice(0, eqIdx);
        const val = tok.slice(eqIdx + 1);
        if ((flag === "-p" || flag === "--package") && isAgentSwarmPackageSpec(val, repoRoot)) return true;
        if (
          (flag === "-c" || flag === "--call") &&
          allShellSegments(val).some((sub) => segmentRunsMode(sub, mode, depth + 1, repoRoot))
        ) {
          return true;
        }
        if (flag === "--node-options" && mode.textRe.test(val)) return true;
        continue;
      }
      const isCombinedPkg = /^-[a-z]*p$/i.test(tok);
      const isCombinedCall = /^-[a-z]*c$/i.test(tok);
      if (RUNNER_VALUE_FLAGS.has(tok) || isCombinedPkg || isCombinedCall) {
        const nextVal = args[i + 1];
        if ((tok === "--package" || isCombinedPkg) && isAgentSwarmPackageSpec(nextVal, repoRoot)) return true;
        if (
          (tok === "--call" || isCombinedCall) &&
          typeof nextVal === "string" &&
          allShellSegments(nextVal).some((sub) => segmentRunsMode(sub, mode, depth + 1, repoRoot))
        ) {
          return true;
        }
        if (tok === "--node-options" && typeof nextVal === "string" && mode.textRe.test(nextVal)) return true;
        i++;
        continue;
      }
      continue;
    }
    if (isAgentSwarmPackageSpec(tok, repoRoot)) return true;
    return tokensRunMode(args.slice(i), mode, depth + 1, repoRoot);
  }
  return false;
}

function findRunnerSubcommandIndex(tokens, valueFlags) {
  for (let i = 1; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === "--") return -1;
    if (tok.startsWith("-")) {
      if (!tok.includes("=") && valueFlags.has(tok)) i++;
      continue;
    }
    return i;
  }
  return -1;
}

function isPreloadHit(val, mode) {
  if (!val) return false;
  return mode.matchScript(val) || (/^data:/i.test(val) && mode.textRe.test(val));
}

function tokensRunMode(tokens, mode, depth, repoRoot) {
  const cleanTokens = stripGroupDelimiters(tokens);
  if (cleanTokens.length === 0) return false;
  const cmdTok = cleanTokens[0];
  const cmdBase = baseNameLower(cmdTok);

  if (mode.matchScript(cmdTok)) return true;
  if (mode.matchPackageRunners) {
    if (isAgentSwarmBin(cmdTok)) return true;
    if (DIRECT_RUNNER_BINS.has(cmdBase)) {
      return inspectRunnerArgs(cleanTokens.slice(1), mode, depth, repoRoot);
    }
    if (cmdBase === "npm" || cmdBase === "npm.cmd" || cmdBase === "npm.exe") {
      const subIdx = findRunnerSubcommandIndex(cleanTokens, NPM_VALUE_FLAGS);
      if (subIdx !== -1 && (cleanTokens[subIdx] === "exec" || cleanTokens[subIdx] === "x")) {
        return inspectRunnerArgs(cleanTokens.slice(subIdx + 1), mode, depth, repoRoot);
      }
      return false;
    }
    if (cmdBase === "pnpm" || cmdBase === "pnpm.cmd" || cmdBase === "pnpm.exe") {
      const subIdx = findRunnerSubcommandIndex(cleanTokens, PNPM_VALUE_FLAGS);
      if (subIdx !== -1 && (cleanTokens[subIdx] === "dlx" || cleanTokens[subIdx] === "exec")) {
        return inspectRunnerArgs(cleanTokens.slice(subIdx + 1), mode, depth, repoRoot);
      }
      return false;
    }
    if (cmdBase === "yarn" || cmdBase === "yarn.cmd" || cmdBase === "yarn.exe") {
      const subIdx = findRunnerSubcommandIndex(cleanTokens, NPM_VALUE_FLAGS);
      if (subIdx !== -1 && cleanTokens[subIdx] === "dlx") {
        return inspectRunnerArgs(cleanTokens.slice(subIdx + 1), mode, depth, repoRoot);
      }
      return false;
    }
    if (cmdBase === "bun" || cmdBase === "bun.exe") {
      for (let i = 1; i < cleanTokens.length; i++) {
        const tok = cleanTokens[i];
        if (tok === "--") {
          const nextTok = cleanTokens[i + 1];
          return nextTok ? mode.matchScript(nextTok) : false;
        }
        if (tok.startsWith("-")) {
          const eqIdx = tok.indexOf("=");
          if (eqIdx !== -1) {
            const flag = tok.slice(0, eqIdx);
            const val = tok.slice(eqIdx + 1);
            if ((flag === "-r" || flag === "--preload") && isPreloadHit(val, mode)) return true;
            if ((flag === "-e" || flag === "--eval" || flag === "-p" || flag === "--print") && mode.textRe.test(val)) return true;
            continue;
          }
          if (tok === "-e" || tok === "--eval" || tok === "-p" || tok === "--print") {
            const nextVal = cleanTokens[i + 1];
            if (typeof nextVal === "string" && mode.textRe.test(nextVal)) return true;
            i++;
            continue;
          }
          if (BUN_VALUE_FLAGS.has(tok)) {
            const nextVal = cleanTokens[i + 1];
            if ((tok === "-r" || tok === "--preload") && isPreloadHit(nextVal, mode)) return true;
            i++;
            continue;
          }
          continue;
        }
        if (tok === "x") {
          return inspectRunnerArgs(cleanTokens.slice(i + 1), mode, depth, repoRoot);
        }
        if (tok === "run") {
          const nextTok = cleanTokens[i + 1];
          return nextTok ? mode.matchScript(nextTok) : false;
        }
        return mode.matchScript(tok);
      }
      return false;
    }
  }

  if (!NODE_EXE_RE.test(cmdBase)) return false;

  let hasSafeFlag = false;
  let afterDoubleDash = false;
  for (let i = 1; i < cleanTokens.length; i++) {
    const tok = cleanTokens[i];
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
        if (NODE_PRELOAD_FLAGS.has(flag) && isPreloadHit(val, mode)) {
          return true;
        }
        if (NODE_EVAL_FLAGS.has(flag) && mode.textRe.test(val)) {
          return true;
        }
        continue;
      }
      const isCombinedEval = /^-[cip]*[ep][cip]*$/i.test(tok);
      if (NODE_VALUE_FLAGS.has(tok) || isCombinedEval) {
        const nextVal = cleanTokens[i + 1];
        if (NODE_PRELOAD_FLAGS.has(tok) && isPreloadHit(nextVal, mode)) {
          return true;
        }
        if ((NODE_EVAL_FLAGS.has(tok) || isCombinedEval) && typeof nextVal === "string" && mode.textRe.test(nextVal)) {
          return true;
        }
        i++;
        continue;
      }
      continue;
    }
    return !hasSafeFlag && mode.matchScript(tok);
  }
  return false;
}

const SELF_UPDATE_MODE = Object.freeze({
  matchScript: isSelfUpdateScript,
  textRe: SELF_UPDATE_TEXT_RE,
  matchPackageRunners: false
});

const INSTALLER_MODE = Object.freeze({
  matchScript: (tok) => isInstallScript(tok) || isAgentSwarmBin(tok),
  textRe: INSTALLER_TEXT_RE,
  matchPackageRunners: true
});

function segmentRunsMode(seg, mode, depth = 0, repoRoot = null) {
  if (/(?:^|[\s"'`;])(?:\$env:)?NODE_OPTIONS\s*=/i.test(seg) && mode.textRe.test(seg)) {
    return true;
  }
  const { tokens: rawTokens, envMatched } = stripEnvTokens(tokenizeCommand(seg), mode.textRe);
  if (envMatched) return true;
  if (rawTokens.length === 0) return false;

  if (depth < MAX_UNWRAP_DEPTH) {
    const inner = extractNestedWrapperCommand(rawTokens);
    if (inner) {
      return allShellSegments(inner).some((sub) => segmentRunsMode(sub, mode, depth + 1, repoRoot));
    }
  }

  const tokens = rawTokens.map(unquoteShellToken).filter(Boolean);
  return tokensRunMode(tokens, mode, depth, repoRoot);
}

export function shellRunsSelfUpdate(command) {
  return allShellSegments(command).some((seg) => segmentRunsMode(seg, SELF_UPDATE_MODE, 0, null));
}

export function shellRunsInstaller(command, repoRoot = null) {
  return allShellSegments(command).some((seg) => segmentRunsMode(seg, INSTALLER_MODE, 0, repoRoot));
}

const NPM_INSTALL_ALIASES = new Set([
  "install", "i", "in", "ins", "inst", "insta", "instal", "isnt", "isnta", "isntal", "isntall"
]);
const NPM_MUTATING_SUBS = new Set([
  ...NPM_INSTALL_ALIASES,
  "add", "uninstall", "un", "unlink", "remove", "rm", "r",
  "update", "up", "upgrade", "udpate", "dedupe", "ddp", "link", "ln"
]);
const PNPM_MUTATING_SUBS = new Set([
  "install", "i", "add", "remove", "rm", "uninstall", "un",
  "update", "up", "upgrade", "link", "ln", "unlink", "dedupe"
]);
const YARN_MUTATING_SUBS = new Set([
  "install", "add", "remove", "up", "upgrade", "upgrade-interactive", "link", "unlink", "dedupe"
]);
const BUN_MUTATING_SUBS = new Set([
  "install", "i", "add", "a", "remove", "rm", "update", "link", "unlink"
]);
const CARGO_MUTATING_SUBS = new Set([
  "add", "remove", "rm", "update", "upgrade", "install", "uninstall", "generate-lockfile"
]);

function hasArg(tokens, ...flags) {
  return tokens.some((t) => flags.includes(t.toLowerCase()));
}

const YARN_VALUE_FLAGS = new Set([...NPM_VALUE_FLAGS, "--cwd"]);
const CARGO_VALUE_FLAGS = new Set([
  "-C", "--config", "-Z", "--color", "--manifest-path", "--target-dir", "--target",
  "--profile", "--features", "-F", "-p", "--package", "-j", "--jobs"
]);
const PIP_VALUE_FLAGS = new Set([
  "--cache-dir", "--proxy", "--cert", "--client-cert", "--timeout", "--retries",
  "--log", "--python", "--exists-action", "--trusted-host", "-c", "--constraint",
  "-r", "--requirement", "-e", "--editable", "-t", "--target", "-i", "--index-url",
  "--extra-index-url", "-f", "--find-links", "--prefix", "--root", "--src",
  "--platform", "--python-version", "--implementation", "--abi"
]);
const PYTHON_VALUE_FLAGS = new Set(["-c", "-W", "-X", "--check-hash-based-pycs"]);
const GO_VALUE_FLAGS = new Set(["-C"]);

function detectSegmentDependencyMutation(seg, depth = 0) {
  const { tokens: rawTokens } = stripEnvTokens(tokenizeCommand(seg), /$^/);
  if (rawTokens.length === 0) return null;

  if (depth < MAX_UNWRAP_DEPTH) {
    const inner = extractNestedWrapperCommand(rawTokens);
    if (inner) {
      for (const sub of allShellSegments(inner)) {
        const hit = detectSegmentDependencyMutation(sub, depth + 1);
        if (hit) return hit;
      }
      return null;
    }
  }

  const tokens = stripGroupDelimiters(rawTokens.map(unquoteShellToken).filter(Boolean));
  if (tokens.length === 0) return null;
  const cmdBase = baseNameLower(tokens[0]);

  if (cmdBase === "npm" || cmdBase === "npm.cmd" || cmdBase === "npm.exe") {
    const subIdx = findRunnerSubcommandIndex(tokens, NPM_VALUE_FLAGS);
    if (subIdx === -1) return null;
    const sub = tokens[subIdx].toLowerCase();
    const rest = tokens.slice(subIdx + 1);
    if (sub === "audit" && rest[0]?.toLowerCase() === "fix") {
      return hasArg(rest, "--dry-run") ? null : "node";
    }
    if (!NPM_MUTATING_SUBS.has(sub)) return null;
    if (hasArg(rest, "--dry-run")) return null;
    if (
      NPM_INSTALL_ALIASES.has(sub) &&
      hasArg(rest, "--no-save") &&
      hasArg(rest, "--package-lock=false", "--no-package-lock")
    ) {
      return null;
    }
    return "node";
  }

  if (cmdBase === "pnpm" || cmdBase === "pnpm.cmd" || cmdBase === "pnpm.exe") {
    const subIdx = findRunnerSubcommandIndex(tokens, PNPM_VALUE_FLAGS);
    if (subIdx === -1) return null;
    const sub = tokens[subIdx].toLowerCase();
    const rest = tokens.slice(subIdx + 1);
    if (!PNPM_MUTATING_SUBS.has(sub)) return null;
    if ((sub === "install" || sub === "i") && hasArg(rest, "--frozen-lockfile", "--dry-run")) {
      return null;
    }
    return "node";
  }

  if (cmdBase === "yarn" || cmdBase === "yarn.cmd" || cmdBase === "yarn.exe") {
    const subIdx = findRunnerSubcommandIndex(tokens, YARN_VALUE_FLAGS);
    if (subIdx === -1) {
      return hasArg(tokens.slice(1), "--immutable", "--frozen-lockfile", "--help", "-h", "--version", "-v") ? null : "node";
    }
    const sub = tokens[subIdx].toLowerCase();
    const rest = tokens.slice(subIdx + 1);
    if (!YARN_MUTATING_SUBS.has(sub)) return null;
    if (sub === "install" && hasArg(rest, "--immutable", "--frozen-lockfile")) {
      return null;
    }
    return "node";
  }

  if (cmdBase === "bun" || cmdBase === "bun.exe") {
    const subIdx = findRunnerSubcommandIndex(tokens, BUN_VALUE_FLAGS);
    if (subIdx === -1) return null;
    const sub = tokens[subIdx].toLowerCase();
    const rest = tokens.slice(subIdx + 1);
    if (!BUN_MUTATING_SUBS.has(sub)) return null;
    if ((sub === "install" || sub === "i") && hasArg(rest, "--frozen-lockfile", "--dry-run")) {
      return null;
    }
    return "node";
  }

  if (cmdBase === "dotnet" || cmdBase === "dotnet.exe") {
    const subIdx = findRunnerSubcommandIndex(tokens, new Set());
    if (subIdx === -1) return null;
    const sub = tokens[subIdx].toLowerCase();
    const rest = tokens.slice(subIdx + 1);
    if (sub === "restore") {
      return hasArg(rest, "--locked-mode") ? null : "dotnet";
    }
    if (sub === "add" || sub === "remove") {
      if (rest.some((t) => t.toLowerCase() === "package")) return "dotnet";
    }
    if (sub === "package" && ["add", "remove", "update"].includes(rest[0]?.toLowerCase() ?? "")) {
      return "dotnet";
    }
    return null;
  }

  if (cmdBase === "cargo" || cmdBase === "cargo.exe") {
    let subIdx = -1;
    for (let i = 1; i < tokens.length; i++) {
      const t = tokens[i];
      if (t === "--") break;
      if (t.startsWith("+")) continue;
      if (t.startsWith("-")) {
        if (!t.includes("=") && CARGO_VALUE_FLAGS.has(t)) i++;
        continue;
      }
      subIdx = i;
      break;
    }
    if (subIdx === -1) return null;
    const sub = tokens[subIdx].toLowerCase();
    const rest = tokens.slice(subIdx + 1);
    if (sub === "fetch") return null;
    if (!CARGO_MUTATING_SUBS.has(sub)) return null;
    if (hasArg(rest, "--dry-run")) return null;
    if (sub !== "add" && sub !== "remove" && sub !== "rm" && hasArg(rest, "--locked", "--frozen")) {
      return null;
    }
    return "rust";
  }

  if (cmdBase === "pip" || cmdBase === "pip3" || cmdBase === "pip.exe" || cmdBase === "pip3.exe") {
    const subIdx = findRunnerSubcommandIndex(tokens, PIP_VALUE_FLAGS);
    if (subIdx === -1) return null;
    const sub = tokens[subIdx].toLowerCase();
    const rest = tokens.slice(subIdx + 1);
    if (sub === "install") {
      return hasArg(rest, "--dry-run") ? null : "python";
    }
    if (sub === "uninstall") return "python";
    return null;
  }

  if (/^(?:python|python3|py)(?:\.exe)?$/i.test(cmdBase)) {
    let pipArgs = null;
    for (let i = 1; i < tokens.length; i++) {
      const t = tokens[i];
      if (t === "-m") {
        if (tokens[i + 1]?.toLowerCase() === "pip") {
          pipArgs = tokens.slice(i + 2);
        }
        break;
      }
      if (t.toLowerCase() === "-mpip") {
        pipArgs = tokens.slice(i + 1);
        break;
      }
      if (t.startsWith("-")) {
        if (!t.includes("=") && PYTHON_VALUE_FLAGS.has(t)) i++;
        continue;
      }
      break;
    }
    if (pipArgs) {
      const pipTokens = ["pip", ...pipArgs];
      const subIdx = findRunnerSubcommandIndex(pipTokens, PIP_VALUE_FLAGS);
      if (subIdx !== -1) {
        const sub = pipTokens[subIdx].toLowerCase();
        const rest = pipTokens.slice(subIdx + 1);
        if (sub === "install") return hasArg(rest, "--dry-run") ? null : "python";
        if (sub === "uninstall") return "python";
      }
    }
    return null;
  }

  if (cmdBase === "uv" || cmdBase === "uv.exe") {
    const subIdx = findRunnerSubcommandIndex(tokens, new Set(["--directory", "--project", "--config-file"]));
    if (subIdx === -1) return null;
    const sub = tokens[subIdx].toLowerCase();
    const rest = tokens.slice(subIdx + 1);
    if (sub === "add" || sub === "remove" || sub === "lock") return "python";
    if (sub === "sync") {
      return hasArg(rest, "--frozen", "--locked", "--dry-run") ? null : "python";
    }
    if (sub === "pip") {
      const pipSub = rest[0]?.toLowerCase() ?? "";
      if (pipSub === "install" || pipSub === "uninstall" || pipSub === "compile") {
        return hasArg(rest.slice(1), "--dry-run") ? null : "python";
      }
    }
    return null;
  }

  if (cmdBase === "poetry" || cmdBase === "poetry.exe") {
    const subIdx = findRunnerSubcommandIndex(tokens, new Set(["-C", "--directory"]));
    if (subIdx === -1) return null;
    const sub = tokens[subIdx].toLowerCase();
    const rest = tokens.slice(subIdx + 1);
    if (sub === "add" || sub === "remove" || sub === "update" || sub === "lock") return "python";
    if (sub === "install") {
      return hasArg(rest, "--no-update", "--dry-run") ? null : "python";
    }
    return null;
  }

  if (cmdBase === "go" || cmdBase === "go.exe") {
    const subIdx = findRunnerSubcommandIndex(tokens, GO_VALUE_FLAGS);
    if (subIdx === -1) return null;
    const sub = tokens[subIdx].toLowerCase();
    const nextSub = tokens[subIdx + 1]?.toLowerCase() ?? "";
    if (sub === "get" || sub === "install") return "go";
    if (sub === "mod" && ["tidy", "edit", "init", "vendor"].includes(nextSub)) {
      return "go";
    }
    return null;
  }

  return null;
}

export function findDependencyMutation(commands) {
  const list = Array.isArray(commands) ? commands : typeof commands === "string" ? [commands] : [];
  for (const cmd of list) {
    for (const seg of allShellSegments(cmd)) {
      const ecosystem = detectSegmentDependencyMutation(seg, 0);
      if (ecosystem) {
        return { segment: seg, ecosystem };
      }
    }
  }
  return null;
}

const CATCH_ALL_SENTINELS = ["__sentinel__.txt", "a/b/__sentinel__.txt", "__sentinel__.json"];

function isCatchAllGlob(glob) {
  const norm = toPosix(String(glob ?? "")).trim().replace(/^(?:\.\/)+/, "");
  if (norm === "" || norm === "*" || norm === "**" || norm === "**/*") return true;
  return CATCH_ALL_SENTINELS.some((sentinel) => matchesGlob(sentinel, norm, { caseInsensitive: true }));
}

function ownsSpecificFile(specificOwns, mustNotTouch, candidates) {
  return candidates.some((file) => {
    if (matchesAny(file, mustNotTouch, { caseInsensitive: true })) return false;
    return specificOwns.some((glob) => {
      const norm = toPosix(glob).trim().replace(/^\.\//, "");
      if (matchesGlob(file, norm, { caseInsensitive: true })) return true;
      const base = path.posix.basename(norm);
      if (!isCatchAllGlob(base) && !norm.endsWith("/**") && !norm.endsWith("/*")) {
        if (matchesGlob(file, base, { caseInsensitive: true }) && !matchesAny(norm, mustNotTouch, { caseInsensitive: true })) {
          return true;
        }
      }
      return false;
    });
  });
}

function roleOwnsEcosystemDependencies(roleEntry, ecosystem) {
  if (!roleEntry || roleEntry.readOnly) return false;
  const owns = Array.isArray(roleEntry.owns) ? roleEntry.owns : [];
  const specificOwns = owns.filter((g) => typeof g === "string" && !isCatchAllGlob(g));
  if (specificOwns.length === 0) return false;
  const mustNotTouch = Array.isArray(roleEntry.mustNotTouch) ? roleEntry.mustNotTouch : [];

  switch (ecosystem) {
    case "node":
      return (
        ownsSpecificFile(specificOwns, mustNotTouch, ["package.json"]) &&
        ownsSpecificFile(specificOwns, mustNotTouch, [
          "package-lock.json",
          "pnpm-lock.yaml",
          "yarn.lock",
          "bun.lock",
          "bun.lockb"
        ])
      );
    case "rust":
      return (
        ownsSpecificFile(specificOwns, mustNotTouch, ["Cargo.toml"]) &&
        ownsSpecificFile(specificOwns, mustNotTouch, ["Cargo.lock"])
      );
    case "go":
      return (
        ownsSpecificFile(specificOwns, mustNotTouch, ["go.mod"]) &&
        ownsSpecificFile(specificOwns, mustNotTouch, ["go.sum"])
      );
    case "python":
      return (
        ownsSpecificFile(specificOwns, mustNotTouch, ["pyproject.toml", "requirements.txt", "requirements-dev.txt"]) &&
        ownsSpecificFile(specificOwns, mustNotTouch, ["uv.lock", "poetry.lock", "Pipfile.lock", "pdm.lock", "requirements.lock", "pylock.toml"])
      );
    case "dotnet":
      return (
        ownsSpecificFile(specificOwns, mustNotTouch, ["App.csproj", "Directory.Packages.props", "packages.lock.json"]) ||
        specificOwns.some((glob) => {
          const norm = toPosix(glob).trim().replace(/^(?:\.\/)+/, "");
          return /\.(?:cs|fs|vb)proj$/i.test(norm) && !matchesAny(norm, mustNotTouch, { caseInsensitive: true });
        })
      );
    default:
      return false;
  }
}

function checkDependencyMutation(commands, state, roleEntry) {
  const hit = findDependencyMutation(commands);
  if (!hit) return null;
  if (roleEntry?.readOnly) {
    return `[Law #1] Read-only role "${roleEntry.role}" cannot run dependency/lockfile-mutating command (${hit.segment}).`;
  }
  if (state?.config?.dependencies?.allowInstall === true) {
    return null;
  }
  if (roleOwnsEcosystemDependencies(roleEntry, hit.ecosystem)) {
    return null;
  }
  return `[Law #1] Dependency/lockfile mutation (${hit.ecosystem}: "${hit.segment}") is blocked while ACTIVE; use frozen install commands (e.g. npm ci / --frozen-lockfile) or grant explicit manifest+lockfile owns / config.dependencies.allowInstall.`;
}

export function firstRuleHit(commands, rules) {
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

export const RESUME_CMD_RE = /^node(?:\.exe)?\s+([^\s<>|;&$\x60'"]*resume\.mjs)(?:\s+(?:--json|--repo\s+[^\s<>|;&$\x60'"]+))*\s*$/;

const ARCHIVE_RUN_RUNNERS = new Set(["node", "node.exe", "nodejs", "bun", "bun.exe", "deno", "deno.exe"]);

function isBundleResumeSegment(seg, state) {
  const trimmed = seg.trim();
  const m = trimmed.match(RESUME_CMD_RE);
  if (!m || !state?.bundleRoot || !state?.repoRoot || hasCommandSubstitution(seg) || hasShellWrite(seg)) {
    return false;
  }
  // Reject foreign --repo targets: resume.mjs runs git there, which executes core.fsmonitor hooks.
  const repoReal = resolveRealPath(state.repoRoot);
  const tokens = trimmed.split(/\s+/);
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] !== "--repo") continue;
    const v = tokens[i + 1];
    if (!v || relativeTo(resolveRealPath(path.resolve(state.repoRoot, v)), repoReal) !== "") {
      return false;
    }
    i++;
  }
  return (
    relativeTo(
      resolveRealPath(path.resolve(state.repoRoot, m[1])),
      resolveRealPath(path.join(state.bundleRoot, "scripts", "resume.mjs"))
    ) === ""
  );
}

function isResumeOnlyCommandSet(commands, state) {
  if (commands.length === 0) return false;
  // AC-5: match the RAW whole command (no launcher unwrapping, no segment split) so env
  // prefixes on wrappers (NODE_OPTIONS=… sh -c "…"), pipes and lists are never exempt.
  return commands.every((cmd) => typeof cmd === "string" && !/[\r\n]/.test(cmd) && isBundleResumeSegment(cmd, state));
}

function runsArchiveRun(command) {
  for (const seg of expandShellSegments(command)) {
    const tokens = tokenizeCommand(stripLeadingEnv(seg));
    let seenRunner = false;
    for (let i = 0; i < tokens.length; i++) {
      const base = baseNameLower(unquoteShellToken(tokens[i]));
      if (base === "archive-run.mjs" && (i === 0 || seenRunner)) {
        return true;
      }
      if (ARCHIVE_RUN_RUNNERS.has(base)) {
        seenRunner = true;
      }
    }
  }
  return false;
}

export function checkRoleCommands(commands, roleEntry, state) {
  if (!roleEntry || commands.length === 0) return null;
  if (isResumeOnlyCommandSet(commands, state)) return null;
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

function readDiskMemory(repoRoot, swarmDir = null) {
  if (!repoRoot && !swarmDir) return null;
  try {
    return fs.readFileSync(path.join(swarmDir ?? resolveSwarmDir(repoRoot), "SHARED_MEMORY.md"), "utf8");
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
  "spec-reviewer": new Set([".swarm/reviews/spec.md", ".swarm/reviews/plan.md"]),
  "quality-reviewer": new Set([".swarm/reviews/quality.md"]),
  "ui-agent": new Set([".swarm/reviews/ui.md"])
});

function validateActivation(repoRoot, memoryText, state = null) {
  if (state?.bundleRoot && repoRoot) {
    const repoReal = resolveRealPath(repoRoot);
    const bundleReal = resolveRealPath(state.bundleRoot);
    if (relativeTo(repoReal, bundleReal) !== null) {
      return "[SELF_HOST_ISOLATION_REQUIRED] Cannot set Status: ACTIVE when active hook bundleRoot contains repoRoot; install an isolated bundle via scripts/self-update.mjs first.";
    }
  }
  const rawPlan = extractSourcePlan(memoryText);
  if (!rawPlan) {
    return "[PLAN_NOT_READY] Cannot set Status: ACTIVE without a Source Plan in .swarm/SHARED_MEMORY.md; run check-plan.";
  }
  const singleAgent = state?.config?.plan?.singleAgent
    ? { ...DEFAULT_SINGLE_AGENT, ...state.config.plan.singleAgent }
    : DEFAULT_SINGLE_AGENT;
  const planCheck = inspectPlanFile(repoRoot, rawPlan, { singleAgent });
  if (!planCheck.ok) {
    return `[PLAN_NOT_READY] ${planCheck.error}; run check-plan.`;
  }
  if ([...memoryText.matchAll(DUP_BASE_HEADER_RE)].length > 1) {
    return "[BASE_COMMIT_INVALID] .swarm/SHARED_MEMORY.md cannot contain multiple Base Commit lines.";
  }
  const rawBase = extractBaseCommit(memoryText);
  if (!rawBase) {
    return '[BASE_COMMIT_REQUIRED] Cannot set Status: ACTIVE without a resolvable `- **Base Commit:** \`<sha>\`` in .swarm/SHARED_MEMORY.md (record `git rev-parse HEAD`).';
  }
  const baseErr = validateBaseCommit(repoRoot, rawBase);
  if (baseErr) {
    return `[BASE_COMMIT_INVALID] Cannot set Status: ACTIVE (${baseErr}).`;
  }
  if (state?.config?.plan?.requireAudit === true && !planCheck.result.suggestSingleAgent) {
    const auditErr = validatePlanAudit(repoRoot, planCheck.planText, { swarmDir: state?.swarmDir });
    if (auditErr) {
      return `[PLAN_AUDIT_REQUIRED] Cannot set Status: ACTIVE (${auditErr}); run spec-reviewer [plan-audit] to write .swarm/reviews/plan.md.`;
    }
  }
  return null;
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

function readDiskRolesText(repoRoot, swarmDir = null) {
  if (!repoRoot && !swarmDir) return null;
  try {
    return fs.readFileSync(path.join(swarmDir ?? resolveSwarmDir(repoRoot), "roles.json"), "utf8");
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
    const allowed = EXPECTED_REVIEWER_OWNS[roleName];
    if (!Array.isArray(entry.owns) || entry.owns.length === 0 || !allowed) return true;
    for (const item of entry.owns) {
      if (typeof item !== "string") return true;
      const cleanOwn = toPosix(item).replace(/^\.\//, "").toLowerCase();
      if (!allowed.has(cleanOwn)) return true;
    }
  }
  return false;
}

function isWriteCapableEntry(entry, roleDefaults) {
  if (!isPlainObject(entry)) return false;
  const r = typeof entry.role === "string" ? entry.role.trim().toLowerCase() : null;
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
  if (nextRoles.defaultMainRole !== undefined) {
    if (typeof nextRoles.defaultMainRole !== "string" || !nextRoles.defaultMainRole.trim()) {
      return '[Law #2] "defaultMainRole" in .swarm/roles.json must be a non-empty string.';
    }
    if (REVIEWER_ROLES.has(nextRoles.defaultMainRole.trim().toLowerCase())) {
      return `[Law #2] "defaultMainRole" in .swarm/roles.json cannot be set to reviewer role "${nextRoles.defaultMainRole}".`;
    }
  }
  if (nextRoles.roles !== undefined) {
    if (!isPlainObject(nextRoles.roles)) {
      return '[Law #2] "roles" in .swarm/roles.json must be a JSON object.';
    }
    for (const [r, entry] of Object.entries(nextRoles.roles)) {
      if (!isPlainObject(entry)) {
        return `[Law #2] Role override "${r}" in .swarm/roles.json must be a JSON object.`;
      }
      const normR = r.trim().toLowerCase();
      if (REVIEWER_ROLES.has(normR) && hasReviewerWriteEscalation(normR, entry)) {
        return `[Law #2] Reviewer role "${r}" cannot be granted write permissions or custom commandAllowlist in .swarm/roles.json.`;
      }
      if (!REVIEWER_ROLES.has(normR) && Array.isArray(entry.owns) && entry.owns.some((g) => typeof g === "string" && isReviewPath(g))) {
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
      const normRole = roleName.trim().toLowerCase();
      const roleTagMatch = sid.match(/#role:([^#]+)$/i);
      if (roleTagMatch && roleTagMatch[1].trim().toLowerCase() !== normRole) {
        return `[Law #2] Session "${sid}" in .swarm/roles.json cannot map "#role:${roleTagMatch[1]}" to mismatched role "${roleName}".`;
      }
      const isRev = REVIEWER_ROLES.has(normRole);
      if (isRev) {
        if (callerIds.size === 0) {
          return `[Law #2] Cannot assign reviewer role "${roleName}" in .swarm/roles.json without a caller sessionId.`;
        }
        if (callerIds.has(sid)) {
          return `[Law #2] Session "${sid}" cannot self-assign reviewer role "${roleName}" in .swarm/roles.json.`;
        }
        if (hasReviewerWriteEscalation(normRole, entry)) {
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
        const normEnvRole = state.envRole.trim().toLowerCase();
        const envIsRev = REVIEWER_ROLES.has(normEnvRole);
        const envIsWriter = CANONICAL_WRITE_ROLES.has(normEnvRole) || state.roleDefaults?.[normEnvRole]?.readOnly === false;
        if ((envIsRev && nextIsWriter) || (envIsWriter && isRev)) {
          return `[Law #2] Session "${sid}" cannot hold both SWARM_ROLE="${state.envRole}" and "${roleName}".`;
        }
      }
    }
  }
  return null;
}

function checkRolesGate(ctx, state, roleEntry) {
  const isRolesFile = (p) => effectiveSwarmRels(p, state).rels.some((r) => r.toLowerCase() === ".swarm/roles.json");

  for (const entry of commandEntriesFor(ctx, state)) {
    const hits = inspectShellSwarmWrites(entry.command, { cwd: entry.cwd, repoRoot: state.repoRoot, swarmDir: state.swarmDir });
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
    if (typeof entry.role === "string" && REVIEWER_ROLES.has(entry.role.trim().toLowerCase())) seenReviewers.add(sid);
    if (isWriteCapableEntry(entry, state.roleDefaults)) seenWriters.add(sid);
  };

  if (isPlainObject(state.roles?.sessions)) {
    for (const [sid, entry] of Object.entries(state.roles.sessions)) {
      recordSessionHistory(sid, entry);
    }
  }
  const diskText = readDiskRolesText(state.repoRoot, state.swarmDir);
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

export function commandEntriesFor(ctx, state) {
  if (Array.isArray(ctx.commandEntries) && ctx.commandEntries.length === ctx.commands.length) {
    return ctx.commandEntries;
  }
  const fallbackCwd = ctx.cwd ?? state.repoRoot;
  return ctx.commands.map((command) => ({ command, cwd: fallbackCwd }));
}

function isSharedMemoryPath(absPath, state) {
  return effectiveSwarmRels(absPath, state).rels.some((r) => r.toLowerCase() === ".swarm/shared_memory.md");
}

function checkSharedMemoryGate(ctx, state) {
  const isSharedMemory = (p) => isSharedMemoryPath(p, state);

  for (const entry of commandEntriesFor(ctx, state)) {
    const hits = inspectShellSwarmWrites(entry.command, { cwd: entry.cwd, repoRoot: state.repoRoot, swarmDir: state.swarmDir });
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

  let currentMemory = state.memory !== undefined ? state.memory : readDiskMemory(state.repoRoot, state.swarmDir);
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

function checkPausedOutsideRepoEdits(editPaths, state, roleEntry) {
  if (!roleEntry || !Array.isArray(editPaths) || editPaths.length === 0) return null;
  for (const absPath of editPaths) {
    const { escapes, rels } = effectiveRepoRels(absPath, state.repoRoot);
    if (escapes || rels.length === 0 || rels.some((r) => r === "")) {
      return `[Law #1] Role "${roleEntry.role}" cannot edit paths outside the repository (${absPath}).`;
    }
  }
  return null;
}

function pausedLaneHit(ctx, state, roleEntry) {
  return (
    checkHookManagedEdits(ctx.editPaths, state) ??
    checkReviewEdits(ctx.editPaths, state, roleEntry) ??
    checkOrchestratorStateEdits(ctx.editPaths, state, roleEntry) ??
    checkPausedOutsideRepoEdits(ctx.editPaths, state, roleEntry)
  );
}

export function evaluate(ctx, state) {
  const inspectedCommands = ctx.commands.map((command) => {
    const { text, parsed } = executedText(command);
    return parsed ? text : command;
  });
  if (inspectedCommands.some((c) => PUBLISH_OPT_IN_SET_RE.test(c.replace(/\$?['"\\]/g, "")))) {
    return deny(PUBLISH_OPT_IN_SET_DENY_MSG);
  }
  const alwaysHit = firstRuleHit(inspectedCommands, ALWAYS_RULES);
  if (alwaysHit && (state.active || state.publishOptIn !== true)) {
    return deny(`${alwaysHit}${PUBLISH_OPT_IN_DENY_SUFFIX}`);
  }
  const cmdEntries = commandEntriesFor(ctx, state);
  if (cmdEntries.some((e) => shellWritesHookSessions(e.command, { cwd: e.cwd, repoRoot: state.repoRoot, swarmDir: state.swarmDir }))) {
    return deny('[Law #2] Shell command cannot modify hook-managed session registry ".swarm/.hook-sessions.json".');
  }
  const hookManagedHit = checkHookManagedEdits(ctx.editPaths, state);
  if (hookManagedHit) {
    return deny(hookManagedHit);
  }
  if (cmdEntries.some((e) => shellWritesReviews(e.command, { cwd: e.cwd, repoRoot: state.repoRoot, swarmDir: state.swarmDir }))) {
    return deny("[Law #2] Shell command appears to modify reviewer-only verdict files (.swarm/reviews/*).");
  }
  const roleEntry = resolveRole(state, ctx.sessionId, {
    agentType: ctx.agentType ?? null,
    isSubagent: Boolean(ctx.isSubagent)
  });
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
  if (
    roleEntry?.role !== "orchestrator" &&
    (ctx.commands.some(runsArchiveRun) || inspectedCommands.some(runsArchiveRun))
  ) {
    return deny("[Law #2] archive-run.mjs is Orchestrator-only while a swarm run is ACTIVE.");
  }
  if (inspectedCommands.some((c) => shellRunsSelfUpdate(c))) {
    return deny("[Law #2] Bundle self-update is blocked while a swarm run is ACTIVE.");
  }
  if (inspectedCommands.some((c) => shellRunsInstaller(c, state?.repoRoot ?? null))) {
    return deny("[Law #2] Bundle installer execution (install.mjs / package runner) is blocked while a swarm run is ACTIVE.");
  }
  const protectedEdit = ctx.editPaths.find((p) => isProtectedPath(p, state));
  if (protectedEdit) {
    return deny(`[Law #2] Governance files are read-only during a swarm run (${protectedEdit}).`);
  }
  const protectedShell = ctx.commands.find((c) => shellWritesProtected(c, state));
  if (protectedShell) {
    return deny("[Law #2] Shell command appears to modify governance files (bundle or hook config).");
  }
  // AC-7 / ADR-14: when paused, relax lane/allowlist/dep/run-locked checks only
  // for the root Orchestrator session (no SWARM_ROLE env, not a subagent).
  // Residual risk: the Orchestrator can pause itself to waive these checks.
  const relaxPaused = state.paused === true && !ctx.isSubagent && state.envRole === null && roleEntry?.role === "orchestrator";
  if (!relaxPaused) {
    const depHit = checkDependencyMutation(ctx.commands, state, roleEntry);
    if (depHit) {
      return deny(depHit);
    }
    const heavySeg = findUnwrappedHeavy(ctx.commands, state);
    if (heavySeg) {
      return deny(`[Law #4] Heavy build/test command must run via \`node <bundle>/scripts/run-locked.mjs -- <cmd>\` (${heavySeg}).`);
    }
  }
  if (cmdEntries.some((e) => shellWritesStateFiles(e.command, roleEntry, { cwd: e.cwd, repoRoot: state.repoRoot, swarmDir: state.swarmDir }))) {
    return deny("[Law #2] Shell command appears to modify Orchestrator-only swarm state files.");
  }
  const laneHit = relaxPaused
    ? pausedLaneHit(ctx, state, roleEntry)
    : checkLaneEdits(ctx.editPaths, state, roleEntry);
  if (laneHit) {
    return deny(laneHit);
  }
  if (!relaxPaused) {
    const roleCmdHit = checkRoleCommands(ctx.commands, roleEntry, state);
    if (roleCmdHit) {
      return deny(roleCmdHit);
    }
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
