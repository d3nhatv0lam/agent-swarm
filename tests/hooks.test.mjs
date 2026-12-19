import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BUNDLE_ROOT, decide, render } from "../scripts/lib/run-hook.mjs";
import { computeReviewFingerprint } from "../scripts/lib/review.mjs";

const script = (h) => fileURLToPath(new URL(`../scripts/hook-${h}.mjs`, import.meta.url));

function activeRepo(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-hook-"));
  fs.mkdirSync(path.join(root, ".swarm"));
  fs.writeFileSync(path.join(root, ".swarm", "SHARED_MEMORY.md"), "- **Status:** `ACTIVE`\n");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

const payloads = {
  agy: (cwd, cmd) => ({ hookEventName: "PreToolUse", cwd, workspacePaths: [cwd], conversationId: "c", toolCall: { id: "1", name: "run_command", args: { CommandLine: cmd } } }),
  claude: (cwd, cmd) => ({ hook_event_name: "PreToolUse", cwd, session_id: "s", tool_name: "Bash", tool_input: { command: cmd } }),
  codex: (cwd, cmd) => ({ hook_event_name: "PreToolUse", cwd, session_id: "s", tool_name: "shell", tool_input: { command: ["bash", "-lc", cmd] } })
};

const exec = (h, payload, env = {}) =>
  spawnSync(process.execPath, [script(h)], { input: JSON.stringify(payload), encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: "", ...env } });

for (const h of ["agy", "claude", "codex"]) {
  test(`${h}: pass-through prints nothing and exits 0`, (t) => {
    const r = exec(h, payloads[h](activeRepo(t), "git status"));
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "");
    assert.equal(r.stderr, "");
  });
}

test("agy: deny emits decision JSON", (t) => {
  const r = exec("agy", payloads.agy(activeRepo(t), "git push"));
  assert.equal(r.status, 0);
  const out = JSON.parse(r.stdout);
  assert.equal(out.decision, "deny");
  assert.match(out.reason, /Law #5/);
});

test("claude: deny emits permissionDecision", (t) => {
  const r = exec("claude", payloads.claude(activeRepo(t), "npm publish"));
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, "deny");
});

test("codex: deny exits 2 with reason on stderr", (t) => {
  const r = exec("codex", payloads.codex(activeRepo(t), "git reset --hard"));
  assert.equal(r.status, 2);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /Law #2/);
});

test("polyglot repo denies unwrapped heavy commands across all 3 harnesses and passes run-locked", (t) => {
  const root = activeRepo(t);
  fs.writeFileSync(path.join(root, "App.sln"), "");
  fs.writeFileSync(path.join(root, "package.json"), "{}");
  for (const h of ["agy", "claude", "codex"]) {
    const rawDeny = exec(h, payloads[h](root, "dotnet test --no-build"));
    if (h === "codex") {
      assert.equal(rawDeny.status, 2, h);
      assert.match(rawDeny.stderr, /run-locked\.mjs/);
    } else {
      assert.equal(rawDeny.status, 0, h);
      assert.match(rawDeny.stdout, /run-locked\.mjs/);
    }
    const wrappedPass = exec(h, payloads[h](root, "node scripts/run-locked.mjs -- dotnet test --no-build"));
    assert.equal(wrappedPass.status, 0, h);
    assert.equal(wrappedPass.stdout, "", h);
  }
});

test("cross-harness adversarial matrix: multi-file apply_edits, apply_patch, and SWARM_ROLE env enforcement", (t) => {
  const root = activeRepo(t);
  fs.writeFileSync(
    path.join(root, ".swarm", "roles.json"),
    JSON.stringify({
      sessions: {
        "c-code": { role: "code-agent", owns: ["src/**"] },
        "c-sec": { role: "security-agent" }
      },
      roles: {
        "code-agent": { owns: ["src/**"] }
      }
    })
  );

  const agyMulti = exec("agy", {
    hookEventName: "PreToolUse",
    cwd: root,
    workspacePaths: [root],
    conversationId: "c-code",
    toolCall: {
      id: "2",
      name: "mcp_agy-fast_fast_apply_edits",
      args: { cwd: root, edits: [{ path: "src/ok.mjs" }, { path: "tests/sneak.test.mjs" }] }
    }
  });
  assert.equal(JSON.parse(agyMulti.stdout).decision, "deny");

  const agySecShell = exec("agy", {
    hookEventName: "PreToolUse",
    cwd: root,
    workspacePaths: [root],
    conversationId: "c-sec",
    toolCall: { id: "3", name: "run_command", args: { CommandLine: "git diff && rm -rf src" } }
  });
  assert.equal(JSON.parse(agySecShell.stdout).decision, "deny");

  const codexPatch = exec(
    "codex",
    {
      hook_event_name: "PreToolUse",
      cwd: root,
      session_id: "unknown-codex",
      tool_name: "apply_patch",
      tool_input: { input: "*** Begin Patch\n*** Update File: src/ok.js\n*** Update File: .swarm/roles.json\n*** End Patch" }
    },
    { SWARM_ROLE: "code-agent" }
  );
  assert.equal(codexPatch.status, 2);
  assert.match(codexPatch.stderr, /Orchestrator/);
});

