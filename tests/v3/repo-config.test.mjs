/** Repo-owned models and commands in .swarm/config.json (docs/plans/2026-12-22-repo-config.md). */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadModels, modelList, pickEntry } from "../../scripts/lib/models.mjs";
import { readRun, resolveRun } from "../../scripts/lib/run.mjs";
import { loadSchemas, validate } from "../../scripts/lib/schema.mjs";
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
