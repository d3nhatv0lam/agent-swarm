import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Only the config of the repository itself counts, not the one of the machine or of a calling git hook.
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: os.devNull
};

/** Runs git and returns what it printed. Throws when git fails. */
export function run(repo, ...args) {
  const res = spawnSync("git", args, { cwd: repo, env, encoding: "utf8" });
  if (res.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr || res.error?.message}`);
  return res.stdout.trim();
}

export function tempDir(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "app-test-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function writeFiles(repo, files) {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  }
}

function commit(repo, message) {
  run(repo, "add", "-A");
  run(repo, "commit", "-q", "-m", message);
  return run(repo, "rev-parse", "HEAD");
}

/** A new repository in `parentDir`: one commit on `main`, and `branch` checked out. */
export function makeRepo(parentDir, { branch = "feat/work", files = { "README.md": "app" } } = {}) {
  const repo = path.resolve(fs.mkdtempSync(path.join(parentDir, "repo-")));
  run(repo, "init", "-q", "-b", "main");
  run(repo, "config", "user.name", "dev");
  run(repo, "config", "user.email", "dev@example.com");
  run(repo, "config", "commit.gpgsign", "false");
  writeFiles(repo, files);
  commit(repo, "chore: first commit");
  if (branch !== "main") run(repo, "checkout", "-q", "-b", branch);
  return repo;
}

/** Commits on `branch`, which starts at `main` when it is new, and goes back to what was checked out before. */
export function commitOn(repo, branch, { write = {}, remove = [], rename = {} } = {}) {
  const head = run(repo, "rev-parse", "--symbolic-full-name", "HEAD");
  const before = head === "HEAD" ? run(repo, "rev-parse", "HEAD") : head.replace("refs/heads/", "");
  const exists = run(repo, "for-each-ref", `refs/heads/${branch}`) !== "";
  run(repo, "checkout", "-q", ...(exists ? [branch] : ["-b", branch, "refs/heads/main"]));
  for (const [from, to] of Object.entries(rename)) {
    fs.mkdirSync(path.dirname(path.join(repo, to)), { recursive: true });
    fs.renameSync(path.join(repo, from), path.join(repo, to));
  }
  for (const file of remove) fs.rmSync(path.join(repo, file));
  writeFiles(repo, write);
  const sha = commit(repo, `chore: update ${branch}`);
  run(repo, "checkout", "-q", before);
  return sha;
}

/** Everything that a refused or read-only call must leave alone. */
export function snapshot(repo) {
  return {
    head: run(repo, "rev-parse", "--symbolic-full-name", "HEAD"),
    commit: run(repo, "rev-parse", "HEAD"),
    refs: run(repo, "for-each-ref"),
    status: run(repo, "status", "--porcelain", "--untracked-files=all"),
    diff: run(repo, "diff", "HEAD"),
    worktrees: run(repo, "worktree", "list", "--porcelain"),
    merging: fs.existsSync(path.join(repo, ".git", "MERGE_HEAD"))
  };
}