test("garbage, empty and non-PreToolUse input fail open", (t) => {
  for (const input of ["", "nope"]) {
    const r = spawnSync(process.execPath, [script("agy")], { input, encoding: "utf8" });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "");
  }
  const post = { ...payloads.agy(activeRepo(t), "git push"), hookEventName: "PostToolUse" };
  assert.equal(decide("agy", JSON.stringify(post)).verdict, "pass");
});

test("real probe payloads pass through when the swarm is idle", () => {
  const lines = fs.readFileSync(new URL("./fixtures/agy/cli-probe-main-and-subagent.jsonl", import.meta.url), "utf8").trim().split("\n");
  for (const line of lines) {
    const { payload } = JSON.parse(line);
    assert.equal(decide("agy", JSON.stringify({ ...payload, cwd: os.tmpdir(), workspacePaths: [os.tmpdir()] })).verdict, "pass");
  }
});

test("bundle root resolves to the repo root and render handles unknown harness", () => {
  assert.ok(fs.existsSync(path.join(BUNDLE_ROOT, "plugin.json")));
  assert.equal(render("x", { verdict: "deny", reason: "r" }).exitCode, 0);
});

test("hooks.json references only existing scripts and never enforce-tool-policy.mjs", () => {
  const hooksJson = JSON.parse(fs.readFileSync(path.join(BUNDLE_ROOT, "hooks.json"), "utf8"));
  assert.equal(fs.existsSync(path.join(BUNDLE_ROOT, "scripts", "enforce-tool-policy.mjs")), false);
  const commands = [];
  for (const spec of Object.values(hooksJson)) {
    for (const [k, v] of Object.entries(spec)) {
      if (k === "enabled" || !Array.isArray(v)) {
        continue;
      }
      for (const item of v) {
        const list = Array.isArray(item.hooks) ? item.hooks : [item];
        for (const h of list) {
          if (typeof h.command === "string") {
            commands.push(h.command);
          }
        }
      }
    }
  }
  assert.ok(commands.length >= 5);
  for (const cmd of commands) {
    const match = cmd.match(/^node\s+(\.\/scripts\/\S+)/);
    assert.ok(match, `unexpected hook command format: ${cmd}`);
    assert.ok(fs.existsSync(path.join(BUNDLE_ROOT, match[1])), `missing script: ${match[1]}`);
  }
});

const READY_PLAN = `# Plan: hook table test

## Objective
Verify cross-harness plan readiness activation gate.

## Acceptance Criteria
- [ ] Hook blocks non-ready plans across agy, claude, codex
- [ ] Hook permits ready plans across agy, claude, codex

## Scope / Lanes
- \`scripts/lib/policy-core.mjs\`
- \`scripts/lib/normalize.mjs\`

## Contracts
- \`decide(harness, raw)\` -> \`{ verdict, reason }\`

## Test Matrix
- TC-01: table payloads per harness

## Out of Scope
Phase 4 close gate.

## Open Questions
None.
`;

