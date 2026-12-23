/** Repo-owned models and commands in .swarm/config.json (docs/plans/2026-12-22-repo-config.md). */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadModels, modelList, pickEntry } from "../../scripts/lib/models.mjs";
import { readRun, resolveRun } from "../../scripts/lib/run.mjs";
import { decide } from "../../scripts/lib/run-hook.mjs";
import { loadSchemas, readConfig, validate } from "../../scripts/lib/schema.mjs";
import { REPO_ROOT, gitRun, makePlanObject, makeTempDir, makeTestFirstRepo, runSwarmCli } from "./helpers.mjs";

const HELIUM = "agy:gemini-helium";
const HYDROGEN = "agy:gemini-4-hydrogen";
const NEON = "agy:gemini-4-neon";

function startRepo(t, { config, plan, as = "agy" } = {}) {
  const { repoRoot, planRelDir } = makeTestFirstRepo(t, { config, ...(plan ? { plan } : {}) });
  const started = runSwarmCli(["start", planRelDir, "--as", as, "--json"], { cwd: repoRoot });
  assert.equal(started.status, 0, started.stdout || started.stderr);
  const cli = (args, env) => runSwarmCli([...args, "--token", started.json.token, "--json"], { cwd: repoRoot, env });
  return {
    repoRoot,
    task: (id, model, ...rest) => cli(["task", "start", id, "--model", model, ...rest]),
    review: (kind, model, env) => cli(["review", "start", kind, "--model", model], env),
    build(model) {
      for (const id of ["t-test", "t-1"]) {
        const s = cli(["task", "start", id, "--model", model]);
        assert.equal(s.status, 0, s.stdout || s.stderr);
        assert.equal(cli(["task", "done", id]).status, 0);
      }
    },
    writeConfig: (text) => fs.writeFileSync(path.join(repoRoot, ".swarm", "config.json"), text)
  };
}

const refused = (res, code) => {
  assert.equal(res.status, 2, res.stdout || res.stderr);
  assert.equal(res.json.code, code);
};

describe("model families", () => {
  test("* matches a version only, and the entry returned holds the real name", () => {
    const list = [{ model: "agy:gemini-*neon", effort: "high" }, { model: "agy:gemini-*helium" }, { model: "claude:opus" }];
    assert.deepEqual(pickEntry(list, NEON), { model: NEON, effort: "high" });
    assert.deepEqual(pickEntry(list, "agy:gemini-4.1-neon", "high"), { model: "agy:gemini-4.1-neon", effort: "high" });
    assert.deepEqual(pickEntry(list, HELIUM), { model: HELIUM });
    assert.deepEqual(pickEntry(list, "claude:opus"), { model: "claude:opus" });
    for (const no of ["agy:gemini-pro-orchestrator-neon", "agy:gemini-4-neon-high", "agy:gemini-*neon", "claude:gemini-4-neon", "claude:opusx", "agy:gemini-4-neon;rm"]) {
      assert.equal(pickEntry(list, no), null, no);
    }
  });

  test("the schema takes one * and still rejects shell characters", () => {
    const schemas = loadSchemas(REPO_ROOT);
    const ok = (model) => validate(schemas["config.schema.json"], { schema: "d3n-swarm/config@1", models: { reviewer: [{ model }] } }, { schemas }).ok;
    for (const m of ["agy:gemini-*neon", "claude:opus", "generic:default"]) assert.equal(ok(m), true, m);
    for (const m of ["agy:*", "agy:", "agy:a*b*c", "agy:x;rm", "kimi:k2"]) assert.equal(ok(m), false, m);
  });

  test("the bundle lists reach every family of both agy accounts, and the light model never reviews", () => {
    const m = loadModels(REPO_ROOT);
    for (const list of [m.weights.heavy, m.weights.normal, m.weights.light, m.reviewer]) assert.ok(pickEntry(list, HELIUM));
    assert.equal(pickEntry(m.reviewer, HYDROGEN), null);
    assert.ok(pickEntry(m.reviewer, "agy:claude-opus-5-5"));
  });
});

