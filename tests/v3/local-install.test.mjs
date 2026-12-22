import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { installBundle } from "../../scripts/install.mjs";
import { inspect } from "../../scripts/lib/hook-rules.mjs";
import { REPO_ROOT, gitRun, makeTempDir, makeTempRepo } from "./helpers.mjs";

test("the shell guard protects a bundle under the home directory in every spelling", () => {
  const root = `${os.homedir().replaceAll("\\", "/")}/.agent-swarm/p-1`;
  const groups = (command) => inspect(command, { repoRoot: "/r", protectedRoots: [root], cwd: "/r" }).hits.map((h) => h.group);
  for (const cmd of ["echo x >> ~/.agent-swarm/p-1/models.json", "rm -rf $HOME/.agent-swarm/p-1/", "rm -rf ${HOME}/.agent-swarm/p-1/scripts", "cd ~/.agent-swarm/p-1 && echo x > models.json", `rm ${root}/models.json`]) {
    assert.deepEqual(groups(cmd), ["bundle"], cmd);
  }
  for (const cmd of ["echo x > ~/.agent-swarm/p-10/a", "echo x > ~/notes", "cd ~/work && echo x > a", "cat ~/.agent-swarm/p-1/models.json"]) assert.deepEqual(groups(cmd), [], cmd);
});

test("the shell guard covers parent folders and Windows paths", () => {
  const groups = (command, root) => inspect(command, { repoRoot: "/r", protectedRoots: [root], cwd: "/r" }).hits.map((h) => h.group);
  const root = `${os.homedir()}/.agent-swarm/p-1`;
  for (const cmd of ["rm -rf ~/.agent-swarm", "rm -rf ~/.agent-swarm/*"]) assert.deepEqual(groups(cmd, root), ["bundle"], cmd);
  for (const cmd of ["rm -rf ~/.agent-swarm-old", "mv a ~/", "mkdir -p ~/.agent-swarm"]) assert.deepEqual(groups(cmd, root), [], cmd);
  const win = "c:\\users\\me\\.agent-swarm\\p-1";
  for (const cmd of ["echo x > C:/Users/Me/.agent-swarm/p-1/models.json", "cd C:/Users/Me/.agent-swarm/p-1 && echo x > models.json"]) assert.deepEqual(groups(cmd, win), ["bundle"], cmd);
  assert.deepEqual(groups("echo x > C:/Users/Me/.agent-swarm/p-10/a", win), []);
});

test("a default local install can start a run, and its hook still guards after cd", (t) => {
  const { repoRoot, planRelDir } = makeTempRepo(t);
  const homeDir = makeTempDir(t);
  // A copy, because installing from the live repo is refused while it has an active run.
  const sourceRoot = makeTempDir(t);
  for (const item of ["plugin.json", "hooks.json", "models.json", "agents", "rules", "scripts", "spec", "skills"]) {
    fs.cpSync(path.join(REPO_ROOT, item), path.join(sourceRoot, item), { recursive: true });
  }
  const res = installBundle({ sourceRoot, projectRoot: repoRoot, homeDir, target: "local", harnesses: ["claude", "codex"] });
  assert.equal(res.ok, true, res.error);
  gitRun(repoRoot, ["add", "-A"]);
  gitRun(repoRoot, ["commit", "-qm", "install"]);

  const start = spawnSync(process.execPath, [path.join(res.dest, "scripts", "swarm.mjs"), "start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot, encoding: "utf8" });
  assert.equal(start.status, 0, start.stdout);

  // Harnesses run hooks in the session's current directory.
  const cwd = path.join(repoRoot, "src");
  const payload = { hook_event_name: "PreToolUse", session_id: "s", cwd, tool_name: "Bash", tool_input: { command: "git push" } };
  const hook = (file) => {
    const { command } = JSON.parse(fs.readFileSync(path.join(repoRoot, file), "utf8")).hooks.PreToolUse[0].hooks[0];
    return spawnSync(command, { shell: true, cwd, encoding: "utf8", input: JSON.stringify(payload), env: { ...process.env, CLAUDE_PROJECT_DIR: repoRoot } });
  };
  assert.match(hook(".claude/settings.json").stdout, /"permissionDecision":"deny"/);
  assert.equal(hook(".codex/hooks.json").status, 2);
});
