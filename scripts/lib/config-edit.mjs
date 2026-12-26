/** Decides an agent's file-tool edit of the repo config: "ask" the human, or "deny" with what to do instead. */
import fs from "node:fs";
import path from "node:path";
import { MAX_FILE_BYTES } from "./errors.mjs";
import { configErrors, loadSchemas, primaryConfigFileForLinkedWorktree, readConfig } from "./schema.mjs";
import { listWorktrees } from "./worktree.mjs";

const MAX_SUMMARY = 4000; // a cut question could hide the setting that matters
const PASTE = "print the full new JSON and ask the user to paste it into the file";
// Every key either loosens a limit or runs a command, so the prompt says what each one controls.
const CONTROLS = {
  publish: "what agents may push or publish", defaultBranch: "which branch is protected", verify: "runs a command", worktree: "runs a command and copies files",
  models: "which models build and review", commands: "which commands the hook lets through", retries: "retry limits", testGlobs: "who may edit tests", uiGlobs: "when a ui review is required",
  autonomy: "whether agents commit, merge groups, push the feature branch and open a draft PR without asking; full is for runs without a human: it also counts publish.mode allow as pr-only, and only d3n-swarm finish merges and releases",
  finish: "how far d3n-swarm finish goes with autonomy full: level merge merges the PR after the named checks are green, level release then also runs the release commands; guardedFiles stop it at the draft PR when they changed",
  skills: "which instructions each role follows"
};

/** File content after the edits, or null when it cannot be known. */
function contentAfter(changes, before, harness) {
  let text = before;
  for (const change of changes) {
    if (change.full) {
      text = change.content;
      continue;
    }
    if (!change.hunks?.length) return null;
    // Several agy edits apply to the original text at once, so each target must be there.
    if (change.simultaneous && change.hunks.some((h) => !h.oldText || !text?.includes(h.oldText))) return null;
    for (const { oldText, newText, replaceAll, startLine, endLine } of change.hunks) {
      if (startLine !== undefined || endLine !== undefined || typeof oldText !== "string") return null;
      if (oldText === "" && text === null) {
        text = newText; // Claude Code creates a file this way
        continue;
      }
      const parts = oldText === "" || text === null ? [] : text.split(oldText);
      // agy does not say whether it replaces one match or all, so there the text must be unique.
      if (parts.length < 2 || (parts.length > 2 && (!replaceAll || harness === "agy"))) return null;
      text = parts.join(newText);
    }
  }
  return text;
}

export const show = (v) => (v === undefined ? "(none)" : JSON.stringify(v).replace(/[\p{C}\p{Zl}\p{Zp}]/gu, (c) => `\\u{${c.codePointAt(0).toString(16)}}`));
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

const own = (o, k) => (o && Object.hasOwn(o, k) ? o[k] : undefined); // a key may be named "constructor"

/** Every changed setting as `publish.mode "pr-only" -> "allow"`. */
export function changesBetween(a, b, at) {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  if (!isObject(a ?? {}) || !isObject(b ?? {}) || (a === undefined && b === undefined)) return [`${at} ${show(a)} -> ${show(b)}`];
  return Object.keys({ ...a, ...b }).flatMap((k) => changesBetween(own(a, k), own(b, k), `${at}.${k}`));
}

/** A linked worktree with a run and no config of its own: it reads this file. */
function dependentRun({ repoRoot, currentDir, configFile }) {
  if (primaryConfigFileForLinkedWorktree({ repoRoot, configFile })) return null; // only the primary checkout's config is shared
  const inTree = (tree, p) => path.join(tree, path.relative(repoRoot, p));
  return listWorktrees(repoRoot).map((w) => w.path).find((tree) => fs.existsSync(inTree(tree, currentDir)) && !fs.existsSync(inTree(tree, configFile))) ?? null;
}

/**
 * @param {object[]} changes ctx.fileChanges entries for the config file
 * @param {{paths: object, bundleRoot: string|null, harness: string, isRoot: boolean, canAsk: boolean}} ctx
 */
export function configEditDecision(changes, { paths, bundleRoot, harness, isRoot, canAsk }) {
  const deny = (why) => ({ verdict: "deny", reason: `[E_STATE_WRITE] [R-021] ${paths.configFile}: ${why}` });
  if (!isRoot) return deny("only the main session may propose a config change; report it instead");
  if (fs.existsSync(paths.currentDir)) return deny(`the config cannot change through an agent during a run; wait until it is closed, or ${PASTE}`);
  try {
    const tree = dependentRun(paths);
    if (tree) return deny(`a run in ${tree} uses this config; wait until it is closed, or ${PASTE}`);
    const file = fs.lstatSync(paths.configFile, { throwIfNoEntry: false });
    if (file && !file.isFile()) return deny("not a regular file; the user must fix it");
    const text = contentAfter(changes, file ? fs.readFileSync(paths.configFile, "utf8") : null, harness);
    if (typeof text !== "string") return deny("the result of this edit cannot be computed; write the whole file with the Write tool");
    if (Buffer.byteLength(text) > MAX_FILE_BYTES) return deny("the new content is too large");
    let next;
    try {
      next = JSON.parse(text);
    } catch {
      return deny("the new content is not valid JSON");
    }
    const opts = bundleRoot ? { bundleRoot } : {};
    const errors = configErrors(next, loadSchemas(bundleRoot ?? undefined));
    if (errors.length > 0) return deny(`the new content is invalid: ${errors.slice(0, 5).map((e) => `${e.path} ${e.message}`).join("; ")}`);
    if (!canAsk) return deny(`this session cannot ask the human; ${PASTE}`);

    const now = readConfig(paths, opts).config ?? {};
    const changed = Object.keys({ ...now, ...next }).flatMap((k) => {
      const lines = changesBetween(now[k], next[k], k);
      return lines.length > 0 ? [`${lines.join(", ")}${CONTROLS[k] ? ` [${CONTROLS[k]}]` : ""}`] : [];
    });
    const summary = changed.join("; ") || "no setting changes";
    if (summary.length > MAX_SUMMARY) return deny(`the change is too long to show in one question; make smaller changes, or ${PASTE}`);
    return { verdict: "ask", reason: `[R-021] An agent wants to change ${paths.configFile}: ${summary}` };
  } catch (err) {
    return deny(`the edit could not be checked (${err?.message ?? "error"}); ${PASTE}`);
  }
}
