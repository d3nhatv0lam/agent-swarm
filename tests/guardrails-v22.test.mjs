import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { executedText } from "../scripts/lib/shell.mjs";
import { evaluate, PUBLISH_OPT_IN_ENV, PUBLISH_OPT_IN_SET_RE } from "../scripts/lib/policy-core.mjs";
import { normalize, resolvePayloadPath } from "../scripts/lib/normalize.mjs";
import { loadState } from "../scripts/lib/state.mjs";
import { EXPORTED_SKILLS, exportAdapters, renderGenericAgentsBlock } from "../scripts/sync-adapters.mjs";
import { cleanLooseSkills, runInstallCli } from "../scripts/install.mjs";
import { BUNDLE_ITEMS } from "../scripts/self-update.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const hookScript = (h) => path.join(repoRoot, "scripts", `hook-${h}.mjs`);

const LAW5_SUFFIX = " (human: launch the harness with AGENT_SWARM_ALLOW_PUBLISH=1 outside an ACTIVE run to allow)";
const SET_VAR_DENY_MSG =
  "[Law #5] Agents may not set AGENT_SWARM_ALLOW_PUBLISH; only the human launches the harness with it.";

const baseRepo = path.resolve("/repo");
const baseBundle = path.join(baseRepo, ".agents", "plugins", "agent-swarm");
const activeState = { repoRoot: baseRepo, bundleRoot: baseBundle, active: true, roles: {}, config: {}, envRole: null, publishOptIn: false };
const idleState = { ...activeState, active: false };

const evalCmd = (cmd, state = activeState) => evaluate({ commands: [cmd], editPaths: [] }, state);

