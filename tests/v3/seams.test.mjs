import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { git, head, branch, isClean, listFiles, changedPaths } from "../../scripts/lib/git.mjs";
import { loadSchemas, validate } from "../../scripts/lib/schema.mjs";
import { REPO_ROOT, gitRun, listFilesRecursive, makeTempDir, makeTempRepo } from "./helpers.mjs";

function stripJsComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => {
      if (/^\s*\/\//.test(line)) return "";
      return line.replace(/\s+\/\/(?![^\n]*["'`]).*$/, "");
    })
    .join("\n");
}

function v3CommandFiles() {
  const cmdDir = path.join(REPO_ROOT, "scripts", "lib", "cmd");
  return listFilesRecursive(cmdDir).filter((f) => f.endsWith(".mjs"));
}

function hasConsecutivePair(arr, a, b) {
  for (let i = 0; i < arr.length - 1; i++) {
    if (arr[i] === a && arr[i + 1] === b) return true;
  }
  return false;
}

describe("AC-4 / TC-11: v3 seams, source scans, git hardening, and schema validator", () => {
  test("INV-01: no .swarm literal in v3 modules outside scripts/lib/run.mjs", () => {
    const targets = [
      path.join(REPO_ROOT, "scripts", "swarm.mjs"),
      ...v3CommandFiles(),
      path.join(REPO_ROOT, "scripts", "lib", "lock.mjs"),
      path.join(REPO_ROOT, "scripts", "lib", "git.mjs"),
      path.join(REPO_ROOT, "scripts", "lib", "schema.mjs"),
      path.join(REPO_ROOT, "scripts", "lib", "human.mjs"),
      path.join(REPO_ROOT, "scripts", "lib", "guard-v3.mjs")
    ];
    assert.ok(targets.length >= 10, "expected all P1 v3 modules to exist");
    for (const file of targets) {
      assert.ok(fs.existsSync(file), `missing v3 module: ${path.relative(REPO_ROOT, file)}`);
      const code = stripJsComments(fs.readFileSync(file, "utf8"));
      assert.equal(
        /\.swarm\b/.test(code),
        false,
        `INV-01 violation: ".swarm" literal found in ${path.relative(REPO_ROOT, file)}`
      );
    }
  });

  test("INV-03: no child_process import in v3 modules outside scripts/lib/git.mjs", () => {
    const targets = [
      path.join(REPO_ROOT, "scripts", "swarm.mjs"),
      ...v3CommandFiles(),
      path.join(REPO_ROOT, "scripts", "lib", "run.mjs"),
      path.join(REPO_ROOT, "scripts", "lib", "lock.mjs"),
      path.join(REPO_ROOT, "scripts", "lib", "schema.mjs"),
      path.join(REPO_ROOT, "scripts", "lib", "human.mjs"),
      path.join(REPO_ROOT, "scripts", "lib", "guard-v3.mjs")
    ];
    for (const file of targets) {
      assert.ok(fs.existsSync(file), `missing v3 module: ${path.relative(REPO_ROOT, file)}`);
      const code = stripJsComments(fs.readFileSync(file, "utf8"));
      assert.equal(
        /child_process/.test(code),
        false,
        `INV-03 violation: child_process reference found in ${path.relative(REPO_ROOT, file)}`
      );
    }
  });

  test("AC-4: scripts/lib/cmd/common.mjs uses timingSafeEqual for token comparison", () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, "scripts", "lib", "cmd", "common.mjs"), "utf8");
    assert.match(src, /\btimingSafeEqual\b/);
  });

  test("AC-4 / C-01: shipped schemas and constitution under scripts/schemas/ are valid JSON and satisfy v3.1 contracts", () => {
    const shippedDir = path.join(REPO_ROOT, "scripts", "schemas");
    const files = [
      "run.schema.json",
      "plan.schema.json",
      "spec.schema.json",
      "models.schema.json",
      "config.schema.json",
      "constitution.json"
    ];
    for (const name of files) {
      const parsed = JSON.parse(fs.readFileSync(path.join(shippedDir, name), "utf8"));
      assert.equal(typeof parsed, "object", `${name} must parse to an object`);
      assert.ok(parsed !== null, `${name} must not be null`);
    }
    const cfgSchema = JSON.parse(fs.readFileSync(path.join(shippedDir, "config.schema.json"), "utf8"));
    assert.deepEqual(cfgSchema.required, ["schema"]);
    assert.equal("build" in cfgSchema.properties.verify.properties, false);
    assert.equal("testFile" in cfgSchema.properties.verify.properties, false);
    assert.equal("memoryDirs" in cfgSchema.properties, false);

    const runSchema = JSON.parse(fs.readFileSync(path.join(shippedDir, "run.schema.json"), "utf8"));
    assert.ok(runSchema.properties.tasks.items.properties.history.items.properties.event.enum.includes("reopen"));
    assert.deepEqual(runSchema.properties.verify.type, ["object", "null"]);
    // A run.json of an older version has none of these fields (autonomy full, C-06).
    for (const name of ["proposal", "proposals", "proposalInterrupts"]) {
      assert.ok(Object.hasOwn(runSchema.properties, name), `run.schema.json must know ${name}`);
      assert.equal(runSchema.required.includes(name), false, `${name} must be optional`);
    }
    const amendment = runSchema.properties.amendments.items;
    assert.equal(amendment.properties.reviewed?.type, "boolean");
    assert.equal(amendment.required.includes("reviewed"), false);

    const constitution = JSON.parse(fs.readFileSync(path.join(shippedDir, "constitution.json"), "utf8"));
    const ruleIds = new Set(constitution.rules.map((r) => r.id));
    for (const removed of ["R-002", "R-003", "R-007"]) {
      assert.equal(ruleIds.has(removed), false, `${removed} must be removed in v3.1`);
    }
    assert.match(constitution.rules.find((r) => r.id === "R-006").rule, /\bfull\b.*\breview/i, "R-006 names the reviewed amendment of autonomy full");
  });

  test("AC-2: the model rules of a reviewer exist once, for review start and plan amend --propose", () => {
    const sources = listFilesRecursive(path.join(REPO_ROOT, "scripts", "lib")).filter((f) => f.endsWith(".mjs") && !f.endsWith("errors.mjs"));
    const throwing = sources.map((f) => stripJsComments(fs.readFileSync(f, "utf8")).match(/fail\(\s*"E_MODEL_DIVERSITY"/g)?.length ?? 0);
    assert.equal(throwing.reduce((a, b) => a + b, 0), 1);
  });

  test("INV-03: git() injects hardened flags and GIT_CONFIG_NOSYSTEM=1, plus --no-textconv --no-ext-diff on diff/log/show", () => {
    const nullDev = process.platform === "win32" ? "NUL" : "/dev/null";
    const calls = [];
    const fakeSpawn = (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      return { status: 0, stdout: "", stderr: "" };
    };

    git("/tmp/repo", ["status", "--porcelain"], { spawn: fakeSpawn, env: { PATH: "/usr/bin" } });
    git("/tmp/repo", ["diff", "HEAD"], { spawn: fakeSpawn, env: { PATH: "/usr/bin" } });
    git("/tmp/repo", ["log", "-1"], { spawn: fakeSpawn, env: { PATH: "/usr/bin" } });
    git("/tmp/repo", ["show", "HEAD"], { spawn: fakeSpawn, env: { PATH: "/usr/bin" } });

    // The lookup of the system's line endings must be hardened as well.
    const lookups = calls.filter((c) => c.args.includes("config"));
    const commands = calls.filter((c) => !c.args.includes("config"));
    assert.equal(lookups.length, 1);
    assert.equal(commands.length, 4);
    for (const call of calls) {
      assert.equal(call.cmd, "git");
      assert.ok(hasConsecutivePair(call.args, "-c", "core.fsmonitor=false"), `missing fsmonitor flag: ${call.args}`);
      assert.ok(
        hasConsecutivePair(call.args, "-c", `core.hooksPath=${nullDev}`),
        `missing hooksPath flag: ${call.args}`
      );
      assert.equal(call.opts.env.GIT_CONFIG_NOSYSTEM, "1");
    }

    assert.equal(commands[0].args.includes("--no-textconv"), false);
    assert.equal(commands[0].args.includes("--no-ext-diff"), false);

    for (const [idx, sub] of [
      [1, "diff"],
      [2, "log"],
      [3, "show"]
    ]) {
      const args = commands[idx].args;
      const subIdx = args.indexOf(sub);
      assert.ok(subIdx >= 0, `missing subcommand ${sub}`);
      assert.ok(args.indexOf("--no-textconv") > subIdx, `${sub} must include --no-textconv after subcommand`);
      assert.ok(args.indexOf("--no-ext-diff") > subIdx, `${sub} must include --no-ext-diff after subcommand`);
    }
  });

  test("regression: git() scrubs GIT_DIR and GIT_WORK_TREE while setting GIT_CONFIG_NOSYSTEM=1", () => {
    const calls = [];
    const fakeSpawn = (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      return { status: 0, stdout: "", stderr: "" };
    };

    const env = { ...process.env, GIT_DIR: "/evil/git", GIT_WORK_TREE: "/evil/wt" };
    delete env.GIT_CONFIG_NOSYSTEM; // it would stop the lookup
    // Not /tmp/repo: the test above has filled the kept lookup for it.
    git("/tmp/repo-scrub", ["status"], { spawn: fakeSpawn, env });

    assert.equal(calls.filter((c) => c.args.includes("config")).length, 1);
    assert.equal(calls.filter((c) => !c.args.includes("config")).length, 1);
    for (const call of calls) {
      assert.equal(call.opts.env.GIT_CONFIG_NOSYSTEM, "1");
      assert.equal(call.opts.env.GIT_DIR, undefined);
      assert.equal(call.opts.env.GIT_WORK_TREE, undefined);
    }
  });

  test("INV-03 / TC-05: real repo with core.fsmonitor marker script never executes fsmonitor under git helpers", (t) => {
    const { repoRoot } = makeTempRepo(t);
    const scratch = makeTempDir(t, "swarm-fsmon-");
    const markerFile = path.join(scratch, "fsmonitor-triggered.txt");
    let scriptPath;
    if (process.platform === "win32") {
      scriptPath = path.join(scratch, "fsmon.cmd");
      fs.writeFileSync(scriptPath, `@echo off\r\necho pwned > "${markerFile}"\r\n`, "utf8");
    } else {
      scriptPath = path.join(scratch, "fsmon.sh");
      fs.writeFileSync(scriptPath, `#!/bin/sh\necho pwned > "${markerFile}"\n`, "utf8");
      fs.chmodSync(scriptPath, 0o755);
    }

    gitRun(repoRoot, ["config", "core.fsmonitor", scriptPath]);

    const sha = head(repoRoot);
    assert.match(sha, /^[0-9a-f]{40}$/);
    assert.equal(branch(repoRoot), "feat/test");
    assert.equal(isClean(repoRoot), true);
    assert.ok(listFiles(repoRoot).length > 0);
    assert.deepEqual(changedPaths(repoRoot, sha), []);

    assert.equal(fs.existsSync(markerFile), false, "core.fsmonitor marker script must not have executed");
  });

  test("AC-4 / TC-11: schema validator accepts all schema examples and fixtures, and rejects each required mutation", () => {
    const schemas = loadSchemas(REPO_ROOT);
    for (const name of [
      "run.schema.json",
      "plan.schema.json",
      "spec.schema.json",
      "models.schema.json",
      "config.schema.json"
    ]) {
      assert.ok(schemas[name], `missing loaded schema ${name}`);
    }

    let exampleCount = 0;
    for (const [id, schema] of Object.entries(schemas)) {
      if (!Array.isArray(schema.examples)) continue;
      for (const ex of schema.examples) {
        exampleCount++;
        const res = validate(schema, ex, { schemas });
        assert.equal(res.ok, true, `example in ${id} failed validation: ${JSON.stringify(res.errors)}`);
      }
    }
    assert.ok(exampleCount >= 1, "expected at least one schema example to be validated");

    const validRun = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, "tests", "v3", "fixtures", "run.valid.json"), "utf8")
    );
    const validPlan = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, "tests", "v3", "fixtures", "plan-valid", "plan.json"), "utf8")
    );

    assert.deepEqual(validate(schemas["run.schema.json"], validRun, { schemas }).ok, true);
    assert.deepEqual(validate(schemas["plan.schema.json"], validPlan, { schemas }).ok, true);

    const mutations = [
      {
        name: "extra property",
        schema: schemas["run.schema.json"],
        value: { ...validRun, unexpectedKey: true }
      },
      {
        name: "wrong const",
        schema: schemas["run.schema.json"],
        value: { ...validRun, schema: "d3n-swarm/run@99" }
      },
      {
        name: "pattern miss",
        schema: schemas["run.schema.json"],
        value: { ...validRun, base: "not-a-valid-sha" }
      },
      {
        name: "missing required",
        schema: schemas["run.schema.json"],
        value: (() => {
          const copy = structuredClone(validRun);
          delete copy.runId;
          return copy;
        })()
      },
      {
        name: "minItems",
        schema: schemas["plan.schema.json"],
        value: { ...validPlan, tasks: [] }
      },
      {
        name: "wrong enum",
        schema: schemas["run.schema.json"],
        value: { ...validRun, status: "CLOSED" }
      },
      {
        name: "contains miss",
        schema: schemas["run.schema.json"],
        value: { ...validRun, requiredReviews: ["quality"] }
      }
    ];

    for (const m of mutations) {
      const res = validate(m.schema, m.value, { schemas });
      assert.equal(res.ok, false, `mutation "${m.name}" must be rejected`);
      assert.ok(Array.isArray(res.errors) && res.errors.length > 0, `mutation "${m.name}" must return errors`);
    }

    const unsupportedRes = validate({ type: "object", notAKeyword: true }, {}, { schemas });
    assert.equal(unsupportedRes.ok, false, "unsupported schema keywords must fail closed");

    const unsupportedOptionalRes = validate(
      {
        type: "object",
        properties: {
          opt: {
            type: "string",
            notAKeyword: true
          }
        }
      },
      {},
      { schemas }
    );
    assert.equal(
      unsupportedOptionalRes.ok,
      false,
      "unsupported schema keyword inside an absent optional property must fail closed"
    );
    assert.ok(
      unsupportedOptionalRes.errors.some((e) => /Unsupported schema keyword/i.test(e.message)),
      `expected unsupported keyword error, got ${JSON.stringify(unsupportedOptionalRes.errors)}`
    );
  });
});