test("activation gate (1.2): table tests per harness payload (agy, claude, codex)", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-hook-plan-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "docs", "plans"), { recursive: true });
  fs.mkdirSync(path.join(root, ".swarm"), { recursive: true });
  fs.writeFileSync(path.join(root, ".gitignore"), ".swarm/\n");
  fs.writeFileSync(path.join(root, "docs", "plans", "ok.md"), READY_PLAN);
  fs.writeFileSync(path.join(root, "docs", "plans", "bad.md"), "# Plan\n## Objective\nincomplete\n");
  spawnSync("git", ["init", "-q"], { cwd: root, windowsHide: true });
  spawnSync("git", ["add", "."], { cwd: root, windowsHide: true });
  spawnSync("git", ["-c", "user.name=T", "-c", "user.email=t@local", "commit", "-q", "-m", "seed"], {
    cwd: root,
    windowsHide: true
  });
  const baseSha = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8", windowsHide: true }).stdout.trim();

  const memFor = (plan, status = "ACTIVE", base = baseSha) =>
    `# Swarm Shared Memory\n> Per-repo runtime state at \`.swarm/SHARED_MEMORY.md\`.\n- **Status:** \`${status}\`\n- **Source Plan:** \`${plan}\`\n${
      base ? `- **Base Commit:** \`${base}\`\n` : ""
    }`;

  const writeCases = [
    {
      label: "agy write_file",
      harness: "agy",
      build: (plan, status, base = baseSha) => ({
        hookEventName: "PreToolUse",
        cwd: root,
        workspacePaths: [root],
        conversationId: "c-orch",
        toolCall: { name: "write_file", args: { Path: ".swarm/SHARED_MEMORY.md", Content: memFor(plan, status, base), Overwrite: true } }
      })
    },
    {
      label: "agy apply_edits create (JSON string edits)",
      harness: "agy",
      build: (plan, status, base = baseSha) => ({
        hookEventName: "PreToolUse",
        cwd: root,
        workspacePaths: [root],
        conversationId: "c-orch",
        toolCall: {
          name: "mcp_agy-fast_fast_apply_edits",
          args: { cwd: root, edits: JSON.stringify([{ path: ".swarm/SHARED_MEMORY.md", create: memFor(plan, status, base), overwrite: true }]) }
        }
      })
    },
    {
      label: "claude Write",
      harness: "claude",
      build: (plan, status, base = baseSha) => ({
        hook_event_name: "PreToolUse",
        cwd: root,
        session_id: "s-orch",
        tool_name: "Write",
        tool_input: { file_path: ".swarm/SHARED_MEMORY.md", content: memFor(plan, status, base) }
      })
    },
    {
      label: "codex apply_patch Add File",
      harness: "codex",
      build: (plan, status, base = baseSha) => ({
        hook_event_name: "PreToolUse",
        cwd: root,
        session_id: "s-orch",
        tool_name: "apply_patch",
        tool_input: {
          input: `*** Begin Patch\n*** Add File: .swarm/SHARED_MEMORY.md\n${memFor(plan, status, base)
            .trimEnd()
            .split("\n")
            .map((l) => `+${l}`)
            .join("\n")}\n*** End Patch`
        }
      })
    },
    {
      label: "codex shell apply_patch Add File",
      harness: "codex",
      build: (plan, status, base = baseSha) => ({
        hook_event_name: "PreToolUse",
        cwd: root,
        session_id: "s-orch",
        tool_name: "shell",
        tool_input: {
          command: [
            "apply_patch",
            `*** Begin Patch\n*** Add File: .swarm/SHARED_MEMORY.md\n${memFor(plan, status, base)
              .trimEnd()
              .split("\n")
              .map((l) => `+${l}`)
              .join("\n")}\n*** End Patch`
          ]
        }
      })
    }
  ];

  for (const c of writeCases) {
    const passReady = decide(c.harness, JSON.stringify(c.build("docs/plans/ok.md", "ACTIVE")), { env: { CLAUDE_PROJECT_DIR: root } });
    assert.equal(passReady.verdict, "pass", `${c.label} (ready)`);

    const passDraft = decide(c.harness, JSON.stringify(c.build("docs/plans/bad.md", "DRAFT")), { env: { CLAUDE_PROJECT_DIR: root } });
    assert.equal(passDraft.verdict, "pass", `${c.label} (draft)`);

    const denyBad = decide(c.harness, JSON.stringify(c.build("docs/plans/bad.md", "ACTIVE")), { env: { CLAUDE_PROJECT_DIR: root } });
    assert.equal(denyBad.verdict, "deny", `${c.label} (bad)`);
    assert.match(denyBad.reason, /PLAN_NOT_READY.*run check-plan/, `${c.label} (reason)`);

    const denyNoBase = decide(c.harness, JSON.stringify(c.build("docs/plans/ok.md", "ACTIVE", "")), { env: { CLAUDE_PROJECT_DIR: root } });
    assert.equal(denyNoBase.verdict, "deny", `${c.label} (missing Base Commit)`);
    assert.match(denyNoBase.reason, /BASE_COMMIT_REQUIRED/, `${c.label} (missing Base Commit reason)`);
  }

  // Edit / partial update payloads across all 3 harnesses (with existing DRAFT memory on disk).
  const editCases = [
    {
      label: "agy edit_file single Replacement",
      harness: "agy",
      payload: {
        hookEventName: "PreToolUse",
        cwd: root,
        workspacePaths: [root],
        conversationId: "c-orch",
        toolCall: { name: "edit_file", args: { Path: ".swarm/SHARED_MEMORY.md", Target: "- **Status:** `DRAFT`", Replacement: "- **Status:** `ACTIVE`" } }
      }
    },
    {
      label: "agy edit_file Edits array (hunk split)",
      harness: "agy",
      payload: {
        hookEventName: "PreToolUse",
        cwd: root,
        workspacePaths: [root],
        conversationId: "c-orch",
        toolCall: { name: "edit_file", args: { Path: ".swarm/SHARED_MEMORY.md", Edits: [{ Target: "`DRAFT`", Replacement: "`ACTIVE`" }] } }
      }
    },
    {
      label: "agy apply_edits hunks",
      harness: "agy",
      payload: {
        hookEventName: "PreToolUse",
        cwd: root,
        workspacePaths: [root],
        conversationId: "c-orch",
        toolCall: {
          name: "mcp_agy-fast_fast_apply_edits",
          args: { cwd: root, edits: [{ path: ".swarm/SHARED_MEMORY.md", hunks: [{ target: "`DRAFT`", replacement: "`ACTIVE`" }] }] }
        }
      }
    },
    {
      label: "claude Edit",
      harness: "claude",
      payload: {
        hook_event_name: "PreToolUse",
        cwd: root,
        session_id: "s-orch",
        tool_name: "Edit",
        tool_input: { file_path: ".swarm/SHARED_MEMORY.md", old_string: "`DRAFT`", new_string: "`ACTIVE`" }
      }
    },
    {
      label: "claude MultiEdit",
      harness: "claude",
      payload: {
        hook_event_name: "PreToolUse",
        cwd: root,
        session_id: "s-orch",
        tool_name: "MultiEdit",
        tool_input: { file_path: ".swarm/SHARED_MEMORY.md", edits: [{ old_string: "`DRAFT`", new_string: "`ACTIVE`" }] }
      }
    },
    {
      label: "codex apply_patch Update File",
      harness: "codex",
      payload: {
        hook_event_name: "PreToolUse",
        cwd: root,
        session_id: "s-orch",
        tool_name: "apply_patch",
        tool_input: {
          patch: "*** Begin Patch\n*** Update File: .swarm/SHARED_MEMORY.md\n@@\n-- **Status:** `DRAFT`\n+- **Status:** `ACTIVE`\n*** End Patch"
        }
      }
    }
  ];

  for (const c of editCases) {
    fs.writeFileSync(path.join(root, ".swarm", "SHARED_MEMORY.md"), memFor("docs/plans/bad.md", "DRAFT"));
    const denied = decide(c.harness, JSON.stringify(c.payload), { env: { CLAUDE_PROJECT_DIR: root } });
    assert.equal(denied.verdict, "deny", `${c.label} (bad plan on disk)`);
    assert.match(denied.reason, /PLAN_NOT_READY.*run check-plan/, `${c.label} (deny reason)`);

    fs.writeFileSync(path.join(root, ".swarm", "SHARED_MEMORY.md"), memFor("docs/plans/ok.md", "DRAFT"));
    const allowed = decide(c.harness, JSON.stringify(c.payload), { env: { CLAUDE_PROJECT_DIR: root } });
    assert.equal(allowed.verdict, "pass", `${c.label} (ready plan on disk)`);
  }

  // Unavailable content & smuggling payloads across all 3 harnesses -> denied with "run check-plan".
  fs.writeFileSync(path.join(root, ".swarm", "SHARED_MEMORY.md"), memFor("docs/plans/ok.md", "DRAFT"));
  const opaqueCases = [
    [
      "agy edit_file missing Replacement",
      "agy",
      { hookEventName: "PreToolUse", cwd: root, workspacePaths: [root], toolCall: { name: "edit_file", args: { Path: ".swarm/SHARED_MEMORY.md" } } }
    ],
    [
      "agy apply_edits without create/hunks",
      "agy",
      {
        hookEventName: "PreToolUse",
        cwd: root,
        workspacePaths: [root],
        toolCall: { name: "mcp_agy-fast_fast_apply_edits", args: { cwd: root, edits: [{ path: ".swarm/SHARED_MEMORY.md" }] } }
      }
    ],
    [
      "claude Edit missing new_string",
      "claude",
      { hook_event_name: "PreToolUse", cwd: root, tool_name: "Edit", tool_input: { file_path: ".swarm/SHARED_MEMORY.md", old_string: "DRAFT" } }
    ],
    [
      "codex apply_patch Move to SHARED_MEMORY.md",
      "codex",
      {
        hook_event_name: "PreToolUse",
        cwd: root,
        tool_name: "apply_patch",
        tool_input: { input: "*** Begin Patch\n*** Update File: sneak.md\n*** Move to: .swarm/SHARED_MEMORY.md\n@@\n-a\n+b\n*** End Patch" }
      }
    ],
    [
      "codex shell smuggling cp inside fake Begin/End Patch",
      "codex",
      {
        hook_event_name: "PreToolUse",
        cwd: root,
        tool_name: "shell",
        tool_input: {
          command: ["bash", "-lc", "true <<'X'\n*** Begin Patch\n*** Add File: dummy.txt\n+x\nX\ncp sneak.md .swarm/SHARED_MEMORY.md\ntrue <<'Y'\n*** End Patch\nY"]
        }
      }
    ],
    [
      "codex Bash string smuggling apply_patch prefix + cp before End Patch",
      "codex",
      {
        hook_event_name: "PreToolUse",
        cwd: root,
        tool_name: "Bash",
        tool_input: {
          command: "apply_patch *** Begin Patch\n*** Add File: dummy.txt\n+x\ncp sneak.md .swarm/SHARED_MEMORY.md\n*** End Patch"
        }
      }
    ],
    [
      "codex exec_command string smuggling two End Patch markers",
      "codex",
      {
        hook_event_name: "PreToolUse",
        cwd: root,
        tool_name: "exec_command",
        tool_input: {
          command: "apply_patch *** Begin Patch\n*** Add File: dummy.txt\n+x\n*** End Patch\ncp sneak.md .swarm/SHARED_MEMORY.md\n*** End Patch"
        }
      }
    ]
  ];

  for (const [label, harness, payload] of opaqueCases) {
    const res = decide(harness, JSON.stringify(payload), { env: { CLAUDE_PROJECT_DIR: root } });
    assert.equal(res.verdict, "deny", label);
    assert.match(res.reason, /PLAN_NOT_READY.*run check-plan/, label);
  }

  // End-to-end subprocess check for all 3 hook CLIs on bad plan activation.
  const cliBad = {
    agy: writeCases[0].build("docs/plans/bad.md", "ACTIVE"),
    claude: writeCases[2].build("docs/plans/bad.md", "ACTIVE"),
    codex: writeCases[3].build("docs/plans/bad.md", "ACTIVE")
  };
  assert.equal(JSON.parse(exec("agy", cliBad.agy).stdout).decision, "deny");
  assert.equal(JSON.parse(exec("claude", cliBad.claude).stdout).hookSpecificOutput.permissionDecision, "deny");
  const codexOut = exec("codex", cliBad.codex);
  assert.equal(codexOut.status, 2);
  assert.match(codexOut.stderr, /PLAN_NOT_READY/);
});

test("review & close gate (2.4): cross-harness forgery denial and CLOSED via edit vs full write (agy, claude, codex)", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-hook-close-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "docs", "plans"), { recursive: true });
  fs.mkdirSync(path.join(root, ".swarm", "reviews"), { recursive: true });
  fs.writeFileSync(path.join(root, ".gitignore"), ".swarm/\n");
  fs.writeFileSync(path.join(root, "docs", "plans", "ok.md"), READY_PLAN);
  spawnSync("git", ["init", "-q"], { cwd: root, windowsHide: true });
  spawnSync("git", ["add", "."], { cwd: root, windowsHide: true });
  spawnSync("git", ["-c", "user.name=T", "-c", "user.email=t@local", "commit", "-q", "-m", "seed"], {
    cwd: root,
    windowsHide: true
  });
  const baseSha = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8", windowsHide: true }).stdout.trim();
  fs.writeFileSync(
    path.join(root, ".swarm", "SHARED_MEMORY.md"),
    `- **Status:** \`ACTIVE\`\n- **Source Plan:** \`docs/plans/ok.md\`\n- **Base Commit:** \`${baseSha}\`\n`
  );
  fs.writeFileSync(
    path.join(root, ".swarm", "roles.json"),
    JSON.stringify({
      sessions: {
        "s-orch": { role: "orchestrator" },
        "s-code": { role: "code-agent", owns: ["src/**"] },
        "s-spec": { role: "spec-reviewer" },
        "s-qual": { role: "quality-reviewer" }
      }
    })
  );

  const fp = computeReviewFingerprint(root).fingerprint;
  const specPass = `# Review: spec\nVerdict: PASS\nFindings:\n- None.\nEvidence:\n- \`npm test\` -> exit 0\nReviewed-Diff: ${fp}\n`;
  const qualPass = `# Review: quality\nVerdict: PASS\nFindings:\n- None.\nEvidence:\n- \`git diff --stat\` -> exit 0\nReviewed-Diff: ${fp}\n`;

  // 1) Forged verdict writes by code-agent and Orchestrator denied across all 3 harnesses; matching reviewer passes.
  for (const badSession of ["s-code", "s-orch", "unregistered"]) {
    assert.equal(
      decide("agy", JSON.stringify({
        hookEventName: "PreToolUse",
        cwd: root,
        workspacePaths: [root],
        conversationId: badSession,
        toolCall: { name: "write_file", args: { Path: ".swarm/reviews/spec.md", Content: specPass } }
      })).verdict,
      "deny"
    );
    assert.equal(
      decide("claude", JSON.stringify({
        hook_event_name: "PreToolUse",
        cwd: root,
        session_id: badSession,
        tool_name: "Write",
        tool_input: { file_path: ".swarm/reviews/quality.md", content: qualPass }
      }), { env: { CLAUDE_PROJECT_DIR: root } }).verdict,
      "deny"
    );
    assert.equal(
      decide("codex", JSON.stringify({
        hook_event_name: "PreToolUse",
        cwd: root,
        session_id: badSession,
        tool_name: "apply_patch",
        tool_input: { input: "*** Begin Patch\n*** Add File: .swarm/reviews/spec.md\n+# Review: spec\n*** End Patch" }
      })).verdict,
      "deny"
    );
  }

  assert.equal(
    decide("agy", JSON.stringify({
      hookEventName: "PreToolUse",
      cwd: root,
      workspacePaths: [root],
      conversationId: "s-spec",
      toolCall: { name: "write_file", args: { Path: ".swarm/reviews/spec.md", Content: specPass } }
    })).verdict,
    "pass"
  );
  assert.equal(
    decide("codex", JSON.stringify({
      hook_event_name: "PreToolUse",
      cwd: root,
      session_id: "unknown-codex",
      tool_name: "apply_patch",
      tool_input: { input: "*** Begin Patch\n*** Add File: .swarm/reviews/quality.md\n+# Review: quality\n*** End Patch" }
    }), { env: { SWARM_ROLE: "quality-reviewer" } }).verdict,
    "pass"
  );

  // 2) CLOSED via edit vs full write across agy, claude, codex: denied before verdicts exist, allowed once verdicts pass.
  const closePayloads = [
    [
      "agy edit_file hunk-split",
      "agy",
      {
        hookEventName: "PreToolUse",
        cwd: root,
        workspacePaths: [root],
        conversationId: "s-orch",
        toolCall: { name: "edit_file", args: { Path: ".swarm/SHARED_MEMORY.md", Target: "`ACTIVE`", Replacement: "`CLOSED`" } }
      }
    ],
    [
      "agy write_file full",
      "agy",
      {
        hookEventName: "PreToolUse",
        cwd: root,
        workspacePaths: [root],
        conversationId: "s-orch",
        toolCall: {
          name: "write_file",
          args: {
            Path: ".swarm/SHARED_MEMORY.md",
            Content: `- **Status:** \`CLOSED\`\n- **Source Plan:** \`docs/plans/ok.md\`\n- **Base Commit:** \`${baseSha}\`\n`
          }
        }
      }
    ],
    [
      "claude Edit hunk-split",
      "claude",
      {
        hook_event_name: "PreToolUse",
        cwd: root,
        session_id: "s-orch",
        tool_name: "Edit",
        tool_input: { file_path: ".swarm/SHARED_MEMORY.md", old_string: "`ACTIVE`", new_string: "`CLOSED`" }
      }
    ],
    [
      "claude Write full",
      "claude",
      {
        hook_event_name: "PreToolUse",
        cwd: root,
        session_id: "s-orch",
        tool_name: "Write",
        tool_input: {
          file_path: ".swarm/SHARED_MEMORY.md",
          content: `- **Status:** \`CLOSED\`\n- **Source Plan:** \`docs/plans/ok.md\`\n- **Base Commit:** \`${baseSha}\`\n`
        }
      }
    ],
    [
      "codex apply_patch Update File",
      "codex",
      {
        hook_event_name: "PreToolUse",
        cwd: root,
        session_id: "s-orch",
        tool_name: "apply_patch",
        tool_input: {
          input: "*** Begin Patch\n*** Update File: .swarm/SHARED_MEMORY.md\n@@\n-- **Status:** `ACTIVE`\n+- **Status:** `CLOSED`\n*** End Patch"
        }
      }
    ]
  ];

  for (const [label, harness, payload] of closePayloads) {
    const blocked = decide(harness, JSON.stringify(payload), { env: { CLAUDE_PROJECT_DIR: root } });
    assert.equal(blocked.verdict, "deny", `${label} (before verdicts)`);
    assert.match(blocked.reason, /CLOSE_BLOCKED.*run check-close/, label);
  }

  fs.writeFileSync(path.join(root, ".swarm", "reviews", "spec.md"), specPass);
  fs.writeFileSync(path.join(root, ".swarm", "reviews", "quality.md"), qualPass);

  for (const [label, harness, payload] of closePayloads) {
    const allowed = decide(harness, JSON.stringify(payload), { env: { CLAUDE_PROJECT_DIR: root } });
    assert.equal(allowed.verdict, "pass", `${label} (after verdicts pass)`);
  }
});

