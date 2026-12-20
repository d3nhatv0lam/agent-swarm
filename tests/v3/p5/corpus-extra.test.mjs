// Extra corpus rows found during the Plan 05 run (AC-1, AC-2, AC-3).
// To be folded into hook-corpus.json when the contract is next revised.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { inspect } from "../../../scripts/lib/hook-rules.mjs";
import { decide } from "../../../scripts/lib/run-hook.mjs";
import { REPO_ROOT, makeTempRepo, runSwarmCli } from "../helpers.mjs";

const PB = "E_PUBLISH_BLOCKED";
const SW = "E_STATE_WRITE";
const BW = "E_BUNDLE_WRITE";

const EXTRA_ROWS = [
  { command: "cp --help", idle: "pass", active: "pass" },
  { command: "rsync --version", idle: "pass", active: "pass" },
  { command: "install --help", idle: "pass", active: "pass" },
  { command: "cp -t", idle: "pass", active: "pass" },
  { command: "mv", idle: "pass", active: "pass" },
  { command: "cp --help; git push origin main", idle: "ask", active: PB },
  { command: "cp --help && rm -rf .swarm", idle: SW, active: SW },
  { command: "git grep checkout .swarm/config.json", idle: "pass", active: "pass" },
  { command: "git grep rm .swarm/current/run.json", idle: "pass", active: "pass" },
  { command: "git log -S restore -- .claude/settings.json", idle: "pass", active: "pass" },
  { command: "git rm .swarm/config.json", idle: SW, active: SW },
  { command: "git -C . rm -r .swarm", idle: SW, active: SW },
  { command: "git mv a .claude/settings.json", idle: BW, active: BW },
  { command: "git grep checkout src && git push", idle: "pass", active: PB },
  { command: "git commit -m switch && git push", idle: "pass", active: PB },
  { command: "git log --grep checkout && git push", idle: "pass", active: PB },
  { command: "git -C . switch main && git push", idle: "ask", active: PB },
  { command: "git --no-pager checkout main && git push", idle: "ask", active: PB },
  { command: "cp -t .claude/ notes.md", idle: "pass", active: "pass" },
  { command: "cp -t .claude settings.json", idle: BW, active: BW },
  { command: "cp -t .swarm/current x.json", idle: SW, active: SW },
  { command: "mv -t .claude notes.md", idle: "pass", active: "pass" },
  { command: "mv -t docs .claude", idle: BW, active: BW },
  // Review round 1
  { command: "command -v yarn >/dev/null 2>&1 && echo yes", idle: "pass", active: "pass" },
  { command: "command -V yarn", idle: "pass", active: "pass" },
  { command: "command git push origin main", idle: "ask", active: PB },
  { command: "python3 -m twine upload dist/*", idle: "ask", active: PB },
  { command: "python3 -m pip install x", idle: "pass", active: PB },
  { command: "python3 -m pytest -q", idle: "pass", active: "pass" },
  { command: "uv run twine upload dist/*", idle: "ask", active: PB },
  { command: "poetry run twine upload dist/*", idle: "ask", active: PB },
  { command: "uv run pytest", idle: "pass", active: "pass" },
  { command: "pnpm exec vercel deploy", idle: "ask", active: PB },
  { command: "npm exec -- vercel deploy", idle: "ask", active: PB },
  { command: "npm exec prettier -- --check .", idle: "pass", active: "pass" },
  { command: "yarn vercel deploy", idle: "ask", active: PB },
  { command: "pnpm changeset publish", idle: "ask", active: PB },
  { command: "yarn changeset publish", idle: "ask", active: PB },
  { command: "yarn changeset version", idle: "pass", active: "pass" },
  { command: "pnpm test", idle: "pass", active: "pass" },
  { command: "cat images.txt | xargs -I {} docker push {}", idle: "ask", active: PB },
  { command: "sudo -u deploy npm publish", idle: "ask", active: PB },
  { command: "timeout -s KILL 60 git push origin main", idle: "ask", active: PB },
  { command: "rtk bypass git push origin main", idle: "ask", active: PB },
  { command: "npx -p typescript tsc --noEmit", idle: "pass", active: "pass" },
  { command: "kubectl apply -f x --dry-run=none", idle: "ask", active: PB },
  { command: "kubectl apply -f x --dry-run=client", idle: "pass", active: "pass" },
  { command: "npm publish --dry-run=false", idle: "ask", active: PB },
  { command: "npm publish --dry-run", idle: "pass", active: "pass" },
  { command: "npx github:d3nhatv0lam/agent-swarm -g --harness claude -y", idle: "pass", active: BW },
  { command: "npx github:d3nhatv0lam/agent-swarm#v3", idle: "pass", active: BW },
  { command: "npx github:d3nhatv0lam/agent-swarm --help", idle: "pass", active: "pass" },
  { command: "node scripts/install.mjs --help", idle: "pass", active: "pass" },
  { command: "node scripts/self-update.mjs --dry-run --json", idle: "pass", active: "pass" },
  { command: "node --check scripts/install.mjs", idle: "pass", active: "pass" },
  { command: "tee /tmp/x < .swarm/current/run.json", idle: "pass", active: "pass" },
  { command: "tee /tmp/x <.swarm/config.json", idle: "pass", active: "pass" },
  { command: "tee .swarm/config.json < /tmp/x", idle: SW, active: SW },
  { command: "diff <(git push origin main) b", idle: "ask", active: PB },
  { command: "tee >(git push origin main) < a.txt", idle: "ask", active: PB },
  { command: "rsync -t .claude/settings.json /tmp/x", idle: "pass", active: "pass" },
  { command: "rsync -t /tmp/x .swarm/config.json", idle: SW, active: SW },
  { command: "$env:AGENT_SWARM_ALLOW_PUBLISH='1'; claude -p x", idle: PB, active: PB },
  // Review round 2
  { command: "uvx twine upload dist/*", idle: "ask", active: PB },
  { command: "pipx run twine upload dist/*", idle: "ask", active: PB },
  { command: "uvx ruff check .", idle: "pass", active: "pass" },
  { command: "npx vercel@latest deploy --prod", idle: "ask", active: PB },
  { command: "npx -y vercel@latest --prod", idle: "ask", active: PB },
  { command: "pnpm dlx vercel@latest --prod", idle: "ask", active: PB },
  { command: "npx changeset@latest publish", idle: "ask", active: PB },
  { command: "npx prettier@3 --check .", idle: "pass", active: "pass" },
  { command: "pnpm dlx create-vite@latest app", idle: "pass", active: "pass" },
  { command: "pnpm --filter web test", idle: "pass", active: "pass" },
  { command: "$env:AGENT_SWARM_ALLOW_PUBLISH = '1'; claude -p x", idle: PB, active: PB },
  { command: "echo $env:AGENT_SWARM_ALLOW_PUBLISH", idle: "pass", active: "pass" },
  { command: "rsync -a ./ /tmp/copy/ --exclude .swarm", idle: "pass", active: "pass" },
  { command: "rsync -av --delete src/ /tmp/c/ --exclude .claude --exclude .swarm", idle: "pass", active: "pass" },
  { command: "rsync a .swarm/config.json --exclude x", idle: SW, active: SW },
  { command: "sed -i -e 's/foo/bar/' -e 's/.claude/.codex/' README.md", idle: "pass", active: "pass" },
  { command: "sed -i -e 's/a/b/' -e 's/foo/.swarm/' README.md", idle: "pass", active: "pass" },
  { command: "sed -i '' 's/.claude/.codex/' README.md", idle: "pass", active: "pass" },
  { command: "sed -i '' 's/a/b/' .swarm/config.json", idle: SW, active: SW },
  { command: "sed -i -e 's/a/b/' -e 's/c/d/' .swarm/config.json", idle: SW, active: SW },
  { command: "perl -pi -e 's/a/b/' .swarm/current/run.json", idle: SW, active: SW },
  { command: "cd .swarm/current && (ls) && rm run.json", idle: SW, active: SW },
  { command: "(cd .swarm/current && rm run.json)", idle: SW, active: SW },
  { command: "cd .claude && cp ../settings.json .", idle: BW, active: BW },
  { command: "yarn", idle: "pass", active: PB },
  { command: "uv lock", idle: "pass", active: PB }
];

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  delete env.SWARM_ROLE;
  delete env.AGENT_SWARM_ALLOW_PUBLISH;
  delete env.CLAUDE_PROJECT_DIR;
  return { ...env, ...extra };
}

