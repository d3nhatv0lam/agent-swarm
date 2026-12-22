import { describe, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { budget, makeTempRepo, runHookClaude, runSwarmCli } from "./helpers.mjs";

describe("AC-9(d) / TC-12: v3 hook decision latency budget (Linux p95 <= 150 ms)", () => {
  test("50 spawned hook-claude.mjs Write decisions against an ACTIVE v3 run stay <= 150 ms p95", (t) => {
    if (process.platform !== "linux") {
      t.skip("Linux-only p95 benchmark");
      return;
    }

    const { repoRoot, planRelDir } = makeTempRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stderr || started.stdout);

    const payload = JSON.stringify({
      session_id: "perf-root-1",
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
      durations.push(elapsed);
    }

    durations.sort((a, b) => a - b);
    const p95Index = Math.ceil(0.95 * samples) - 1;
    const p95 = durations[p95Index];
    assert.ok(
      p95 <= budget(150),
      `hook-claude.mjs p95 latency ${p95.toFixed(1)} ms exceeded ${budget(150)} ms budget (p50=${durations[24].toFixed(1)} ms, max=${durations[samples - 1].toFixed(1)} ms)`
    );
  });
});
