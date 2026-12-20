import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { runInstallCli } from "../../scripts/install.mjs";
import { SwarmError } from "../../scripts/lib/cmd/common.mjs";
import { dispatchFor, loadModels, pickEntry } from "../../scripts/lib/models.mjs";
import { writeShim } from "../../scripts/lib/shim.mjs";
import { BUNDLE_ITEMS } from "../../scripts/self-update.mjs";
import { REPO_ROOT, makeTempDir } from "./helpers.mjs";

function makeSourceBundle(t) {
  const root = makeTempDir(t, "swarm-inst-src-");
  for (const item of BUNDLE_ITEMS) {
    fs.cpSync(path.join(REPO_ROOT, item), path.join(root, item), { recursive: true });
  }
  return root;
}

function makeTempBundleWithModels(t, modelsObj) {
  const dir = makeTempDir(t, "swarm-models-bundle-");
  fs.cpSync(path.join(REPO_ROOT, "scripts", "schemas"), path.join(dir, "scripts", "schemas"), {
    recursive: true
  });
  if (modelsObj !== null) {
    fs.writeFileSync(path.join(dir, "models.json"), JSON.stringify(modelsObj, null, 2), "utf8");
  }
  return dir;
}

async function captureInstall(argv, opts = {}) {
  let stdout = "";
  let stderr = "";
  const exitCode = await runInstallCli(argv, {
    stdout: { write: (s) => { stdout += String(s); } },
    stderr: { write: (s) => { stderr += String(s); } },
    isTTY: false,
    ...opts
  });
  return { exitCode, stdout, stderr };
}

