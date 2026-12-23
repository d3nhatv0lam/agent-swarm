/** Decides an agent's file-tool edit of the repo config: "ask" the human, or "deny" with what to do instead. */
import fs from "node:fs";
import path from "node:path";
import { MAX_FILE_BYTES } from "./errors.mjs";
import { configErrors, loadSchemas, readConfig } from "./schema.mjs";
import { listWorktrees } from "./worktree.mjs";

const PASTE = "print the full new JSON and ask the user to paste it into the file";
// Every key either loosens a limit or runs a command, so the prompt says what each one controls.
const CONTROLS = {
  publish: "what agents may push or publish", defaultBranch: "which branch is protected", verify: "runs a command", worktree: "runs a command and copies files",
  models: "which models build and review", commands: "which commands the hook lets through", retries: "retry limits", testGlobs: "who may edit tests", uiGlobs: "when a ui review is required"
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

/** A linked worktree with a run and no config of its own: it reads this file. */
function dependentRun({ repoRoot, currentDir, configFile }) {
  if (!fs.lstatSync(path.join(repoRoot, ".git")).isDirectory()) return null; // this is a linked worktree itself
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
    const short = (v) => (v === undefined ? "(removed)" : JSON.stringify(v).replace(/^(.{200}).+$/, "$1…"));
    const changed = Object.keys({ ...now, ...next })
      .filter((k) => JSON.stringify(now[k]) !== JSON.stringify(next[k]))
      .map((k) => `${k} ${short(next[k])}${CONTROLS[k] ? ` [${CONTROLS[k]}]` : ""}`);
    return { verdict: "ask", reason: `[R-021] An agent wants to change ${paths.configFile}: ${changed.join("; ") || "no setting changes"}` };
  } catch (err) {
    return deny(`the edit could not be checked (${err?.message ?? "error"}); ${PASTE}`);
  }
}
