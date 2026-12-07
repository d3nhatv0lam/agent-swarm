import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { evaluate, shellWritesProtected, splitShellSegments } from "../scripts/lib/policy-core.mjs";
import { loadRoleDefaults } from "../scripts/lib/state.mjs";
import { resolvePresetConfig } from "../scripts/detect-presets.mjs";

const realDefaults = loadRoleDefaults(fileURLToPath(new URL("..", import.meta.url)));

const repoRoot = path.resolve("/repo");
const bundleRoot = path.join(repoRoot, ".agents", "plugins", "agent-swarm");
const active = { repoRoot, bundleRoot, active: true, roles: {}, config: {}, envRole: null };
const idle = { ...active, active: false };

const run = (cmd, state = active) => evaluate({ commands: [cmd], editPaths: [] }, state);
const edit = (p, state = active) => evaluate({ commands: [], editPaths: [path.resolve(repoRoot, p)] }, state);

test("Law #5 is enforced even when the swarm is idle", () => {
  for (const cmd of [
    "git push origin main",
    "git status && git   push",
    "gh pr merge 12",
    "npm publish",
    "dotnet nuget push pkg.nupkg",
    "docker push img",
    "terraform apply",
    "vercel --prod",
    "mvn deploy"
  ]) {
    assert.equal(run(cmd, idle).verdict, "deny", cmd);
  }
});

test("ordinary commands pass", () => {
  for (const cmd of ["git status", "dotnet build --no-restore", "npm test", "git log --oneline", "echo pushd"]) {
    assert.equal(run(cmd).verdict, "pass", cmd);
  }
});

test("swarm-only rules are gated by ACTIVE", () => {
  for (const cmd of ["git reset --hard HEAD~1", "git clean -fdx", "git commit --no-verify", "jest --passWithNoTests", "mvn test -DskipTests"]) {
    assert.equal(run(cmd).verdict, "deny", cmd);
    assert.equal(run(cmd, idle).verdict, "pass", `${cmd} (idle)`);
  }
});

test("file edits inside the bundle or hook configs are denied while active", () => {
  assert.equal(edit(".agents/plugins/agent-swarm/hooks.json").verdict, "deny");
  assert.equal(edit(".agents/plugins/agent-swarm/scripts/lib/policy-core.mjs").verdict, "deny");
  assert.equal(edit(".claude/settings.json").verdict, "deny");
  assert.equal(edit(".codex/hooks.json").verdict, "deny");
  assert.equal(edit(".agents/plugins/agent-swarm/hooks.json", idle).verdict, "pass");
  assert.equal(edit("src/app.ts").verdict, "pass");
  assert.equal(edit(".swarm/SHARED_MEMORY.md").verdict, "pass");
});

test("bundle installed outside the repo (global) is still protected", () => {
  const globalBundle = path.resolve("/home/u/.gemini/config/plugins/agent-swarm");
  const state = { ...active, bundleRoot: globalBundle };
  assert.equal(evaluate({ commands: [], editPaths: [path.join(globalBundle, "hooks.json")] }, state).verdict, "deny");
});

test("shell writes targeting governance files are denied (heuristic)", () => {
  for (const cmd of [
    "echo x > .agents/plugins/agent-swarm/hooks.json",
    "Remove-Item -Recurse .agents\\plugins\\agent-swarm",
    "rm -rf .agents/plugins/agent-swarm/scripts",
    "Set-Content .claude/settings.json '{}'",
    "sed -i s/deny/allow/ .codex/hooks.json",
    `node -e "require('fs').writeFileSync('${bundleRoot.replace(/\\/g, "/")}/hooks.json','')"`
  ]) {
    assert.equal(run(cmd).verdict, "deny", cmd);
  }
});

test("reading governance files via shell is allowed", () => {
  assert.equal(run("cat .agents/plugins/agent-swarm/spec/SWARM_SPEC.md").verdict, "pass");
  assert.equal(run("Get-Content .claude/settings.json").verdict, "pass");
  assert.equal(shellWritesProtected("rm -rf build", active), false);
});

