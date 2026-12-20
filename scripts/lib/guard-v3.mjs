/**
 * v3 hook guard: protects v3 state files, archive, bundle, and hook configs,
 * and enforces active-run history, publish, dependency, and corrupt-state guards.
 */

import fs from "node:fs";
import path from "node:path";
import { HOOK_CONFIG_FILES, resolveRealPath } from "./lanes.mjs";
import {
  ALWAYS_RULES,
  PASS,
  SWARM_RULES,
  commandEntriesFor,
  findDependencyMutation,
  firstRuleHit
} from "./policy-core.mjs";
import { PROTECTED_STATE_FILES, readRun } from "./run.mjs";
import { executedText, expandShellSegments, hasShellWrite, stripLeadingEnv } from "./shell.mjs";

export const V3_HISTORY_RE =
  /^git(?:\s+(?:-[cC]\s+\S+|--[\w-]+(?:=\S+)?))*\s+(commit|rebase|reset|cherry-pick|merge|am|revert|pull|switch|checkout)(?=\s|$)/i;

const IS_WIN = process.platform === "win32";
const CD_SEG_RE = /^(?:cd|chdir|pushd|Set-Location|Push-Location|sl)\s+(?:\/d\s+)?(.+)$/i;
const REDIR_OP_RE = /^(?:&|\d*)(?:>>|>|<>)/;
const ESCAPABLE_OUTSIDE_QUOTE = new Set([" ", "\t", '"', "'", ">", "<", "|", ";", "&", "(", ")"]);

const deny = (reason) => ({ verdict: "deny", reason });

export function isRootSession(ctx, env = process.env) {
  return !ctx?.isSubagent && !env?.SWARM_ROLE;
}

function normAbs(p) {
  const resolved = resolveRealPath(p);
  return IS_WIN ? resolved.toLowerCase() : resolved;
}

function isSameOrInside(target, base) {
  if (!target || !base) return false;
  if (target === base) return true;
  const prefix = base.endsWith(path.sep) ? base : `${base}${path.sep}`;
  return target.startsWith(prefix);
}

function isStrictAncestor(candidate, child) {
  return Boolean(candidate && child && candidate !== child && isSameOrInside(child, candidate));
}

function readShellWord(src, start) {
  let i = start;
  let word = "";
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch) || ch === ">" || ch === "<" || ch === "|" || ch === ";" || ch === "&" || ch === "(" || ch === ")") {
      break;
    }
    if (ch === "'") {
      i++;
      while (i < src.length && src[i] !== "'") {
        word += src[i++];
      }
      if (i < src.length && src[i] === "'") i++;
      continue;
    }
    if (ch === '"') {
      i++;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === "\\" && i + 1 < src.length && (src[i + 1] === '"' || src[i + 1] === "\\" || src[i + 1] === "$" || src[i + 1] === "`")) {
          word += src[i + 1];
          i += 2;
          continue;
        }
        word += src[i++];
      }
      if (i < src.length && src[i] === '"') i++;
      continue;
    }
    if (ch === "\\" && i + 1 < src.length && ESCAPABLE_OUTSIDE_QUOTE.has(src[i + 1])) {
      word += src[i + 1];
      i += 2;
      continue;
    }
    word += ch;
    i++;
  }
  return { word, next: i };
}

function extractShellTargetTokens(seg) {
  const src = stripLeadingEnv(String(seg ?? "")).trim();
  const seen = new Set();
  const targets = [];
  const add = (tok) => {
    if (tok && !seen.has(tok)) {
      seen.add(tok);
      targets.push(tok);
    }
  };

  let i = 0;
  let seenCommandWord = false;
  while (i < src.length) {
    while (i < src.length && /\s/.test(src[i])) i++;
    if (i >= src.length) break;

    const rest = src.slice(i);
    const redir = REDIR_OP_RE.exec(rest);
    if (redir) {
      i += redir[0].length;
      if (src[i] === "&") {
        i++;
        while (i < src.length && /\s/.test(src[i])) i++;
        const { word, next } = readShellWord(src, i);
        if (word && !/^\d+$/.test(word) && word !== "-") add(word);
        i = next > i ? next : i + 1;
        continue;
      }
      while (i < src.length && /\s/.test(src[i])) i++;
      const { word, next } = readShellWord(src, i);
      if (word) add(word);
      i = next > i ? next : i + 1;
      continue;
    }

    const ch = src[i];
    if (ch === "<" || ch === "|" || ch === ";" || ch === "&" || ch === "(" || ch === ")") {
      i++;
      continue;
    }

    const { word, next } = readShellWord(src, i);
    if (!seenCommandWord) {
      seenCommandWord = true;
    } else if (word && !word.startsWith("-")) {
      add(word);
    }
    i = next > i ? next : i + 1;
  }

  return targets;
}

// Known shell-splitter limits (`>|` noclobber pipe split and unexpanded directory globs)
// are deferred to the P5 shell matcher rewrite.
function collectShellWriteTargets(cmdEntries, repoRoot) {
  const targets = [];
  for (const entry of cmdEntries) {
    let curCwd = entry.cwd ?? repoRoot ?? ".";
    for (const seg of expandShellSegments(entry.command)) {
      const stripped = stripLeadingEnv(seg).trim();
      const cdMatch = CD_SEG_RE.exec(stripped);
      if (cdMatch) {
        const { word } = readShellWord(cdMatch[1].trim(), 0);
        if (word && !word.startsWith("-")) {
          curCwd = path.resolve(curCwd, word);
        }
        continue;
      }
      if (!hasShellWrite(seg)) continue;
      for (const tok of extractShellTargetTokens(seg)) {
        const absReal = normAbs(path.resolve(curCwd, tok));
        targets.push({ tok, absReal });
      }
    }
  }
  return targets;
}

