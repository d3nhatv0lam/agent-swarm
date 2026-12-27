/**
 * spec/config.example.jsonc (docs/specs/2026-12-27-project-init/contracts.md, C-07).
 * Plan 02-init: TC-13, AC-9.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { installBundle } from "../../scripts/install.mjs";
import { DEFAULT_RETRIES } from "../../scripts/lib/cmd/common.mjs";
import { DEFAULT_TEST_GLOBS } from "../../scripts/lib/plancheck.mjs";
import { configErrors, loadSchemas } from "../../scripts/lib/schema.mjs";
import { defaultWorktreeRoot, protectedBranchSet } from "../../scripts/lib/worktree.mjs";
import { BUNDLE_ITEMS } from "../../scripts/self-update.mjs";
import { REPO_ROOT, gitRun, makeTempDir } from "./helpers.mjs";

const FILE = path.join(REPO_ROOT, "spec", "config.example.jsonc");
const lines = () => fs.readFileSync(FILE, "utf8").split(/\r?\n/);
const isComment = (line) => /^\s*\/\//.test(line);
const parsed = () => JSON.parse(lines().filter((l) => !isComment(l)).join("\n"));
const schema = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "scripts", "schemas", "config.schema.json"), "utf8"));

/** Every property of the schema at every depth, as a list of names. */
function keyPaths(node, at = []) {
  return Object.entries(node.properties ?? {}).flatMap(([key, child]) => [[...at, key], ...keyPaths(child, [...at, key])]);
}

test("the first line says that nothing reads the file and that init replaces it", () => {
  const [first] = lines();
  assert.ok(isComment(first), first);
  assert.match(first, /read/i);
  assert.match(first, /init/);
  assert.match(first, /replace/i);
});

test("without the comment lines it is JSON that the schema accepts", () => {
  assert.deepEqual(configErrors(parsed(), loadSchemas(REPO_ROOT)), []);
});

test("it has every key of the schema at every depth", () => {
  const value = parsed();
  const paths = keyPaths(schema);
  assert.ok(paths.length > 30, "the walk found the nested keys");
  const missing = paths.filter((keys) => keys.reduce((node, key) => node?.[key], value) === undefined).map((k) => k.join("."));
  assert.deepEqual(missing, []);
});

/** `{ "a.b": "comment text before it" }`; one key per line, each with a comment right before it. */
function commentsByKey() {
  const found = {};
  const stack = [];
  let comment = [];
  for (const line of lines()) {
    if (isComment(line)) {
      comment.push(line);
      continue;
    }
    if (!line.trim()) continue;
    const key = /^\s*"([^"]+)"\s*:/.exec(line)?.[1];
    const outside = line.replace(/"(?:[^"\\]|\\.)*"\s*:?/g, (s) => (s.endsWith(":") ? "KEY:" : "S"));
    assert.equal((outside.match(/KEY:/g) ?? []).length, key === undefined ? 0 : 1, `one key per line: ${line}`);
    const indent = line.length - line.trimStart().length;
    while (stack.length && stack.at(-1).indent >= indent) stack.pop();
    if (key !== undefined) {
      const name = [...stack.map((s) => s.key), key].join(".");
      assert.ok(comment.length > 0, `no comment before ${name}`);
      found[name] = comment.join("\n");
      stack.push({ key, indent });
    }
    comment = [];
  }
  return found;
}

test("each key has a comment before it", () => {
  const found = commentsByKey();
  assert.deepEqual(keyPaths(schema).map((k) => k.join(".")).filter((name) => !found[name]), []);
});

test("the comments give the allowed values and the defaults of the code", () => {
  const found = commentsByKey();
  for (const [key, words] of [
    ["verify.test", ["npm"]],
    ["verify.timeoutSec", ["900"]],
    ["defaultBranch", ["main"]],
    ["autonomy", ["manual", "auto", "full"]],
    ["testGlobs", ["tests/**", "**/*.test.*", "**/*.spec.*"]],
    ["publish.mode", ["pr-only", "allow"]],
    ["publish.protectedBranches", ["main", "master"]],
    ["finish.level", ["draft-pr", "merge", "release"]],
    ["finish.mergeMethod", ["squash", "merge", "rebase"]],
    ["retries.maxAttempts", ["2"]],
    ["retries.maxReopens", ["2"]],
    ["retries.maxReviewStarts", ["3"]],
    ["retries.maxQuotaRetries", ["6"]],
    ["worktree.bootstrapTimeoutSec", ["300"]]
  ]) {
    for (const word of words) assert.ok(found[key]?.includes(word), `${key}: "${word}" in ${found[key]}`);
  }
});