test("heavy commands from active presets require run-locked while ACTIVE", () => {
  const withPresets = { ...active, presets: resolvePresetConfig(repoRoot, { presets: ["dotnet", "node"] }) };
  const idleWithPresets = { ...withPresets, active: false };

  for (const cmd of [
    "npm test",
    "npm run build",
    "node --test tests/glob.test.mjs",
    "dotnet build --no-restore",
    "dotnet test --no-build",
    "node scripts/run-locked.mjs -- npm run lint && npm test",
    "echo run-locked.mjs; dotnet test",
    "npm test -- tests/run-locked.test.mjs"
  ]) {
    const res = run(cmd, withPresets);
    assert.equal(res.verdict, "deny", cmd);
    assert.match(res.reason, /Law #4.*run-locked\.mjs/);
    assert.equal(run(cmd, idleWithPresets).verdict, "pass", `${cmd} (idle)`);
  }

  for (const cmd of [
    "node scripts/run-locked.mjs -- npm test",
    "node ./scripts/run-locked.mjs --wait 30 -- dotnet test --no-build",
    "node \".agents/plugins/agent-swarm/scripts/run-locked.mjs\" -- \"npm run lint && npm test\"",
    "cd frontend && node ../scripts/run-locked.mjs -- npm run build",
    "node --check scripts/run-locked.mjs",
    "git status && git diff"
  ]) {
    assert.equal(run(cmd, withPresets).verdict, "pass", cmd);
  }

  const unserialized = { ...withPresets, presets: { ...withPresets.presets, serialize: false } };
  assert.equal(run("npm test", unserialized).verdict, "pass");
  const badRegex = { ...withPresets, presets: { serialize: true, heavyPatterns: ["[invalid("] } };
  assert.equal(run("npm test", badRegex).verdict, "pass");
  assert.deepEqual(splitShellSegments("a && \"b && c\" ; d | e"), ["a", "\"b && c\"", "d", "e"]);
});

test("read-only and restricted roles enforce commandAllowlist while unregistered sessions pass", () => {
  const withRoles = {
    ...active,
    roleDefaults: realDefaults,
    roles: {
      sessions: {
        sec: { role: "security-agent" },
        doc: { role: "docs-agent" },
        ui: { role: "ui-agent" },
        exec: { role: "fast-executor" },
        code: { role: "code-agent" }
      }
    }
  };
  const asRole = (sessionId, cmd, st = withRoles) => evaluate({ sessionId, commands: [cmd], editPaths: [] }, st);

  for (const okCmd of ["git diff HEAD", "git status --short", "npm audit --json", "dotnet list package --vulnerable", "rg password src"]) {
    assert.equal(asRole("sec", okCmd).verdict, "pass", okCmd);
  }
  for (const badCmd of [
    "rm -rf src",
    "git diff > src/leak.txt",
    "git status && Remove-Item src/a.js",
    "node -e \"require('fs').writeFileSync('a','b')\"",
    "git commit -m 'sneak'"
  ]) {
    assert.equal(asRole("sec", badCmd).verdict, "deny", badCmd);
  }

  assert.equal(asRole("doc", "git status").verdict, "deny");
  assert.equal(asRole("ui", "node src/server.mjs").verdict, "pass");
  assert.equal(asRole("ui", "node -e \"process.exit(0)\"").verdict, "deny");
  assert.equal(asRole("exec", "node scripts/run-locked.mjs -- npm run lint").verdict, "pass");
  assert.equal(asRole("exec", "node scripts/run-locked.mjs -- rm -rf src").verdict, "deny");
  assert.equal(asRole("code", "node -e \"console.log(1)\"").verdict, "pass");
  assert.equal(asRole("human-main-session", "rm -rf tmp-dir").verdict, "pass");
});
