// Builds one case as the repo that a reviewer sees: the base is committed, the change is not.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const CASES_DIR = fileURLToPath(new URL("./cases", import.meta.url));
export const CASE_IDS = fs.readdirSync(CASES_DIR).sort();
const TEST_CMD = ["node", "--test"];

export function exec(cwd, [cmd, ...args]) {
  // Without this variable, a nested `node --test` reports to the outer runner instead of printing.
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const res = spawnSync(cmd, args, { cwd, env, encoding: "utf8" });
  if (res.error) throw res.error;
  return { status: res.status, output: res.stdout + res.stderr };
}

export const runTests = (repo) => exec(repo, TEST_CMD);

export function git(repo, ...args) {
  const id = ["-c", "user.name=dev", "-c", "user.email=dev@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"];
  const res = exec(repo, ["git", ...id, ...args]);
  if (res.status !== 0) throw new Error(`git ${args[0]} failed: ${res.output}`);
  return res.output.trim();
}

/** Returns the base commit. Throws when the case's own tests are red. */
export function buildCase(caseId, repo) {
  fs.cpSync(path.join(CASES_DIR, caseId, "base"), repo, { recursive: true });
  fs.writeFileSync(path.join(repo, "package.json"), `${JSON.stringify({ name: "app", private: true, type: "module", scripts: { test: "node --test" } }, null, 2)}\n`);
  fs.writeFileSync(path.join(repo, ".gitignore"), ".swarm/\n");
  git(repo, "init", "-q", "-b", "feat/work");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "chore: base");
  const base = git(repo, "rev-parse", "HEAD");
  fs.cpSync(path.join(CASES_DIR, caseId, "change"), repo, { recursive: true });

  const { status, output } = runTests(repo);
  if (status !== 0) throw new Error(`${caseId}: the tests of the change are red\n${output}`);
  const current = path.join(repo, ".swarm", "current");
  fs.mkdirSync(path.join(current, "orchestrator"), { recursive: true });
  fs.mkdirSync(path.join(current, "reviews"));
  fs.writeFileSync(path.join(current, "orchestrator", "verify-green.log"), output);
  fs.writeFileSync(path.join(current, "run.json"), `${JSON.stringify({ planDir: "docs", base, status: "ACTIVE", verifyCmd: TEST_CMD, verify: { ok: true, exit: 0 } }, null, 2)}\n`);
  return base;
}
