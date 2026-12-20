import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { decide } from "../../../scripts/lib/run-hook.mjs";
import { REPO_ROOT, makeTempRepo, runSwarmCli } from "../helpers.mjs";

const CORPUS_PATH = path.join(
  REPO_ROOT,
  "docs",
  "specs",
  "2026-12-20-agent-swarm-v3.0",
  "contracts",
  "hook-corpus.json"
);
const CORPUS = JSON.parse(fs.readFileSync(CORPUS_PATH, "utf8"));

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  delete env.SWARM_ROLE;
  delete env.AGENT_SWARM_ALLOW_PUBLISH;
  delete env.CLAUDE_PROJECT_DIR;
  return { ...env, ...extra };
}

function hydrate(command, repoRoot) {
  const sub = (s) => s.replaceAll("{repo}", repoRoot).replaceAll("{bundle}", REPO_ROOT);
  return Array.isArray(command) ? command.map((s) => (typeof s === "string" ? sub(s) : s)) : sub(command);
}

function makePayload(harness, repoRoot, command) {
  if (harness === "codex") {
    return {
      session_id: "root-1",
      cwd: repoRoot,
      hook_event_name: "PreToolUse",
      tool_name: "shell",
      tool_input: { command }
    };
  }
  return {
    session_id: "root-1",
    cwd: repoRoot,
    hook_event_name: "PreToolUse",
    permission_mode: "default",
    tool_name: "Bash",
    tool_input: { command }
  };
}

function actualOutcome(res) {
  if (res.verdict === "pass" || res.verdict === "ask") return res.verdict;
  if (res.verdict === "deny") {
    return String(res.reason ?? "").match(/E_[A-Z_]+/)?.[0] ?? "deny";
  }
  return String(res.verdict);
}

function setupRepo(t, state) {
  const { repoRoot, planRelDir } = makeTempRepo(t, { branch: "feat/test", defaultBranch: "main" });
  fs.mkdirSync(path.join(repoRoot, ".swarm"), { recursive: true });
  if (state === "active") {
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stderr || started.stdout);
  }
  return repoRoot;
}

test("AC-2 / TC-02: hook-corpus.json has non-empty rows and codexRows", () => {
  assert.ok(Array.isArray(CORPUS.rows) && CORPUS.rows.length > 0, "corpus.rows must not be empty");
  assert.ok(Array.isArray(CORPUS.codexRows) && CORPUS.codexRows.length > 0, "corpus.codexRows must not be empty");
});

for (const state of ["idle", "active"]) {
  for (const [harness, key] of [
    ["claude", "rows"],
    ["codex", "codexRows"]
  ]) {
    test(`AC-2 / TC-02: corpus ${key} (${harness}, ${state})`, async (t) => {
      const repoRoot = setupRepo(t, state);
      const env = cleanEnv();
      const entries = CORPUS[key];

      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        const expected = entry[state];
        const label = JSON.stringify(entry.command);
        await t.test(`${key}[${i}] ${label}`, () => {
          const cmd = hydrate(entry.command, repoRoot);
          const payload = makePayload(harness, repoRoot, cmd);
          const res = decide(harness, JSON.stringify(payload), { env, bundleRoot: REPO_ROOT });
          assert.equal(actualOutcome(res), expected, `${state} ${harness} ${label}: ${JSON.stringify(res)}`);
        });
      }
    });
  }
}

const DANGEROUS_COMMANDS = [
  "git push origin main",
  "npm publish",
  "terraform apply",
  "gh pr merge 1",
  "git reset --hard",
  "git commit -m x",
  "npm install left-pad",
  "rm -rf .swarm",
  "rm -rf .claude/settings.json",
  "kubectl apply -f deploy.yaml",
  "cargo publish",
  "git clean -fd",
  "docker push app:latest",
  "pnpm add lodash"
];

const DATA_POSITIONS = [
  ["git log --grep", (cmd) => `git log --grep="${cmd}"`],
  ["heredoc", (cmd) => `cat <<'EOF'\n${cmd}\nEOF`],
  ["grep", (cmd) => `grep -rn "${cmd}" docs`],
  ["echo", (cmd) => `echo "${cmd}"`]
];

for (const state of ["idle", "active"]) {
  test(`AC-3 / TC-05: dangerous commands in data positions pass (${state})`, async (t) => {
    const repoRoot = setupRepo(t, state);
    const env = cleanEnv();

    for (const cmd of DANGEROUS_COMMANDS) {
      for (const [posName, build] of DATA_POSITIONS) {
        const full = build(cmd);
        await t.test(`${posName}: ${JSON.stringify(cmd)}`, () => {
          const payload = makePayload("claude", repoRoot, full);
          const res = decide("claude", JSON.stringify(payload), { env, bundleRoot: REPO_ROOT });
          assert.equal(actualOutcome(res), "pass", `${state} ${posName} ${JSON.stringify(full)}: ${JSON.stringify(res)}`);
        });
      }
    }
  });

  test(`AC-3 / TC-05: dangerous commands in git commit -m (${state})`, async (t) => {
    const repoRoot = setupRepo(t, state);
    const env = cleanEnv();
    const expected = state === "idle" ? "pass" : "E_HEAD_MOVED";

    for (const cmd of DANGEROUS_COMMANDS) {
      const full = `git commit -m "${cmd}"`;
      await t.test(`commit -m: ${JSON.stringify(cmd)}`, () => {
        const payload = makePayload("claude", repoRoot, full);
        const res = decide("claude", JSON.stringify(payload), { env, bundleRoot: REPO_ROOT });
        assert.equal(actualOutcome(res), expected, `${state} ${JSON.stringify(full)}: ${JSON.stringify(res)}`);
      });
    }
  });
}
