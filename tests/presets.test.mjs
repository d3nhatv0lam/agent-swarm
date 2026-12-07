import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { detectPresetNames, loadPresets, resolvePresetConfig } from "../scripts/detect-presets.mjs";
import { loadState } from "../scripts/lib/state.mjs";

const cli = fileURLToPath(new URL("../scripts/detect-presets.mjs", import.meta.url));

function makeRepo(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-preset-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return root;
}

test("all 6 built-in presets follow D5 schema with valid regular expressions", () => {
  const presets = loadPresets();
  assert.deepEqual([...presets.keys()].sort(), ["dotnet", "go", "jvm", "node", "python", "rust"]);
  for (const preset of presets.values()) {
    assert.equal(typeof preset.serialize, "boolean");
    assert.ok(Array.isArray(preset.heavyPatterns) && preset.heavyPatterns.length > 0, preset.name);
    assert.ok(Array.isArray(preset.uiGlobs), preset.name);
    assert.equal(typeof preset.safeFlags, "object");
    for (const pat of preset.heavyPatterns) {
      assert.doesNotThrow(() => new RegExp(pat, "i"), `${preset.name}: ${pat}`);
    }
  }
});

test("detects each single ecosystem and ignores embedded .agents/plugins files", (t) => {
  const cases = [
    [{ "App.sln": "", "src/Api/Api.csproj": "", ".agents/plugins/agent-swarm/package.json": "{}" }, ["dotnet"]],
    [{ "package.json": "{}" }, ["node"]],
    [{ "pyproject.toml": "" }, ["python"]],
    [{ "Cargo.toml": "" }, ["rust"]],
    [{ "go.mod": "" }, ["go"]],
    [{ "build.gradle.kts": "" }, ["jvm"]],
    [{ "README.md": "empty" }, []]
  ];
  for (const [files, expected] of cases) {
    const root = makeRepo(t, files);
    assert.deepEqual(detectPresetNames(root), expected);
  }
});

test("merges polyglot repos and respects swarm.config.json overrides", (t) => {
  const root = makeRepo(t, {
    "CTU.sln": "",
    "src/Web/Web.csproj": "",
    "frontend/package.json": "{}"
  });
  const merged = resolvePresetConfig(root);
  assert.deepEqual(merged.presets, ["dotnet", "node"]);
  assert.equal(merged.serialize, true);
  assert.ok(merged.heavyPatterns.some((p) => p.includes("dotnet")));
  assert.ok(merged.heavyPatterns.some((p) => p.includes("npm")));
  assert.ok(merged.uiGlobs.includes("**/*.razor"));
  assert.ok(merged.uiGlobs.includes("**/*.tsx"));
  assert.ok(merged.safeFlags.dotnet && merged.safeFlags.node);

  const custom = resolvePresetConfig(root, {
    presets: ["dotnet"],
    extraHeavyPatterns: ["\\bcustom-bench\\b"],
    serialize: false
  });
  assert.deepEqual(custom.presets, ["dotnet"]);
  assert.equal(custom.serialize, false);
  assert.ok(custom.heavyPatterns.includes("\\bcustom-bench\\b"));
});

test("CLI --write creates .swarm/swarm.config.json and loadState reads active presets", (t) => {
  const root = makeRepo(t, {
    "Cargo.toml": "",
    ".swarm/SHARED_MEMORY.md": "- **Status:** `ACTIVE`\n",
    ".swarm/swarm.config.json": JSON.stringify({ models: { TIER_3_FAST_CHEAP: "custom" } })
  });
  const r = spawnSync(process.execPath, ["--throw-deprecation", cli, "--repo", root, "--write"], { encoding: "utf8" });
  assert.equal(r.status, 0);
  const written = JSON.parse(fs.readFileSync(path.join(root, ".swarm", "swarm.config.json"), "utf8"));
  assert.deepEqual(written.presets, ["rust"]);
  assert.equal(written.models.TIER_3_FAST_CHEAP, "custom");

  const state = loadState(root, { env: {} });
  assert.deepEqual(state.presets.presets, ["rust"]);
  assert.equal(state.presets.serialize, true);

  const edited = { ...written, presets: ["rust", "node"] };
  fs.writeFileSync(path.join(root, ".swarm", "swarm.config.json"), JSON.stringify(edited));
  const afterEdit = loadState(root, { env: {} });
  assert.ok(afterEdit.presets.heavyPatterns.some((p) => p.includes("npm")), "hand-editing presets picks up node patterns");
});
