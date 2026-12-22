import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { budget, makeTempRepo, runHookClaude, runSwarmCli } from "../helpers.mjs";

describe("AC-8: v3 thin-hook Bash latency budget (Linux p95 <= 150 ms, best of 3 rounds)", () => {
  test("AC-8: 50 spawned hook-claude.mjs Bash decisions against an ACTIVE v3 run stay <= 150 ms p95", (t) => {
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
      permission_mode: "default",
      tool_name: "Bash",
      tool_input: {
        command: "git status --short && npm test 2>&1 | tail -5"
      }
    });

    const samples = 50;
    const maxRounds = 3;
    const roundP95s = [];
    let bestP95 = Infinity;

    for (let round = 0; round < maxRounds; round++) {
      const durations = [];
      for (let i = 0; i < samples; i++) {
        const t0 = performance.now();
        const res = runHookClaude(payload, { cwd: repoRoot });
        const elapsed = performance.now() - t0;
        assert.equal(res.error ?? null, null, `spawn error on round ${round + 1}, iteration ${i}`);
        assert.equal(res.status, 0, `unexpected exit ${res.status} on round ${round + 1}, iteration ${i}: ${res.stderr}`);
        durations.push(elapsed);
      }

      durations.sort((a, b) => a - b);
      const p95Index = Math.ceil(0.95 * samples) - 1;
      const p95 = durations[p95Index];
      roundP95s.push(p95);
      if (p95 < bestP95) bestP95 = p95;
      if (bestP95 <= budget(150)) break;
    }

    assert.ok(
      bestP95 <= budget(150),
      `hook-claude.mjs Bash p95 latency ${bestP95.toFixed(1)} ms exceeded ${budget(150)} ms budget (rounds: ${roundP95s.map((v) => `${v.toFixed(1)} ms`).join(", ")})`
    );
  });
});