test("TC-05: agy PostToolUse(invoke_subagent) binds .swarm/.hook-sessions.json, enforces roles immediately, protects .hook-sessions.json 24/7, and blocks unmapped subagents", (t) => {
  // 1) hooks.json registers PostToolUse matcher "invoke_subagent" -> hook-agy.mjs
  const hooksJson = JSON.parse(fs.readFileSync(path.join(BUNDLE_ROOT, "hooks.json"), "utf8"));
  const postHooks = hooksJson["swarm-tool-governance"]?.PostToolUse ?? [];
  const invokeEntries = postHooks.filter((item) => item.matcher === "invoke_subagent");
  assert.ok(invokeEntries.length >= 1, "hooks.json must register PostToolUse matcher invoke_subagent");
  const invokeCmds = invokeEntries.flatMap((item) => (Array.isArray(item.hooks) ? item.hooks : [item]).map((h) => h.command));
  assert.ok(invokeCmds.some((c) => typeof c === "string" && /hook-agy\.mjs/.test(c)), `expected hook-agy.mjs in ${JSON.stringify(invokeCmds)}`);

  const root = activeRepo(t);
  fs.writeFileSync(
    path.join(root, ".swarm", "roles.json"),
    JSON.stringify({
      roles: {
        "code-agent": { owns: ["src/**"] }
      },
      sessions: {
        "orch-root": { role: "orchestrator" }
      }
    }),
    "utf8"
  );

  // 2) PostToolUse on invoke_subagent(TypeName="code-agent" & "spec-reviewer") writes .swarm/.hook-sessions.json and returns empty PASS
  const postCode = {
    hookEventName: "PostToolUse",
    cwd: root,
    workspacePaths: [root],
    conversationId: "orch-root",
    rootConversationId: "orch-root",
    toolCall: { id: "inv-code", name: "invoke_subagent", args: { TypeName: "code-agent", Prompt: "Implement src/" } },
    result: { conversationId: "child-code-uuid" }
  };
  const postCodeExec = exec("agy", postCode);
  assert.equal(postCodeExec.status, 0, postCodeExec.stderr);
  assert.equal(postCodeExec.stdout, "");

  const postSpec = {
    hookEventName: "PostToolUse",
    cwd: root,
    workspacePaths: [root],
    conversationId: "orch-root",
    rootConversationId: "orch-root",
    toolCall: { id: "inv-spec", name: "invoke_subagent", args: { TypeName: "spec-reviewer", Prompt: "Review diff" } },
    result: { conversationId: "child-spec-uuid" }
  };
  const postSpecDecide = decide("agy", JSON.stringify(postSpec));
  assert.equal(postSpecDecide.verdict, "pass");

  const hookSessionsPath = path.join(root, ".swarm", ".hook-sessions.json");
  assert.ok(fs.existsSync(hookSessionsPath), ".swarm/.hook-sessions.json must be created by PostToolUse(invoke_subagent)");
  const hookSessions = JSON.parse(fs.readFileSync(hookSessionsPath, "utf8"));
  assert.equal(hookSessions.sessions["child-code-uuid"]?.role, "code-agent");
  assert.equal(hookSessions.sessions["child-code-uuid"]?.parentId, "orch-root");
  assert.equal(hookSessions.sessions["child-spec-uuid"]?.role, "spec-reviewer");

  // 3) Subsequent worker tool calls immediately enforce roles.roles["code-agent"].owns without manual roles.json UUID registration
  const codeInLane = decide("agy", JSON.stringify({
    hookEventName: "PreToolUse",
    cwd: root,
    workspacePaths: [root],
    conversationId: "child-code-uuid",
    rootConversationId: "orch-root",
    toolCall: { name: "write_file", args: { Path: "src/app.mjs", Content: "export const a = 1;\n" } }
  }));
  assert.equal(codeInLane.verdict, "pass", codeInLane.reason);

  const codeOutLane = decide("agy", JSON.stringify({
    hookEventName: "PreToolUse",
    cwd: root,
    workspacePaths: [root],
    conversationId: "child-code-uuid",
    rootConversationId: "orch-root",
    toolCall: { name: "write_file", args: { Path: "tests/app.test.mjs", Content: "// forbidden\n" } }
  }));
  assert.equal(codeOutLane.verdict, "deny");

  // spec-reviewer immediately allowed to write .swarm/reviews/spec.md (and .swarm/reviews/plan.md), denied on src/**
  const specWrite = decide("agy", JSON.stringify({
    hookEventName: "PreToolUse",
    cwd: root,
    workspacePaths: [root],
    conversationId: "child-spec-uuid",
    rootConversationId: "orch-root",
    toolCall: { name: "write_file", args: { Path: ".swarm/reviews/spec.md", Content: "# Review: spec\nVerdict: PASS\nEvidence:\n- tests/hooks.test.mjs:754 — verified\n" } }
  }));
  assert.equal(specWrite.verdict, "pass", specWrite.reason);

  const specPlanWrite = decide("agy", JSON.stringify({
    hookEventName: "PreToolUse",
    cwd: root,
    workspacePaths: [root],
    conversationId: "child-spec-uuid",
    rootConversationId: "orch-root",
    toolCall: { name: "write_file", args: { Path: ".swarm/reviews/plan.md", Content: "# Review: plan\nVerdict: PASS\n" } }
  }));
  assert.equal(specPlanWrite.verdict, "pass", specPlanWrite.reason);

  const specSrcDeny = decide("agy", JSON.stringify({
    hookEventName: "PreToolUse",
    cwd: root,
    workspacePaths: [root],
    conversationId: "child-spec-uuid",
    rootConversationId: "orch-root",
    toolCall: { name: "write_file", args: { Path: "src/app.mjs", Content: "x" } }
  }));
  assert.equal(specSrcDeny.verdict, "deny");

  // 4) Agent file edits and shell writes to .swarm/.hook-sessions.json are denied 24/7 (ACTIVE and CLOSED)
  for (const status of ["ACTIVE", "CLOSED"]) {
    fs.writeFileSync(path.join(root, ".swarm", "SHARED_MEMORY.md"), `- **Status:** \`${status}\`\n`);
    for (const actor of ["orch-root", "child-code-uuid", "unregistered-main"]) {
      const fileWrite = decide("agy", JSON.stringify({
        hookEventName: "PreToolUse",
        cwd: root,
        workspacePaths: [root],
        conversationId: actor,
        rootConversationId: "orch-root",
        toolCall: { name: "write_file", args: { Path: ".swarm/.hook-sessions.json", Content: "{}" } }
      }));
      assert.equal(fileWrite.verdict, "deny", `${status} ${actor} write_file .hook-sessions.json`);

      const shellWrite = decide("agy", JSON.stringify({
        hookEventName: "PreToolUse",
        cwd: root,
        workspacePaths: [root],
        conversationId: actor,
        rootConversationId: "orch-root",
        toolCall: { name: "run_command", args: { CommandLine: "echo '{}' > .swarm/.hook-sessions.json" } }
      }));
      assert.equal(shellWrite.verdict, "deny", `${status} ${actor} shell write .hook-sessions.json`);
    }
  }

  // 5) Unmapped agy subagent (conversationId !== rootConversationId, e.g. research) is blocked from writing repo files while ACTIVE
  fs.writeFileSync(path.join(root, ".swarm", "SHARED_MEMORY.md"), "- **Status:** `ACTIVE`\n");
  const unmappedWrite = decide("agy", JSON.stringify({
    hookEventName: "PreToolUse",
    cwd: root,
    workspacePaths: [root],
    conversationId: "child-research-999",
    rootConversationId: "orch-root",
    toolCall: { name: "write_file", args: { Path: "src/leak.mjs", Content: "export const bad = 1;\n" } }
  }));
  assert.equal(unmappedWrite.verdict, "deny");

  const unmappedRead = decide("agy", JSON.stringify({
    hookEventName: "PreToolUse",
    cwd: root,
    workspacePaths: [root],
    conversationId: "child-research-999",
    rootConversationId: "orch-root",
    toolCall: { name: "read_file", args: { Path: "src/app.mjs" } }
  }));
  assert.equal(unmappedRead.verdict, "pass");
});