describe("config models", () => {
  test("order per key is plan, config, bundle; a list replaces the lower one", (t) => {
    const onlyReviewer = startRepo(t, { config: { models: { reviewer: [{ model: "agy:gemini-*helium", effort: "high" }] } } });
    onlyReviewer.build(HYDROGEN); // weights still come from the bundle
    refused(onlyReviewer.review("spec", "agy:gemini-4-carbon"), "E_MODEL_NOT_ALLOWED");
    const rev = onlyReviewer.review("spec", HELIUM);
    assert.equal(rev.status, 0, rev.stdout || rev.stderr);
    assert.deepEqual(rev.json.dispatch.cliArgs, ["--model", "gemini-helium", "--effort", "high"]);

    const config = { models: { normal: [{ model: "generic:from-config" }] } };
    const both = startRepo(t, { config });
    refused(both.task("t-test", NEON), "E_MODEL_NOT_ALLOWED");
    assert.equal(both.task("t-test", "generic:from-config").status, 0);

    const planned = startRepo(t, { config, plan: makePlanObject({ models: { normal: [{ model: "generic:from-plan" }] } }) });
    refused(planned.task("t-test", "generic:from-config"), "E_MODEL_NOT_ALLOWED");
    assert.equal(planned.task("t-test", "generic:from-plan").status, 0);
  });

  test("a human edit during a run applies to the next start; an invalid config refuses", (t) => {
    const r = startRepo(t);
    r.build(NEON);
    r.writeConfig(JSON.stringify({ schema: "d3n-swarm/config@1", models: { reviewer: [{ model: "agy:gemini-*helium" }] } }));
    refused(r.review("spec", "agy:gemini-4-carbon"), "E_MODEL_NOT_ALLOWED");
    assert.equal(r.review("spec", HELIUM).status, 0);
    for (const bad of ["{", JSON.stringify({ schema: "d3n-swarm/config@1", models: { orchestrator: [] } })]) {
      r.writeConfig(bad);
      refused(r.review("quality", HELIUM), "E_PLAN_INVALID");
    }
    const fresh = startRepo(t);
    fresh.writeConfig("{");
    refused(fresh.task("t-test", NEON), "E_PLAN_INVALID");
  });

  test("the run and dispatch hold the real name; a pattern is not a model", (t) => {
    const r = startRepo(t);
    refused(r.task("t-test", "agy:gemini-*neon"), "E_MODEL_NOT_ALLOWED");
    const s = r.task("t-test", NEON);
    assert.equal(s.status, 0, s.stdout || s.stderr);
    assert.deepEqual(s.json.dispatch.cliArgs, ["--model", "gemini-4-neon", "--effort", "medium"]);
    assert.equal(readRun(resolveRun(r.repoRoot)).run.tasks.find((x) => x.id === "t-test").model, NEON);
  });
});

test("a linked worktree without its own config uses the primary one", (t) => {
  const { repoRoot } = makeTestFirstRepo(t, { config: { models: { light: [{ model: "generic:primary" }] } } });
  const wt = path.join(makeTempDir(t), "wt");
  gitRun(repoRoot, ["worktree", "add", "-q", wt, "-b", "feat/wt"]);
  const list = modelList("light", { plan: null, models: loadModels(REPO_ROOT), paths: resolveRun(wt), bundleRoot: REPO_ROOT });
  assert.deepEqual(list, [{ model: "generic:primary" }]);
});

