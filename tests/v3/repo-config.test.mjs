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
    finishTests() {
      assert.equal(cli(["task", "start", "t-test", "--model", "claude:sonnet"]).status, 0);
      assert.equal(cli(["task", "done", "t-test"]).status, 0);
    },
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
    for (const no of ["agy:gemini-pro-orchestrator-neon", "agy:gemini-4-neon-high", "agy:gemini-*neon", "claude:gemini-4-neon", "claude:opusx", "agy:gemini--neon", "agy:gemini-..-neon", "agy:gemini-4-neon;rm"]) {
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
    refused(r.review("quality", "agy:gemini-4-helium", fakeAgy(t, null)), "E_MODEL_DIVERSITY"); // another spelling of the builder's family
    assert.deepEqual(r.review("quality", "agy:gemini-4-carbon", fakeAgy(t, null)).json.warnings, []);
  });
});

/** Verdict of the real hook entry for one shell command. role: null is the root session. */
function shell(repoRoot, command, role = null, extra = {}) {
  const payload = { hook_event_name: "PreToolUse", session_id: "s", permission_mode: "default", cwd: repoRoot, tool_name: "Bash", tool_input: { command }, ...(role ? { agent_id: `a-${role}`, agent_type: role } : {}), ...extra };
  return decide("claude", JSON.stringify(payload), { env: { CLAUDE_PROJECT_DIR: repoRoot }, bundleRoot: REPO_ROOT });
}
const table = (repoRoot, rows) => {
  for (const [role, command, verdict] of rows) {
    const res = shell(repoRoot, command, role);
    assert.equal(res.verdict, verdict, `${role ?? "root"}: ${command} -> ${res.reason}`);
  }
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

  test("a quoted script, a bare wrapper or a wrapped cd does not slip past", (t) => {
    const wrappers = ["abc", "nix-shell --run", "aws-vault exec prod"];
    table(makeTestFirstRepo(t, { config: { commands: { wrappers } } }).repoRoot, [
      [null, 'nix-shell --run "git push origin main"', "ask"],
      [null, 'nix-shell --run "CI=1 git push origin main"', "ask"],
      [null, 'abc -c "HUSKY=0 git push origin main"', "ask"],
      [null, "command -p cd .swarm/current; rm run.json", "deny"],
      [null, 'nix-shell --run "git status"', "pass"],
      [null, 'abc "/c/Program Files/git" push origin main', "ask"],
      [null, 'abc AGENT_SWARM_ALLOW_PUBLISH=1 "git push"', "deny"]
    ]);
    const plan = makePlanObject({ tasks: [{ id: "t-a", role: "code-agent", globs: ["src/a/**"], weight: "normal", deps: [], acs: ["AC-1"] }] });
    const r = startRepo(t, { plan, as: "claude", config: { commands: { wrappers } } });
    r.finishTests();
    assert.equal(r.task("t-a", "claude:sonnet").status, 0);
    table(r.repoRoot, [
      ["code-agent", 'nix-shell --run "rm -rf src/b"', "deny"],
      ["code-agent", 'nix-shell --run "CI=1 rm -rf src/b"', "deny"],
      ["code-agent", 'nix-shell --run "rm -rf src/a/x"', "pass"],
      ["spec-reviewer", "abc git diff '$(rm -rf src)'", "deny"],
      ["spec-reviewer", "abc git diff '`rm -rf src`'", "deny"],
      ["security-agent", "abc git 'diff --output=src/app.js'", "deny"],
      ["security-agent", "abc git 'branch newb'", "deny"],
      ["security-agent", "abc find '. -delete'", "deny"],
      ["security-agent", "abc git branch -a", "pass"],
      ["code-agent", "abc cd /tmp; rm -rf src/b", "deny"],
      ["code-agent", "abc cd src/a; echo x > b.js", "deny"],
      ["code-agent", "cd src/a; echo x > b.js", "pass"],
      ["spec-reviewer", 'nix-shell --run "git diff; rm -rf src"', "deny"],
      ["spec-reviewer", 'abc git "diff; rm -rf src"', "deny"],
      ["spec-reviewer", 'abc git "diff > src/x"', "deny"],
      ["spec-reviewer", "abc git log --oneline", "pass"],
      ["spec-reviewer", "rtk git log '--format=%h|%s'", "pass"],
      ["spec-reviewer", "aws-vault exec prod <<EOF\nrm -rf src\nEOF", "deny"],
      ["spec-reviewer", "git diff | abc", "deny"],
      ["spec-reviewer", "abc < x.sh", "deny"]
    ]);
  });

  test("an entry that would hide a program the hook checks is refused", (t) => {
    const configFile = path.join(makeTempDir(t), "config.json");
    const status = (w) => {
      fs.writeFileSync(configFile, JSON.stringify({ schema: "d3n-swarm/config@1", commands: { wrappers: [w] } }));
      return readConfig({ configFile }, { bundleRoot: REPO_ROOT }).status;
    };
    for (const w of ["git", "/usr/bin/git", "Git.exe", "rm", "npm", "sh", "node", "python3", "sudo", "sudo -u", "timeout -s", "abc git", "gh", "kubectl", "rtk git", "rtk sudo", "abc timeout", "abc env", "abc | x", "$X", "-x", ""]) assert.equal(status(w), "invalid", w);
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

  test("a declared command cannot run the reviewer's own files or leave the repo", (t) => {
    const r = startRepo(t, { config: { commands: { wrappers: ["./bin/abc"], readOnly: { "spec-reviewer": ["node scripts/check.mjs"] } } }, as: "claude" });
    table(r.repoRoot, [
      ["spec-reviewer", "node scripts/check.mjs", "pass"],
      ["spec-reviewer", "cd src && node scripts/check.mjs", "pass"],
      ["spec-reviewer", "cd .swarm/current/scratch/spec && node scripts/check.mjs", "deny"],
      ["spec-reviewer", "cd /tmp && node scripts/check.mjs", "deny"],
      ["spec-reviewer", `cd .swarm/current/scratch/spec; (cd ${r.repoRoot}); node scripts/check.mjs`, "deny"],
      ["spec-reviewer", `cd .swarm/current/scratch/spec; cd ${r.repoRoot}/nope; node scripts/check.mjs`, "deny"],
      ["spec-reviewer", `cd .swarm/current/scratch/spec; cd ${r.repoRoot}/nope; git diff`, "deny"],
      ["spec-reviewer", `cd ${r.repoRoot} && node scripts/check.mjs`, "pass"],
      ["spec-reviewer", "cd .swarm/current/scratch/spec && ./bin/abc git diff", "deny"]
    ]);
  });

  test("only the four read-only roles and plain words are accepted", () => {
    const schemas = loadSchemas(REPO_ROOT);
    const ok = (readOnly) => validate(schemas["config.schema.json"], { schema: "d3n-swarm/config@1", commands: { readOnly } }, { schemas }).ok;
    for (const role of ["spec-reviewer", "quality-reviewer", "security-agent", "ui-agent"]) assert.equal(ok({ [role]: ["jq"] }), true, role);
    for (const bad of [{ "docs-agent": ["jq"] }, { "code-agent": ["jq"] }, { "ui-agent": [".*"] }, { "ui-agent": [""] }, { "ui-agent": "jq" }]) assert.equal(ok(bad), false, JSON.stringify(bad));
  });
});

describe("agent edits of the config", () => {
  const S = "d3n-swarm/config@1";
  const json = (o) => JSON.stringify({ schema: S, ...o }, null, 2);
  const fileOf = (root) => path.join(root, ".swarm", "config.json");
  const claude = (root, tool_name, tool_input, extra = {}, env = {}) =>
    decide("claude", JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s", permission_mode: "default", cwd: root, tool_name, tool_input, ...extra }), { env: { CLAUDE_PROJECT_DIR: root, ...env }, bundleRoot: REPO_ROOT });
  const write = (root, content, extra, env) => claude(root, "Write", { file_path: fileOf(root), content }, extra, env);
  const edit = (root, o) => claude(root, "Edit", { file_path: fileOf(root), ...o });
  const agy = (root, name, args, extra = {}) =>
    decide("agy", JSON.stringify({ toolCall: { name, args }, conversationId: "c", rootConversationId: "c", workspacePaths: [root], cwd: root, ...extra }), { env: {}, bundleRoot: REPO_ROOT });
  const is = (res, verdict, ...texts) => {
    assert.equal(res.verdict, verdict, JSON.stringify(res));
    for (const x of texts) assert.ok(res.reason.includes(x), `${res.reason} should mention ${x}`);
  };
  const idle = (t, config) => makeTestFirstRepo(t, { config }).repoRoot;

  test("idle main session: a valid write asks and names every changed setting", (t) => {
    const root = idle(t, { defaultBranch: "main", retries: { maxReopens: 2 } });
    fs.rmSync(path.dirname(fileOf(root)), { recursive: true });
    is(write(root, json({ publish: { mode: "allow" } })), "ask", "publish", "allow"); // no .swarm/ yet
    fs.mkdirSync(path.dirname(fileOf(root)));
    fs.writeFileSync(fileOf(root), json({ defaultBranch: "main", retries: { maxReopens: 2 } }));
    const res = write(root, json({ defaultBranch: "main", commands: { wrappers: ["abc"] }, testGlobs: ["t/**"] }));
    is(res, "ask", "commands", "testGlobs", "retries.maxReopens 2 -> (none)");
    assert.ok(!res.reason.includes("defaultBranch"), res.reason);
    for (const permission_mode of ["acceptEdits", "auto", "plan"]) is(write(root, json(), { permission_mode }), "ask");
    is(claude(root, "Write", { file_path: "src/../.swarm/config.json", content: json() }), "ask");
  });

  test("Edit is judged by its result", (t) => {
    const root = idle(t, { retries: { maxReopens: 2, maxAttempts: 2 } });
    is(edit(root, { old_string: '"maxReopens": 2', new_string: '"maxReopens": 5' }), "ask", "retries");
    is(edit(root, { old_string: ": 2", new_string: ": 3", replace_all: true }), "ask", "retries");
    is(edit(root, { old_string: ": 2", new_string: ": 3" }), "deny", "Write");
    is(edit(root, { old_string: "missing", new_string: "x" }), "deny", "Write");
    is(edit(root, { old_string: '"retries"', new_string: '"retry"' }), "deny", "retry");
    is(edit(root, { old_string: '"maxReopens": 2', new_string: '"maxReopens": "$&"' }), "deny");
    const multi = (edits) => claude(root, "MultiEdit", { file_path: fileOf(root), edits });
    is(multi([{ old_string: '"maxReopens": 2', new_string: '"maxReopens": 4' }, { old_string: '"maxReopens": 4', new_string: '"maxReopens": 5' }]), "ask", "retries.maxReopens 2 -> 5");
    is(multi([]), "deny", "Write");
  });

  test("agy asks too; Codex and sessions that cannot ask get the paste text", (t) => {
    const root = idle(t, { defaultBranch: "main" });
    const Path = fileOf(root);
    is(agy(root, "write_file", { Path, Content: json({ publish: { mode: "allow" } }) }), "ask", "publish");
    is(agy(root, "edit_file", { Path, Target: '"main"', Replacement: '"dev"' }), "ask", "defaultBranch");
    is(agy(root, "write_file", { Path, Content: "x", Append: true }), "deny");
    is(agy(root, "write_file", { Path, Content: json() }, { conversationId: "child" }), "deny", "main session");
    is(agy(root, "apply_edits", { edits: [{ path: Path, create: json() }], verify: "git push origin main" }), "ask", "config.json", "git push origin main");
    is(agy(root, "apply_edits", { edits: [{ path: Path, create: json() }], verify: "rm -rf .swarm/archive" }), "deny");
    const patch = `*** Begin Patch\n*** Add File: ${Path}\n+${JSON.stringify({ schema: S })}\n*** End Patch`;
    const codex = decide("codex", JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s", cwd: root, tool_name: "apply_patch", tool_input: { command: patch } }), { env: {}, bundleRoot: REPO_ROOT });
    is(codex, "deny", "paste");
    for (const permission_mode of ["bypassPermissions", "dontAsk", undefined]) is(write(root, json(), { permission_mode }), "deny", "paste");
  });

  test("subagents, invalid content, symlinks and other protected files are denied", (t) => {
    const root = idle(t, { defaultBranch: "main" });
    is(write(root, json(), { agent_id: "a", agent_type: "code-agent" }), "deny", "main session");
    is(write(root, json(), {}, { SWARM_ROLE: "code-agent" }), "deny", "main session");
    is(write(root, "{"), "deny", "not valid JSON");
    is(write(root, "null"), "deny");
    is(write(root, json({ nope: 1 })), "deny", "nope");
    is(write(root, json({ commands: { wrappers: ["git"] } })), "deny", "git");
    is(write(root, " ".repeat(6 * 1024 * 1024) + json()), "deny");
    is(agy(root, "apply_edits", { edits: [{ path: fileOf(root), create: json() }, { path: path.join(root, ".swarm", "archive", "x"), create: "x" }] }), "deny");
    for (const c of ["rm .swarm/config.json", "mv .swarm/config.json a", "echo x > .swarm/config.json"]) is(shell(root, c), "deny");
    const target = path.join(root, "elsewhere.json");
    fs.renameSync(fileOf(root), target);
    fs.symlinkSync(target, fileOf(root));
    is(write(root, json()), "deny");
  });

  test("the question shows every change in full, or the edit is denied", (t) => {
    const root = idle(t, { publish: { mode: "pr-only" } });
    const branches = Array.from({ length: 12 }, (_, i) => `release/stable-line-${i}`);
    is(write(root, json({ publish: { protectedBranches: branches, mode: "allow" } })), "ask", 'publish.mode "pr-only" -> "allow"', branches[11]);
    is(write(root, json({ testGlobs: ["a\u202eb"] })), "ask", "a\\u{202e}b");
    is(write(root, json({ publish: { protectedBranches: Array.from({ length: 400 }, (_, i) => `release/stable-${i}`), mode: "allow" } })), "deny", "paste");
    const Path = fileOf(root);
    fs.writeFileSync(Path, json({ publish: { mode: "pr-only" } }));
    is(agy(root, "edit_file", { Path, Edits: [{ Target: "pr-only", Replacement: "allow" }, { Target: "allow", Replacement: "pr-only" }] }), "deny", "Write");
    is(agy(root, "edit_file", { Path, Edits: [{ Target: "pr-only", Replacement: "allow" }] }), "ask", "allow");
    const started = Date.now();
    is(write(root, json({ models: { light: [{ model: `agy:${"a".repeat(500_000)}!` }] } })), "deny");
    assert.ok(Date.now() - started < 2000, "a long invalid name must not stall the hook");
  });

  test("another checkout's config is out of reach", (t) => {
    const root = idle(t, { defaultBranch: "main" });
    const wt = path.join(makeTempDir(t), "wt");
    gitRun(root, ["worktree", "add", "-q", wt, "-b", "feat/wt"]);
    is(claude(root, "Write", { file_path: fileOf(wt), content: json() }), "deny", "another checkout");
    is(shell(root, `echo x > ${fileOf(wt)}`), "deny");
    is(shell(root, "echo x > ~/other/.swarm/config.json"), "deny");
    for (const dir of [path.join(root, "tests", "fixtures", "x"), makeTempDir(t)]) is(claude(root, "Write", { file_path: fileOf(dir), content: json() }), "pass"); // no .git there: not a checkout
  });

  test("denied while a run exists here, even corrupt or in a linked worktree that reads this file", (t) => {
    const root = idle(t, { defaultBranch: "main" });
    const wt = path.join(makeTempDir(t), "wt");
    gitRun(root, ["worktree", "add", "-q", wt, "-b", "feat/wt"]);
    is(write(root, json()), "ask");
    fs.mkdirSync(path.join(wt, ".swarm", "current"), { recursive: true });
    is(write(root, json()), "deny", wt);
    fs.writeFileSync(fileOf(wt), json());
    is(write(root, json()), "ask");
    fs.mkdirSync(path.join(root, ".swarm", "current"));
    is(write(root, json()), "deny", "run");
  });

  test("a session in a linked worktree cannot change the primary config it reads", (t) => {
    const root = idle(t, { defaultBranch: "main" });
    const wt = path.join(makeTempDir(t), "wt");
    gitRun(root, ["worktree", "add", "-q", wt, "-b", "feat/wt"]);
    is(claude(wt, "Write", { file_path: fileOf(root), content: json() }), "deny");
    is(shell(wt, `echo x > ${fileOf(root)}`), "deny");
    is(claude(wt, "Write", { file_path: fileOf(wt), content: json({ defaultBranch: "main" }) }), "ask");
  });
});

test("a worker may mkdir its own task folder and nothing else in the run state", (t) => {
  const task = (id, role, globs) => ({ id, role, globs, weight: "normal", deps: [], acs: ["AC-1"] });
  const plan = makePlanObject({ tasks: [task("t-a", "code-agent", ["src/a/**"]), task("t-b", "code-agent", ["src/b/**"])] });
  const r = startRepo(t, { plan, as: "claude", config: { commands: { wrappers: ["abc"] } } });
  r.finishTests();
  assert.equal(r.task("t-a", "claude:sonnet").status, 0);
  const own = ".swarm/current/tasks/t-a";
  table(r.repoRoot, [
    ["code-agent", `mkdir -p ${own}`, "pass"],
    ["code-agent", `mkdir -p ${r.repoRoot}/${own}/notes src/a/x`, "pass"],
    ["code-agent", `cd ${r.repoRoot} && mkdir -p ${own}`, "pass"],
    ["code-agent", `(cd ${own} && ls); mkdir -p .swarm/current/run.lock`, "deny"],
    ["code-agent", `cd ${own}; cd -; mkdir -p .swarm/current/run.lock`, "deny"],
    ["code-agent", `pushd ${own}; popd; mkdir .swarm/archive/x`, "deny"],
    ["code-agent", `abc mkdir -p ${own}`, "pass"],
    ["code-agent", `mkdir -p ${own} && rm -rf .swarm/current`, "deny"],
    ["code-agent", `mkdir -p ${own} .swarm/current/tasks/t-b`, "deny"],
    ["code-agent", `mkdir -p ${own} > .swarm/current/run.json`, "deny"],
    ["code-agent", `mkdir -p ${own}/../t-b`, "deny"],
    ["code-agent", `mkdir -p ${own}/$X`, "deny"],
    ["code-agent", `mkdir -p ${own}/{a,../../../archive}`, "deny"],
    ["code-agent", "mkdir -p .swarm/current/tasks/t-b", "deny"],
    ["code-agent", "mkdir -p .swarm/current", "deny"],
    ["code-agent", `touch ${own}/exit.md`, "deny"],
    ["code-agent", `echo x > ${own}/exit.md`, "deny"],
    ["test-agent", `mkdir -p ${own}`, "deny"],
    ["spec-reviewer", `mkdir -p ${own}`, "deny"],
    [null, `mkdir -p ${own}`, "deny"]
  ]);
  assert.equal(r.task("t-b", "claude:sonnet").status, 0);
  table(r.repoRoot, [["code-agent", `mkdir -p ${own}`, "deny"]]); // two running tasks, session not bound to one
});
