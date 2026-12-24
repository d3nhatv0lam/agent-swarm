/** Windows has several names for one folder; git gives the long one, the user may be in another. */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { run } from "../../scripts/lib/cmd/start.mjs";
import { REPO_ROOT, makeCmdCtx, makeTempDir, makeTestFirstRepo, runSwarmCli } from "./helpers.mjs";

const shortName = (dir) => {
  const res = spawnSync("cmd.exe", ["/d", "/s", "/c", `"for %I in ("${dir}") do @echo %~sI"`], { encoding: "utf8", windowsVerbatimArguments: true });
  assert.equal(res.status, 0, res.stderr);
  return res.stdout.trim();
};

describe("another Windows name of the same folder", { skip: process.platform !== "win32" && "needs Windows file names" }, () => {
  for (const [name, rename] of [["in upper case", (dir) => dir.toUpperCase()], ["as a short name", shortName]]) {
    const setup = (t) => {
      const { repoRoot, planRelDir } = makeTestFirstRepo(t);
      const long = fs.realpathSync.native(repoRoot);
      const cwd = rename(long);
      assert.notEqual(cwd, long, "the fixture must have two names");
      return { long, cwd, planRelDir };
    };

    test(`start works from the repository ${name}`, (t) => {
      const { long, cwd, planRelDir } = setup(t);
      const res = runSwarmCli(["start", path.join(cwd, planRelDir), "--as", "claude", "--json"], { cwd });
      assert.equal(res.status, 0, res.stdout || res.stderr);
      const state = JSON.parse(fs.readFileSync(path.join(long, ".swarm", "current", "run.json"), "utf8"));
      assert.equal(state.planDir, planRelDir);
    });

    test(`start refuses a bundle in the repository ${name}`, async (t) => {
      const { long, cwd, planRelDir } = setup(t);
      const inside = [".swarm", "bundle"];
      fs.cpSync(path.join(REPO_ROOT, "scripts", "schemas"), path.join(long, ...inside, "scripts", "schemas"), { recursive: true });
      const { result } = await run([planRelDir, "--as", "claude", "--json"], makeCmdCtx(long, { bundleRoot: path.join(cwd, ...inside) }));
      assert.equal(result.code, "E_BUNDLE_WRITE", JSON.stringify(result));
    });

    test(`update ends in the repository ${name}`, (t) => {
      const { cwd } = setup(t);
      const home = makeTempDir(t);
      const res = spawnSync(process.execPath, [path.join(REPO_ROOT, "scripts", "swarm.mjs"), "update", "--json"], {
        cwd,
        encoding: "utf8",
        timeout: 20_000,
        env: { ...process.env, HOME: home, USERPROFILE: home }
      });
      assert.equal(res.error, undefined, "update did not end");
      assert.match(JSON.parse(res.stdout).message, /No agent-swarm installation found/);
    });
  }
});