const schemaDefault = (key) => key.split(".").reduce((node, k) => node.properties[k], schema).default;
/** As the example writes a value: `"x"`, `900`, `["a", "b"]`. */
const written = (value) => (Array.isArray(value) ? `[${value.map((v) => JSON.stringify(v)).join(", ")}]` : JSON.stringify(value));

test("the text after Default: is the value that the code uses", () => {
  const repoName = "<name of the repo folder>";
  const primary = path.resolve("x", repoName);
  const none = ["uiGlobs", "finish.checks", "finish.release", "finish.guardedFiles", "commands", "commands.wrappers", "commands.readOnly", "worktree.bootstrap", "worktree.copyFiles", "skills",
    ...Object.keys(schema.properties.skills.properties).map((role) => `skills.${role}`),
    ...Object.keys(schema.properties.commands.properties.readOnly.properties).map((role) => `commands.readOnly.${role}`)];
  const expected = {
    ...Object.fromEntries(["verify.timeoutSec", "defaultBranch", "autonomy", "finish.level", "finish.mergeMethod", "worktree.bootstrapTimeoutSec"].map((key) => [key, written(schemaDefault(key))])),
    ...Object.fromEntries(Object.entries(DEFAULT_RETRIES).map(([key, value]) => [`retries.${key}`, written(value)])),
    ...Object.fromEntries(none.map((key) => [key, "none"])),
    testGlobs: written([...DEFAULT_TEST_GLOBS]),
    "publish.protectedBranches": written([...protectedBranchSet()]),
    "worktree.dir": path.relative(primary, defaultWorktreeRoot(primary)).split(path.sep).join("/"),
    // No constant in the code.
    "verify.test": written(["npm", "test"]),
    "publish.mode": written("pr-only")
  };
  const found = commentsByKey();
  const wrong = Object.entries(expected).flatMap(([key, value]) => {
    const text = found[key]?.replace(/\n\s*\/\/ /g, " ").split("Default: ")[1];
    // The value ends the sentence or a part of it, so 20 does not pass for 2.
    return text?.startsWith(value) && /^([.,;]( |$)|$)/.test(text.slice(value.length)) ? [] : [`${key}: expected ${value}, got ${text}`];
  });
  assert.deepEqual(wrong, []);
});

test("every key says its default, or that it is required", () => {
  const missing = Object.entries(commentsByKey()).filter(([, comment]) => !/Default: \S|Required, no default/.test(comment)).map(([key]) => key);
  assert.deepEqual(missing, []);
});

test("each key that widens rights has a Warning", () => {
  const found = commentsByKey();
  for (const key of ["autonomy", "publish.mode", "commands", "worktree", "finish", "testGlobs"]) assert.ok(found[key]?.includes("Warning"), `${key}: ${found[key]}`);
});

test("the package and the installed bundle contain it", (t) => {
  assert.equal(fs.existsSync(FILE), true);
  assert.ok(JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")).files.includes("spec"));
  const source = makeTempDir(t);
  for (const item of BUNDLE_ITEMS) fs.cpSync(path.join(REPO_ROOT, item), path.join(source, item), { recursive: true });
  const project = makeTempDir(t);
  gitRun(project, ["init", "-q"]);
  const res = installBundle({ sourceRoot: source, projectRoot: project, homeDir: makeTempDir(t), target: "local", harnesses: ["claude"] });
  assert.equal(res.ok, true, res.error);
  assert.equal(fs.readFileSync(path.join(res.dest, "spec", "config.example.jsonc"), "utf8"), fs.readFileSync(FILE, "utf8"));
});
