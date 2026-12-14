import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  backupPathFor,
  enableProbe,
  hookConfigPathFor,
  renderGuide,
  restoreProbe,
  sanitizeProbeLog,
  sanitizeRecord,
  sanitizeString
} from "../scripts/hook-selftest.mjs";

const cli = fileURLToPath(new URL("../scripts/hook-selftest.mjs", import.meta.url));

function tempDir(t, prefix = "swarm-selftest-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("hook-selftest enable + restore preserves existing config on claude and cleans up fresh config on codex", (t) => {
  // 1. Claude with pre-existing settings.json -> merges probe hooks idempotently, preserves unrelated config, restores byte-identically
  const claudeRepo = tempDir(t);
  const claudeSettings = hookConfigPathFor(claudeRepo, "claude");
  const originalSettings = JSON.stringify(
    {
      permissions: { allow: ["Read"] },
      hooks: {
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "node ./custom-guard.mjs" }] }]
      }
    },
    null,
    2
  );
  fs.mkdirSync(path.dirname(claudeSettings), { recursive: true });
  fs.writeFileSync(claudeSettings, originalSettings, "utf8");

  const enabled1 = enableProbe({ harness: "claude", repoRoot: claudeRepo });
  assert.match(enabled1.guide, /UNVERIFIED/);
  assert.match(enabled1.guide, /git status --short/);
  assert.match(enabled1.guide, /--action sanitize/);
  assert.match(enabled1.guide, /--action restore/);

  const afterFirst = fs.readFileSync(claudeSettings, "utf8");
  const parsed = JSON.parse(afterFirst);
  assert.deepEqual(parsed.permissions, { allow: ["Read"] });
  assert.equal(parsed.hooks.PreToolUse.length, 2);
  assert.equal(parsed.hooks.PreToolUse[0].hooks[0].command, "node ./custom-guard.mjs");
  assert.match(parsed.hooks.PreToolUse[1].hooks[0].command, /hook-probe\.mjs PreToolUse$/);
  assert.match(parsed.hooks.SessionStart[0].hooks[0].command, /hook-probe\.mjs SessionStart$/);
  assert.match(parsed.hooks.PostToolUse[0].hooks[0].command, /hook-probe\.mjs PostToolUse$/);
  assert.match(parsed.hooks.Stop[0].hooks[0].command, /hook-probe\.mjs Stop$/);

  // Second enable is idempotent and does NOT overwrite the original backup
  enableProbe({ harness: "claude", repoRoot: claudeRepo });
  assert.equal(fs.readFileSync(claudeSettings, "utf8"), afterFirst);

  const restoredClaude = restoreProbe({ harness: "claude", repoRoot: claudeRepo });
  assert.equal(restoredClaude.restored, true);
  assert.equal(fs.readFileSync(claudeSettings, "utf8"), originalSettings);
  assert.equal(fs.existsSync(backupPathFor(claudeRepo, "claude")), false);

  // 2. Codex with NO pre-existing hooks.json -> creates probe hooks, prints /hooks note, restore removes temporary file
  const codexRepo = tempDir(t);
  const codexHooks = hookConfigPathFor(codexRepo, "codex");
  const enabledCodex = enableProbe({ harness: "codex", repoRoot: codexRepo });
  assert.match(enabledCodex.guide, /\/hooks/);
  assert.ok(fs.existsSync(codexHooks));
  const codexParsed = JSON.parse(fs.readFileSync(codexHooks, "utf8"));
  assert.match(codexParsed.hooks.PreToolUse[0].hooks[0].command, /hook-probe\.mjs PreToolUse$/);

  const restoredCodex = restoreProbe({ harness: "codex", repoRoot: codexRepo });
  assert.equal(restoredCodex.restored, false);
  assert.equal(fs.existsSync(codexHooks), false);
  assert.equal(fs.existsSync(backupPathFor(codexRepo, "codex")), false);
});

test("hook-selftest enable refuses to clobber malformed JSON hook config", (t) => {
  const repo = tempDir(t);
  const cfg = hookConfigPathFor(repo, "claude");
  fs.mkdirSync(path.dirname(cfg), { recursive: true });
  fs.writeFileSync(cfg, "{broken", "utf8");
  assert.throws(() => enableProbe({ harness: "claude", repoRoot: repo }), /Invalid JSON/);
  assert.equal(fs.readFileSync(cfg, "utf8"), "{broken");
  assert.equal(fs.existsSync(backupPathFor(repo, "claude")), false);
});