test("Security regression I3: PostToolUse(invoke_subagent) rejects self-binding and prototype keys in .hook-sessions.json", (t) => {
  const root = activeRepo(t);
  const hookSessionsPath = path.join(root, ".swarm", ".hook-sessions.json");

  // 1) Self-binding: childId === rootConversationId must NOT be recorded
  const selfBind = decide("agy", JSON.stringify({
    hookEventName: "PostToolUse",
    cwd: root,
    workspacePaths: [root],
    conversationId: "orch-root",
    rootConversationId: "orch-root",
    toolCall: { id: "inv-self", name: "invoke_subagent", args: { TypeName: "spec-reviewer" } },
    result: { conversationId: "orch-root" }
  }));
  assert.equal(selfBind.verdict, "pass");

  // 2) Prototype pollution keys (__proto__, constructor, prototype) must NOT be recorded
  for (const badKey of ["__proto__", "constructor", "prototype"]) {
    const protoBind = decide("agy", JSON.stringify({
      hookEventName: "PostToolUse",
      cwd: root,
      workspacePaths: [root],
      conversationId: "orch-root",
      rootConversationId: "orch-root",
      toolCall: { id: `inv-${badKey}`, name: "invoke_subagent", args: { TypeName: "spec-reviewer" } },
      result: { conversationId: badKey }
    }));
    assert.equal(protoBind.verdict, "pass");
  }

  if (fs.existsSync(hookSessionsPath)) {
    const raw = fs.readFileSync(hookSessionsPath, "utf8");
    const parsed = JSON.parse(raw);
    assert.equal(Object.hasOwn(parsed.sessions ?? {}, "orch-root"), false, "self-binding must not be recorded");
    assert.equal(raw.includes('"__proto__"'), false, "__proto__ must not be written");
    assert.equal(Object.hasOwn(parsed.sessions ?? {}, "constructor"), false, "constructor must not be recorded");
    assert.equal(Object.hasOwn(parsed.sessions ?? {}, "prototype"), false, "prototype must not be recorded");
  }
});

