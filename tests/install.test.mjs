import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  BUNDLE_SOURCE_ROOT,
  cleanLooseSkills,
  defaultShimDir,
  detectExistingInstall,
  detectInstalledHarnesses,
  ensureGitignoreSwarmEntry,
  expandHomePath,
  findCommandOnPath,
  GLOBAL_HARNESSES,
  installBundle,
  localBundleDir,
  isDirOnPath,
  LOCAL_HARNESSES,
  LOOSE_SKILL_NAMES,
  parseHarnessList,
  runInstallCli,
  runInteractiveWizard
} from "../scripts/install.mjs";
import { BUNDLE_ITEMS } from "../scripts/self-update.mjs";
import { toPosix } from "../scripts/lib/glob.mjs";
import { writeShim } from "../scripts/lib/shim.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const installCliPath = path.join(repoRoot, "scripts", "install.mjs");
const canonicalModels = JSON.parse(fs.readFileSync(path.join(repoRoot, "models.json"), "utf8"));

const BANNED_MODEL_NAMES =
  /\b(gemini-\d[\w-]*|claude-(?:opus|sonnet|haiku)[\w-]*|opus|sonnet|haiku|gpt-\d[\w.-]*|o[134]-mini|deepseek-[\w-]+|kimi-[\w-]+)\b/i;

function realTempDir(t, prefix = "swarm-inst-") {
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

function makeSourceRepo(t, { status = null, withGit = false } = {}) {
  const root = realTempDir(t, "swarm-inst-src-");
  for (const item of BUNDLE_ITEMS) {
    fs.cpSync(path.join(repoRoot, item), path.join(root, item), { recursive: true });
  }
  if (status === "ACTIVE") {
    writeTree(root, {
      ".swarm/current/run.json": "{}\n"
    });
  }
  if (withGit) {
    const init = spawnSync("git", ["init", "-q"], { cwd: root, encoding: "utf8", windowsHide: true });
    assert.equal(init.status, 0, init.stderr);
    const add = spawnSync("git", ["add", "."], { cwd: root, encoding: "utf8", windowsHide: true });
    assert.equal(add.status, 0, add.stderr);
    const commit = spawnSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@local.invalid", "commit", "-q", "-m", "seed"],
      { cwd: root, encoding: "utf8", windowsHide: true }
    );
    assert.equal(commit.status, 0, commit.stderr);
  }
  return root;
}