test("hook-selftest sanitize redacts home/repo paths, secrets, sensitive keys, non-whitelisted env, and pids", (t) => {
  const fakeHome = path.join(os.tmpdir(), "fake-home-alice");
  const fakeRepo = path.join(fakeHome, "work", "secret-project");
  const sampleText = [
    `repo=${fakeRepo}`,
    `home=${fakeHome}/notes.txt`,
    "mac=/Users/bob/Desktop/file.txt",
    "linux=/home/carol/.ssh/id_rsa",
    "win=C:\\Users\\Dave\\Documents\\secret.txt",
    "anth=sk-ant-api03-1234567890abcdef123456",
    "oai=sk-proj-abcdef1234567890abcdef1234",
    "gh=ghp_1234567890abcdefghijklmnop",
    "ghpat=github_pat_1234567890abcdefghijkl",
    "aws=AKIAIOSFODNN7EXAMPLE",
    "gcp=AIzaSyDummyKeyValue1234567890abcdefghij",
    "slack=xoxb-1234567890-abcdef123456",
    "auth=Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456ghi789",
    "url=https://admin:supersecret@api.example.com/v1",
    "kv=api_key=my_very_secret_key_999",
    "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA\n-----END RSA PRIVATE KEY-----"
  ].join("\n");

  const red = sanitizeString(sampleText, { homeDir: fakeHome, repoRoot: fakeRepo });
  assert.ok(red.includes("repo=<REPO>"), red);
  assert.ok(red.includes("home=<HOME>/notes.txt"), red);
  assert.ok(red.includes("mac=<HOME>/Desktop/file.txt"), red);
  assert.ok(red.includes("linux=<HOME>/.ssh/id_rsa"), red);
  assert.ok(red.includes("win=<HOME>\\Documents\\secret.txt"), red);
  for (const leak of [
    "alice",
    "secret-project",
    "bob",
    "carol",
    "Dave",
    "sk-ant-",
    "sk-proj-",
    "ghp_",
    "github_pat_",
    "AKIAIOSFODNN7EXAMPLE",
    "AIzaSy",
    "xoxb-",
    "eyJhbGciOiJIUzI1NiJ9",
    "supersecret",
    "my_very_secret_key_999",
    "MIIEpAIBAAKCAQEA"
  ]) {
    assert.equal(red.includes(leak), false, `leaked sensitive substring "${leak}" in:\n${red}`);
  }

  const clean = sanitizeRecord(
    {
      ts: "2026-12-13T00:00:00.000Z",
      argvEvent: "PreToolUse",
      hookCwd: fakeRepo,
      pid: 99999,
      ppid: 11111,
      env: {
        SWARM_ROLE: "code-agent",
        CLAUDE_PROJECT_DIR: fakeRepo,
        ANTHROPIC_API_KEY: "sk-ant-should-drop"
      },
      payload: {
        session_id: "sess-1",
        cwd: fakeRepo,
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: {
          command: "git status --short",
          api_key: "plain-secret-value"
        },
        transcript_path: path.join(fakeHome, ".claude", "t.jsonl")
      }
    },
    { homeDir: fakeHome, repoRoot: fakeRepo }
  );

  assert.equal("pid" in clean, false);
  assert.equal("ppid" in clean, false);
  assert.deepEqual(clean.env, { SWARM_ROLE: "code-agent", CLAUDE_PROJECT_DIR: "<REPO>" });
  assert.equal(clean.hookCwd, "<REPO>");
  assert.equal(clean.payload.cwd, "<REPO>");
  assert.equal(clean.payload.tool_input.command, "git status --short");
  assert.equal(clean.payload.tool_input.api_key, "<REDACTED>");
  assert.ok(clean.payload.transcript_path.startsWith("<HOME>"));

  // End-to-end sanitizeProbeLog skips corrupt lines and rejects path-traversal --name
  const repo = tempDir(t);
  const outFixture = path.join(repo, "out", "sanitized.jsonl");
  const probeLog = path.join(repo, ".swarm", "hook-probe.jsonl");
  fs.mkdirSync(path.dirname(probeLog), { recursive: true });
  fs.writeFileSync(
    probeLog,
    [
      JSON.stringify({
        ts: "2026-12-13T00:00:00.000Z",
        argvEvent: "PreToolUse",
        hookCwd: repo,
        env: { CLAUDE_PROJECT_DIR: repo, SECRET: "drop-me" },
        payload: { cwd: repo, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "echo ghp_1234567890abcdefghijklmnop" } }
      }),
      "{broken-line"
    ].join("\n") + "\n",
    "utf8"
  );

  const res = sanitizeProbeLog({ harness: "claude", repoRoot: repo, outFile: outFixture });
  assert.equal(res.count, 1);
  assert.equal(res.skipped, 1);
  const written = JSON.parse(fs.readFileSync(outFixture, "utf8").trim());
  assert.equal(written.payload.cwd, "<REPO>");
  assert.equal(written.payload.tool_input.command, "echo <REDACTED>");
  assert.deepEqual(written.env, { CLAUDE_PROJECT_DIR: "<REPO>" });

  // Default destination routes into <bundleRoot>/tests/fixtures/<harness>/<name>
  const fakeBundle = tempDir(t, "swarm-bundle-");
  const defaultRes = sanitizeProbeLog({ harness: "codex", repoRoot: repo, bundleRoot: fakeBundle, name: "probe-sample" });
  assert.equal(defaultRes.outFile, path.join(fakeBundle, "tests", "fixtures", "codex", "probe-sample.jsonl"));
  assert.ok(fs.existsSync(defaultRes.outFile));

  // Prefix boundary: sibling dir sharing repo prefix does not corrupt into <REPO>-other
  const siblingRedacted = sanitizeString(`${fakeRepo}-other/file.txt`, { homeDir: fakeHome, repoRoot: fakeRepo });
  assert.equal(siblingRedacted, "<HOME>/work/secret-project-other/file.txt".replace(/\//g, path.sep).replace(`${path.sep}file.txt`, "/file.txt"));

  assert.throws(
    () => sanitizeProbeLog({ harness: "claude", repoRoot: repo, name: "../escape.jsonl" }),
    /Invalid fixture --name/
  );
});

test("hook-selftest CLI: guide, enable, sanitize, restore, and error paths", (t) => {
  const repo = tempDir(t);
  const run = (args) => spawnSync(process.execPath, ["--throw-deprecation", cli, ...args], { encoding: "utf8" });

  // Guide prints without creating files
  const guide = run(["--harness", "claude", "--repo", repo, "--action", "guide"]);
  assert.equal(guide.status, 0, guide.stderr);
  assert.equal(guide.stdout, renderGuide("claude", { repoRoot: repo }));
  assert.equal(fs.existsSync(hookConfigPathFor(repo, "claude")), false);

  // Enable -> simulate probe log -> sanitize -> restore
  const en = run(["--harness", "codex", "--repo", repo, "--action", "enable"]);
  assert.equal(en.status, 0, en.stderr);
  assert.match(en.stdout, /\/hooks/);

  const probeLog = path.join(repo, ".swarm", "hook-probe.jsonl");
  fs.mkdirSync(path.dirname(probeLog), { recursive: true });
  fs.writeFileSync(
    probeLog,
    `${JSON.stringify({ ts: "2026-12-13T00:00:00.000Z", argvEvent: "PreToolUse", hookCwd: repo, env: {}, payload: { cwd: repo, hook_event_name: "PreToolUse", tool_name: "shell", tool_input: { command: ["bash", "-lc", "git status"] } } })}\n`,
    "utf8"
  );
  const outFixture = path.join(repo, "captured.jsonl");
  const san = run(["--harness", "codex", "--repo", repo, "--action", "sanitize", "--out", outFixture]);
  assert.equal(san.status, 0, san.stderr);
  assert.match(san.stdout, /Sanitized 1 record/);
  assert.match(san.stdout, /UNVERIFIED/);
  assert.ok(fs.existsSync(outFixture));

  const rest = run(["--harness", "codex", "--repo", repo, "--action", "restore"]);
  assert.equal(rest.status, 0, rest.stderr);
  assert.equal(fs.existsSync(hookConfigPathFor(repo, "codex")), false);

  // Error paths exit 1 cleanly
  assert.equal(run([]).status, 1);
  assert.equal(run(["--harness", "agy"]).status, 1);
  assert.equal(run(["--harness", "claude", "--repo", repo, "--action", "unknown"]).status, 1);
  assert.equal(run(["--harness", "claude", "--repo", repo, "--action", "restore"]).status, 1);

  const emptyRepo = tempDir(t);
  assert.equal(run(["--harness", "claude", "--repo", emptyRepo, "--action", "sanitize"]).status, 1);

  const badLog = path.join(emptyRepo, ".swarm", "hook-probe.jsonl");
  fs.mkdirSync(path.dirname(badLog), { recursive: true });
  fs.writeFileSync(badLog, "not-json\n", "utf8");
  assert.equal(run(["--harness", "claude", "--repo", emptyRepo, "--action", "sanitize"]).status, 1);
});

test("TC-06: hook-selftest sanitize preserves agent_type, subagent_type, and sanitized subagents/agent-<ID>.jsonl marker", () => {
  const fakeHome = path.join(os.tmpdir(), "fake-home-zoe");
  const fakeRepo = path.join(fakeHome, "work", "private-app");
  const subTranscript = path.join(fakeHome, ".claude", "projects", "private-app", "subagents", "agent-abc987.jsonl");

  const clean = sanitizeRecord(
    {
      ts: "2026-12-14T00:00:00.000Z",
      argvEvent: "PreToolUse",
      hookCwd: fakeRepo,
      env: { CLAUDE_PROJECT_DIR: fakeRepo },
      payload: {
        session_id: "claude-root-01",
        agent_type: "code-agent",
        subagent_type: "spec-reviewer",
        transcript_path: subTranscript,
        cwd: fakeRepo,
        hook_event_name: "PreToolUse",
        tool_name: "Edit",
        tool_input: { file_path: path.join(fakeRepo, "src", "app.js") }
      }
    },
    { homeDir: fakeHome, repoRoot: fakeRepo }
  );

  assert.equal(clean.payload.agent_type, "code-agent");
  assert.equal(clean.payload.subagent_type, "spec-reviewer");
  assert.ok(clean.payload.transcript_path.startsWith("<HOME>"), clean.payload.transcript_path);
  assert.equal(clean.payload.transcript_path.includes("zoe"), false, clean.payload.transcript_path);
  assert.match(clean.payload.transcript_path, /subagents[/\\]agent-[A-Za-z0-9_<>-]+\.jsonl$/);
});