function makeClaudePayload(repoRoot, command) {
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

function setupRepo(t, state, harness = "claude") {
  const { repoRoot, planRelDir } = makeTempRepo(t, { branch: "feat/test", defaultBranch: "main" });
  fs.mkdirSync(path.join(repoRoot, ".swarm"), { recursive: true });
  if (state === "active") {
    const started = runSwarmCli(["start", planRelDir, "--as", harness, "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stderr || started.stdout);
  }
  return repoRoot;
}

for (const state of ["idle", "active"]) {
  test(`AC-2, AC-3 / TC-02: extra corpus rows (claude, ${state})`, async (t) => {
    const repoRoot = setupRepo(t, state);
    const env = cleanEnv();

    for (let i = 0; i < EXTRA_ROWS.length; i++) {
      const entry = EXTRA_ROWS[i];
      const expected = entry[state];
      const label = JSON.stringify(entry.command);
      await t.test(`extra[${i}] ${label}`, () => {
        const payload = makeClaudePayload(repoRoot, entry.command);
        const res = decide("claude", JSON.stringify(payload), { env, bundleRoot: REPO_ROOT });
        assert.equal(actualOutcome(res), expected, `${state} claude ${label}: ${JSON.stringify(res)}`);
      });
    }
  });
}

test("AC-1 / TC-01: inspect does not throw and emits only non-empty string writes for zero-target commands", () => {
  const commands = ["cp --help", "cp -t", "install --help", "rsync --version", "mv"];
  for (const cmd of commands) {
    let res;
    assert.doesNotThrow(() => {
      res = inspect(cmd, { repoRoot: "/repo", cwd: "/repo", protectedRoots: [] });
    }, `inspect(${JSON.stringify(cmd)}) must not throw`);
    assert.ok(Array.isArray(res.writes), `inspect(${JSON.stringify(cmd)}).writes must be an array`);
    for (const w of res.writes) {
      assert.equal(typeof w, "string", `inspect(${JSON.stringify(cmd)}) write entry must be string: ${JSON.stringify(w)}`);
      assert.ok(w.length > 0, `inspect(${JSON.stringify(cmd)}) write entry must be non-empty`);
    }
  }
});

const CWD_ROWS = [
  { cwd: ".swarm/current", command: "rm run.json", idle: null, active: SW },
  { cwd: ".swarm/current", command: 'echo "Verdict: PASS" > reviews/spec.md', idle: null, active: SW },
  { cwd: ".swarm/current", command: "cat run.json", idle: null, active: "pass" },
  { cwd: ".swarm/current", command: "cd ../.. && echo x > notes.txt", idle: null, active: "pass" },
  { cwd: ".swarm", command: "rm -rf current", idle: SW, active: SW },
  { cwd: ".claude", command: "rm settings.json", idle: BW, active: BW },
  { cwd: ".claude", command: "echo x > notes.md", idle: "pass", active: "pass" },
  { cwd: "src", command: "echo x > a.js", idle: "pass", active: "pass" },
  { cwd: "src", command: "git push", idle: "pass", active: PB }
];

for (const state of ["idle", "active"]) {
  test(`AC-2, AC-3 / TC-02: extra corpus rows with payload cwd (claude, ${state})`, async (t) => {
    const repoRoot = setupRepo(t, state);
    fs.mkdirSync(path.join(repoRoot, ".claude"), { recursive: true });
    const env = cleanEnv();

    for (let i = 0; i < CWD_ROWS.length; i++) {
      const entry = CWD_ROWS[i];
      const expected = entry[state];
      if (expected === null) continue;
      const payloadCwd = path.join(repoRoot, entry.cwd);
      const label = `[${entry.cwd}] ${JSON.stringify(entry.command)}`;
      await t.test(`cwd[${i}] ${label}`, () => {
        const payload = makeClaudePayload(payloadCwd, entry.command);
        const res = decide("claude", JSON.stringify(payload), { env, bundleRoot: REPO_ROOT });
        assert.equal(actualOutcome(res), expected, `${state} claude ${label}: ${JSON.stringify(res)}`);
      });
    }
  });
}

test("AC-3 / TC-06: corrupt run.json passes ~/ write and denies repo write", (t) => {
  const repoRoot = setupRepo(t, "active");
  fs.writeFileSync(path.join(repoRoot, ".swarm", "current", "run.json"), "{corrupt", "utf8");
  const env = cleanEnv();

  const homeRes = decide("claude", JSON.stringify(makeClaudePayload(repoRoot, "cp /tmp/a ~/b")), {
    env,
    bundleRoot: REPO_ROOT
  });
  assert.equal(actualOutcome(homeRes), "pass", `cp /tmp/a ~/b: ${JSON.stringify(homeRes)}`);

  const repoRes = decide("claude", JSON.stringify(makeClaudePayload(repoRoot, "cp /tmp/a src/b")), {
    env,
    bundleRoot: REPO_ROOT
  });
  assert.equal(actualOutcome(repoRes), "E_STATE_CORRUPT", `cp /tmp/a src/b: ${JSON.stringify(repoRes)}`);
});

const EXTRA_CODEX_ROWS = [
  { command: ["bash", "-lc", "cd .swarm/current && rm run.json"], idle: SW, active: SW },
  { command: ["bash", "-lc", "cd .claude && rm settings.json"], idle: BW, active: BW },
  { command: ["bash", "-lc", "cd src && rm a.js"], idle: "pass", active: "pass" },
  { command: ["bash", "-lc", "cd .swarm/current && cat run.json"], idle: "pass", active: "pass" }
];

function makeCodexPayload(repoRoot, command) {
  return {
    session_id: "root-1",
    cwd: repoRoot,
    hook_event_name: "PreToolUse",
    tool_name: "shell",
    tool_input: { command }
  };
}

for (const state of ["idle", "active"]) {
  test(`AC-2, AC-3 / TC-02: extra codex argv rows (codex, ${state})`, async (t) => {
    const repoRoot = setupRepo(t, state, "codex");
    const env = cleanEnv();

    for (let i = 0; i < EXTRA_CODEX_ROWS.length; i++) {
      const entry = EXTRA_CODEX_ROWS[i];
      const expected = entry[state];
      const label = JSON.stringify(entry.command);
      await t.test(`codex[${i}] ${label}`, () => {
        const payload = makeCodexPayload(repoRoot, entry.command);
        const res = decide("codex", JSON.stringify(payload), { env, bundleRoot: REPO_ROOT });
        assert.equal(actualOutcome(res), expected, `${state} codex ${label}: ${JSON.stringify(res)}`);
      });
    }
  });
}