describe("reviewer diversity on agy", { skip: process.platform === "win32" && "needs a shell script named agy" }, () => {
  /** A PATH whose `agy models` prints the given names, or fails. */
  function fakeAgy(t, names) {
    const dir = makeTempDir(t, "fake-agy-");
    const body = names ? names.map((n) => `printf '%s\\tName\\n' ${n}`).join("\n") : "exit 1";
    fs.writeFileSync(path.join(dir, "agy"), `#!/bin/sh\necho 'Fetching available models...'\n${body}\n`, { mode: 0o755 });
    return { PATH: `${dir}${path.delimiter}${process.env.PATH}` };
  }

  test("a listed model counts as an alternative only when the account has it", (t) => {
    const r = startRepo(t);
    r.build(HELIUM);
    refused(r.review("spec", HELIUM, fakeAgy(t, null)), "E_MODEL_DIVERSITY");
    refused(r.review("spec", HELIUM, fakeAgy(t, [])), "E_MODEL_DIVERSITY");
    refused(r.review("spec", HELIUM, fakeAgy(t, ["gemini-helium-high", "gemini-4-carbon-high"])), "E_MODEL_DIVERSITY");
    const alone = r.review("spec", HELIUM, fakeAgy(t, ["gemini-helium-high", "gemini-helium-xhigh", "gemini-4-hydrogen-low"]));
    assert.equal(alone.status, 0, alone.stdout || alone.stderr);
    assert.equal(alone.json.warnings[0].kind, "model-diversity");
    assert.deepEqual(r.review("quality", "agy:gemini-4-carbon", fakeAgy(t, null)).json.warnings, []);
  });
});

/** Verdict of the real hook entry for one shell command. role: null is the root session. */
function shell(repoRoot, command, role = null, extra = {}) {
  const payload = { hook_event_name: "PreToolUse", session_id: "s", permission_mode: "default", cwd: repoRoot, tool_name: "Bash", tool_input: { command }, ...(role ? { agent_id: `a-${role}`, agent_type: role } : {}), ...extra };
  return decide("claude", JSON.stringify(payload), { env: { CLAUDE_PROJECT_DIR: repoRoot }, bundleRoot: REPO_ROOT });
}
const table = (repoRoot, rows) => {
  for (const [role, command, verdict] of rows) assert.equal(shell(repoRoot, command, role).verdict, verdict, `${role ?? "root"}: ${command}`);
};

describe("commands.wrappers", () => {
  const config = { commands: { wrappers: ["abc", "abc run", "tool -c f", "rtk proxy"] } };

  test("idle: a wrapped publish is checked like the bare one", (t) => {
    const { repoRoot } = makeTestFirstRepo(t, { config });
    const plain = makeTestFirstRepo(t, { config: {} }).repoRoot;
    assert.equal(shell(plain, "abc git push origin main").verdict, "pass", "undeclared wrappers stay unknown");
    table(repoRoot, [
      "abc git push origin main", "abc run git push origin main", "abc --x git push origin main", "/usr/bin/abc git push origin main", "sudo abc git push origin main",
      "abc sudo git push origin main", 'sh -c "abc git push origin main"', "abc abc git push origin main", "tool -c f git push origin main", "rtk proxy git push origin main", "abc A=1 git push origin main"
    ].map((c) => [null, c, "ask"]));
    table(repoRoot, ["abc", "abc run", "echo abc git push origin main", "abc git status", "abc git push origin feat/x", "xabc git push origin main"].map((c) => [null, c, "pass"]));
  });

  test("in a run: workers and reviewers are judged by the wrapped command", (t) => {
    const r = startRepo(t, { config, as: "claude" });
    table(r.repoRoot, [
      ["code-agent", "abc git push", "deny"],
      ["code-agent", "abc rm -rf .swarm/current", "deny"],
      ["code-agent", "abc rm -rf src/other", "deny"],
      ["code-agent", "abc git status", "pass"],
      ["spec-reviewer", "abc git diff", "pass"],
      ["spec-reviewer", "abc run git diff", "pass"],
      ["spec-reviewer", "rtk git diff", "pass"],
      ["spec-reviewer", "rtk abc git diff", "pass"],
      ["spec-reviewer", "abc --x git diff", "deny"],
      ["spec-reviewer", "/tmp/abc git diff", "deny"],
      ["spec-reviewer", "xyz git diff", "deny"],
      ["spec-reviewer", "abc GIT_EXTERNAL_DIFF=x git diff", "deny"],
      ["spec-reviewer", "GIT_EXTERNAL_DIFF=x abc git diff", "deny"],
      ["spec-reviewer", "abc git diff --output=x", "deny"],
      ["spec-reviewer", "abc node x.js", "deny"],
      ["spec-reviewer", `cd /tmp; abc cd ${r.repoRoot}; git diff`, "deny"],
      ["security-agent", "abc find . -delete", "deny"]
    ]);
    r.writeConfig("{");
    table(r.repoRoot, [["spec-reviewer", "abc git diff", "deny"], ["spec-reviewer", "git diff", "pass"], ["code-agent", "git push", "deny"]]);
  });

  test("an entry that would hide a program the hook checks is refused", (t) => {
    const configFile = path.join(makeTempDir(t), "config.json");
    const status = (w) => {
      fs.writeFileSync(configFile, JSON.stringify({ schema: "d3n-swarm/config@1", commands: { wrappers: [w] } }));
      return readConfig({ configFile }, { bundleRoot: REPO_ROOT }).status;
    };
    for (const w of ["git", "/usr/bin/git", "Git.exe", "rm", "npm", "sh", "node", "python3", "sudo", "sudo -u", "timeout -s", "abc git", "gh", "kubectl", "rtk git", "abc | x", "$X", "-x", ""]) assert.equal(status(w), "invalid", w);
    for (const w of ["abc", "abc run", "tool -c f", "rtk proxy", "./bin/abc", "aws-vault exec prod"]) assert.equal(status(w), "ok", w);
  });
});