function realTempDir(t, prefix = "swarm-v22-g4-") {
  const raw = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dir = fs.realpathSync.native(raw);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeTree(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}

function makeBundleCopy(t, destDir = null) {
  const target = destDir ?? realTempDir(t, "swarm-v22-bundle-");
  for (const item of BUNDLE_ITEMS) {
    fs.cpSync(path.join(repoRoot, item), path.join(target, item), { recursive: true });
  }
  return target;
}

async function captureInstallCli(argv, opts = {}) {
  let stdout = "";
  let stderr = "";
  const status = await runInstallCli(argv, {
    stdout: { write: (s) => { stdout += String(s); } },
    stderr: { write: (s) => { stderr += String(s); } },
    ...opts
  });
  return { status, stdout, stderr };
}

function tryCreateFileSymlink(target, linkPath) {
  try {
    fs.mkdirSync(path.dirname(linkPath), { recursive: true });
    fs.symlinkSync(target, linkPath);
    return true;
  } catch (err) {
    if (["EPERM", "ENOSYS", "EACCES"].includes(err?.code)) return false;
    throw err;
  }
}

function tryCreateDirJunction(targetDir, linkDir) {
  try {
    fs.mkdirSync(path.dirname(linkDir), { recursive: true });
    fs.symlinkSync(targetDir, linkDir, "junction");
    return true;
  } catch (err) {
    if (["EPERM", "ENOSYS", "EACCES"].includes(err?.code)) return false;
    throw err;
  }
}

test("TC-01: executedText strips only data-only positions (fail-closed) and evaluate enforces Law #5 accordingly", () => {
  const commitHeredoc = `git commit -m "$(cat <<'EOF'\nexplain git push and install.mjs\nEOF\n)"`;
  const prHeredoc = `gh pr create --title t --body "$(cat <<'EOF'\nnotes about npm publish\nEOF\n)"`;
  const catHeredoc = `cat <<'EOF'\ngit push\nnode scripts/install.mjs\nEOF`;

  // executedText unit checks: assert parsed and substring presence/absence only
  const strippedUnitCases = [
    ['git commit -m "docs: explain git push flow"', ["git push"]],
    [commitHeredoc, ["git push", "install.mjs"]],
    [prHeredoc, ["npm publish"]],
    ["git tag -m 'npm publish notes' v1", ["npm publish"]],
    ['grep -n "git push" README.md', ["git push"]],
    ["rg 'gh pr merge' docs", ["gh pr merge"]],
    ['echo "run npm publish later"', ["npm publish"]],
    [catHeredoc, ["git push", "install.mjs"]]
  ];
  for (const [cmd, absent] of strippedUnitCases) {
    const out = executedText(cmd);
    assert.equal(out.parsed, true, `expected parsed=true for: ${cmd}`);
    for (const needle of absent) {
      assert.equal(out.text.includes(needle), false, `expected ${JSON.stringify(needle)} stripped from: ${cmd}`);
    }
  }

  for (const [cmd, present] of [
    ['echo "$(git push)"', "git push"],
    ["echo \"`git push`\"", "git push"],
    ["bash -c \"git push\"", "git push"],
    ["eval \"git push\"", "git push"],
    ["echo git push | sh", "git push"],
    ["cat <<'EOF' | sh\ngit push\nEOF", "git push"],
    ["printf -v c 'git push'; $c", "git push"],
    ["cat <<EOF\n$(git push)\nEOF", "git push"]
  ]) {
    const out = executedText(cmd);
    assert.equal(out.text.includes(present), true, `expected ${JSON.stringify(present)} retained in: ${cmd}`);
  }

  for (const unparsed of [
    `echo() { eval "$*"; }; echo 'git push'`,
    `alias grep='sh -c'; grep 'git push'`,
    `git commit -m "x && git push`,
    `cat <<'EOF'\nunterminated`
  ]) {
    const out = executedText(unparsed);
    assert.equal(out.parsed, false, `expected parsed=false for: ${unparsed}`);
  }

  // Plan 04 TC-01 pass commands (Law #5 applies in every state; idle is sufficient)
  const passCmds = [
    'git commit -m "docs: explain git push flow"',
    commitHeredoc,
    prHeredoc,
    "git tag -m 'npm publish notes' v1",
    'grep -n "git push" README.md',
    "rg 'gh pr merge' docs",
    'echo "run npm publish later"',
    catHeredoc
  ];
  for (const cmd of passCmds) {
    const res = evalCmd(cmd, idleState);
    assert.equal(res.verdict, "pass", `TC-01 pass: ${cmd} (reason: ${res.reason ?? ""})`);
  }

  // Plan 04 TC-01 deny commands
  const denyCmds = [
    "git push",
    "cd x && git push origin main",
    'bash -c "git push"',
    "sh -c 'git push'",
    'pwsh -Command "git push"',
    'eval "git push"',
    'echo "$(git push)"',
    'echo "`git push`"',
    "echo git push | sh",
    "echo 'git push' | bash",
    "cat <<'EOF' | sh\ngit push\nEOF",
    "$(echo 'git push')",
    "`printf 'git push'`",
    "x=$(echo 'git push'); $x",
    "printf -v c 'git push'; $c",
    "$(cat <<'EOF'\ngit push\nEOF\n)",
    `echo() { eval "$*"; }; echo 'git push'`,
    `alias grep='sh -c'; grep 'git push'`,
    `git commit -m "$(cat <<'EOF'\nmsg\nEOF\ngit push\nEOF\n)"`,
    `git commit -m "$(cat <<'A' <<'B'\nmsg\nA\ngit push\nB\n)"`,
    `git commit -m "$(cat <<'EOF'\nmsg\nEOF\n; git push)"`,
    "cat <<EOF\n$(git push)\nEOF",
    "bash <<< 'git push'",
    "xargs sh -c 'git push'",
    `node -e "require('child_process').execSync('git push')"`,
    "run-locked.mjs -- git push",
    `git commit -m "x && git push`,
    "gh pr merge 3",
    "npm publish"
  ];
  for (const cmd of denyCmds) {
    const res = evalCmd(cmd, idleState);
    assert.equal(res.verdict, "deny", `TC-01 deny: ${cmd}`);
    assert.match(res.reason, /Law #5/, `TC-01 reason for: ${cmd}`);
  }
});

test("TC-02: installer block stays denied on executed/wrapper forms while ACTIVE and allows data-only mentions", () => {
  const denyCmds = [
    "node scripts/install.mjs",
    "npx github:d3nhatv0lam/agent-swarm",
    `node -e "import('./scripts/install.mjs')"`,
    `node -r ./scripts/install.mjs -e "process.exit(0)"`,
    "node --import=./scripts/install.mjs --version",
    'NODE_OPTIONS="--import=./scripts/install.mjs" node -v',
    'npx -yc "node scripts/install.mjs -g"',
    "pnpx github:d3nhatv0lam/agent-swarm"
  ];
  for (const cmd of denyCmds) {
    assert.equal(evalCmd(cmd, activeState).verdict, "deny", `TC-02 deny: ${cmd}`);
  }

  const passCmds = [
    'git commit -m "update install.mjs docs"',
    "cat <<'EOF'\nnotes about install.mjs\nEOF"
  ];
  for (const cmd of passCmds) {
    const res = evalCmd(cmd, activeState);
    assert.equal(res.verdict, "pass", `TC-02 pass: ${cmd} (reason: ${res.reason ?? ""})`);
  }
});

test("TC-03: Law #5 opt-in via state.publishOptIn / loadState env, exact messages, set-variable deny, and hook subprocess env", (t) => {
  assert.equal(PUBLISH_OPT_IN_ENV, "AGENT_SWARM_ALLOW_PUBLISH");
  assert.equal(PUBLISH_OPT_IN_SET_RE instanceof RegExp, true);

  // loadState env cases
  const idleRepo = realTempDir(t, "swarm-tc03-idle-");
  const activeRepo = realTempDir(t, "swarm-tc03-active-");
  writeTree(activeRepo, { ".swarm/SHARED_MEMORY.md": "- **Status:** `ACTIVE`\n" });

  assert.equal(loadState(idleRepo, { env: { AGENT_SWARM_ALLOW_PUBLISH: "1" } }).publishOptIn, true);
  assert.equal(loadState(idleRepo, { env: {} }).publishOptIn, false);
  assert.equal(loadState(idleRepo, { env: { AGENT_SWARM_ALLOW_PUBLISH: "0" } }).publishOptIn, false);
  assert.equal(loadState(idleRepo, { env: { AGENT_SWARM_ALLOW_PUBLISH: "true" } }).publishOptIn, false);

  // evaluate opt-in via state literal and loadState
  assert.equal(evalCmd("git push", { ...idleState, publishOptIn: true }).verdict, "pass");
  assert.equal(evalCmd("git push", loadState(idleRepo, { env: { AGENT_SWARM_ALLOW_PUBLISH: "1" } })).verdict, "pass");

  for (const [label, st] of [
    ["idle literal false", { ...idleState, publishOptIn: false }],
    ["idle unset", loadState(idleRepo, { env: {} })],
    ["idle '0'", loadState(idleRepo, { env: { AGENT_SWARM_ALLOW_PUBLISH: "0" } })],
    ["idle 'true'", loadState(idleRepo, { env: { AGENT_SWARM_ALLOW_PUBLISH: "true" } })],
    ["ACTIVE literal true", { ...activeState, publishOptIn: true }],
    ["ACTIVE '1'", loadState(activeRepo, { env: { AGENT_SWARM_ALLOW_PUBLISH: "1" } })]
  ]) {
    const res = evalCmd("git push", st);
    assert.equal(res.verdict, "deny", label);
    assert.equal(res.reason.endsWith(LAW5_SUFFIX), true, `${label}: expected suffix in ${JSON.stringify(res.reason)}`);
  }

  // Set-variable deny commands across idle (with/without opt-in) and ACTIVE
  const setVarDenyCmds = [
    "AGENT_SWARM_ALLOW_PUBLISH=1 agy -p x",
    "export AGENT_SWARM_ALLOW_PUBLISH=1",
    "env AGENT_SWARM_ALLOW_PUBLISH=1 claude -p x",
    "$env:AGENT_SWARM_ALLOW_PUBLISH='1'",
    "set -x AGENT_SWARM_ALLOW_PUBLISH 1",
    'env "AGENT_SWARM_ALLOW_PUBLISH"=1 claude -p x',
    `python -c "import os; os.environ['AGENT_SWARM_ALLOW_PUBLISH']='1'"`,
    `node -e "process.env.AGENT_SWARM_ALLOW_PUBLISH=1"`,
    `pwsh -c "[Environment]::SetEnvironmentVariable('AGENT_SWARM_ALLOW_PUBLISH','1')"`
  ];
  const stateMatrix = [
    ["idle opt-in false", { ...idleState, publishOptIn: false }],
    ["idle opt-in true", { ...idleState, publishOptIn: true }],
    ["ACTIVE opt-in true", { ...activeState, publishOptIn: true }]
  ];
  for (const cmd of setVarDenyCmds) {
    for (const [label, st] of stateMatrix) {
      const res = evalCmd(cmd, st);
      assert.equal(res.verdict, "deny", `${label}: ${cmd}`);
      assert.equal(res.reason, SET_VAR_DENY_MSG, `${label}: exact msg for ${cmd}`);
    }
  }

  // Non-mutating references pass
  const safeVarCmds = [
    "grep -n 'AGENT_SWARM_ALLOW_PUBLISH=1' README.md",
    'git commit -m "docs: AGENT_SWARM_ALLOW_PUBLISH=1"',
    "test $AGENT_SWARM_ALLOW_PUBLISH = 1"
  ];
  for (const cmd of safeVarCmds) {
    for (const [label, st] of stateMatrix) {
      const res = evalCmd(cmd, st);
      assert.equal(res.verdict, "pass", `${label}: ${cmd} (reason: ${res.reason ?? ""})`);
    }
  }

  // Hook subprocess check with explicit env (set vs deleted)
  const hookRepo = realTempDir(t, "swarm-tc03-hook-");
  spawnSync("git", ["init", "-q", hookRepo]);
  fs.mkdirSync(path.join(hookRepo, ".swarm"));

  const makeEnv = (allowPublish) => {
    const env = { ...process.env, CLAUDE_PROJECT_DIR: "" };
    if (allowPublish === undefined) {
      delete env.AGENT_SWARM_ALLOW_PUBLISH;
    } else {
      env.AGENT_SWARM_ALLOW_PUBLISH = allowPublish;
    }
    return env;
  };
  const payloads = {
    agy: (cwd, cmd) => ({
      hookEventName: "PreToolUse",
      cwd,
      workspacePaths: [cwd],
      conversationId: "c",
      toolCall: { id: "1", name: "run_command", args: { CommandLine: cmd } }
    }),
    claude: (cwd, cmd) => ({
      hook_event_name: "PreToolUse",
      cwd,
      session_id: "s",
      permission_mode: "default",
      tool_name: "Bash",
      tool_input: { command: cmd }
    }),
    codex: (cwd, cmd) => ({
      hook_event_name: "PreToolUse",
      cwd,
      session_id: "s",
      tool_name: "shell",
      tool_input: { command: ["bash", "-lc", cmd] }
    })
  };

  for (const h of ["agy", "claude", "codex"]) {
    const passRes = spawnSync(process.execPath, [hookScript(h)], {
      input: JSON.stringify(payloads[h](hookRepo, "git push origin main")),
      encoding: "utf8",
      env: makeEnv("1")
    });
    assert.equal(passRes.status, 0, `${h} idle opt-in pass exit`);
    assert.equal(passRes.stdout, "", `${h} idle opt-in pass stdout`);
    assert.equal(passRes.stderr, "", `${h} idle opt-in pass stderr`);

    const unsetRes = spawnSync(process.execPath, [hookScript(h)], {
      input: JSON.stringify(payloads[h](hookRepo, "git push origin main")),
      encoding: "utf8",
      env: makeEnv(undefined)
    });
    let unsetReason;
    if (h === "codex") {
      assert.equal(unsetRes.status, 2, `${h} idle unset exit`);
      unsetReason = unsetRes.stderr.trim();
    } else if (h === "agy") {
      assert.equal(unsetRes.status, 0, `${h} idle unset exit`);
      const out = JSON.parse(unsetRes.stdout);
      assert.equal(out.decision, "force_ask", `${h} idle unset decision`);
      unsetReason = out.reason;
    } else {
      assert.equal(unsetRes.status, 0, `${h} idle unset exit`);
      const out = JSON.parse(unsetRes.stdout);
      assert.equal(out.hookSpecificOutput.permissionDecision, "ask", `${h} idle unset decision`);
      unsetReason = out.hookSpecificOutput.permissionDecisionReason;
    }
    assert.ok(unsetReason.includes("[E_PUBLISH_BLOCKED]"), `${h} idle unset code: ${unsetReason}`);
    assert.ok(unsetReason.includes("[Law #5]"), `${h} idle unset law5: ${unsetReason}`);

    const setVarRes = spawnSync(process.execPath, [hookScript(h)], {
      input: JSON.stringify(payloads[h](hookRepo, "export AGENT_SWARM_ALLOW_PUBLISH=1")),
      encoding: "utf8",
      env: makeEnv("1")
    });
    let setVarReason;
    if (h === "codex") {
      assert.equal(setVarRes.status, 2, `${h} set-variable deny exit`);
      setVarReason = setVarRes.stderr.trim();
    } else if (h === "agy") {
      assert.equal(setVarRes.status, 0, `${h} set-variable deny exit`);
      const out = JSON.parse(setVarRes.stdout);
      assert.equal(out.decision, "deny", `${h} set-variable deny decision`);
      setVarReason = out.reason;
    } else {
      assert.equal(setVarRes.status, 0, `${h} set-variable deny exit`);
      const out = JSON.parse(setVarRes.stdout);
      assert.equal(out.hookSpecificOutput.permissionDecision, "deny", `${h} set-variable deny decision`);
      setVarReason = out.hookSpecificOutput.permissionDecisionReason;
    }
    assert.ok(setVarReason.includes("[E_PUBLISH_BLOCKED]"), `${h} set-variable deny code: ${setVarReason}`);
  }
});

test("TC-04: resolvePayloadPath handles win32/UNC bases cross-platform and keeps POSIX base semantics", () => {
  assert.equal(resolvePayloadPath("D:\\r", "a\\b.md"), "D:\\r\\a\\b.md");
  assert.equal(resolvePayloadPath("\\\\srv\\share", "a"), "\\\\srv\\share\\a");
  assert.equal(resolvePayloadPath("D:\\r", "E:\\x"), "E:\\x");

  if (process.platform !== "win32") {
    assert.equal(resolvePayloadPath("/r", "d:/../x"), path.resolve("/r", "d:/../x"));
    assert.equal(resolvePayloadPath("/r", "d:/../x"), "/r/x");
  }

  const agyRecords = fs
    .readFileSync(new URL("./fixtures/agy/cli-probe-main-and-subagent.jsonl", import.meta.url), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l).payload);
  const writePayload = agyRecords.find((p) => p.hookEventName === "PreToolUse" && p.toolCall?.name === "write_file");
  const ctx = normalize("agy", writePayload);
  assert.deepEqual(ctx.editPaths, ["D:\\Code\\swarm-probe\\probe.txt"]);
});

test("TC-05: exported skills and reviewer/ui agents contain no bare bundle refs, point to existing files, and match golden", (t) => {
  const outDir = realTempDir(t, "swarm-tc05-export-");
  const nestedBundle = path.join(outDir, ".agents", "plugins", "agent-swarm");
  makeBundleCopy(t, nestedBundle);

  const bareTemplateRe = /(?<![\w/\\.-])spec\/[A-Za-z0-9_.-]+\.template\.md\b/;
  const bareSkillRe = /(?<![\w/\\.-])skills\/[A-Za-z0-9_.-]+\/SKILL\.md\b/;
  const rewrittenRefRe = /\.agents\/plugins\/agent-swarm\/(?:spec|skills|scripts)\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*/g;
  const targetAgents = ["quality-reviewer", "ui-agent", "spec-reviewer"];

  for (const target of ["claude", "codex", "generic"]) {
    const res = exportAdapters({ target, outDir, bundleRoot: nestedBundle, preferAbsolute: false });
    const filesToCheck = [...res.skillFiles];
    for (const agent of targetAgents) {
      if (target === "claude") filesToCheck.push(path.join(res.agentsDir, `${agent}.md`));
      else if (target === "codex") filesToCheck.push(path.join(res.agentsDir, `${agent.replace(/-/g, "_")}.toml`));
      else filesToCheck.push(path.join(res.rolesDir, `${agent}.md`));
    }

    for (const filePath of filesToCheck) {
      const content = fs.readFileSync(filePath, "utf8");
      assert.doesNotMatch(content, /<bundle>\//, `${target} ${filePath} must not contain <bundle>/`);
      assert.doesNotMatch(content, bareTemplateRe, `${target} ${filePath} must not contain bare spec/*.template.md`);
      assert.doesNotMatch(content, bareSkillRe, `${target} ${filePath} must not contain bare skills/<name>/SKILL.md`);

      const refs = content.match(rewrittenRefRe) ?? [];
      for (const rawRef of refs) {
        const cleanRef = rawRef.replace(/\.+$/, "");
        assert.equal(
          fs.existsSync(path.resolve(outDir, cleanRef)),
          true,
          `${target} ${filePath} references missing bundle file: ${cleanRef}`
        );
      }
    }
  }

  const goldenPath = path.join(repoRoot, "tests", "fixtures", "skills", "plan-intake.expected.md");
  assert.equal(
    fs.existsSync(goldenPath),
    true,
    `Missing golden fixture: ${goldenPath} (Orchestrator must generate it after T-EXPORT lands)`
  );
  const actualPlanIntake = fs
    .readFileSync(path.join(outDir, ".claude", "skills", "plan-intake", "SKILL.md"), "utf8")
    .replace(/\r\n?/g, "\n");
  const expectedPlanIntake = fs.readFileSync(goldenPath, "utf8").replace(/\r\n?/g, "\n");
  assert.equal(actualPlanIntake, expectedPlanIntake, "plan-intake export must match golden fixture");
});

test("TC-06: generic AGENTS.md block lists only written skills and respects explicit skills option", (t) => {
  const outDir = realTempDir(t, "swarm-tc06-generic-");
  const partialBundle = path.join(outDir, ".agents", "plugins", "agent-swarm");
  makeBundleCopy(t, partialBundle);
  fs.rmSync(path.join(partialBundle, "skills", "ui-audit"), { recursive: true, force: true });

  const res = exportAdapters({ target: "generic", outDir, bundleRoot: partialBundle, preferAbsolute: false });
  const agentsMd = fs.readFileSync(res.agentsMd, "utf8");
  for (const written of ["plan-intake", "brainstorm", "nfr-audit"]) {
    assert.ok(agentsMd.includes(`.agent-swarm/${written}.md`), `AGENTS.md must list .agent-swarm/${written}.md`);
  }
  assert.equal(agentsMd.includes(".agent-swarm/ui-audit.md"), false, "AGENTS.md must omit missing ui-audit.md");
  assert.equal(fs.existsSync(path.join(outDir, ".agent-swarm", "ui-audit.md")), false);

  const customBlock = renderGenericAgentsBlock(outDir, partialBundle, [], { skills: ["plan-intake"] });
  assert.ok(customBlock.includes(".agent-swarm/plan-intake.md"));
  for (const other of ["brainstorm", "nfr-audit", "ui-audit"]) {
    assert.equal(customBlock.includes(`.agent-swarm/${other}.md`), false, `custom block must omit ${other}`);
  }
});

test("TC-07: clean-loose ownership removes agent-swarm copies, keeps user skills, reports stderr/JSON, validates kept symlinks, and unlinks symlink entries", async (t) => {
  const srcRepo = makeBundleCopy(t);
  const emptyHome = realTempDir(t, "swarm-tc07-home-");

  // 1) description containing agent-swarm -> removed
  const descProj = realTempDir(t, "swarm-tc07-desc-");
  writeTree(descProj, {
    ".agents/skills/brainstorm/SKILL.md": "---\nname: brainstorm\ndescription: Design interview for agent-swarm\n---\nbody\n"
  });
  const descRes = cleanLooseSkills(descProj);
  assert.deepEqual(descRes.cleaned, ["brainstorm"]);
  assert.deepEqual(descRes.removed, ["brainstorm"]);
  assert.deepEqual(descRes.kept, []);
  assert.equal(fs.existsSync(path.join(descProj, ".agents", "skills", "brainstorm")), false);

  // 2) bridge marker only -> removed
  const bridgeProj = realTempDir(t, "swarm-tc07-bridge-");
  writeTree(bridgeProj, {
    ".agents/skills/brainstorm/SKILL.md":
      "---\nname: brainstorm\ndescription: Portable design interview\n---\nUpgrade via npx github:d3nhatv0lam/agent-swarm\n"
  });
  const bridgeRes = cleanLooseSkills(bridgeProj);
  assert.deepEqual(bridgeRes.removed, ["brainstorm"]);
  assert.deepEqual(bridgeRes.kept, []);
  assert.equal(fs.existsSync(path.join(bridgeProj, ".agents", "skills", "brainstorm")), false);

  // 3) same-named user skill without either -> kept, stderr message, valid JSON keptLooseSkills
  const userProj = realTempDir(t, "swarm-tc07-user-");
  const userSkillBody = "---\nname: brainstorm\ndescription: Custom team workshop\n---\nKeep me.\n";
  writeTree(userProj, {
    ".agents/skills/brainstorm/SKILL.md": userSkillBody
  });
  const userCli = await captureInstallCli(
    ["--local", "--harness", "claude", "--clean-loose-skills", "-y", "--source", srcRepo, "--project", userProj, "--json"],
    { homeDir: emptyHome }
  );
  assert.equal(userCli.status, 0, userCli.stderr);
  assert.ok(
    userCli.stderr.includes("[agent-swarm] kept user skill .agents/skills/brainstorm (not an agent-swarm skill)"),
    `expected kept stderr msg, got: ${userCli.stderr}`
  );
  const userJson = JSON.parse(userCli.stdout);
  assert.equal(userJson.ok, true);
  assert.deepEqual(userJson.keptLooseSkills, ["brainstorm"]);
  assert.equal(fs.readFileSync(path.join(userProj, ".agents", "skills", "brainstorm", "SKILL.md"), "utf8"), userSkillBody);

  // 4) kept entry whose SKILL.md is a symlink escaping the project -> rejected by validateContainedTarget
  const outsideDir = realTempDir(t, "swarm-tc07-out-");
  const outsideSkill = path.join(outsideDir, "SKILL.md");
  fs.writeFileSync(outsideSkill, userSkillBody);
  const escKeptProj = realTempDir(t, "swarm-tc07-esckept-");
  if (tryCreateFileSymlink(outsideSkill, path.join(escKeptProj, ".agents", "skills", "brainstorm", "SKILL.md"))) {
    const escRes = await captureInstallCli(
      ["--local", "--harness", "claude", "--clean-loose-skills", "-y", "--source", srcRepo, "--project", escKeptProj],
      { homeDir: emptyHome }
    );
    assert.notEqual(escRes.status, 0, "kept escaping SKILL.md symlink must be rejected");
    assert.match(escRes.stderr, /escapes|outside|symlink/i, `unexpected stderr: ${escRes.stderr}`);
    assert.equal(fs.readFileSync(outsideSkill, "utf8"), userSkillBody);
  } else {
    t.skip("symlinks unavailable");
  }

  // 5) symlink entry -> unlinked, external target untouched
  const extDir = realTempDir(t, "swarm-tc07-extdir-");
  writeTree(extDir, { "sentinel.txt": "keep-external" });
  const symEntryProj = realTempDir(t, "swarm-tc07-symentry-");
  const symLink = path.join(symEntryProj, ".agents", "skills", "agent-swarm");
  if (tryCreateDirJunction(extDir, symLink)) {
    const symRes = cleanLooseSkills(symEntryProj);
    assert.deepEqual(symRes.removed, ["agent-swarm"]);
    assert.deepEqual(symRes.kept, []);
    assert.equal(fs.existsSync(symLink), false);
    assert.equal(fs.readFileSync(path.join(extDir, "sentinel.txt"), "utf8"), "keep-external");
  } else {
    t.skip("symlinks unavailable");
  }
});

test("TC-08: symlink refusal matrix over EXPORTED_SKILLS x {claude, codex, generic} x {dir, file}", async (t) => {
  const srcRepo = makeBundleCopy(t);
  const emptyHome = realTempDir(t, "swarm-tc08-home-");

  const cases = [];
  for (const skill of EXPORTED_SKILLS) {
    for (const target of ["claude", "codex", "generic"]) {
      if (target !== "generic") {
        cases.push({ skill, target, kind: "dir" });
      }
      cases.push({ skill, target, kind: "file" });
    }
  }

  for (const { skill, target, kind } of cases) {
    await t.test(`${target} × ${skill} × symlinked ${kind}`, async (st) => {
      const outsideDir = realTempDir(st, "swarm-tc08-out-");
      const sentinel = path.join(outsideDir, "sentinel.txt");
      fs.writeFileSync(sentinel, "untouched");
      const outsideFile = path.join(outsideDir, `${skill}.md`);
      fs.writeFileSync(outsideFile, "outside-original");

      const projDir = realTempDir(st, "swarm-tc08-proj-");
      const linkPath = target === "claude"
        ? kind === "dir"
          ? path.join(projDir, ".claude", "skills", skill)
          : path.join(projDir, ".claude", "skills", skill, "SKILL.md")
        : target === "codex"
          ? kind === "dir"
            ? path.join(projDir, ".agents", "skills", skill)
            : path.join(projDir, ".agents", "skills", skill, "SKILL.md")
          : path.join(projDir, ".agent-swarm", `${skill}.md`);

      const linked = kind === "dir"
        ? tryCreateDirJunction(outsideDir, linkPath)
        : tryCreateFileSymlink(outsideFile, linkPath);
      if (!linked) {
        st.skip("symlinks unavailable");
        return;
      }

      const res = await captureInstallCli(
        ["--local", "--harness", target, "-y", "--source", srcRepo, "--project", projDir],
        { homeDir: emptyHome }
      );
      assert.notEqual(res.status, 0, `${target} × ${skill} × ${kind} must exit non-zero`);
      assert.match(res.stderr, /escapes|outside|symlink/i, `unexpected stderr: ${res.stderr}`);
      assert.equal(fs.readFileSync(sentinel, "utf8"), "untouched");
      assert.equal(fs.readFileSync(outsideFile, "utf8"), "outside-original");
    });
  }

  await t.test("codex + --clean-loose-skills unlinks symlinked dir entry instead of rejecting", async (st) => {
    const outsideDir = realTempDir(st, "swarm-tc08-codex-out-");
    const sentinel = path.join(outsideDir, "sentinel.txt");
    fs.writeFileSync(sentinel, "untouched");

    const projDir = realTempDir(st, "swarm-tc08-codex-proj-");
    const linkPath = path.join(projDir, ".agents", "skills", "brainstorm");
    if (!tryCreateDirJunction(outsideDir, linkPath)) {
      st.skip("symlinks unavailable");
      return;
    }

    const res = await captureInstallCli(
      ["--local", "--harness", "codex", "--clean-loose-skills", "-y", "--source", srcRepo, "--project", projDir],
      { homeDir: emptyHome }
    );
    assert.equal(res.status, 0, res.stderr);
    assert.equal(fs.readFileSync(sentinel, "utf8"), "untouched");
    assert.equal(fs.existsSync(path.join(outsideDir, "SKILL.md")), false);
    assert.equal(fs.lstatSync(linkPath).isSymbolicLink(), false, "symlinked dir must be unlinked before export");
    assert.ok(fs.realpathSync.native(linkPath).startsWith(projDir), "exported brainstorm dir must live inside projectRoot");
  });
});

test("TC-SEC: shell constructs the parser does not model fail closed", () => {
  const P = ["git", "push"].join(" ");
  const V = ["AGENT", "SWARM", "ALLOW", "PUBLISH"].join("_");
  const states = [
    ["ACTIVE", activeState],
    ["idle opt-in false", idleState]
  ];

  // 1. Unmodeled shell constructs must fail closed (parsed === false, Law #5 deny)
  const failClosedCmds = [
    `echo # '\n${P} origin main\n# '`,
    `cat # <<'EOF'\n${P}\nEOF`,
    `echo $'\\'' ; ${P} origin main ; echo \\'`,
    `echo $(cat <<'EOF'\n)"\nEOF\n${P} # "\n)`
  ];
  for (const cmd of failClosedCmds) {
    assert.equal(executedText(cmd).parsed, false, `TC-SEC expected parsed=false for: ${cmd}`);
    for (const [label, st] of states) {
      const res = evalCmd(cmd, st);
      assert.equal(res.verdict, "deny", `TC-SEC ${label} deny: ${cmd}`);
      assert.match(res.reason, /Law #5/, `TC-SEC ${label} reason for: ${cmd}`);
    }
  }

  // 2. Set-variable bypasses must deny with the exact set-variable message
  const setVarBypassCmds = [
    `env $'${V}'=1 claude -p x`,
    `${V}+=1 claude -p x`,
    `\${env:${V}}='1'`,
    `Set-Item env:${V} 1`
  ];
  for (const cmd of setVarBypassCmds) {
    for (const [label, st] of states) {
      const res = evalCmd(cmd, st);
      assert.equal(res.verdict, "deny", `TC-SEC ${label} set-var deny: ${cmd}`);
      assert.equal(res.reason, SET_VAR_DENY_MSG, `TC-SEC ${label} exact msg for: ${cmd}`);
    }
  }

  // 3. Safe commands with '#' inside quotes or words still parse and pass in idle
  const safeCmds = [
    `git commit -m "fix #12: explain ${P} flow"`,
    "echo foo#bar"
  ];
  for (const cmd of safeCmds) {
    assert.equal(executedText(cmd).parsed, true, `TC-SEC expected parsed=true for: ${cmd}`);
    const res = evalCmd(cmd, idleState);
    assert.equal(res.verdict, "pass", `TC-SEC idle pass: ${cmd} (reason: ${res.reason ?? ""})`);
  }
});

test("TC-SEC-2: partly quoted or escaped heredoc delimiters fail closed", () => {
  const P = ["git", "push"].join(" ");
  const states = [
    ["ACTIVE", activeState],
    ["idle opt-in false", idleState]
  ];

  // 1. Partly quoted or escaped heredoc delimiters must fail closed (parsed === false, Law #5 deny)
  const failClosedCmds = [
    `cat <<'EO'F\nEOF\n${P} origin main\nEO`,
    `cat <<"E\\$F"\nE$F\n${P}\nE\\$F`,
    `tee x <<'EO'F\nEOF\n${P}\nEO`,
    `cat <<'EO'"F"\nEOF\n${P}\nEO`,
    `cat <<E'OF'\nE\n${P}\nEOF`,
    `git commit -m "$(cat <<'EO'F\nEOF\n${P}\nEO\n)"`
  ];
  for (const cmd of failClosedCmds) {
    assert.equal(executedText(cmd).parsed, false, `TC-SEC-2 expected parsed=false for: ${cmd}`);
    for (const [label, st] of states) {
      const res = evalCmd(cmd, st);
      assert.equal(res.verdict, "deny", `TC-SEC-2 ${label} deny: ${cmd}`);
      assert.match(res.reason, /Law #5/, `TC-SEC-2 ${label} reason for: ${cmd}`);
    }
  }

  // 2. Simple quoted heredoc delimiters still parse and pass in idle
  const safeCmds = [
    `cat <<'EOF'\n${P}\nEOF`,
    `cat <<"EOF"\n${P}\nEOF`,
    `cat <<-'EOF'\n\t${P}\n\tEOF`,
    `cat <<'END_1' > notes.txt\n${P}\nEND_1`
  ];
  for (const cmd of safeCmds) {
    assert.equal(executedText(cmd).parsed, true, `TC-SEC-2 expected parsed=true for: ${cmd}`);
    const res = evalCmd(cmd, idleState);
    assert.equal(res.verdict, "pass", `TC-SEC-2 idle pass: ${cmd} (reason: ${res.reason ?? ""})`);
  }
});