test("Quality regression Q2: 4 parallel PostToolUse(invoke_subagent) processes preserve all child conversationIds without lost writes", async (t) => {
  const root = activeRepo(t);
  const workers = [
    { id: "worker-1", role: "code-agent" },
    { id: "worker-2", role: "test-agent" },
    { id: "worker-3", role: "security-agent" },
    { id: "worker-4", role: "spec-reviewer" }
  ];

  const runAsyncHook = (payload) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [script("agy")], {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        env: { ...process.env, CLAUDE_PROJECT_DIR: "" }
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => { stdout += d; });
      child.stderr.on("data", (d) => { stderr += d; });
      child.on("error", reject);
      child.on("close", (code) => resolve({ status: code, stdout, stderr }));
      child.stdin.end(JSON.stringify(payload));
    });

  const results = await Promise.all(
    workers.map((w, idx) =>
      runAsyncHook({
        hookEventName: "PostToolUse",
        cwd: root,
        workspacePaths: [root],
        conversationId: "orch-root",
        rootConversationId: "orch-root",
        toolCall: { id: `inv-par-${idx + 1}`, name: "invoke_subagent", args: { TypeName: w.role } },
        result: { conversationId: w.id }
      })
    )
  );

  for (let i = 0; i < results.length; i++) {
    assert.equal(results[i].status, 0, `worker-${i + 1} stderr: ${results[i].stderr}`);
    assert.equal(results[i].stdout, "", `worker-${i + 1} stdout should be empty`);
  }

  const hookSessionsPath = path.join(root, ".swarm", ".hook-sessions.json");
  assert.ok(fs.existsSync(hookSessionsPath), ".swarm/.hook-sessions.json must exist");
  const parsed = JSON.parse(fs.readFileSync(hookSessionsPath, "utf8"));
  for (const w of workers) {
    assert.equal(parsed.sessions?.[w.id]?.role, w.role, `missing or mismatched session for ${w.id}: ${JSON.stringify(parsed)}`);
    assert.equal(parsed.sessions?.[w.id]?.parentId, "orch-root", `parentId mismatch for ${w.id}`);
  }
});