export function guardV3(ctx, { paths = null, bundleRoot = null, env = process.env } = {}) {
  const editPaths = Array.isArray(ctx?.editPaths) ? ctx.editPaths : [];
  const repoRoot = paths?.repoRoot ?? ctx?.repoRoot ?? null;
  const repoReal = repoRoot ? normAbs(repoRoot) : null;
  const bundleReal = bundleRoot ? normAbs(bundleRoot) : null;
  const hookConfigReals = repoReal
    ? HOOK_CONFIG_FILES.map((rel) => normAbs(path.join(repoReal, rel)))
    : [];
  const cmdEntries = Array.isArray(ctx?.commands) ? commandEntriesFor(ctx, { repoRoot }) : [];
  const shellWriteTargets = cmdEntries.length > 0 ? collectShellWriteTargets(cmdEntries, repoRoot) : [];

  const isBundleOrHookConfig = (real) =>
    (bundleReal !== null && isSameOrInside(real, bundleReal)) ||
    hookConfigReals.some((hc) => real === hc);

  // (c) Bundle & hook config files — always enforced, even when paths === null.
  for (const p of editPaths) {
    if (isBundleOrHookConfig(normAbs(p))) {
      return deny(`[E_BUNDLE_WRITE] Writing to bundle or hook config is forbidden: ${p}`);
    }
  }
  for (const { tok, absReal } of shellWriteTargets) {
    if (isBundleOrHookConfig(absReal)) {
      return deny(`[E_BUNDLE_WRITE] Shell write to bundle or hook config is forbidden: ${tok}`);
    }
  }

  // (a) & (b) Protected v3 state and archive — always enforced when paths is present.
  if (paths) {
    const swarmReal = normAbs(paths.swarmDir);
    const currentReal = normAbs(paths.currentDir);
    const archiveReal = normAbs(paths.archiveDir);
    const configReal = normAbs(paths.configFile);
    const protectedFilesReals = [
      ...PROTECTED_STATE_FILES.map((name) => normAbs(path.join(paths.currentDir, name))),
      configReal
    ];

    // (a) File-tool edits to protected v3 state or archive.
    for (const p of editPaths) {
      const real = normAbs(p);
      if (protectedFilesReals.includes(real) || isSameOrInside(real, archiveReal)) {
        return deny(`[E_STATE_WRITE] Direct edits to v3 state or archive are forbidden: ${p}`);
      }
    }

    // (b) Shell writes to protected v3 state, archive, state root, or strict ancestor of state root (excluding repoRoot).
    for (const { tok, absReal } of shellWriteTargets) {
      if (
        isSameOrInside(absReal, currentReal) ||
        isSameOrInside(absReal, archiveReal) ||
        protectedFilesReals.includes(absReal) ||
        absReal === swarmReal ||
        (repoReal !== null && absReal !== repoReal && isStrictAncestor(absReal, swarmReal))
      ) {
        return deny(`[E_STATE_WRITE] Shell write to v3 state is forbidden: ${tok}`);
      }
    }

    // Active-run checks (d)-(g) run only while currentDir exists.
    if (fs.existsSync(paths.currentDir)) {
      const commands = Array.isArray(ctx?.commands) ? ctx.commands : [];
      const inspected = commands.map((command) => {
        const { text, parsed } = executedText(command);
        return parsed ? text : command;
      });

      // (d) History-modifying git commands blocked for all sessions (including root).
      for (const cmd of inspected) {
        for (const seg of expandShellSegments(cmd)) {
          const stripped = stripLeadingEnv(seg).trim();
          if (V3_HISTORY_RE.test(stripped)) {
            return deny(`[E_HEAD_MOVED] History-modifying git command blocked during a run: ${stripped}`);
          }
        }
      }

      // (e) ALWAYS_RULES (ignoring publish opt-in).
      const alwaysHit = firstRuleHit(inspected, ALWAYS_RULES);
      if (alwaysHit) {
        return deny(`[E_PUBLISH_BLOCKED] ${alwaysHit}`);
      }

      // (f) SWARM_RULES and dependency mutations.
      const swarmHit = firstRuleHit(inspected, SWARM_RULES);
      if (swarmHit) {
        return deny(`[E_PUBLISH_BLOCKED] ${swarmHit}`);
      }
      const depHit = findDependencyMutation(inspected);
      if (depHit) {
        return deny(`[E_PUBLISH_BLOCKED] Dependency mutation (${depHit.ecosystem}) blocked during a run.`);
      }

      // (g) Corrupt run.json fails closed on every file-tool edit and shell write inside repoRoot.
      if (repoReal !== null) {
        const hasRepoEdit = editPaths.some((p) => isSameOrInside(normAbs(p), repoReal));
        const hasRepoShellWrite = !hasRepoEdit && shellWriteTargets.some((t) => isSameOrInside(t.absReal, repoReal));
        if (hasRepoEdit || hasRepoShellWrite) {
          try {
            readRun(paths, bundleRoot ? { bundleRoot } : {});
          } catch (err) {
            if (err?.code === "E_STATE_CORRUPT") {
              return deny(
                hasRepoEdit
                  ? "[E_STATE_CORRUPT] run.json is corrupt; writes inside repo are blocked until human aborts."
                  : "[E_STATE_CORRUPT] run.json is corrupt; shell writes inside repo are blocked until human aborts."
              );
            }
            if (err?.code !== "E_NO_RUN") {
              throw err;
            }
          }
        }
      }
    }
  }

  return PASS;
}