async function captureInstallCli(argv, opts = {}) {
  // Without them the installer reads this repository, which can have a run, and the real home folder.
  assert.ok(opts.homeDir && (opts.cwd || argv.includes("--project")), `pass a home and a project folder: ${argv.join(" ")}`);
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

test("TC-01a: exported constants and detectInstalledHarnesses detect markers accurately without agy bias", (t) => {
  assert.equal(BUNDLE_SOURCE_ROOT, path.resolve(repoRoot));
  assert.deepEqual(LOCAL_HARNESSES, ["claude", "codex", "generic"]);
  assert.deepEqual(GLOBAL_HARNESSES, ["agy", "claude", "codex"]);
  assert.deepEqual(LOOSE_SKILL_NAMES, ["agent-swarm", "d3n-plan-intake", "d3n-brainstorm", "d3n-nfr-audit", "d3n-ui-audit", "d3n-ui-design", "d3n-test-audit", "d3n-light", "plan-intake", "brainstorm", "nfr-audit", "ui-audit"]);
  for (const c of [LOCAL_HARNESSES, GLOBAL_HARNESSES, LOOSE_SKILL_NAMES]) {
    assert.equal(Object.isFrozen(c), true);
  }

  const emptyHome = realTempDir(t, "swarm-det-ehome-");
  const emptyProj = realTempDir(t, "swarm-det-eproj-");
  assert.deepEqual(detectInstalledHarnesses({ projectRoot: emptyProj, homeDir: emptyHome, target: "local" }), []);
  assert.deepEqual(detectInstalledHarnesses({ projectRoot: emptyProj, homeDir: emptyHome, target: "global" }), []);

  // Project-only .claude -> detects ["claude"] in local, [] in global (never hardcodes agy)
  const claudeOnlyProj = realTempDir(t, "swarm-det-cproj-");
  fs.mkdirSync(path.join(claudeOnlyProj, ".claude"), { recursive: true });
  assert.deepEqual(detectInstalledHarnesses({ projectRoot: claudeOnlyProj, homeDir: emptyHome, target: "local" }), ["claude"]);
  assert.deepEqual(detectInstalledHarnesses({ projectRoot: claudeOnlyProj, homeDir: emptyHome, target: "global" }), []);

  // Project CLAUDE.md, .codex, AGENTS.md, .cursor, .windsurf, .github/copilot-instructions.md, .agents/plugins
  for (const [marker, expected] of [
    ["CLAUDE.md", ["claude"]],
    [".codex/config.toml", ["codex"]],
    ["AGENTS.md", ["generic"]],
    [".cursor/rules.md", ["generic"]],
    [".windsurf/rules.md", ["generic"]],
    [".github/copilot-instructions.md", ["generic"]],
    [".agents/plugins/keep.txt", []]
  ]) {
    const proj = realTempDir(t, "swarm-det-mk-");
    writeTree(proj, { [marker]: "x" });
    assert.deepEqual(detectInstalledHarnesses({ projectRoot: proj, homeDir: emptyHome, target: "local" }), expected, marker);
  }

  // Home markers (.gemini, .claude.json, .codex) and canonical ordering
  const fullHome = realTempDir(t, "swarm-det-fhome-");
  fs.mkdirSync(path.join(fullHome, ".gemini"), { recursive: true });
  fs.writeFileSync(path.join(fullHome, ".claude.json"), "{}");
  fs.mkdirSync(path.join(fullHome, ".codex"), { recursive: true });
  const genericProj = realTempDir(t, "swarm-det-gproj-");
  fs.writeFileSync(path.join(genericProj, "AGENTS.md"), "# Agents\n");

  assert.deepEqual(
    detectInstalledHarnesses({ projectRoot: genericProj, homeDir: fullHome, target: "local" }),
    ["claude", "codex", "generic"]
  );
  assert.deepEqual(
    detectInstalledHarnesses({ projectRoot: genericProj, homeDir: fullHome, target: "global" }),
    ["agy", "claude", "codex"]
  );
});

test("TC-01b: Interactive Wizard happy path (multi-select claude,codex + cleanLoose) and clean cancel (aborted: true)", async (t) => {
  const srcRepo = makeSourceRepo(t);
  const emptyHome = realTempDir(t, "swarm-wiz-home-");
  const projDir = realTempDir(t, "swarm-wiz-proj-");
  writeTree(projDir, {
    ".claude/settings.local.json": "{}",
    ".agents/skills/agent-swarm/SKILL.md": "---\nname: agent-swarm\ndescription: Stale agent-swarm skill\n---\nloose",
    ".agents/skills/custom-user/SKILL.md": "---\nname: custom-user\n---\nkeep"
  });

  // 1) Happy path with wizardRunner when CLI args omit scope & --harness
  let wizardCalls = 0;
  let seenInitial = null;
  let seenOpts = null;
  let preInstallDetected = null;
  const happyRes = await captureInstallCli(["--source", srcRepo, "--project", projDir], {
    isTTY: true,
    homeDir: emptyHome,
    wizardRunner: async (initial, opts) => {
      wizardCalls++;
      seenInitial = initial;
      seenOpts = opts;
      preInstallDetected = detectInstalledHarnesses({
        projectRoot: opts.projectRoot,
        homeDir: opts.homeDir,
        target: "local"
      });
      return {
        aborted: false,
        target: "local",
        harnesses: ["claude", "codex"],
        cleanLoose: true
      };
    }
  });
  assert.equal(happyRes.status, 0, happyRes.stderr);
  assert.equal(wizardCalls, 1);
  assert.equal(seenOpts.projectRoot, projDir);
  assert.equal(seenOpts.homeDir, emptyHome);
  assert.deepEqual(preInstallDetected, ["claude"]);
  if (Array.isArray(seenInitial?.harnesses) && seenInitial.harnesses.length > 0) {
    assert.deepEqual(seenInitial.harnesses, ["claude"], "wizard must not hardcode agy when only .claude exists");
  }

  const dest = localBundleDir(emptyHome, projDir);
  const meta = JSON.parse(fs.readFileSync(path.join(dest, ".installed-meta.json"), "utf8"));
  assert.equal("profile" in meta, false);
  assert.deepEqual(meta.harnesses, ["claude", "codex"]);

  const codeMd = fs.readFileSync(path.join(projDir, ".claude", "agents", "code-agent.md"), "utf8");
  const codeToml = fs.readFileSync(path.join(projDir, ".codex", "agents", "code_agent.toml"), "utf8");
  assert.doesNotMatch(codeMd, /^model:/m);
  assert.doesNotMatch(codeToml, /^model(?:_reasoning_effort)? =/m);

  assert.match(fs.readFileSync(path.join(projDir, ".agents", "skills", "agent-swarm", "SKILL.md"), "utf8"), /^# Agent Swarm/m, "loose copy must be replaced");
  assert.equal(fs.existsSync(path.join(projDir, ".agents", "skills", "custom-user", "SKILL.md")), true);
  assert.equal(fs.existsSync(path.join(projDir, ".agents", "skills", "d3n-plan-intake", "SKILL.md")), true);
  assert.match(fs.readFileSync(path.join(projDir, ".gitignore"), "utf8"), /^\.swarm\/$/m);
  assert.equal(fs.existsSync(path.join(emptyHome, ".gemini")), false);

  // 2) Cancel path (aborted: true) -> exits 0 with zero disk writes
  const cancelProj = realTempDir(t, "swarm-wiz-cancel-");
  fs.mkdirSync(path.join(cancelProj, ".claude"), { recursive: true });
  const cancelRes = await captureInstallCli(["--source", srcRepo, "--project", cancelProj], {
    isTTY: true,
    homeDir: emptyHome,
    wizardRunner: async () => ({ aborted: true })
  });
  assert.equal(cancelRes.status, 0, cancelRes.stderr);
  assert.match(cancelRes.stdout + cancelRes.stderr, /cancel|abort/i);
  assert.deepEqual(fs.readdirSync(cancelProj), [".claude"]);
  assert.equal(fs.existsSync(path.join(cancelProj, ".agents")), false);
  assert.equal(fs.existsSync(path.join(cancelProj, ".codex")), false);
  assert.equal(fs.existsSync(path.join(cancelProj, ".gitignore")), false);

  // 3) Interactive gate invokes wizard when either scope or --harness is missing, and skips wizard when both are given
  let partialCalls = 0;
  const partialRes = await captureInstallCli(["--local", "--source", srcRepo, "--project", cancelProj], {
    isTTY: true,
    homeDir: emptyHome,
    wizardRunner: async () => {
      partialCalls++;
      return { aborted: true };
    }
  });
  assert.equal(partialRes.status, 0);
  assert.equal(partialCalls, 1);

  let bothCalls = 0;
  const skipWizProj = realTempDir(t, "swarm-wiz-skip-");
  const bothRes = await captureInstallCli(
    ["--local", "--harness", "claude", "--source", srcRepo, "--project", skipWizProj],
    {
      isTTY: true,
      homeDir: emptyHome,
      wizardRunner: async () => {
        bothCalls++;
        return { aborted: false, target: "local", harnesses: ["claude"], cleanLoose: false };
      }
    }
  );
  assert.equal(bothRes.status, 0, bothRes.stderr);
  assert.equal(bothCalls, 0);

  // 4) Direct runInteractiveWizard aborts cleanly on Ctrl+C (\x03) without disk writes
  const fakeStdin = new PassThrough();
  fakeStdin.isTTY = true;
  fakeStdin.isRaw = false;
  fakeStdin.setRawMode = () => fakeStdin;
  let wizStdout = "";
  const wizPromise = runInteractiveWizard(
    { target: "local", harnesses: ["claude"], cleanLoose: false },
    {
      stdin: fakeStdin,
      stdout: { write: (s) => { wizStdout += String(s); } },
      projectRoot: cancelProj,
      homeDir: emptyHome
    }
  );
  setImmediate(() => {
    fakeStdin.push("\x03");
  });
  const directAbort = await wizPromise;
  assert.equal(directAbort.aborted, true);
  assert.ok(wizStdout.length > 0);
});

test("TC-02: Non-interactive -y auto-detects claude without agy bias and rejects 0-harness projects with exit 1", async (t) => {
  const srcRepo = makeSourceRepo(t);
  const emptyHome = realTempDir(t, "swarm-tc02-home-");
  const projClaude = realTempDir(t, "swarm-tc02-claude-");
  fs.mkdirSync(path.join(projClaude, ".claude"), { recursive: true });

  const autoRes = await captureInstallCli(
    ["-y", "--source", srcRepo, "--project", projClaude, "--json"],
    { homeDir: emptyHome, isTTY: false }
  );
  assert.equal(autoRes.status, 0, autoRes.stderr);
  const autoJson = JSON.parse(autoRes.stdout);
  assert.equal(autoJson.ok, true);
  assert.equal(autoJson.target, "local");
  assert.deepEqual(autoJson.harnesses, ["claude"]);
  assert.deepEqual(autoJson.adaptersExported, ["claude"]);
  assert.equal(fs.existsSync(path.join(projClaude, ".claude", "settings.json")), true);
  assert.equal(fs.existsSync(path.join(projClaude, ".codex")), false);
  assert.equal(fs.existsSync(path.join(projClaude, "AGENTS.md")), false);
  assert.equal(fs.existsSync(path.join(emptyHome, ".gemini")), false);

  // Zero harness markers in both emptyProj and emptyHome -> exit 1 with actionable --harness error
  const emptyProj = realTempDir(t, "swarm-tc02-empty-");
  const zeroText = await captureInstallCli(["-y", "--source", srcRepo, "--project", emptyProj], {
    homeDir: emptyHome,
    isTTY: false
  });
  assert.equal(zeroText.status, 1);
  assert.match(zeroText.stderr, /--harness/);

  const zeroJson = await captureInstallCli(["-y", "--source", srcRepo, "--project", emptyProj, "--json"], {
    homeDir: emptyHome,
    isTTY: true
  });
  assert.equal(zeroJson.status, 1);
  const parsedZero = JSON.parse(zeroJson.stdout);
  assert.equal(parsedZero.ok, false);
  assert.match(parsedZero.error, /--harness/);

  const zeroNonTty = await captureInstallCli(["--source", srcRepo, "--project", emptyProj], {
    homeDir: emptyHome,
    isTTY: false
  });
  assert.equal(zeroNonTty.status, 1);
  assert.match(zeroNonTty.stderr, /--harness/);

  assert.deepEqual(fs.readdirSync(emptyProj), []);
  assert.deepEqual(fs.readdirSync(emptyHome), [".agent-swarm"]);
  assert.deepEqual(fs.readdirSync(path.join(emptyHome, ".agent-swarm")), [path.basename(autoJson.dest)], "only the first install may write a bundle");
});

test("plain install output has one line per agent, with the Codex note on its own line", async (t) => {
  const source = makeSourceRepo(t);
  const opts = { homeDir: realTempDir(t, "swarm-lines-home-"), cwd: realTempDir(t, "swarm-lines-cwd-") };
  const argv = ["-g", "--harness", "agy,claude,codex", "-y", "--source", source];
  const agents = (out) => out.split("\n").filter((l) => /^  (Antigravity|Claude Code|OpenAI Codex CLI): /.test(l));
  const dry = await captureInstallCli([...argv, "--dry-run"], opts);
  assert.deepEqual(agents(dry.stdout), [
    "  Antigravity: loads this bundle directly",
    "  Claude Code: adapter would be exported",
    "  OpenAI Codex CLI: adapter would be exported"
  ]);
  const real = await captureInstallCli(argv, opts);
  assert.equal(real.status, 0, real.stderr);
  assert.deepEqual(agents(real.stdout), [
    "  Antigravity: loads this bundle directly",
    "  Claude Code: adapter exported",
    "  OpenAI Codex CLI: adapter exported (run /hooks inside Codex CLI to approve .codex/hooks.json)"
  ]);
  const custom = await captureInstallCli(["-g", "--harness", "agy", "-y", "--dry-run", "--source", source, "--dest", path.join(opts.homeDir, "custom")], opts);
  assert.deepEqual(agents(custom.stdout), [`  Antigravity: loads a bundle only from ${path.join(opts.homeDir, ".gemini", "config", "plugins", "agent-swarm")}`]);
});

test("TC-03: Global (-g) Antigravity vs Vendor-Neutral Global (-g --harness claude,codex -y) with zero ~/.gemini and absolute POSIX paths", async (t) => {
  const srcRepo = makeSourceRepo(t);
  const cwdProj = realTempDir(t, "swarm-tc03-cwd-");

  // 1) Global Antigravity -> <homeDir>/.gemini/config/plugins/agent-swarm
  const agyHome = realTempDir(t, "swarm-tc03-agyhome-");
  const agyRes = await captureInstallCli(
    ["-g", "--harness", "agy", "-y", "--source", srcRepo, "--json"],
    { homeDir: agyHome, cwd: cwdProj }
  );
  assert.equal(agyRes.status, 0, agyRes.stderr);
  const agyJson = JSON.parse(agyRes.stdout);
  assert.equal(agyJson.ok, true);
  assert.equal(agyJson.dest, path.join(agyHome, ".gemini", "config", "plugins", "agent-swarm"));
  assert.deepEqual(agyJson.harnesses, ["agy"]);
  assert.equal(fs.existsSync(path.join(agyJson.dest, "plugin.json")), true);
  assert.equal(fs.existsSync(path.join(agyHome, ".claude")), false);
  assert.equal(fs.existsSync(path.join(agyHome, ".codex")), false);
  assert.equal(fs.existsSync(path.join(agyHome, ".agents")), false);
  assert.deepEqual(fs.readdirSync(cwdProj), []);

  // 2) Vendor-Neutral Global (-g --harness claude,codex) -> <homeDir>/.agents/plugins/agent-swarm, zero ~/.gemini, absolute POSIX paths
  const neutralHome = realTempDir(t, "swarm-tc03-neutral-");
  const neutralRes = await captureInstallCli(
    ["-g", "--harness", "claude,codex", "-y", "--source", srcRepo, "--json"],
    { homeDir: neutralHome, cwd: cwdProj }
  );
  assert.equal(neutralRes.status, 0, neutralRes.stderr);
  const neutralJson = JSON.parse(neutralRes.stdout);
  assert.equal(neutralJson.ok, true);
  const expectedDest = path.join(neutralHome, ".agents", "plugins", "agent-swarm");
  assert.equal(neutralJson.dest, expectedDest);
  assert.deepEqual(neutralJson.harnesses, ["claude", "codex"]);
  assert.equal(fs.existsSync(path.join(neutralHome, ".gemini")), false, "must create ZERO ~/.gemini directory");

  const destPosix = toPosix(expectedDest);
  const claudeSettings = JSON.parse(fs.readFileSync(path.join(neutralHome, ".claude", "settings.json"), "utf8"));
  const claudeCmd = claudeSettings.hooks.PreToolUse[0].hooks[0].command;
  assert.ok(claudeCmd.includes(`${destPosix}/scripts/hook-claude.mjs`), `expected absolute hook path in: ${claudeCmd}`);

  const codexHooks = JSON.parse(fs.readFileSync(path.join(neutralHome, ".codex", "hooks.json"), "utf8"));
  const codexCmd = codexHooks.hooks.PreToolUse[0].hooks[0].command;
  assert.ok(codexCmd.includes(`${destPosix}/scripts/hook-codex.mjs`), `expected absolute hook path in: ${codexCmd}`);

  const codexSkill = fs.readFileSync(path.join(neutralHome, ".agents", "skills", "d3n-plan-intake", "SKILL.md"), "utf8");
  assert.ok(codexSkill.includes(`${destPosix}/spec/PLAN.template.md`), "global codex skill must use absolute POSIX template path");
  assert.ok(codexSkill.includes(`${destPosix}/scripts/swarm.mjs`), "global codex skill must use absolute POSIX swarm.mjs path");
  assert.doesNotMatch(codexSkill, /(?<![/\w.-])\.agents\/plugins\/agent-swarm\//);

  const claudeSkill = fs.readFileSync(path.join(neutralHome, ".claude", "skills", "d3n-plan-intake", "SKILL.md"), "utf8");
  assert.ok(claudeSkill.includes(`${destPosix}/spec/PLAN.template.md`));
  assert.ok(claudeSkill.includes(`${destPosix}/scripts/swarm.mjs`));

  assert.deepEqual(fs.readdirSync(cwdProj), []);
});

test("TC-04: install copies canonical models.json untouched and exports agents without static models", async (t) => {
  const srcRepo = makeSourceRepo(t);
  const srcModelsRaw = fs.readFileSync(path.join(srcRepo, "models.json"), "utf8");
  const emptyHome = realTempDir(t, "swarm-tc04-home-");
  const proj = realTempDir(t, "swarm-tc04-proj-");

  const res = await captureInstallCli(
    ["--local", "--harness", "claude,codex", "-y", "--source", srcRepo, "--project", proj, "--json"],
    { homeDir: emptyHome }
  );
  assert.equal(res.status, 0, res.stderr);
  const out = JSON.parse(res.stdout);

  const installedModels = JSON.parse(fs.readFileSync(path.join(out.dest, "models.json"), "utf8"));
  assert.deepEqual(installedModels, canonicalModels);

  const meta = JSON.parse(fs.readFileSync(path.join(out.dest, ".installed-meta.json"), "utf8"));
  assert.equal("profile" in meta, false);
  assert.deepEqual(meta.harnesses, ["claude", "codex"]);

  assert.doesNotMatch(fs.readFileSync(path.join(proj, ".claude", "agents", "code-agent.md"), "utf8"), /^model:/m);
  assert.doesNotMatch(fs.readFileSync(path.join(proj, ".codex", "agents", "code_agent.toml"), "utf8"), /^model(?:_reasoning_effort)? =/m);
  assert.equal(fs.existsSync(path.join(proj, ".claude", "agents", "fast-executor.md")), false);
  assert.equal(fs.readFileSync(path.join(srcRepo, "models.json"), "utf8"), srcModelsRaw);
});

test("TC-05: Local safety guards refuse projectRoot === homeDir and Status: ACTIVE in projectRoot or sourceRoot with exit 2", async (t) => {
  const srcClean = makeSourceRepo(t, { status: "CLOSED" });
  const fakeHome = realTempDir(t, "swarm-tc05-home-");

  // 1) Local install directly into homeDir -> exit 2 mentioning "home directory" and "-g"
  const homeJson = await captureInstallCli(
    ["--local", "--harness", "claude", "-y", "--source", srcClean, "--project", fakeHome, "--json"],
    { homeDir: fakeHome }
  );
  assert.equal(homeJson.status, 2);
  const parsedHome = JSON.parse(homeJson.stdout);
  assert.equal(parsedHome.ok, false);
  assert.match(parsedHome.error, /home directory/i);
  assert.match(parsedHome.error, /-g/);
  assert.deepEqual(fs.readdirSync(fakeHome), []);

  const homeText = await captureInstallCli(
    ["--local", "--harness", "claude", "-y", "--source", srcClean, "--project", fakeHome],
    { homeDir: fakeHome }
  );
  assert.equal(homeText.status, 2);
  assert.match(homeText.stderr, /home directory/i);
  assert.match(homeText.stderr, /-g/);

  // 2) Active swarm in projectRoot -> exit 2 with zero mutations
  const activeProj = realTempDir(t, "swarm-tc05-actproj-");
  writeTree(activeProj, {
    ".swarm/current/run.json": "{}\n",
    ".agents/plugins/agent-swarm/sentinel.txt": "keep",
    ".gitignore": "dist/\n"
  });
  const actProjRes = await captureInstallCli(
    ["--local", "--harness", "claude", "-y", "--source", srcClean, "--project", activeProj, "--json"],
    { homeDir: fakeHome }
  );
  assert.equal(actProjRes.status, 2);
  assert.equal(JSON.parse(actProjRes.stdout).ok, false);
  assert.match(JSON.parse(actProjRes.stdout).error, /\.swarm\/current|active/i);
  assert.equal(fs.readFileSync(path.join(activeProj, ".agents", "plugins", "agent-swarm", "sentinel.txt"), "utf8"), "keep");
  assert.equal(fs.readFileSync(path.join(activeProj, ".gitignore"), "utf8"), "dist/\n");
  assert.equal(fs.existsSync(path.join(activeProj, ".claude")), false);

  // 3) Active swarm in sourceRoot -> exit 2 with zero mutations (local & global)
  const srcActive = makeSourceRepo(t, { status: "ACTIVE" });
  const cleanProj = realTempDir(t, "swarm-tc05-cleanproj-");
  writeTree(cleanProj, { ".agents/plugins/agent-swarm/sentinel.txt": "keep" });

  const actSrcLocal = await captureInstallCli(
    ["--local", "--harness", "claude", "-y", "--source", srcActive, "--project", cleanProj, "--json"],
    { homeDir: fakeHome }
  );
  assert.equal(actSrcLocal.status, 2);
  assert.match(JSON.parse(actSrcLocal.stdout).error, /\.swarm\/current|active/i);
  assert.equal(fs.readFileSync(path.join(cleanProj, ".agents", "plugins", "agent-swarm", "sentinel.txt"), "utf8"), "keep");
  assert.equal(fs.existsSync(path.join(cleanProj, ".claude")), false);

  const actSrcGlobal = await captureInstallCli(
    ["-g", "--harness", "claude", "-y", "--source", srcActive, "--json"],
    { homeDir: fakeHome, cwd: cleanProj }
  );
  assert.equal(actSrcGlobal.status, 2);
  assert.match(JSON.parse(actSrcGlobal.stdout).error, /\.swarm\/current|active/i);
  assert.deepEqual(fs.readdirSync(fakeHome), []);
});

test("TC-06: --clean-loose-skills unlinks symlinks without deleting external targets, preserves siblings, runs before exportAdapters, and rejects escaping skills dir", async (t) => {
  const srcRepo = makeSourceRepo(t);
  const emptyHome = realTempDir(t, "swarm-tc06-home-");
  const projDir = realTempDir(t, "swarm-tc06-proj-");
  const externalTarget = realTempDir(t, "swarm-tc06-ext-");
  writeTree(externalTarget, { "keep.txt": "external-precious-data" });

  const skillsRoot = path.join(projDir, ".agents", "skills");
  writeTree(projDir, {
    ".agents/skills/d3n-plan-intake/SKILL.md": "---\nname: d3n-plan-intake\ndescription: Stale agent-swarm skill\n---\nstale loose skill\n",
    ".agents/skills/custom-user/SKILL.md": "---\nname: custom-user\n---\nuser sibling skill\n"
  });
  const linkedAgentSwarm = path.join(skillsRoot, "agent-swarm");
  const hasJunc = tryCreateDirJunction(externalTarget, linkedAgentSwarm);
  if (!hasJunc) {
    writeTree(projDir, {
      ".agents/skills/agent-swarm/SKILL.md": "---\nname: agent-swarm\ndescription: Stale agent-swarm skill\n---\nloose copy\n"
    });
  }

  // dryRun does not remove loose skills
  cleanLooseSkills(projDir, { dryRun: true });
  assert.equal(fs.existsSync(linkedAgentSwarm), true);
  assert.equal(fs.readFileSync(path.join(skillsRoot, "d3n-plan-intake", "SKILL.md"), "utf8").includes("stale loose skill"), true);

  // Run install with --harness codex --clean-loose-skills -> cleans before exportAdapters so d3n-plan-intake is freshly written
  const res = await captureInstallCli(
    ["--local", "--harness", "codex", "--clean-loose-skills", "-y", "--source", srcRepo, "--project", projDir, "--json"],
    { homeDir: emptyHome }
  );
  assert.equal(res.status, 0, res.stderr);
  const json = JSON.parse(res.stdout);
  assert.equal(json.ok, true);
  assert.equal(json.cleanedLooseSkills.length, 2);
  assert.equal(fs.lstatSync(linkedAgentSwarm).isSymbolicLink(), false, "agent-swarm loose link must be removed");
  assert.match(fs.readFileSync(path.join(linkedAgentSwarm, "SKILL.md"), "utf8"), /^# Agent Swarm/m, "a fresh copy must replace it");
  assert.deepEqual(fs.readdirSync(externalTarget), ["keep.txt"], "nothing may be written through the old link");
  assert.equal(fs.readFileSync(path.join(externalTarget, "keep.txt"), "utf8"), "external-precious-data");
  assert.equal(
    fs.readFileSync(path.join(skillsRoot, "custom-user", "SKILL.md"), "utf8"),
    "---\nname: custom-user\n---\nuser sibling skill\n"
  );

  const freshPlanIntake = fs.readFileSync(path.join(skillsRoot, "d3n-plan-intake", "SKILL.md"), "utf8");
  assert.doesNotMatch(freshPlanIntake, /stale loose skill/);
  const posixDest = json.dest.replaceAll("\\", "/");
  assert.ok(freshPlanIntake.includes(`${posixDest}/spec/PLAN.template.md`));
  assert.ok(freshPlanIntake.includes(`node ${posixDest}/scripts/swarm.mjs`));
  const noBundleFor = (proj) => assert.equal(fs.existsSync(localBundleDir(emptyHome, proj)), false, "bundle must not be promoted");

  // File symlink inside .agents/skills -> unlinked without touching external file (when OS allows file symlinks)
  const extFile = path.join(externalTarget, "loose-file.md");
  fs.writeFileSync(extFile, "keep-file");
  const symProj = realTempDir(t, "swarm-tc06-filesym-");
  if (tryCreateFileSymlink(extFile, path.join(symProj, ".agents", "skills", "agent-swarm"))) {
    cleanLooseSkills(symProj);
    assert.equal(fs.existsSync(path.join(symProj, ".agents", "skills", "agent-swarm")), false);
    assert.equal(fs.readFileSync(extFile, "utf8"), "keep-file");
  }

  // Escaping .agents/skills (junction or file) -> exit 2 atomically BEFORE bundle promotion
  const escProj = realTempDir(t, "swarm-tc06-esc-");
  const outsideSkills = realTempDir(t, "swarm-tc06-outskills-");
  writeTree(outsideSkills, { "agent-swarm/SKILL.md": "outside", "keep.txt": "untouched" });
  if (tryCreateDirJunction(outsideSkills, path.join(escProj, ".agents", "skills"))) {
    const escRes = await captureInstallCli(
      ["--local", "--harness", "claude", "--clean-loose-skills", "-y", "--source", srcRepo, "--project", escProj, "--json"],
      { homeDir: emptyHome }
    );
    assert.equal(escRes.status, 2);
    assert.equal(JSON.parse(escRes.stdout).ok, false);
    noBundleFor(escProj);
    assert.equal(fs.existsSync(path.join(outsideSkills, "agent-swarm", "SKILL.md")), true);
  }

  const fileSkillsProj = realTempDir(t, "swarm-tc06-fileskills-");
  writeTree(fileSkillsProj, { ".agents/skills": "not a directory" });
  const fileSkillsRes = await captureInstallCli(
    ["--local", "--harness", "claude", "--clean-loose-skills", "-y", "--source", srcRepo, "--project", fileSkillsProj, "--json"],
    { homeDir: emptyHome }
  );
  assert.equal(fileSkillsRes.status, 2);
  noBundleFor(fileSkillsProj);

  // Escaping .agents/plugins junction/symlink -> exit 2 with zero writes outside projectRoot
  const escPluginsProj = realTempDir(t, "swarm-tc06-escplug-");
  const outsidePlugins = realTempDir(t, "swarm-tc06-outplug-");
  writeTree(outsidePlugins, { "sentinel.txt": "untouched" });
  if (tryCreateDirJunction(outsidePlugins, path.join(escPluginsProj, ".agents", "plugins"))) {
    const escPlugRes = await captureInstallCli(
      ["--local", "--harness", "claude", "-y", "--source", srcRepo, "--project", escPluginsProj, "--json"],
      { homeDir: emptyHome }
    );
    assert.equal(escPlugRes.status, 2);
    assert.equal(JSON.parse(escPlugRes.stdout).ok, false);
    assert.deepEqual(fs.readdirSync(outsidePlugins), ["sentinel.txt"]);
    assert.equal(fs.readFileSync(path.join(outsidePlugins, "sentinel.txt"), "utf8"), "untouched");
    assert.equal(fs.existsSync(path.join(escPluginsProj, ".claude")), false);
    noBundleFor(escPluginsProj);
  }

  // .agents/skills symlinked/junctioned to "." (self-root) -> exit 2 with zero writes
  const selfSkillsProj = realTempDir(t, "swarm-tc06-selfskills-");
  if (tryCreateDirJunction(selfSkillsProj, path.join(selfSkillsProj, ".agents", "skills"))) {
    const selfSkillsRes = await captureInstallCli(
      ["--local", "--harness", "claude", "--clean-loose-skills", "-y", "--source", srcRepo, "--project", selfSkillsProj, "--json"],
      { homeDir: emptyHome }
    );
    assert.equal(selfSkillsRes.status, 2);
    assert.equal(JSON.parse(selfSkillsRes.stdout).ok, false);
    noBundleFor(selfSkillsProj);
  }
  const dotSkillsProj = realTempDir(t, "swarm-tc06-dotskills-");
  let hasDotDirSymlink = false;
  try {
    fs.mkdirSync(path.join(dotSkillsProj, ".agents"), { recursive: true });
    fs.symlinkSync(dotSkillsProj, path.join(dotSkillsProj, ".agents", "skills"), "dir");
    hasDotDirSymlink = true;
  } catch (err) {
    if (!["EPERM", "ENOSYS", "EACCES"].includes(err?.code)) throw err;
  }
  if (hasDotDirSymlink) {
    const dotSkillsRes = await captureInstallCli(
      ["--local", "--harness", "claude", "--clean-loose-skills", "-y", "--source", srcRepo, "--project", dotSkillsProj, "--json"],
      { homeDir: emptyHome }
    );
    assert.equal(dotSkillsRes.status, 2);
    assert.equal(JSON.parse(dotSkillsRes.stdout).ok, false);
    noBundleFor(dotSkillsProj);
  }

  // Global -g --harness codex --clean-loose-skills refreshes agent-swarm and d3n-plan-intake under <homeDir>/.agents/skills
  const globalHome = realTempDir(t, "swarm-tc06-ghome-");
  writeTree(globalHome, {
    ".agents/skills/agent-swarm/SKILL.md": "---\nname: agent-swarm\ndescription: Stale agent-swarm skill\n---\nloose global",
    ".agents/skills/d3n-plan-intake/SKILL.md": "---\nname: d3n-plan-intake\ndescription: Stale agent-swarm skill\n---\nstale global",
    ".agents/skills/user-global/SKILL.md": "keep global"
  });
  const gRes = await captureInstallCli(
    ["-g", "--harness", "codex", "--clean-loose-skills", "-y", "--source", srcRepo, "--json"],
    { homeDir: globalHome, cwd: projDir }
  );
  assert.equal(gRes.status, 0, gRes.stderr);
  assert.match(fs.readFileSync(path.join(globalHome, ".agents", "skills", "agent-swarm", "SKILL.md"), "utf8"), /^# Agent Swarm/m);
  assert.equal(fs.readFileSync(path.join(globalHome, ".agents", "skills", "user-global", "SKILL.md"), "utf8"), "keep global");
  const globalDestPosix = toPosix(path.join(globalHome, ".agents", "plugins", "agent-swarm"));
  assert.ok(fs.readFileSync(path.join(globalHome, ".agents", "skills", "d3n-plan-intake", "SKILL.md"), "utf8").includes(globalDestPosix));
});

test("TC-07: .gitignore idempotency, CRLF/LF preservation, --no-gitignore, --dry-run, and escaping-symlink refusal", async (t) => {
  const srcRepo = makeSourceRepo(t);
  const emptyHome = realTempDir(t, "swarm-tc07-home-");

  // 1) Missing .gitignore -> creates .swarm/\n; re-run is idempotent (gitignoreUpdated: false)
  const freshProj = realTempDir(t, "swarm-tc07-fresh-");
  const r1 = await captureInstallCli(
    ["--local", "--harness", "claude", "-y", "--source", srcRepo, "--project", freshProj, "--json"],
    { homeDir: emptyHome }
  );
  assert.equal(r1.status, 0, r1.stderr);
  assert.equal(JSON.parse(r1.stdout).gitignoreUpdated, true);
  assert.equal(fs.readFileSync(path.join(freshProj, ".gitignore"), "utf8"), ".swarm/\n");

  const r2 = await captureInstallCli(
    ["--local", "--harness", "claude", "-y", "--source", srcRepo, "--project", freshProj, "--json"],
    { homeDir: emptyHome }
  );
  assert.equal(r2.status, 0, r2.stderr);
  assert.equal(JSON.parse(r2.stdout).gitignoreUpdated, false);
  assert.equal(fs.readFileSync(path.join(freshProj, ".gitignore"), "utf8"), ".swarm/\n");

  // 2) CRLF preservation (with and without trailing newline) and LF preservation
  const crlfProj = realTempDir(t, "swarm-tc07-crlf-");
  fs.writeFileSync(path.join(crlfProj, ".gitignore"), "node_modules/\r\ndist");
  ensureGitignoreSwarmEntry(crlfProj);
  assert.equal(fs.readFileSync(path.join(crlfProj, ".gitignore"), "utf8"), "node_modules/\r\ndist\r\n.swarm/\r\n");

  const lfProj = realTempDir(t, "swarm-tc07-lf-");
  fs.writeFileSync(path.join(lfProj, ".gitignore"), "node_modules/\ndist");
  ensureGitignoreSwarmEntry(lfProj);
  assert.equal(fs.readFileSync(path.join(lfProj, ".gitignore"), "utf8"), "node_modules/\ndist\n.swarm/\n");

  // Existing .swarm/ with CRLF stays byte-identical
  const existingCrlfProj = realTempDir(t, "swarm-tc07-existcrlf-");
  const origCrlf = "dist/\r\n.swarm/\r\n";
  fs.writeFileSync(path.join(existingCrlfProj, ".gitignore"), origCrlf);
  const rExist = await captureInstallCli(
    ["--local", "--harness", "claude", "-y", "--source", srcRepo, "--project", existingCrlfProj, "--json"],
    { homeDir: emptyHome }
  );
  assert.equal(rExist.status, 0, rExist.stderr);
  assert.equal(JSON.parse(rExist.stdout).gitignoreUpdated, false);
  assert.equal(fs.readFileSync(path.join(existingCrlfProj, ".gitignore"), "utf8"), origCrlf);

  // 3) --no-gitignore and --dry-run do not create/modify .gitignore
  const noGiProj = realTempDir(t, "swarm-tc07-nogi-");
  const rNoGi = await captureInstallCli(
    ["--local", "--harness", "claude", "--no-gitignore", "-y", "--source", srcRepo, "--project", noGiProj, "--json"],
    { homeDir: emptyHome }
  );
  assert.equal(rNoGi.status, 0, rNoGi.stderr);
  assert.equal(JSON.parse(rNoGi.stdout).gitignoreUpdated, false);
  assert.equal(fs.existsSync(path.join(noGiProj, ".gitignore")), false);

  const dryProj = realTempDir(t, "swarm-tc07-dry-");
  const rDry = await captureInstallCli(
    ["--local", "--harness", "claude", "--dry-run", "-y", "--source", srcRepo, "--project", dryProj, "--json"],
    { homeDir: emptyHome }
  );
  assert.equal(rDry.status, 0, rDry.stderr);
  assert.equal(JSON.parse(rDry.stdout).dryRun, true);
  assert.deepEqual(fs.readdirSync(dryProj), []);

  // 4) Escaping symlink / directory junction / directory .gitignore -> exit 2 atomically before bundle promotion
  const outsideDir = realTempDir(t, "swarm-tc07-out-");
  const outsideFile = path.join(outsideDir, "outside-gitignore");
  fs.writeFileSync(outsideFile, "untouched\n");

  const symGiProj = realTempDir(t, "swarm-tc07-symgi-");
  if (tryCreateFileSymlink(outsideFile, path.join(symGiProj, ".gitignore"))) {
    const symGiRes = await captureInstallCli(
      ["--local", "--harness", "claude", "-y", "--source", srcRepo, "--project", symGiProj, "--json"],
      { homeDir: emptyHome }
    );
    assert.equal(symGiRes.status, 2);
    assert.equal(JSON.parse(symGiRes.stdout).ok, false);
    assert.equal(fs.existsSync(path.join(symGiProj, ".agents")), false);
    assert.equal(fs.readFileSync(outsideFile, "utf8"), "untouched\n");
  }

  const juncGiProj = realTempDir(t, "swarm-tc07-juncgi-");
  if (tryCreateDirJunction(outsideDir, path.join(juncGiProj, ".gitignore"))) {
    const juncGiRes = await captureInstallCli(
      ["--local", "--harness", "claude", "-y", "--source", srcRepo, "--project", juncGiProj, "--json"],
      { homeDir: emptyHome }
    );
    assert.equal(juncGiRes.status, 2);
    assert.equal(JSON.parse(juncGiRes.stdout).ok, false);
    assert.equal(fs.existsSync(path.join(juncGiProj, ".agents")), false);
  }

  const dirGiProj = realTempDir(t, "swarm-tc07-dirgi-");
  fs.mkdirSync(path.join(dirGiProj, ".gitignore"), { recursive: true });
  const dirGiRes = await captureInstallCli(
    ["--local", "--harness", "claude", "-y", "--source", srcRepo, "--project", dirGiProj, "--json"],
    { homeDir: emptyHome }
  );
  assert.equal(dirGiRes.status, 2);
  assert.equal(fs.existsSync(path.join(dirGiProj, ".agents")), false);
});

test("TC-08: parseHarnessList, CLI flag validation (exit 1), --help (exit 0), and symlinked .bin/agent-swarm execution", async (t) => {
  // 1) parseHarnessList
  assert.deepEqual(parseHarnessList("codex,claude,codex", { target: "local" }), ["claude", "codex"]);
  assert.deepEqual(parseHarnessList("all", { target: "local" }), ["claude", "codex", "generic"]);
  assert.throws(() => parseHarnessList("claude,agy", { target: "local" }), /--global --harness agy/);
  assert.deepEqual(parseHarnessList("all", { target: "global" }), ["agy", "claude", "codex"]);
  for (const [raw, target] of [
    ["", "local"],
    ["   ", "local"],
    ["bad", "local"],
    ["claude,,codex", "local"],
    ["generic", "global"],
    ["claude,generic", "global"]
  ]) {
    assert.throws(() => parseHarnessList(raw, { target }), Error, `parseHarnessList("${raw}", "${target}")`);
  }

  // 2) CLI flag validation -> exit 1 (text & --json)
  const srcRepo = makeSourceRepo(t);
  const projDir = realTempDir(t, "swarm-tc08-proj-");
  const emptyHome = realTempDir(t, "swarm-tc08-home-");

  for (const badArgs of [
    ["-g", "--local", "-y"],
    ["-g", "--harness", "generic", "-y"],
    ["--local", "--harness", "claude", "--profile", "unknown", "-y"],
    ["--local", "--harness", "bad", "-y"],
    ["--unknown-flag", "-y"],
    ["--harness"],
    ["--profile"],
    ["--project"],
    ["--source"],
    ["--dest"],
    ["unexpected-positional"]
  ]) {
    const textRes = await captureInstallCli(badArgs, { cwd: projDir, homeDir: emptyHome, isTTY: false });
    assert.equal(textRes.status, 1, `text exit 1 for ${badArgs.join(" ")}`);
    assert.ok(textRes.stderr.length > 0, `stderr for ${badArgs.join(" ")}`);

    const jsonRes = await captureInstallCli([...badArgs, "--json"], { cwd: projDir, homeDir: emptyHome, isTTY: false });
    assert.equal(jsonRes.status, 1, `json exit 1 for ${badArgs.join(" ")}`);
    const parsed = JSON.parse(jsonRes.stdout);
    assert.equal(parsed.ok, false);
    assert.ok(typeof parsed.error === "string" && parsed.error.length > 0);
  }

  // 3) --help -> exit 0
  for (const helpFlag of ["--help", "-h"]) {
    const helpRes = await captureInstallCli([helpFlag], { cwd: projDir, homeDir: emptyHome });
    assert.equal(helpRes.status, 0);
    assert.match(helpRes.stdout, /--global/);
    assert.match(helpRes.stdout, /--harness/);
    assert.doesNotMatch(helpRes.stdout, /--profile/);
    assert.match(helpRes.stdout, /--clean-loose-skills/);
  }

  // 4) Symlinked / junctioned .bin/agent-swarm subprocess execution -> exit 0
  const binRoot = realTempDir(t, "swarm-tc08-bin-");
  const juncScripts = path.join(binRoot, "linked-scripts");
  if (tryCreateDirJunction(path.join(repoRoot, "scripts"), juncScripts)) {
    const subHelp = spawnSync(process.execPath, [path.join(juncScripts, "install.mjs"), "--help"], {
      encoding: "utf8",
      windowsHide: true
    });
    assert.equal(subHelp.status, 0, subHelp.stderr);
    assert.match(subHelp.stdout, /--harness/);

    const juncProj = realTempDir(t, "swarm-tc08-juncproj-");
    const juncInstall = spawnSync(
      process.execPath,
      [path.join(juncScripts, "install.mjs"), "--local", "--harness", "claude", "-y", "--source", srcRepo, "--project", juncProj, "--json"],
      { encoding: "utf8", windowsHide: true, env: { ...process.env, HOME: emptyHome, USERPROFILE: emptyHome } }
    );
    assert.equal(juncInstall.status, 0, juncInstall.stderr);
    assert.equal(JSON.parse(juncInstall.stdout).ok, true);
  }

  const binLink = path.join(binRoot, "node_modules", ".bin", "agent-swarm");
  if (tryCreateFileSymlink(installCliPath, binLink)) {
    const linkHelp = spawnSync(process.execPath, [binLink, "--help"], { encoding: "utf8", windowsHide: true });
    assert.equal(linkHelp.status, 0, linkHelp.stderr);
    assert.match(linkHelp.stdout, /--harness/);

    const linkInstallProj = realTempDir(t, "swarm-tc08-linkproj-");
    const linkInstall = spawnSync(
      process.execPath,
      [binLink, "--local", "--harness", "claude", "-y", "--source", srcRepo, "--project", linkInstallProj, "--json"],
      { encoding: "utf8", windowsHide: true, env: { ...process.env, HOME: emptyHome, USERPROFILE: emptyHome } }
    );
    assert.equal(linkInstall.status, 0, linkInstall.stderr);
    assert.equal(JSON.parse(linkInstall.stdout).ok, true);
  }

  // Also test installBundle direct validation rejection returns/throws cleanly without writes
  const untouchedProj = realTempDir(t, "swarm-tc08-untouched-");
  let rejected = false;
  try {
    const r = installBundle({
      sourceRoot: srcRepo,
      projectRoot: untouchedProj,
      target: "global",
      harnesses: ["generic"],
      homeDir: emptyHome
    });
    if (r && r.ok === false) rejected = true;
  } catch {
    rejected = true;
  }
  assert.equal(rejected, true);
  assert.deepEqual(fs.readdirSync(untouchedProj), []);
});

test("TC-10a: package.json metadata and skills/{agent-swarm,d3n-plan-intake}/SKILL.md upgrade bridge invariants", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  assert.equal(pkg.name, "@d3nhatv0lam/agent-swarm");
  assert.equal(pkg.bin?.["agent-swarm"], "./scripts/install.mjs");
  assert.equal(pkg.bin?.["d3n-swarm"], "./scripts/swarm.mjs");
  assert.notEqual(pkg.private, true);
  assert.equal(pkg.publishConfig?.access, "public");
  const expectedFiles = [...BUNDLE_ITEMS, "README.md", "CHANGELOG.md", "NOTICE"].sort();
  assert.equal(Array.isArray(pkg.files), true);
  assert.deepEqual([...pkg.files].sort(), expectedFiles);
  const repoUrl = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url;
  assert.equal(repoUrl, "https://github.com/d3nhatv0lam/agent-swarm.git");

  for (const rel of ["skills/agent-swarm/SKILL.md", "skills/d3n-plan-intake/SKILL.md"]) {
    const raw = fs.readFileSync(path.join(repoRoot, rel), "utf8");
    assert.match(raw, /npx @d3nhatv0lam\/agent-swarm/, `${rel} must document npx @d3nhatv0lam/agent-swarm`);
    assert.match(raw, /--harness <current-harness> --clean-loose-skills -y/, `${rel} must document loose-skill upgrade flags`);
    assert.doesNotMatch(raw, BANNED_MODEL_NAMES, `${rel} must contain zero banned model names`);
  }

  // Snapshot invariant: skills/d3n-plan-intake/SKILL.md must not add <bundle> literals outside node <bundle>/scripts/swarm.mjs, <bundle>/spec/, and <bundle>/skills/
  const intakeRaw = fs.readFileSync(path.join(repoRoot, "skills", "d3n-plan-intake", "SKILL.md"), "utf8");
  const stripped = intakeRaw
    .replace(/node <bundle>\/scripts\/swarm\.mjs/g, "")
    .replace(/<bundle>\/spec\//g, "")
    .replace(/<bundle>\/skills\//g, "");
  assert.doesNotMatch(stripped, /<bundle>/, "d3n-plan-intake SKILL.md must not introduce new <bundle> literals");
});

test("TC-09 (v2.2): LOOSE_SKILL_NAMES has current and retired names, local install rejects escaping .claude/skills/d3n-brainstorm symlink, and --clean-loose-skills removes all of ours while preserving unrelated siblings", async (t) => {
  assert.deepEqual(LOOSE_SKILL_NAMES, ["agent-swarm", "d3n-plan-intake", "d3n-brainstorm", "d3n-nfr-audit", "d3n-ui-audit", "d3n-ui-design", "d3n-test-audit", "d3n-light", "plan-intake", "brainstorm", "nfr-audit", "ui-audit"]);
  assert.equal(Object.isFrozen(LOOSE_SKILL_NAMES), true);

  const srcRepo = makeSourceRepo(t);
  const emptyHome = realTempDir(t, "swarm-tc09v22-home-");

  // 1) Local install rejects symlinked .claude/skills/d3n-brainstorm escaping the project root
  const outsideDir = realTempDir(t, "swarm-tc09v22-outside-");
  writeTree(outsideDir, { "sentinel.txt": "untouched-outside" });
  const escProj = realTempDir(t, "swarm-tc09v22-esc-");
  const escLink = path.join(escProj, ".claude", "skills", "d3n-brainstorm");
  if (tryCreateDirJunction(outsideDir, escLink)) {
    let rejected = false;
    let rejectMsg = "";
    try {
      const r = installBundle({
        sourceRoot: srcRepo,
        projectRoot: escProj,
        target: "local",
        harnesses: ["claude"],
        homeDir: emptyHome
      });
      if (r && r.ok === false) {
        rejected = true;
        rejectMsg = String(r.error ?? "");
      }
    } catch (err) {
      rejected = true;
      rejectMsg = String(err?.message ?? err);
    }
    assert.equal(rejected, true, "installBundle must reject escaping .claude/skills/d3n-brainstorm symlink");
    assert.match(rejectMsg, /escapes|outside|symlink/i, `unexpected rejection message: ${rejectMsg}`);
    assert.equal(fs.existsSync(path.join(escProj, ".agents", "plugins")), false, "bundle must not be promoted on escaping skill symlink");
    assert.equal(fs.existsSync(path.join(outsideDir, "SKILL.md")), false, "must not write SKILL.md outside project root");
    assert.equal(fs.readFileSync(path.join(outsideDir, "sentinel.txt"), "utf8"), "untouched-outside");

    const cliRes = await captureInstallCli(
      ["--local", "--harness", "claude", "-y", "--source", srcRepo, "--project", escProj, "--json"],
      { homeDir: emptyHome }
    );
    assert.equal(cliRes.status, 2, `CLI should exit 2 on escaping d3n-brainstorm symlink: ${cliRes.stdout} ${cliRes.stderr}`);
    const cliJson = JSON.parse(cliRes.stdout);
    assert.equal(cliJson.ok, false);
    assert.match(String(cliJson.error ?? ""), /escapes|outside|symlink/i, `unexpected CLI rejection message: ${cliJson.error}`);
  } else {
    t.skip("symlinks unavailable");
  }

  // 2) --clean-loose-skills removes stale loose copies, current and retired names, while preserving an unrelated sibling
  const cleanProj = realTempDir(t, "swarm-tc09v22-clean-");
  writeTree(cleanProj, {
    ".agents/skills/agent-swarm/SKILL.md": "---\nname: agent-swarm\ndescription: Stale agent-swarm skill\n---\nstale\n",
    ".agents/skills/d3n-plan-intake/SKILL.md": "---\nname: d3n-plan-intake\ndescription: Stale agent-swarm skill\n---\nstale\n",
    ".agents/skills/plan-intake/SKILL.md": "---\nname: plan-intake\ndescription: Stale agent-swarm skill\n---\nstale\n",
    ".agents/skills/d3n-brainstorm/SKILL.md": "---\nname: d3n-brainstorm\ndescription: Stale agent-swarm skill\n---\nstale\n",
    ".agents/skills/d3n-nfr-audit/SKILL.md": "---\nname: d3n-nfr-audit\ndescription: Stale agent-swarm skill\n---\nstale\n",
    ".agents/skills/d3n-ui-audit/SKILL.md": "---\nname: d3n-ui-audit\ndescription: Stale agent-swarm skill\n---\nstale\n",
    ".agents/skills/d3n-test-audit/SKILL.md": "---\nname: d3n-test-audit\ndescription: Stale agent-swarm skill\n---\nstale\n",
    ".agents/skills/custom-helper/SKILL.md": "---\nname: custom-helper\n---\nkeep sibling\n"
  });

  const cleanRes = await captureInstallCli(
    ["--local", "--harness", "claude", "--clean-loose-skills", "-y", "--source", srcRepo, "--project", cleanProj, "--json"],
    { homeDir: emptyHome }
  );
  assert.equal(cleanRes.status, 0, cleanRes.stderr);
  const cleanJson = JSON.parse(cleanRes.stdout);
  assert.equal(cleanJson.ok, true);
  assert.equal(cleanJson.cleanedLooseSkills.length, 7);
  for (const name of LOOSE_SKILL_NAMES) {
    assert.equal(
      fs.existsSync(path.join(cleanProj, ".agents", "skills", name)),
      false,
      `.agents/skills/${name} stale loose copy must be removed`
    );
  }
  assert.equal(
    fs.readFileSync(path.join(cleanProj, ".agents", "skills", "custom-helper", "SKILL.md"), "utf8"),
    "---\nname: custom-helper\n---\nkeep sibling\n"
  );
});

test("TC-11: expandHomePath, isDirOnPath, tilde --shim-dir expansion, PATH hint, and @clack/prompts wizard CLI shim selection", async (t) => {
  const srcRepo = makeSourceRepo(t);
  const homeDir = realTempDir(t, "swarm-tc11-home-");
  const projDir = realTempDir(t, "swarm-tc11-proj-");
  fs.mkdirSync(path.join(projDir, ".claude"), { recursive: true });

  // 1) expandHomePath expands ~ and ~/... relative to homeDir, not cwd
  assert.equal(expandHomePath("~", homeDir, projDir), homeDir);
  assert.equal(expandHomePath("~/.local/bin", homeDir, projDir), path.join(homeDir, ".local", "bin"));
  assert.equal(expandHomePath("~\\.local\\bin", homeDir, projDir), path.join(homeDir, ".local", "bin"));
  assert.equal(expandHomePath("rel/bin", homeDir, projDir), path.join(projDir, "rel", "bin"));

  // 2) isDirOnPath checks POSIX and Windows PATH lists accurately
  const localBin = defaultShimDir(homeDir);
  // A POSIX PATH cannot hold a Windows folder: the drive ends at the colon.
  if (process.platform !== "win32") assert.equal(isDirOnPath(localBin, { envPath: `/usr/bin:${localBin}`, platform: "linux", homeDir }), true);
  assert.equal(isDirOnPath(localBin, { envPath: "/usr/bin:~/.local/bin", platform: "linux", homeDir }), true);
  assert.equal(isDirOnPath(localBin, { envPath: "/usr/bin:/bin", platform: "linux", homeDir }), false);
  assert.equal(isDirOnPath(localBin, { envPath: `C:\\Windows\\System32;"${localBin}"`, platform: "win32", homeDir }), true);

  // 3) CLI --shim-dir "~/.local/bin" (unexpanded tilde) installs into <homeDir>/.local/bin and prints PATH hint when missing
  const tildeRes = await captureInstallCli(
    ["--local", "--harness", "claude", "--shim-dir", "~/.local/bin", "-y", "--source", srcRepo, "--project", projDir],
    { homeDir, cwd: projDir, envPath: "/usr/bin:/bin", platform: "linux" }
  );
  assert.equal(tildeRes.status, 0, tildeRes.stderr);
  const expectedShim = path.join(homeDir, ".local", "bin", process.platform === "win32" ? "d3n-swarm.cmd" : "d3n-swarm");
  assert.equal(fs.existsSync(expectedShim), true, "tilde --shim-dir must write into homeDir/.local/bin");
  assert.equal(fs.existsSync(path.join(projDir, "~")), false, "must not create literal ~ folder inside cwd");
  assert.match(tildeRes.stdout, /not on PATH/i);
  assert.match(tildeRes.stdout, /export PATH=/);

  // When shim dir IS already on PATH, no PATH warning is emitted
  const onPathRes = await captureInstallCli(
    ["--local", "--harness", "claude", "--shim-dir", "~/.local/bin", "-y", "--source", srcRepo, "--project", projDir],
    { homeDir, cwd: projDir, envPath: `/usr/bin:${localBin}`, platform: "linux" }
  );
  assert.equal(onPathRes.status, 0, onPathRes.stderr);
  if (process.platform !== "win32") assert.doesNotMatch(onPathRes.stdout, /not on PATH/i);

  // 4) Interactive @clack/prompts wizard selects default CLI shim and writes d3n-swarm
  const wizHome = realTempDir(t, "swarm-tc11-wizhome-");
  const wizProj = realTempDir(t, "swarm-tc11-wizproj-");
  fs.mkdirSync(path.join(wizProj, ".claude"), { recursive: true });

  const makeDriver = (keys) => {
    const stdin = new PassThrough();
    stdin.isTTY = true;
    stdin.isRaw = false;
    stdin.setRawMode = () => stdin;
    let i = 0;
    const pump = () => {
      if (i < keys.length) {
        stdin.push(keys[i++]);
        setTimeout(pump, 15);
      }
    };
    setTimeout(pump, 25);
    return stdin;
  };

  // Keys: Enter (scope: local), Enter (harnesses: detected claude), Enter (shim: default ~/.local/bin), Enter (confirm: yes)
  let wizOut = "";
  const wizRes = await runInteractiveWizard(
    { target: "local", harnesses: ["claude"], cleanLoose: false },
    {
      stdin: makeDriver(["\r", "\r", "\r", "\r"]),
      stdout: { write: (s) => { wizOut += String(s); } },
      projectRoot: wizProj,
      homeDir: wizHome,
      envPath: "/usr/bin",
      platform: "linux"
    }
  );
  assert.equal(wizRes.aborted, false, `wizard aborted unexpectedly:\n${wizOut}`);
  assert.equal(wizRes.target, "local");
  assert.deepEqual(wizRes.harnesses, ["claude"]);
  assert.equal(wizRes.shimDir, path.join(wizHome, ".local", "bin"));
  assert.match(wizOut, /agent-swarm Setup/);
  assert.match(wizOut, /Install Summary/);

  // 5) Interactive @clack/prompts wizard choosing "Skip CLI shim" (Down, Down, Enter) returns shimDir: null
  let skipOut = "";
  const skipRes = await runInteractiveWizard(
    { target: "local", harnesses: ["claude"], cleanLoose: false },
    {
      stdin: makeDriver(["\r", "\r", "\x1b[B", "\x1b[B", "\r", "\r"]),
      stdout: { write: (s) => { skipOut += String(s); } },
      projectRoot: wizProj,
      homeDir: wizHome,
      envPath: "/usr/bin",
      platform: "linux"
    }
  );
  assert.equal(skipRes.aborted, false, `skip wizard aborted unexpectedly:\n${skipOut}`);
  assert.equal(skipRes.shimDir, null);
});

test("TC-12: Smart CLI PATH detection, Windows %APPDATA%\\npm default, Local-from-$HOME prompt, Quick Update wizard, and --update CLI", async (t) => {
  const srcRepo = makeSourceRepo(t);
  const homeDir = realTempDir(t, "swarm-tc12-home-");
  const projDir = realTempDir(t, "swarm-tc12-proj-");
  fs.mkdirSync(path.join(projDir, ".claude"), { recursive: true });

  const makeDriver = (keys) => {
    const stdin = new PassThrough();
    stdin.isTTY = true;
    stdin.isRaw = false;
    stdin.setRawMode = () => stdin;
    let i = 0;
    const pump = () => {
      if (i < keys.length) {
        stdin.push(keys[i++]);
        setTimeout(pump, 15);
      }
    };
    setTimeout(pump, 25);
    return stdin;
  };

  // 1) findCommandOnPath detects POSIX d3n-swarm and Windows d3n-swarm.cmd
  const fakeBin = realTempDir(t, "swarm-tc12-bin-");
  fs.writeFileSync(path.join(fakeBin, "d3n-swarm"), "#!/bin/sh\n", "utf8");
  fs.writeFileSync(path.join(fakeBin, "d3n-swarm.cmd"), "@echo off\r\n", "utf8");
  if (process.platform !== "win32") {
    // A POSIX PATH cannot hold a Windows folder: the drive ends at the colon.
    assert.equal(
      findCommandOnPath("d3n-swarm", { envPath: `/nonexistent:${fakeBin}`, platform: "linux", homeDir }),
      path.join(fakeBin, "d3n-swarm")
    );
  }
  assert.equal(
    findCommandOnPath("d3n-swarm", { envPath: `${fakeBin};C:\\Windows`, platform: "win32", homeDir }),
    path.join(fakeBin, "d3n-swarm.cmd")
  );
  assert.equal(findCommandOnPath("d3n-swarm", { envPath: "/nonexistent", platform: "linux", homeDir }), null);

  // 2) defaultShimDir prefers %APPDATA%/npm on Windows when already on PATH
  const fakeAppData = realTempDir(t, "swarm-tc12-appdata-");
  const winNpmBin = path.join(fakeAppData, "npm");
  assert.equal(
    defaultShimDir(homeDir, {
      platform: "win32",
      env: { APPDATA: fakeAppData, PATH: `C:\\Windows;${winNpmBin}` }
    }),
    winNpmBin
  );
  assert.equal(
    defaultShimDir(homeDir, {
      platform: "win32",
      env: { APPDATA: fakeAppData, PATH: "C:\\Windows" }
    }),
    path.join(homeDir, ".local", "bin")
  );

  // 3) When d3n-swarm is already on PATH, wizard defaults CLI shim to Skip + shows update notice if available
  let onPathOut = "";
  const onPathWiz = await runInteractiveWizard(
    { target: "local", harnesses: ["claude"], cleanLoose: false },
    {
      stdin: makeDriver(["\r", "\r", "\r", "\r"]),
      stdout: { write: (s) => { onPathOut += String(s); } },
      projectRoot: projDir,
      homeDir,
      sourceRoot: srcRepo,
      envPath: fakeBin,
      platform: process.platform,
      checkUpdateImpl: async () => ({ current: "0.1.0", latest: "0.2.0" })
    }
  );
  assert.equal(onPathWiz.aborted, false, onPathOut);
  assert.equal(onPathWiz.shimDir, null, "shim must default to Skip when d3n-swarm is already on PATH");
  assert.match(onPathOut, /Update available: 0\.1\.0 → 0\.2\.0/);
  assert.match(onPathOut, /already available on PATH/);

  // 4) Running wizard in $HOME allows picking Local project (Up, Enter) and typing target project directory
  const subProj = realTempDir(t, "swarm-tc12-subproj-");
  fs.mkdirSync(path.join(subProj, ".claude"), { recursive: true });
  let fromHomeOut = "";
  const fromHomeWiz = await runInteractiveWizard(
    {},
    {
      stdin: makeDriver(["\x1b[A", "\r", subProj, "\r", "\r", "\r", "\r"]),
      stdout: { write: (s) => { fromHomeOut += String(s); } },
      projectRoot: homeDir,
      homeDir,
      sourceRoot: srcRepo,
      envPath: fakeBin,
      platform: "linux",
      checkUpdateImpl: async () => null
    }
  );
  assert.equal(fromHomeWiz.aborted, false, fromHomeOut);
  assert.equal(fromHomeWiz.target, "local");
  assert.equal(fromHomeWiz.projectRoot, subProj);
  assert.deepEqual(fromHomeWiz.harnesses, ["claude"]);

  // 5) --update fails cleanly with exit 1 when nothing is installed yet
  const noExistingRes = await captureInstallCli(["--update", "--source", srcRepo, "--project", projDir], {
    homeDir,
    cwd: projDir,
    isTTY: false
  });
  assert.equal(noExistingRes.status, 1);
  assert.match(noExistingRes.stderr, /No existing agent-swarm installation found/i);

  // 6) Install once, then verify detectExistingInstall + Quick Update (1 Enter!) + --update CLI flag
  const firstInstall = await captureInstallCli(
    ["--local", "--harness", "claude,codex", "-y", "--source", srcRepo, "--project", projDir],
    { homeDir, cwd: projDir, isTTY: false }
  );
  assert.equal(firstInstall.status, 0, firstInstall.stderr);

  const detectedExisting = detectExistingInstall({ projectRoot: projDir, homeDir });
  assert.ok(detectedExisting);
  assert.equal(detectedExisting.target, "local");
  assert.deepEqual(detectedExisting.harnesses, ["claude", "codex"]);

  // Quick update takes just 1 Enter keystroke!
  let quickOut = "";
  const quickRes = await runInteractiveWizard(
    {},
    {
      stdin: makeDriver(["\r"]),
      stdout: { write: (s) => { quickOut += String(s); } },
      projectRoot: projDir,
      homeDir,
      sourceRoot: srcRepo,
      envPath: fakeBin,
      platform: "linux",
      checkUpdateImpl: async () => null
    }
  );
  assert.equal(quickRes.aborted, false, quickOut);
  assert.equal(quickRes.quickUpdate, true);
  assert.equal(quickRes.target, "local");
  assert.deepEqual(quickRes.harnesses, ["claude", "codex"]);
  assert.match(quickOut, /Quick update/);

  // Non-interactive --update re-applies saved target & harnesses
  const cliUpdate = await captureInstallCli(["--update", "--source", srcRepo, "--project", projDir, "--json"], {
    homeDir,
    cwd: projDir,
    isTTY: false
  });
  assert.equal(cliUpdate.status, 0, cliUpdate.stderr);
  const cliUpdateJson = JSON.parse(cliUpdate.stdout);
  assert.equal(cliUpdateJson.ok, true);
  assert.equal(cliUpdateJson.target, "local");
  assert.deepEqual(cliUpdateJson.harnesses, ["claude", "codex"]);
});

test("--update moves an old in-repo local bundle out of the project, and keeps one that Antigravity loads", async (t) => {
  const srcRepo = makeSourceRepo(t);
  const homeDir = realTempDir(t, "swarm-old-home-");
  const update = async (meta, extraFiles = {}) => {
    const proj = realTempDir(t, "swarm-old-proj-");
    writeTree(proj, { ".agents/plugins/agent-swarm/.installed-meta.json": JSON.stringify(meta), ".agents/plugins/other/plugin.json": "{}", ...extraFiles });
    const res = await captureInstallCli(["--update", "--source", srcRepo, "--project", proj], { homeDir, isTTY: false });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(fs.existsSync(path.join(localBundleDir(homeDir, proj), "scripts", "swarm.mjs")), true);
    assert.equal(fs.existsSync(path.join(proj, ".agents", "plugins", "other", "plugin.json")), true);
    return { ...res, oldKept: fs.existsSync(path.join(proj, ".agents", "plugins", "agent-swarm")), proj };
  };

  const oldHook = { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "node .agents/plugins/agent-swarm/scripts/hook-claude.mjs" }] }] } };
  const moved = await update({ name: "agent-swarm", version: "0.1.1", target: "local", harnesses: ["claude"] }, { ".claude/settings.json": JSON.stringify(oldHook) });
  assert.equal(moved.oldKept, false);
  assert.match(moved.stdout, /Removed old bundle/);
  assert.doesNotMatch(fs.readFileSync(path.join(moved.proj, ".claude", "settings.json"), "utf8"), /node \.agents/, "the old relative hook must be replaced");

  const agy = await update({ name: "agent-swarm", version: "0.1.1", target: "local", harnesses: ["agy", "claude"] });
  assert.equal(agy.oldKept, true);
  assert.match(agy.stderr, /--global --harness agy/);

  const foreign = await update({ name: "someone-else", harnesses: ["claude"] });
  assert.equal(foreign.oldKept, true);
});

test("moving an old local bundle keeps other users of it working", async (t) => {
  const srcRepo = makeSourceRepo(t);
  const homeDir = realTempDir(t, "swarm-move-home-");
  const oldMeta = JSON.stringify({ name: "agent-swarm", version: "0.1.1", target: "local", harnesses: ["claude", "codex"] });
  const local = (proj, harness) => captureInstallCli(["--local", "--harness", harness, "-y", "--source", srcRepo, "--project", proj], { homeDir });

  const proj = realTempDir(t, "swarm-move-proj-");
  const oldDir = path.join(proj, ".agents", "plugins", "agent-swarm");
  writeTree(proj, { ".agents/plugins/agent-swarm/.installed-meta.json": oldMeta });
  const binDir = defaultShimDir(homeDir);
  const shim = writeShim({ binDir, bundleRoot: oldDir });
  const partial = await local(proj, "claude");
  assert.equal(partial.status, 0, partial.stderr);
  assert.equal(fs.existsSync(oldDir), true, "codex still runs the old bundle");
  assert.match(partial.stderr, /--harness claude,codex/);
  assert.equal(fs.readFileSync(shim, "utf8").includes(oldDir), false, "the shim must run the new bundle");
  assert.equal((await local(proj, "claude,codex")).status, 0);
  assert.equal(fs.existsSync(oldDir), false);

  const other = writeShim({ binDir, bundleRoot: "/somewhere/else" });
  const before = fs.readFileSync(other, "utf8");
  assert.equal((await local(proj, "claude")).status, 0);
  assert.equal(fs.readFileSync(other, "utf8"), before, "a shim for another bundle stays");

  // A bundle reached through a symlink belongs to someone else.
  const linked = realTempDir(t, "swarm-link-proj-");
  const target = realTempDir(t, "swarm-link-target-");
  writeTree(target, { ".installed-meta.json": oldMeta });
  fs.mkdirSync(path.join(linked, ".agents", "plugins"), { recursive: true });
  fs.symlinkSync(target, path.join(linked, ".agents", "plugins", "agent-swarm"), "junction");
  await local(linked, "claude,codex");
  assert.equal(fs.existsSync(path.join(target, ".installed-meta.json")), true);

  assert.notEqual(localBundleDir(homeDir, "/a/app"), localBundleDir(homeDir, "/b/app"), "same-named projects must not share a bundle");
});

test("install refuses a --dest folder with other content", async (t) => {
  const srcRepo = makeSourceRepo(t);
  const homeDir = realTempDir(t, "swarm-dest-home-");
  const proj = realTempDir(t, "swarm-dest-proj-");
  const dest = path.join(homeDir, "Documents");
  writeTree(dest, { "thesis.txt": "mine" });
  const run = (dir) => captureInstallCli(["--local", "--harness", "claude", "-y", "--source", srcRepo, "--project", proj, "--dest", dir], { homeDir });
  assert.notEqual((await run(dest)).status, 0);
  assert.equal(fs.readFileSync(path.join(dest, "thesis.txt"), "utf8"), "mine");
  for (let i = 0; i < 2; i++) assert.equal((await run(path.join(homeDir, "bundle"))).status, 0, "new folder, then the same one again");
});

test("local install refuses a --dest inside the project", async (t) => {
  const srcRepo = makeSourceRepo(t);
  const homeDir = realTempDir(t, "swarm-indest-home-");
  const proj = realTempDir(t, "swarm-indest-proj-");
  const res = await captureInstallCli(
    ["--local", "--harness", "claude", "-y", "--source", srcRepo, "--project", proj, "--dest", path.join(proj, ".agents", "plugins", "agent-swarm")],
    { homeDir }
  );
  assert.equal(res.status, 2);
  assert.match(res.stderr, /outside the repository/);
  assert.deepEqual(fs.readdirSync(proj), []);
});

test("install with --clean-loose-skills keeps a user's same-named skill through cleanup and export, and prints a warning", async (t) => {
  const srcRepo = makeSourceRepo(t);
  const projDir = realTempDir(t, "swarm-foreign-skill-");
  const mine = "---\nname: d3n-brainstorm\ndescription: My own notes\n---\nmine\n";
  writeTree(projDir, { ".agents/skills/d3n-brainstorm/SKILL.md": mine, ".claude/skills/d3n-brainstorm/SKILL.md": mine });

  const res = await captureInstallCli(
    ["--local", "--harness", "claude,codex", "--clean-loose-skills", "-y", "--source", srcRepo, "--project", projDir],
    { homeDir: realTempDir(t, "swarm-foreign-home-") }
  );
  assert.equal(res.status, 0, res.stderr);
  for (const root of [".agents", ".claude"]) {
    const rel = `${root}/skills/d3n-brainstorm/SKILL.md`;
    assert.equal(fs.readFileSync(path.join(projDir, rel), "utf8"), mine, `${rel} must be kept`);
    assert.ok(`${res.stdout}${res.stderr}`.includes(`/${rel}" (not an agent-swarm file)`), `missing warning for ${rel}`);
    assert.equal(fs.existsSync(path.join(projDir, root, "skills", "d3n-plan-intake", "SKILL.md")), true);
  }
});

test("cleanLooseSkills keeps a user's own d3n-test-audit and removes the one we ship", (t) => {
  const mine = "---\nname: d3n-test-audit\ndescription: My own checklist\n---\nmine\n";
  const shipped = fs.readFileSync(path.join(repoRoot, "skills", "d3n-test-audit", "SKILL.md"), "utf8");
  for (const [text, cleaned, kept] of [[mine, [], ["d3n-test-audit"]], [shipped, ["d3n-test-audit"], []]]) {
    const projDir = realTempDir(t, "swarm-clean-test-audit-");
    writeTree(projDir, { ".agents/skills/d3n-test-audit/SKILL.md": text });
    const res = cleanLooseSkills(projDir, { stderr: null });
    assert.deepEqual([res.cleaned, res.kept], [cleaned, kept]);
    const file = path.join(projDir, ".agents", "skills", "d3n-test-audit", "SKILL.md");
    assert.equal(fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null, kept.length ? mine : null);
  }
});
