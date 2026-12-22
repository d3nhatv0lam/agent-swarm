import { describe, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { loadModels } from "../../scripts/lib/models.mjs";
import { budget, REPO_ROOT, makeTestFirstRepo, runHookClaude, runSwarmCli, seedRed } from "./helpers.mjs";

describe("NFR (Plan 02): v3 hook decision latency budget with role resolution (Linux p95 <= 150 ms)", () => {
  test("50 spawned hook-claude.mjs code-agent Write decisions against an ACTIVE v3 run stay <= 150 ms p95", (t) => {
    if (process.platform !== "linux") {
      t.skip("Linux-only p95 benchmark");
      return;
    }

    const { repoRoot, planRelDir } = makeTestFirstRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stderr || started.stdout);

    seedRed(repoRoot, started.json.token);
    const models = loadModels(REPO_ROOT);
    const taskStarted = runSwarmCli(
      ["task", "start", "t-1", "--model", models.weights.normal[0].model, "--token", started.json.token, "--json"],
      { cwd: repoRoot }
    );
    assert.equal(taskStarted.status, 0, taskStarted.stderr || taskStarted.stdout);

    const payload = JSON.stringify({
      session_id: "perf-root-1",
      agent_id: "perf-code-agent-1",
      agent_type: "code-agent",
      cwd: repoRoot,
      hook_event_name: "PreToolUse",
      tool_name: "Write",
      tool_input: {
        file_path: path.join(repoRoot, "src", "app.js"),
        content: "export const version = 2;\n"
      }
    });

    const samples = 50;
    const durations = [];
    for (let i = 0; i < samples; i++) {
      const t0 = performance.now();
      const res = runHookClaude(payload, { cwd: repoRoot });
      const elapsed = performance.now() - t0;
      assert.equal(res.error ?? null, null, `spawn error on iteration ${i}`);
      assert.equal(res.status, 0, `unexpected exit ${res.status} on iteration ${i}: ${res.stderr}`);
      assert.equal(res.stdout.trim(), "", `expected PASS (empty stdout) on iteration ${i}, got: ${res.stdout}`);
      durations.push(elapsed);
    }

    durations.sort((a, b) => a - b);
    const p95Index = Math.ceil(0.95 * samples) - 1;
    const p95 = durations[p95Index];
    assert.ok(
      p95 <= budget(150),
      `hook-claude.mjs code-agent p95 latency ${p95.toFixed(1)} ms exceeded ${budget(150)} ms budget (p50=${durations[24].toFixed(1)} ms, max=${durations[samples - 1].toFixed(1)} ms)`
    );
  });
});