describe("AC-8 / TC-01, TC-06, TC-09: models.mjs, dispatchFor, writeShim, and install --shim-dir", () => {
  test("AC-8 / TC-01: loadModels validates v3 keys and rejects empty weights.normal or invalid schema", (t) => {
    const models = loadModels(REPO_ROOT);
    assert.ok(Array.isArray(models.weights.light) && models.weights.light.length >= 1);
    assert.ok(Array.isArray(models.weights.normal) && models.weights.normal.length >= 1);
    assert.ok(Array.isArray(models.weights.heavy) && models.weights.heavy.length >= 1);
    assert.ok(Array.isArray(models.reviewer) && models.reviewer.length >= 1);
    assert.ok(Array.isArray(models.orchestrator) && models.orchestrator.length >= 1);

    // Empty weights.normal -> E_MODELS_INVALID
    const emptyNormalBundle = makeTempBundleWithModels(t, {
      schema: "d3n-swarm/models@1",
      weights: {
        light: [{ model: "claude:test-light", effort: "low" }],
        normal: [],
        heavy: [{ model: "claude:test-heavy", effort: "high" }]
      },
      reviewer: [{ model: "claude:test-rev", effort: "high" }],
      orchestrator: [{ model: "claude:test-orch" }]
    });
    assert.throws(
      () => loadModels(emptyNormalBundle),
      (err) => err instanceof SwarmError && err.code === "E_MODELS_INVALID"
    );

    // Missing models.json -> E_MODELS_INVALID
    const missingBundle = makeTempBundleWithModels(t, null);
    assert.throws(
      () => loadModels(missingBundle),
      (err) => err instanceof SwarmError && err.code === "E_MODELS_INVALID"
    );
  });

  test("AC-8: pickEntry matches model with optional effort", () => {
    const list = [
      { model: "agy:test-model-a", effort: "medium" },
      { model: "agy:test-model-a", effort: "high" },
      { model: "claude:test-model-b", effort: "low" }
    ];

    assert.deepEqual(pickEntry(list, "agy:test-model-a"), { model: "agy:test-model-a", effort: "medium" });
    assert.deepEqual(pickEntry(list, "agy:test-model-a", "high"), { model: "agy:test-model-a", effort: "high" });
    assert.equal(pickEntry(list, "agy:test-model-a", "low"), null);
    assert.equal(pickEntry(list, "claude:test-missing"), null);
  });

  test("AC-8 / TC-09: dispatchFor maps all 4 harnesses with and without effort and agySubagent", () => {
    // agy with effort, no agySubagent
    assert.deepEqual(dispatchFor({ model: "agy:test-model-a", effort: "high" }), {
      harness: "agy",
      cliArgs: ["--model", "test-model-a", "--effort", "high"],
      subagentModel: null,
      subagentModelNote: "unverified, advisory output only"
    });

    // agy without effort
    assert.deepEqual(dispatchFor({ model: "agy:test-orch-a" }), {
      harness: "agy",
      cliArgs: ["--model", "test-orch-a"],
      subagentModel: null,
      subagentModelNote: "unverified, advisory output only"
    });

    // agy with agySubagent advisory lookup
    assert.deepEqual(
      dispatchFor(
        { model: "agy:test-model-a", effort: "medium" },
        { agySubagent: { "test-model-a": "test-subagent-alias" } }
      ),
      {
        harness: "agy",
        cliArgs: ["--model", "test-model-a", "--effort", "medium"],
        subagentModel: "test-subagent-alias",
        subagentModelNote: "unverified, advisory output only"
      }
    );

    // claude with and without effort
    assert.deepEqual(dispatchFor({ model: "claude:test-rev-a", effort: "high" }), {
      harness: "claude",
      agentModel: "test-rev-a",
      effort: "high"
    });
    assert.deepEqual(dispatchFor({ model: "claude:test-rev-a" }), {
      harness: "claude",
      agentModel: "test-rev-a",
      effort: null
    });

    // codex with and without effort
    assert.deepEqual(dispatchFor({ model: "codex:test-model-a", effort: "medium" }), {
      harness: "codex",
      model: "test-model-a",
      effort: "medium"
    });
    assert.deepEqual(dispatchFor({ model: "codex:test-model-a" }), {
      harness: "codex",
      model: "test-model-a",
      effort: null
    });

    // generic with and without effort
    assert.deepEqual(dispatchFor({ model: "generic:custom-1" }), {
      harness: "generic",
      model: "custom-1"
    });
    assert.deepEqual(dispatchFor({ model: "generic:custom-1", effort: "low" }), {
      harness: "generic",
      model: "custom-1"
    });
  });

  test("AC-8: writeShim creates POSIX and win32 shims, is idempotent, and rejects foreign files with E_SHIM_FOREIGN", (t) => {
    // 1. POSIX
    {
      const binDir = makeTempDir(t, "swarm-shim-posix-");
      const bundleRoot = "/opt/agent-swarm";
      const expectedPath = path.join(binDir, "d3n-swarm");
      const expectedContent =
        "#!/bin/sh\n" +
        "# d3n-swarm shim (agent-swarm)\n" +
        'exec node "/opt/agent-swarm/scripts/swarm.mjs" "$@"\n';

      const written = writeShim({ binDir, bundleRoot, platform: "linux" });
      assert.equal(path.resolve(written), path.resolve(expectedPath));
      assert.equal(fs.readFileSync(expectedPath, "utf8"), expectedContent);
      if (process.platform !== "win32") {
        assert.equal(fs.statSync(expectedPath).mode & 0o777, 0o755);
      }

      // Idempotent on identical file (verify no write on second call via stubbed fs)
      let wroteAgain = false;
      const noWriteFs = {
        ...fs,
        writeFileSync() {
          wroteAgain = true;
        }
      };
      const second = writeShim({ binDir, bundleRoot, platform: "linux", fs: noWriteFs });
      assert.equal(path.resolve(second), path.resolve(expectedPath));
      assert.equal(wroteAgain, false);

      // Foreign POSIX file -> E_SHIM_FOREIGN, untouched
      const foreignBin = makeTempDir(t, "swarm-shim-foreign-");
      const foreignPath = path.join(foreignBin, "d3n-swarm");
      const foreignContent = "#!/bin/sh\n# someone else's binary\necho hi\n";
      fs.writeFileSync(foreignPath, foreignContent, "utf8");
      assert.throws(
        () => writeShim({ binDir: foreignBin, bundleRoot, platform: "linux" }),
        (err) => err instanceof SwarmError && err.code === "E_SHIM_FOREIGN"
      );
      assert.equal(fs.readFileSync(foreignPath, "utf8"), foreignContent);
    }

    // 2. win32
    {
      const binDir = makeTempDir(t, "swarm-shim-win32-");
      const bundleRoot = "C:\\swarm-bundle";
      const expectedPath = path.join(binDir, "d3n-swarm.cmd");
      const expectedContent =
        "@echo off\r\n" +
        "REM d3n-swarm shim (agent-swarm)\r\n" +
        'node "C:\\swarm-bundle\\scripts\\swarm.mjs" %*\r\n';

      const written = writeShim({ binDir, bundleRoot, platform: "win32" });
      assert.equal(path.resolve(written), path.resolve(expectedPath));
      assert.equal(fs.readFileSync(expectedPath, "utf8"), expectedContent);

      // Foreign win32 file -> E_SHIM_FOREIGN, untouched
      const foreignBin = makeTempDir(t, "swarm-shim-win32-foreign-");
      const foreignPath = path.join(foreignBin, "d3n-swarm.cmd");
      const foreignContent = "@echo off\r\nREM not ours\r\n";
      fs.writeFileSync(foreignPath, foreignContent, "utf8");
      assert.throws(
        () => writeShim({ binDir: foreignBin, bundleRoot, platform: "win32" }),
        (err) => err instanceof SwarmError && err.code === "E_SHIM_FOREIGN"
      );
      assert.equal(fs.readFileSync(foreignPath, "utf8"), foreignContent);
    }
  });

  test("AC-8 / TC-06: install.mjs --shim-dir writes shim, adds shim key to --json, refuses foreign with exit 2, and leaves default JSON keys unchanged", async (t) => {
    const homeDir = makeTempDir(t, "swarm-inst-home-");
    const sourceRoot = makeSourceBundle(t);

    // 1. Without --shim-dir: JSON output has NO shim key
    const proj1 = makeTempDir(t, "swarm-inst-p1-");
    const dest1 = path.join(makeTempDir(t, "swarm-inst-d1-"), "bundle");
    const noShim = await captureInstall(
      ["--local", "--source", sourceRoot, "--project", proj1, "--dest", dest1, "--harness", "generic", "--json", "-y"],
      { cwd: proj1, homeDir }
    );
    assert.equal(noShim.exitCode, 0, noShim.stderr || noShim.stdout);
    const json1 = JSON.parse(noShim.stdout);
    assert.equal(json1.ok, true);
    assert.equal(Object.hasOwn(json1, "shim"), false);

    // 2. With --shim-dir: writes shim and adds shim key to --json
    const proj2 = makeTempDir(t, "swarm-inst-p2-");
    const dest2 = path.join(makeTempDir(t, "swarm-inst-d2-"), "bundle");
    const binDir = makeTempDir(t, "swarm-inst-bin-");
    const withShim = await captureInstall(
      [
        "--local",
        "--source",
        sourceRoot,
        "--project",
        proj2,
        "--dest",
        dest2,
        "--harness",
        "generic",
        "--shim-dir",
        binDir,
        "--json",
        "-y"
      ],
      { cwd: proj2, homeDir }
    );
    assert.equal(withShim.exitCode, 0, withShim.stderr || withShim.stdout);
    const json2 = JSON.parse(withShim.stdout);
    assert.equal(json2.ok, true);
    const expectedShimName = process.platform === "win32" ? "d3n-swarm.cmd" : "d3n-swarm";
    const expectedShimPath = path.join(binDir, expectedShimName);
    assert.equal(path.resolve(json2.shim), path.resolve(expectedShimPath));
    assert.equal(fs.existsSync(expectedShimPath), true);
    assert.match(fs.readFileSync(expectedShimPath, "utf8"), /d3n-swarm shim \(agent-swarm\)/);

    // Keys without --shim-dir vs with --shim-dir differ ONLY by the "shim" key
    const keys1 = Object.keys(json1).sort();
    const keys2WithoutShim = Object.keys(json2).filter((k) => k !== "shim").sort();
    assert.deepEqual(keys2WithoutShim, keys1);

    // 3. With --shim-dir over a foreign file: exits 2 with exact stderr message and leaves file untouched
    const proj3 = makeTempDir(t, "swarm-inst-p3-");
    const dest3 = path.join(makeTempDir(t, "swarm-inst-d3-"), "bundle");
    const foreignBin = makeTempDir(t, "swarm-inst-foreign-bin-");
    const foreignPath = path.join(foreignBin, expectedShimName);
    const foreignText = "#!/bin/sh\n# foreign tool\n";
    fs.writeFileSync(foreignPath, foreignText, "utf8");

    const foreignRes = await captureInstall(
      [
        "--local",
        "--source",
        sourceRoot,
        "--project",
        proj3,
        "--dest",
        dest3,
        "--harness",
        "generic",
        "--shim-dir",
        foreignBin,
        "-y"
      ],
      { cwd: proj3, homeDir }
    );
    assert.equal(foreignRes.exitCode, 2, `expected exit 2, got ${foreignRes.exitCode}: ${foreignRes.stdout} ${foreignRes.stderr}`);
    assert.ok(
      foreignRes.stderr.includes(`shim: refusing to overwrite foreign ${foreignPath}`),
      `unexpected stderr: ${foreignRes.stderr}`
    );
    assert.equal(fs.readFileSync(foreignPath, "utf8"), foreignText);
  });
});