describe("commands.readOnly", () => {
  test("adds whole-word prefixes for that role only; every other check stays", (t) => {
    const readOnly = { "spec-reviewer": ["jq", "npm ls", "find", "git push", "git blame"] };
    const r = startRepo(t, { config: { commands: { wrappers: ["abc"], readOnly } }, as: "claude" });
    table(r.repoRoot, [
      ["spec-reviewer", "jq . package.json", "pass"],
      ["spec-reviewer", "abc jq . package.json", "pass"],
      ["spec-reviewer", "npm ls --all", "pass"],
      ["spec-reviewer", "git blame src/app.js", "pass"],
      ["spec-reviewer", "jqx .", "deny"],
      ["spec-reviewer", "JQ .", "deny"],
      ["spec-reviewer", "npm install", "deny"],
      ["spec-reviewer", "npm lsx", "deny"],
      ["spec-reviewer", "jq . a > b", "deny"],
      ["spec-reviewer", "jq $(x)", "deny"],
      ["spec-reviewer", "jq . a; rm b", "deny"],
      ["spec-reviewer", "find . -name x", "pass"],
      ["spec-reviewer", "find . -delete", "deny"],
      ["spec-reviewer", "git push", "deny"],
      ["quality-reviewer", "jq . package.json", "deny"],
      ["code-agent", "jq . package.json", "pass"]
    ]);
  });

  test("only the four read-only roles and plain words are accepted", () => {
    const schemas = loadSchemas(REPO_ROOT);
    const ok = (readOnly) => validate(schemas["config.schema.json"], { schema: "d3n-swarm/config@1", commands: { readOnly } }, { schemas }).ok;
    for (const role of ["spec-reviewer", "quality-reviewer", "security-agent", "ui-agent"]) assert.equal(ok({ [role]: ["jq"] }), true, role);
    for (const bad of [{ "docs-agent": ["jq"] }, { "code-agent": ["jq"] }, { "ui-agent": [".*"] }, { "ui-agent": [""] }, { "ui-agent": "jq" }]) assert.equal(ok(bad), false, JSON.stringify(bad));
  });
});
