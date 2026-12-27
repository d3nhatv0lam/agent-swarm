/**
 * A .gitignore with its own rules for .swarm (docs/specs/2026-12-27-project-init/contracts.md, C-04).
 * Plan 01-root-fixes: TC-15, AC-8.
 */
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { installBundle } from "../../scripts/install.mjs";
import { REPO_ROOT, gitRun, makeTempDir } from "./helpers.mjs";

/** A copy, because installing from the live repo is refused while it has an active run. */
const source = makeTempDir({ after });
for (const item of ["plugin.json", "hooks.json", "models.json", "agents", "rules", "scripts", "spec", "skills"]) {
  fs.cpSync(path.join(REPO_ROOT, item), path.join(source, item), { recursive: true });
}
const home = makeTempDir({ after });

const warning = (folders) => `.gitignore has its own rules for .swarm and was left alone, but git does not ignore ${folders}`;

function project(t, gitignore, { git = true } = {}) {
  const dir = makeTempDir(t);
  if (git) gitRun(dir, ["init", "-q"]);
  fs.writeFileSync(path.join(dir, ".gitignore"), gitignore);
  const read = () => fs.readFileSync(path.join(dir, ".gitignore"), "utf8");
  const install = (over = {}) => {
    const res = installBundle({ sourceRoot: source, projectRoot: dir, homeDir: home, target: "local", harnesses: ["claude"], ...over });
    assert.equal(res.ok, true, res.error);
    return { ...res, own: (res.warnings ?? []).filter((w) => w.includes(".gitignore has its own rules")) };
  };
  return { dir, read, install };
}

test("AC-8: hasSwarmRule knows a rule for the root .swarm, plain or negated", async () => {
  const { hasSwarmRule } = await import("../../scripts/lib/gitignore.mjs");
  const rules = [".swarm", "/.swarm", "**/.swarm", ".swarm/", "/.swarm/", "**/.swarm/", ".swarm*", ".swarm/*", "**/.swarm/**", ".swarm/current/", "/.swarm/config.json", "!.swarm", "!.swarm/config.json", "!/.swarm/"];
  for (const rule of rules) assert.equal(hasSwarmRule(`node_modules/\r\n${rule}\r\ndist\n`), true, rule);
  const none = ["", "# .swarm/", ".swarm-worktrees/", "docs/.swarm/", ".swarmrc", "swarm/", "a.swarm"];
  for (const line of none) assert.equal(hasSwarmRule(`${line}\n`), false, line);
});

test("nextGitignore: a last line without a line break", async () => {
  const { nextGitignore } = await import("../../scripts/lib/gitignore.mjs");
  const patterns = ["node_modules/"];
  assert.equal(nextGitignore("a\n.swarm/", { patterns }), "a\n.swarm/\nnode_modules/\n");
  assert.equal(nextGitignore("a\r\n.swarm/", { patterns }), "a\r\n.swarm/\r\nnode_modules/\r\n");
  for (const text of ["a\n.swarm/", "a\r\n.swarm/"]) assert.equal(nextGitignore(text), text, JSON.stringify(text));
});

describe("AC-8 (TC-15): the installer", () => {
  for (const eol of ["\n", "\r\n"]) {
    test(`leaves the two lines that keep config.json alone, twice (${JSON.stringify(eol)})`, (t) => {
      const text = ["node_modules/", ".swarm/*", "!.swarm/config.json", ""].join(eol);
      const p = project(t, text);
      for (let i = 0; i < 2; i++) {
        const res = p.install();
        assert.equal(res.gitignoreUpdated, false);
        assert.deepEqual(res.own, []);
        assert.equal(p.read(), text);
      }
      const ignored = spawnSync("git", ["check-ignore", "--no-index", "-q", ".swarm/config.json"], { cwd: p.dir });
      assert.equal(ignored.status, 1, "git must not ignore the config");
    });
  }

  for (const [text, folders] of [
    [".swarm/current/\n", ".swarm/archive/, .swarm/auto/"],
    ["!.swarm/config.json\r\n", ".swarm/current/, .swarm/archive/, .swarm/auto/"]
  ]) {
    test(`leaves ${JSON.stringify(text)} alone and names what git does not ignore`, (t) => {
      const p = project(t, text);
      const res = p.install();
      assert.equal(p.read(), text);
      assert.equal(res.gitignoreUpdated, false);
      assert.deepEqual(res.own, [warning(folders)]);
    });
  }

  test("adds .swarm/ as before when no line is a rule for it", (t) => {
    const text = "# .swarm/\n.swarm-worktrees/\ndocs/.swarm/\n";
    const p = project(t, text);
    const res = p.install();
    assert.equal(p.read(), `${text}.swarm/\n`);
    assert.equal(res.gitignoreUpdated, true);
    assert.deepEqual(res.own, []);
  });

  test("does not warn outside a repository", (t) => {
    const p = project(t, ".swarm/current/\n", { git: false });
    assert.deepEqual(p.install().own, []);
    assert.equal(p.read(), ".swarm/current/\n");
  });

  test("does not warn for a global install", (t) => {
    const p = project(t, ".swarm/current/\n");
    assert.deepEqual(p.install({ target: "global", homeDir: makeTempDir(t) }).own, []);
  });

  test("asks about the rules, not the index: a tracked state file gives no warning", (t) => {
    const p = project(t, ".swarm/*\n");
    const file = path.join(p.dir, ".swarm", "current", "run.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{}");
    gitRun(p.dir, ["add", "-f", ".swarm/current/run.json"]);
    fs.rmSync(path.join(p.dir, ".swarm"), { recursive: true }); // a run file in the folder would refuse the install
    assert.deepEqual(p.install().own, []);
  });

  test("does not warn with --no-gitignore", (t) => {
    const p = project(t, ".swarm/current/\n");
    assert.deepEqual(p.install({ gitignore: false }).own, []);
    assert.equal(p.read(), ".swarm/current/\n");
  });
});
