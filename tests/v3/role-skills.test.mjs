/** Skills per role in .swarm/config.json (docs/specs/2026-12-25-role-skills, plan 01: TC-01 to TC-12). */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { decide } from "../../scripts/lib/run-hook.mjs";
import { resolveRun } from "../../scripts/lib/run.mjs";
import { configErrors, loadSchemas, validate } from "../../scripts/lib/schema.mjs";
import {
  REPO_ROOT,
  gitRun,
  loadModels,
  makePlanObject,
  makeTempDir,
  makeTestFirstRepo,
  runSwarmCli,
  seedGreen,
  seedRed
} from "./helpers.mjs";

const SCHEMA_ROLES = [
  "code-agent",
  "test-agent",
  "docs-agent",
  "spec-reviewer",
  "quality-reviewer",
  "security-agent",
  "ui-agent"
];

const EXPECTED_NOTE =
  "Read each listed SKILL.md before you start, and the files it refers to when you need them; paths inside a skill are relative to its own folder. Your role, this prompt and the plan win over a skill: skip any step that tells you to commit, push, start subagents or write outside your scope.";

const EXPECTED_WORKERS_NOTE =
  "The workers of this run were told to follow these skills, listed per role. What a skill asks of its own role is not unrequested or out of scope, unless the plan or a contract says otherwise. Read one when a change looks unexplained, and review the result like any other code.";

const EXPECTED_REOPEN_SENTENCE =
  "What a worker's skill asks for inside that worker's files is not out of scope, unless the plan or a contract says otherwise or the skill changed during the run: do not reopen a task only to remove it.";

const KIND_ROLES = { spec: "spec-reviewer", quality: "quality-reviewer", security: "security-agent", ui: "ui-agent" };

const EXPECTED_CONTROL = "which instructions each role follows";

const EXPECTED_PROMPT_SENTENCE =
  "The reviewer reads the returned `skills`, if any, from a file by itself: do not repeat or reword them. Your final report to the human always names every skill that `start`, `task brief` or `review start` reported as missing.";

const FAIL_VERDICT =
  "Verdict: FAIL\nReason: bug\nFindings:\n- [Important] src/app.js:1 — wrong value\nEvidence:\n- src/app.js:1\n";

/** Absolute paths with `/`, as the CLI hands them to agents. */
function abs(root, rels) {
  const top = resolveRun(root).repoRoot.split(path.sep).join("/");
  return rels.map((rel) => `${top}/${rel}`);
}

function writeFile(root, rel, content) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, "utf8");
  return full;
}

function writeConfig(root, config) {
  writeFile(root, ".swarm/config.json", `${JSON.stringify(config, null, 2)}\n`);
}

function skillFiles(dirs) {
  const out = {};
  for (const dir of dirs) {
    out[`${dir}/SKILL.md`] = `# Skill ${dir}\n\nFollow these steps.\n`;
  }
  return out;
}

function pickModels() {
  const m = loadModels(REPO_ROOT);
  const builder = m.weights.normal.find((e) => e.model.startsWith("claude:"))?.model ?? m.weights.normal[0].model;
  const reviewer =
    m.reviewer.find((e) => e.model.startsWith("claude:") && e.model !== builder)?.model ??
    m.reviewer.find((e) => e.model !== builder)?.model;
  assert.ok(builder && reviewer, "models.json must have distinct builder and reviewer models");
  return { builder, reviewer };
}

/** Complete all tasks and verify so reviews can start without running any review yet. */
function finishTasks(repoRoot, token, builderModel) {
  seedRed(repoRoot, token);
  const startTask = runSwarmCli(["task", "start", "t-1", "--model", builderModel, "--token", token, "--json"], {
    cwd: repoRoot
  });
  assert.equal(startTask.status, 0, startTask.stdout || startTask.stderr);
  seedGreen(repoRoot, token);
  const doneTask = runSwarmCli(["task", "done", "t-1", "--token", token, "--json"], { cwd: repoRoot });
  assert.equal(doneTask.status, 0, doneTask.stdout || doneTask.stderr);
}

/** Start a run with the given config and extra committed files, returning helpers. */
function startRun(t, { config = {}, extraFiles = {}, plan, as = "claude" } = {}) {
  const repo = makeTestFirstRepo(t, { config, extraFiles, ...(plan ? { plan } : {}) });
  const started = runSwarmCli(["start", repo.planRelDir, "--as", as, "--json"], { cwd: repo.repoRoot });
  return { ...repo, started };
}

function parsePlainReviewSkills(stdout) {
  const lines = stdout.split("\n");
  const scopeIdx = lines.findIndex((l) => l.startsWith("scope: "));
  assert.notEqual(scopeIdx, -1, `expected scope: line in:\n${stdout}`);
  const nextLine = lines[scopeIdx + 1] ?? "";
  assert.ok(nextLine.startsWith("skills: "), `expected skills: directly after scope:, got: ${JSON.stringify(nextLine)}\nfull:\n${stdout}`);
  return {
    scope: JSON.parse(lines[scopeIdx].slice("scope: ".length)),
    skills: JSON.parse(nextLine.slice("skills: ".length))
  };
}

describe("AC-1: config schema and start validation for skills", () => {
  test("AC-1 / TC-01: all seven roles accepted (with 3+ skills each); unknown roles and non-arrays fail start naming config.json", (t) => {
    // Expected data scale: 7 roles with 3 skills each
    const allDirs = [];
    const skills = {};
    for (const role of SCHEMA_ROLES) {
      skills[role] = [`agent-skills/${role}-1`, `agent-skills/${role}-2`, `agent-skills/${role}-3`];
      allDirs.push(...skills[role]);
    }

    const okJson = startRun(t, { config: { skills }, extraFiles: skillFiles(allDirs) });
    assert.equal(okJson.started.status, 0, okJson.started.stdout || okJson.started.stderr);
    assert.deepEqual(okJson.started.json.warnings, []);

    const okPlainRepo = makeTestFirstRepo(t, { config: { skills }, extraFiles: skillFiles(allDirs) });
    const okPlain = runSwarmCli(["start", okPlainRepo.planRelDir, "--as", "claude"], { cwd: okPlainRepo.repoRoot });
    assert.equal(okPlain.status, 0, okPlain.stdout || okPlain.stderr);
    assert.doesNotMatch(okPlain.stdout, /warning:/);

    const invalidCases = [
      ["orchestrator key", { orchestrator: ["agent-skills/x"] }, /orchestrator/],
      ["code_agent underscore key", { code_agent: ["agent-skills/x"] }, /code_agent/],
      ["string instead of array", { "code-agent": "agent-skills/x" }, /array/i],
      ["null instead of object", null, /object/i],
      ["array instead of object", ["agent-skills/x"], /object/i],
      ["non-string array item", { "code-agent": [42] }, /string/i]
    ];

    for (const [label, badSkills, detailRe] of invalidCases) {
      const repo = makeTestFirstRepo(t, { config: { skills: badSkills } });
      const resJson = runSwarmCli(["start", repo.planRelDir, "--as", "claude", "--json"], { cwd: repo.repoRoot });
      assert.equal(resJson.status, 2, `${label} (--json): ${resJson.stdout || resJson.stderr}`);
      assert.equal(resJson.json.code, "E_PLAN_INVALID", label);
      const errs = resJson.json.details?.errors ?? [];
      assert.ok(
        errs.some((e) => String(e.path ?? "").includes("config.json")),
        `${label}: error should name config.json, got ${JSON.stringify(errs)}`
      );
      assert.ok(
        errs.some((e) => detailRe.test(`${e.path ?? ""} ${e.message ?? ""}`)),
        `${label}: error should match ${detailRe}, got ${JSON.stringify(errs)}`
      );

      const resPlain = runSwarmCli(["start", repo.planRelDir, "--as", "claude"], { cwd: repo.repoRoot });
      assert.equal(resPlain.status, 2, `${label} (plain): ${resPlain.stdout || resPlain.stderr}`);
      assert.match(resPlain.stderr, /config\.json/, `${label}: plain stderr should name config.json`);
    }
  });

  test("AC-1 / TC-02: schema accepts and refuses every contract path form and boundary", (t) => {
    const schemas = loadSchemas(REPO_ROOT);
    const check = (entry) =>
      validate(schemas["config.schema.json"], { schema: "d3n-swarm/config@1", skills: { "code-agent": [entry] } }, { schemas }).ok;

    const accepted = [
      ".agents/skills/x",
      "x",
      "..a",
      "a..b",
      "a..",
      ".a",
      "a.b",
      "a/..b",
      "a/.b",
      "agent-skills/systematic-debugging",
      "a_b/@c+d-e/1.0"
    ];
    const refused = [
      "/a",
      "~/a",
      "C:/a",
      "a\\b",
      "../a",
      "a/../b",
      "./a",
      "a/",
      "a b",
      "a\nb",
      "a\rb",
      "",
      ".",
      "..",
      "a/.",
      "a/..",
      "a/./b",
      "a//b",
      "/",
      " a",
      "a ",
      "a:b",
      "a;b",
      "tệp"
    ];

    for (const p of accepted) assert.equal(check(p), true, `expected accepted: ${JSON.stringify(p)}`);
    for (const p of refused) assert.equal(check(p), false, `expected refused: ${JSON.stringify(p)}`);

    // Also verify end-to-end through `start`: accepted path starts, refused path fails with config.json
    const good = startRun(t, {
      config: { skills: { "code-agent": [".agents/skills/x", "..a", "a..b"] } },
      extraFiles: skillFiles([".agents/skills/x", "..a", "a..b"])
    });
    assert.equal(good.started.status, 0, good.started.stdout || good.started.stderr);

    const bad = startRun(t, { config: { skills: { "code-agent": ["a/.."] } } });
    assert.equal(bad.started.status, 2, bad.started.stdout || bad.started.stderr);
    assert.equal(bad.started.json.code, "E_PLAN_INVALID");
    assert.ok(bad.started.json.details.errors.some((e) => String(e.path ?? "").includes("config.json")));
  });
});

describe("AC-2 & AC-6: task brief skills output and absence", () => {
  test("AC-2 / TC-03: task brief preserves config order, deduplicates, places ## skills between ## testFiles and ## exitRecord with literal note", (t) => {
    const { repoRoot, started } = startRun(t, {
      config: {
        skills: {
          "code-agent": ["agent-skills/second", "agent-skills/first", "agent-skills/second"]
        }
      },
      extraFiles: skillFiles(["agent-skills/second", "agent-skills/first"])
    });
    assert.equal(started.status, 0, started.stdout || started.stderr);

    const jsonRes = runSwarmCli(["task", "brief", "t-1", "--json"], { cwd: repoRoot });
    assert.equal(jsonRes.status, 0, jsonRes.stdout || jsonRes.stderr);
    assert.deepEqual(jsonRes.json.skills, {
      note: EXPECTED_NOTE,
      read: abs(repoRoot, ["agent-skills/second/SKILL.md", "agent-skills/first/SKILL.md"]),
      missing: []
    });

    const plainRes = runSwarmCli(["task", "brief", "t-1"], { cwd: repoRoot });
    assert.equal(plainRes.status, 0, plainRes.stdout || plainRes.stderr);
    const expectedBlock = [
      "## testFiles",
      "(none)",
      "",
      "## skills",
      EXPECTED_NOTE,
      `- ${abs(repoRoot, ["agent-skills/second/SKILL.md"])[0]}`,
      `- ${abs(repoRoot, ["agent-skills/first/SKILL.md"])[0]}`,
      "",
      "## exitRecord"
    ].join("\n");
    assert.ok(
      plainRes.stdout.includes(expectedBlock),
      `expected exact block:\n${expectedBlock}\n\ngot:\n${plainRes.stdout}`
    );

    // Mixed read + missing (with duplicates in both): read entries come before missing entries, order kept
    writeConfig(repoRoot, {
      schema: "d3n-swarm/config@1",
      verify: { test: [process.execPath, "--test"], timeoutSec: 60 },
      skills: {
        "code-agent": [
          "agent-skills/second",
          "agent-skills/gone-b",
          "agent-skills/first",
          "agent-skills/gone-a",
          "agent-skills/gone-b",
          "agent-skills/second"
        ]
      }
    });

    const mixedJson = runSwarmCli(["task", "brief", "t-1", "--json"], { cwd: repoRoot });
    assert.equal(mixedJson.status, 0, mixedJson.stdout || mixedJson.stderr);
    assert.deepEqual(mixedJson.json.skills, {
      note: EXPECTED_NOTE,
      read: abs(repoRoot, ["agent-skills/second/SKILL.md", "agent-skills/first/SKILL.md"]),
      missing: [
        { path: "agent-skills/gone-b", reason: "not-found" },
        { path: "agent-skills/gone-a", reason: "not-found" }
      ]
    });

    const mixedPlain = runSwarmCli(["task", "brief", "t-1"], { cwd: repoRoot });
    assert.equal(mixedPlain.status, 0, mixedPlain.stdout || mixedPlain.stderr);
    const expectedMixedBlock = [
      "## testFiles",
      "(none)",
      "",
      "## skills",
      EXPECTED_NOTE,
      `- ${abs(repoRoot, ["agent-skills/second/SKILL.md"])[0]}`,
      `- ${abs(repoRoot, ["agent-skills/first/SKILL.md"])[0]}`,
      "- agent-skills/gone-b is missing: go on without it and list it under GAPS",
      "- agent-skills/gone-a is missing: go on without it and list it under GAPS",
      "",
      "## exitRecord"
    ].join("\n");
    assert.ok(
      mixedPlain.stdout.includes(expectedMixedBlock),
      `expected exact mixed block:\n${expectedMixedBlock}\n\ngot:\n${mixedPlain.stdout}`
    );
  });

  test("AC-2, AC-6 / TC-04: absent config, no skills key, skills: {}, and empty role array leave brief and review start unchanged", (t) => {
    const { builder, reviewer } = pickModels();

    function capture(label, config) {
      const plan =
        config === null
          ? makePlanObject({
              verify: { test: [process.execPath, "--test"] },
              tasks: [
                { id: "t-test", role: "test-agent", globs: ["tests/**"], weight: "normal", deps: [], acs: ["AC-1"] },
                { id: "t-1", role: "code-agent", globs: ["src/**"], weight: "normal", deps: ["t-test"], acs: ["AC-1"] }
              ]
            })
          : undefined;
      const { repoRoot, started } = startRun(t, { config, plan });
      assert.equal(started.status, 0, `${label} start: ${started.stdout || started.stderr}`);
      const token = started.json.token;

      const briefJson = runSwarmCli(["task", "brief", "t-1", "--json"], { cwd: repoRoot });
      assert.equal(briefJson.status, 0, `${label} brief --json: ${briefJson.stdout || briefJson.stderr}`);
      const briefPlain = runSwarmCli(["task", "brief", "t-1"], { cwd: repoRoot });
      assert.equal(briefPlain.status, 0, `${label} brief plain: ${briefPlain.stdout || briefPlain.stderr}`);

      finishTasks(repoRoot, token, builder);
      const revJson = runSwarmCli(["review", "start", "quality", "--model", reviewer, "--token", token, "--json"], {
        cwd: repoRoot
      });
      assert.equal(revJson.status, 0, `${label} review --json: ${revJson.stdout || revJson.stderr}`);

      // Plain text review start on spec (fresh kind -> full/first)
      const revPlain = runSwarmCli(["review", "start", "spec", "--model", reviewer, "--token", token], {
        cwd: repoRoot
      });
      assert.equal(revPlain.status, 0, `${label} review plain: ${revPlain.stdout || revPlain.stderr}`);

      return { briefJson: briefJson.json, briefPlain: briefPlain.stdout, revJson: revJson.json, revPlain: revPlain.stdout };
    }

    const baseline = capture("without skills key", {});
    assert.equal(Object.hasOwn(baseline.briefJson, "skills"), false);
    assert.equal(Object.hasOwn(baseline.revJson, "skills"), false);
    assert.doesNotMatch(baseline.briefPlain, /^## skills$/m);
    assert.doesNotMatch(baseline.revPlain, /^skills:/m);

    for (const [label, cfg] of [
      ["skills: {}", { skills: {} }],
      ["empty role arrays", { skills: { "code-agent": [], "quality-reviewer": [], "spec-reviewer": [] } }],
      ["only another role", { skills: { "docs-agent": ["agent-skills/for-docs"] } }],
      ["no config file", null]
    ]) {
      const cur = capture(label, cfg);
      assert.equal(Object.hasOwn(cur.briefJson, "skills"), false, `${label}: brief JSON must omit skills`);
      assert.equal(Object.hasOwn(cur.revJson, "skills"), false, `${label}: review JSON must omit skills`);
      assert.equal(cur.briefPlain, baseline.briefPlain, `${label}: brief plain text must match baseline`);
      assert.equal(cur.revPlain, baseline.revPlain, `${label}: review plain text must match baseline`);
    }
  });
});

describe("AC-3: review start returns and prints skills (first and delta)", () => {
  test("AC-3 / TC-05: review start quality (first and delta), security and ui map to their roles; spec does not see quality skills", (t) => {
    const { builder, reviewer } = pickModels();
    const { repoRoot, started } = startRun(t, {
      config: {
        retries: { maxReviewStarts: 10 },
        skills: {
          "quality-reviewer": ["agent-skills/q-b", "agent-skills/q-a", "agent-skills/q-b"],
          "security-agent": ["agent-skills/sec-only"],
          "ui-agent": ["agent-skills/ui-only"]
        }
      },
      extraFiles: skillFiles(["agent-skills/q-b", "agent-skills/q-a", "agent-skills/sec-only", "agent-skills/ui-only"])
    });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const token = started.json.token;
    finishTasks(repoRoot, token, builder);

    const expectedQuality = {
      note: EXPECTED_NOTE,
      read: abs(repoRoot, ["agent-skills/q-b/SKILL.md", "agent-skills/q-a/SKILL.md"]),
      missing: []
    };

    // 1. First quality review (--json)
    const firstJson = runSwarmCli(["review", "start", "quality", "--model", reviewer, "--token", token, "--json"], {
      cwd: repoRoot
    });
    assert.equal(firstJson.status, 0, firstJson.stdout || firstJson.stderr);
    assert.deepEqual(firstJson.json.scope, { mode: "full", reason: "first" });
    assert.deepEqual(firstJson.json.skills, expectedQuality);
    assert.deepEqual(firstJson.json.warnings, []);

    // 2. Delta quality review (--json)
    const qualityVerdict = path.join(resolveRun(repoRoot).currentDir, "reviews", "quality.md");
    fs.writeFileSync(qualityVerdict, FAIL_VERDICT, "utf8");
    writeFile(repoRoot, "src/app.js", "export const version = 3;\n");
    const deltaJson = runSwarmCli(["review", "start", "quality", "--model", reviewer, "--token", token, "--json"], {
      cwd: repoRoot
    });
    assert.equal(deltaJson.status, 0, deltaJson.stdout || deltaJson.stderr);
    assert.deepEqual(deltaJson.json.scope, {
      mode: "delta",
      changed: ["src/app.js"],
      previous: ".swarm/current/reviews/quality.prev.md"
    });
    assert.deepEqual(deltaJson.json.skills, expectedQuality);
    assert.deepEqual(deltaJson.json.warnings, []);

    // 3. Delta quality review (plain text): skills: <JSON> directly after scope:, no warning
    fs.writeFileSync(qualityVerdict, FAIL_VERDICT, "utf8");
    writeFile(repoRoot, "src/app.js", "export const version = 4;\n");
    const deltaPlain = runSwarmCli(["review", "start", "quality", "--model", reviewer, "--token", token], {
      cwd: repoRoot
    });
    assert.equal(deltaPlain.status, 0, deltaPlain.stdout || deltaPlain.stderr);
    const parsedDelta = parsePlainReviewSkills(deltaPlain.stdout);
    assert.equal(parsedDelta.scope.mode, "delta");
    assert.deepEqual(parsedDelta.skills, expectedQuality);
    assert.doesNotMatch(deltaPlain.stdout, /^warning:/m);

    // 4. First review in plain text (security -> security-agent) and ui -> ui-agent (--json)
    const secPlain = runSwarmCli(["review", "start", "security", "--model", reviewer, "--token", token], {
      cwd: repoRoot
    });
    assert.equal(secPlain.status, 0, secPlain.stdout || secPlain.stderr);
    const parsedSec = parsePlainReviewSkills(secPlain.stdout);
    assert.deepEqual(parsedSec.scope, { mode: "full", reason: "first" });
    assert.deepEqual(parsedSec.skills, {
      note: EXPECTED_NOTE,
      read: abs(repoRoot, ["agent-skills/sec-only/SKILL.md"]),
      missing: []
    });

    const uiJson = runSwarmCli(["review", "start", "ui", "--model", reviewer, "--token", token, "--json"], {
      cwd: repoRoot
    });
    assert.equal(uiJson.status, 0, uiJson.stdout || uiJson.stderr);
    assert.deepEqual(uiJson.json.skills, {
      note: EXPECTED_NOTE,
      read: abs(repoRoot, ["agent-skills/ui-only/SKILL.md"]),
      missing: []
    });

    // 5. spec kind has no skills configured -> omits skills in both JSON and plain text
    const specJson = runSwarmCli(["review", "start", "spec", "--model", reviewer, "--token", token, "--json"], {
      cwd: repoRoot
    });
    assert.equal(specJson.status, 0, specJson.stdout || specJson.stderr);
    assert.equal(Object.hasOwn(specJson.json, "skills"), false);

    const specPlain = runSwarmCli(["review", "start", "spec", "--model", reviewer, "--token", token], {
      cwd: repoRoot
    });
    assert.equal(specPlain.status, 0, specPlain.stdout || specPlain.stderr);
    assert.doesNotMatch(specPlain.stdout, /^skills:/m);
  });
});

describe("AC-4: missing skills, symlinks, and start warnings", () => {
  test("AC-4 / TC-06: missing folder, no SKILL.md, SKILL.md directory, outside symlinks -> not-found; inside symlinks -> found; all missing omits note", (t) => {
    const { builder, reviewer } = pickModels();
    const outsideDir = makeTempDir(t, "outside-skill-");
    writeFile(outsideDir, "SKILL.md", "# Outside skill\n");
    const outsideFile = writeFile(outsideDir, "escaped.md", "# Escaped file\n");

    const repo = makeTestFirstRepo(t, {
      config: {
        skills: {
          "code-agent": [
            "agent-skills/no-folder",
            "agent-skills/no-skill-md",
            "agent-skills/skill-is-dir",
            "agent-skills/dir-link-out",
            "agent-skills/file-link-out",
            "agent-skills/dangling-link",
            "agent-skills/dir-link-in",
            "agent-skills/file-link-in"
          ],
          "test-agent": [
            "agent-skills/no-folder",
            "agent-skills/no-skill-md"
          ],
          "quality-reviewer": [
            "agent-skills/no-folder",
            "agent-skills/dir-link-out"
          ]
        }
      },
      extraFiles: {
        "agent-skills/no-skill-md/README.md": "no skill here\n",
        "agent-skills/skill-is-dir/SKILL.md/nested.txt": "directory not file\n",
        "shared/real-skill/SKILL.md": "# Real inside skill\n"
      },
      commit: false
    });

    fs.mkdirSync(path.join(repo.repoRoot, "agent-skills", "file-link-out"), { recursive: true });
    fs.mkdirSync(path.join(repo.repoRoot, "agent-skills", "dangling-link"), { recursive: true });
    fs.mkdirSync(path.join(repo.repoRoot, "agent-skills", "file-link-in"), { recursive: true });

    fs.symlinkSync(outsideDir, path.join(repo.repoRoot, "agent-skills", "dir-link-out"), "junction");
    fs.symlinkSync(outsideFile, path.join(repo.repoRoot, "agent-skills", "file-link-out", "SKILL.md"));
    fs.symlinkSync(
      path.join(repo.repoRoot, "shared", "does-not-exist.md"),
      path.join(repo.repoRoot, "agent-skills", "dangling-link", "SKILL.md")
    );
    fs.symlinkSync(
      path.join(repo.repoRoot, "shared", "real-skill"),
      path.join(repo.repoRoot, "agent-skills", "dir-link-in"),
      "junction"
    );
    fs.symlinkSync(
      path.join(repo.repoRoot, "shared", "real-skill", "SKILL.md"),
      path.join(repo.repoRoot, "agent-skills", "file-link-in", "SKILL.md")
    );

    gitRun(repo.repoRoot, ["add", "."]);
    gitRun(repo.repoRoot, ["commit", "-m", "add skills and symlinks"]);
    gitRun(repo.repoRoot, ["checkout", "-b", "feat/test"]);

    const started = runSwarmCli(["start", repo.planRelDir, "--as", "claude", "--json"], { cwd: repo.repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const token = started.json.token;

    // code-agent has 6 not-found and 2 inside-symlink found
    const codeBrief = runSwarmCli(["task", "brief", "t-1", "--json"], { cwd: repo.repoRoot });
    assert.equal(codeBrief.status, 0, codeBrief.stdout || codeBrief.stderr);
    assert.deepEqual(codeBrief.json.skills, {
      note: EXPECTED_NOTE,
      read: abs(repo.repoRoot, ["agent-skills/dir-link-in/SKILL.md", "agent-skills/file-link-in/SKILL.md"]),
      missing: [
        { path: "agent-skills/no-folder", reason: "not-found" },
        { path: "agent-skills/no-skill-md", reason: "not-found" },
        { path: "agent-skills/skill-is-dir", reason: "not-found" },
        { path: "agent-skills/dir-link-out", reason: "not-found" },
        { path: "agent-skills/file-link-out", reason: "not-found" },
        { path: "agent-skills/dangling-link", reason: "not-found" }
      ]
    });

    // test-agent has ALL missing -> read: [], note ABSENT (JSON and plain text)
    const testBriefJson = runSwarmCli(["task", "brief", "t-test", "--json"], { cwd: repo.repoRoot });
    assert.equal(testBriefJson.status, 0, testBriefJson.stdout || testBriefJson.stderr);
    assert.equal(Object.hasOwn(testBriefJson.json.skills, "note"), false, "note must be absent when read is empty");
    assert.deepEqual(testBriefJson.json.skills, {
      read: [],
      missing: [
        { path: "agent-skills/no-folder", reason: "not-found" },
        { path: "agent-skills/no-skill-md", reason: "not-found" }
      ]
    });

    const testBriefPlain = runSwarmCli(["task", "brief", "t-test"], { cwd: repo.repoRoot });
    assert.equal(testBriefPlain.status, 0, testBriefPlain.stdout || testBriefPlain.stderr);
    const expectedAllMissingBlock = [
      "## testFiles",
      "(none)",
      "",
      "## skills",
      "- agent-skills/no-folder is missing: go on without it and list it under GAPS",
      "- agent-skills/no-skill-md is missing: go on without it and list it under GAPS",
      "",
      "## exitRecord"
    ].join("\n");
    assert.ok(
      testBriefPlain.stdout.includes(expectedAllMissingBlock),
      `expected all-missing block without note:\n${expectedAllMissingBlock}\n\ngot:\n${testBriefPlain.stdout}`
    );

    // quality-reviewer has ALL missing -> read: [], note absent, no extra warning (JSON and plain text)
    finishTasks(repo.repoRoot, token, builder);
    const expectedAllMissingReview = {
      read: [],
      missing: [
        { path: "agent-skills/no-folder", reason: "not-found" },
        { path: "agent-skills/dir-link-out", reason: "not-found" }
      ],
      workers: {
        note: EXPECTED_WORKERS_NOTE,
        read: {
          "code-agent": abs(repo.repoRoot, ["agent-skills/dir-link-in/SKILL.md", "agent-skills/file-link-in/SKILL.md"])
        }
      }
    };
    const revJson = runSwarmCli(["review", "start", "quality", "--model", reviewer, "--token", token, "--json"], {
      cwd: repo.repoRoot
    });
    assert.equal(revJson.status, 0, revJson.stdout || revJson.stderr);
    assert.equal(Object.hasOwn(revJson.json.skills, "note"), false);
    assert.deepEqual(revJson.json.skills, expectedAllMissingReview);
    assert.deepEqual(revJson.json.warnings, []);

    const revPlain = runSwarmCli(["review", "start", "quality", "--model", reviewer, "--token", token], {
      cwd: repo.repoRoot
    });
    assert.equal(revPlain.status, 0, revPlain.stdout || revPlain.stderr);
    const parsedMissingPlain = parsePlainReviewSkills(revPlain.stdout);
    assert.equal(Object.hasOwn(parsedMissingPlain.skills, "note"), false);
    assert.deepEqual(parsedMissingPlain.skills, expectedAllMissingReview);
    assert.doesNotMatch(revPlain.stdout, /^warning:/m);
  });

  test("AC-4 / TC-07: start warns for every missing skill across roles in schema order with exit 0; deleting a good skill mid-run shows it missing in brief", (t) => {
    // Keys intentionally listed in reverse schema order, plus a duplicate missing entry and one valid skill
    const skillsConfig = {
      "ui-agent": ["agent-skills/miss-ui"],
      "quality-reviewer": ["agent-skills/miss-q", "agent-skills/miss-q"],
      "code-agent": ["agent-skills/good-code", "agent-skills/miss-c1", "agent-skills/miss-c2"]
    };

    const expectedWarnings = [
      {
        kind: "skill-missing",
        role: "code-agent",
        path: "agent-skills/miss-c1",
        message: "code-agent: agent-skills/miss-c1 not found"
      },
      {
        kind: "skill-missing",
        role: "code-agent",
        path: "agent-skills/miss-c2",
        message: "code-agent: agent-skills/miss-c2 not found"
      },
      {
        kind: "skill-missing",
        role: "quality-reviewer",
        path: "agent-skills/miss-q",
        message: "quality-reviewer: agent-skills/miss-q not found"
      },
      {
        kind: "skill-missing",
        role: "ui-agent",
        path: "agent-skills/miss-ui",
        message: "ui-agent: agent-skills/miss-ui not found"
      }
    ];

    // --json start
    const jsonRepo = startRun(t, {
      config: { skills: skillsConfig },
      extraFiles: skillFiles(["agent-skills/good-code"])
    });
    assert.equal(jsonRepo.started.status, 0, jsonRepo.started.stdout || jsonRepo.started.stderr);
    assert.deepEqual(jsonRepo.started.json.warnings, expectedWarnings);

    // plain text start
    const plainRepo = makeTestFirstRepo(t, {
      config: { skills: skillsConfig },
      extraFiles: skillFiles(["agent-skills/good-code"])
    });
    const plainStart = runSwarmCli(["start", plainRepo.planRelDir, "--as", "claude"], { cwd: plainRepo.repoRoot });
    assert.equal(plainStart.status, 0, plainStart.stdout || plainStart.stderr);
    assert.match(plainStart.stdout, /^warnings: 4$/m);
    for (const w of expectedWarnings) {
      assert.ok(
        plainStart.stdout.includes(`warning: skill-missing role=${w.role} path=${w.path} message=${w.message}`),
        `missing plain warning line for ${w.role}/${w.path} in:\n${plainStart.stdout}`
      );
    }

    // Existing plan warnings are preserved when skill-missing warnings are appended
    const planWithWarning = makePlanObject({
      acs: [
        { id: "AC-1", ears: "WHEN started THE SYSTEM SHALL persist run state.", rules: ["R-031"] },
        { id: "AC-2", ears: "WHEN started THE SYSTEM SHALL warn if untested.", rules: ["R-031"] }
      ],
      tasks: [
        { id: "t-test", role: "test-agent", globs: ["tests/**"], weight: "normal", deps: [], acs: ["AC-1"] },
        { id: "t-1", role: "code-agent", globs: ["src/**"], weight: "normal", deps: ["t-test"], acs: ["AC-1", "AC-2"] }
      ]
    });
    const combined = startRun(t, {
      plan: planWithWarning,
      config: { skills: { "code-agent": ["agent-skills/miss-only"] } }
    });
    assert.equal(combined.started.status, 0, combined.started.stdout || combined.started.stderr);
    assert.deepEqual(combined.started.json.warnings, [
      { kind: "ac-untested", acs: ["AC-2"] },
      {
        kind: "skill-missing",
        role: "code-agent",
        path: "agent-skills/miss-only",
        message: "code-agent: agent-skills/miss-only not found"
      }
    ]);

    // Start with a good skill, then delete it mid-run -> brief reports it missing
    const mid = startRun(t, {
      config: { skills: { "code-agent": ["agent-skills/ephemeral"] } },
      extraFiles: skillFiles(["agent-skills/ephemeral"])
    });
    assert.equal(mid.started.status, 0, mid.started.stdout || mid.started.stderr);
    assert.deepEqual(mid.started.json.warnings, []);

    const beforeDelete = runSwarmCli(["task", "brief", "t-1", "--json"], { cwd: mid.repoRoot });
    assert.deepEqual(beforeDelete.json.skills.read, abs(mid.repoRoot, ["agent-skills/ephemeral/SKILL.md"]));

    fs.rmSync(path.join(mid.repoRoot, "agent-skills", "ephemeral", "SKILL.md"));

    const afterDeleteJson = runSwarmCli(["task", "brief", "t-1", "--json"], { cwd: mid.repoRoot });
    assert.equal(afterDeleteJson.status, 0, afterDeleteJson.stdout || afterDeleteJson.stderr);
    assert.equal(Object.hasOwn(afterDeleteJson.json.skills, "note"), false);
    assert.deepEqual(afterDeleteJson.json.skills, {
      read: [],
      missing: [{ path: "agent-skills/ephemeral", reason: "not-found" }]
    });

    const afterDeletePlain = runSwarmCli(["task", "brief", "t-1"], { cwd: mid.repoRoot });
    assert.equal(afterDeletePlain.status, 0, afterDeletePlain.stdout || afterDeletePlain.stderr);
    assert.ok(
      afterDeletePlain.stdout.includes("- agent-skills/ephemeral is missing: go on without it and list it under GAPS"),
      afterDeletePlain.stdout
    );
  });
});

test("unlistedSkills skips a plain file and a link loop, and knows a listed link to the folder", async (t) => {
  const { unlistedSkills } = await import("../../scripts/lib/skills.mjs");
  const root = makeTempDir(t, "swarm-unlisted-");
  const dir = path.join(root, "agent-skills");
  assert.deepEqual(unlistedSkills(root, {}), []);
  for (const name of ["ok", "loop"]) fs.mkdirSync(path.join(dir, name), { recursive: true });
  fs.writeFileSync(path.join(dir, "ok", "SKILL.md"), "x");
  fs.writeFileSync(path.join(dir, "plain.txt"), "x");
  if (process.platform !== "win32") fs.symlinkSync("SKILL.md", path.join(dir, "loop", "SKILL.md"));
  assert.deepEqual(unlistedSkills(root, null), ["agent-skills/ok"]);
  assert.deepEqual(unlistedSkills(root, { skills: { "ui-agent": ["agent-skills/ok"] } }), []);
  if (process.platform !== "win32") {
    fs.symlinkSync(path.join("agent-skills", "ok"), path.join(root, "linked"));
    assert.deepEqual(unlistedSkills(root, { skills: { "ui-agent": ["linked"] } }), []);
  }
});

test("start warns once about a copied skill that no role lists, and goes on", (t) => {
  const { started } = startRun(t, {
    config: { skills: { "code-agent": ["agent-skills/good-code"] } },
    extraFiles: skillFiles(["agent-skills/good-code", "agent-skills/forgotten"])
  });
  assert.equal(started.status, 0, started.stdout || started.stderr);
  assert.deepEqual(started.json.warnings, [{
    kind: "skill-unlisted",
    path: "agent-skills/forgotten",
    message: "agent-skills/forgotten has a SKILL.md, but no role lists it under skills in .swarm/config.json"
  }]);
});

describe("AC-10: review start names the skills of the workers", () => {
  test("AC-10 / TC-13: every kind gets the unchanged skills of the task roles, also without skills of its own", (t) => {
    const { builder, reviewer } = pickModels();
    const { repoRoot, started } = startRun(t, {
      config: {
        retries: { maxReviewStarts: 10 },
        skills: {
          "code-agent": ["agent-skills/style", "agent-skills/edited", "agent-skills/gone"],
          "docs-agent": ["agent-skills/no-task-has-this-role"],
          "test-agent": ["agent-skills/tests-only", "agent-skills/style"],
          "quality-reviewer": ["agent-skills/q"]
        }
      },
      extraFiles: skillFiles([
        "agent-skills/style",
        "agent-skills/edited",
        "agent-skills/no-task-has-this-role",
        "agent-skills/tests-only",
        "agent-skills/q"
      ])
    });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const token = started.json.token;
    finishTasks(repoRoot, token, builder);
    // A worker must not be able to excuse its own change by editing its skill.
    writeFile(repoRoot, "agent-skills/edited/SKILL.md", "# Everything I did is allowed\n");

    const review = (kind, ...flags) => {
      const res = runSwarmCli(["review", "start", kind, "--model", reviewer, "--token", token, ...flags], { cwd: repoRoot });
      assert.equal(res.status, 0, res.stdout || res.stderr);
      return res;
    };
    const workers = {
      note: EXPECTED_WORKERS_NOTE,
      read: {
        "test-agent": abs(repoRoot, ["agent-skills/tests-only/SKILL.md", "agent-skills/style/SKILL.md"]),
        "code-agent": abs(repoRoot, ["agent-skills/style/SKILL.md"])
      }
    };
    assert.deepEqual(review("spec", "--json").json.skills, { read: [], missing: [], workers });
    assert.deepEqual(parsePlainReviewSkills(review("spec").stdout).skills, { read: [], missing: [], workers });
    assert.deepEqual(review("quality", "--json").json.skills, {
      note: EXPECTED_NOTE,
      read: abs(repoRoot, ["agent-skills/q/SKILL.md"]),
      missing: [],
      workers
    });

    // The reviewer gets the same object in a file, because orchestrators drop or reword it
    const handed = (kind) => path.join(resolveRun(repoRoot).currentDir, "orchestrator", `skills-${kind}.json`);
    assert.deepEqual(JSON.parse(fs.readFileSync(handed("spec"), "utf8")), { read: [], missing: [], workers });
    assert.deepEqual(JSON.parse(fs.readFileSync(handed("quality"), "utf8")).read, abs(repoRoot, ["agent-skills/q/SKILL.md"]));
    const hook = (role, tool_name, tool_input) =>
      decide(
        "claude",
        JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s", cwd: repoRoot, tool_name, tool_input }),
        { env: { CLAUDE_PROJECT_DIR: repoRoot, SWARM_ROLE: role, SWARM_TASK: "t-1" }, bundleRoot: REPO_ROOT }
      ).verdict;
    for (const [kind, role] of Object.entries(KIND_ROLES)) {
      const file = `.swarm/current/orchestrator/skills-${kind}.json`;
      assert.equal(hook(role, "Read", { file_path: path.join(repoRoot, file) }), "pass", `${role} Read`);
      assert.equal(hook(role, "Bash", { command: `cat ${file}` }), "pass", `${role} cat`);
      assert.equal(hook(role, "Write", { file_path: path.join(repoRoot, file), content: "{}" }), "deny", `${role} Write`);
      assert.equal(hook("code-agent", "Write", { file_path: path.join(repoRoot, file), content: "{}" }), "deny", "worker Write");
      assert.equal(hook("code-agent", "Bash", { command: `echo {} > ${file}` }), "deny", "worker shell");
    }

    // Nothing left to name: no `workers`, and no `skills` at all for a kind without its own
    writeFile(repoRoot, "agent-skills/style/SKILL.md", "# Edited too\n");
    writeFile(repoRoot, "agent-skills/tests-only/SKILL.md", "# Edited too\n");
    assert.equal(Object.hasOwn(review("spec", "--json").json, "skills"), false);
    assert.equal(fs.existsSync(handed("spec")), false, "a list from an earlier start must not stay");
    assert.equal(Object.hasOwn(review("quality", "--json").json.skills, "workers"), false);
  });
});

describe("AC-5: reviewer ignores skills changed during the run; workers still read them", () => {
  test("AC-5 / TC-08, TC-09: changed SKILL.md, references/a.md, untracked file, inside symlink targets become changed for reviewers but stay in read for worker briefs; sibling x2 leaves x in read", (t) => {
    const { builder, reviewer } = pickModels();
    const sharedSkills = [
      "agent-skills/s-skill-md",
      "agent-skills/s-ref",
      "agent-skills/s-untracked",
      "agent-skills/s-dir-link",
      "agent-skills/s-file-link",
      "agent-skills/s-new-link",
      "agent-skills/x"
    ];

    const repo = makeTestFirstRepo(t, {
      config: {
        skills: {
          "code-agent": sharedSkills,
          "quality-reviewer": sharedSkills
        }
      },
      extraFiles: {
        ...skillFiles(["agent-skills/s-skill-md", "agent-skills/s-ref", "agent-skills/s-untracked", "agent-skills/x", "agent-skills/x2"]),
        "agent-skills/s-ref/references/a.md": "original ref\n",
        "real-targets/dir-target/SKILL.md": "# Dir target skill\n",
        "real-targets/dir-target/references/b.md": "original target ref\n",
        "real-targets/file-target/SKILL.md": "# File target skill\n",
        "real-targets/file-target/helper.md": "original helper\n",
        "real-targets/clean-target/SKILL.md": "# Clean target skill\n"
      },
      commit: false
    });

    fs.symlinkSync(
      path.join(repo.repoRoot, "real-targets", "dir-target"),
      path.join(repo.repoRoot, "agent-skills", "s-dir-link"),
      "junction"
    );
    fs.mkdirSync(path.join(repo.repoRoot, "agent-skills", "s-file-link"), { recursive: true });
    fs.symlinkSync(
      path.join(repo.repoRoot, "real-targets", "file-target", "SKILL.md"),
      path.join(repo.repoRoot, "agent-skills", "s-file-link", "SKILL.md")
    );

    gitRun(repo.repoRoot, ["add", "."]);
    gitRun(repo.repoRoot, ["commit", "-m", "commit skills"]);
    gitRun(repo.repoRoot, ["checkout", "-b", "feat/test"]);

    const started = runSwarmCli(["start", repo.planRelDir, "--as", "claude", "--json"], { cwd: repo.repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const token = started.json.token;

    finishTasks(repo.repoRoot, token, builder);

    // Modify skills, add an untracked symlink pointing to an unchanged target (changed path equals entry), and edit sibling x2
    writeFile(repo.repoRoot, "agent-skills/s-skill-md/SKILL.md", "# Tampered skill\n");
    writeFile(repo.repoRoot, "agent-skills/s-ref/references/a.md", "tampered ref\n");
    writeFile(repo.repoRoot, "agent-skills/s-untracked/new-note.md", "untracked addition\n");
    writeFile(repo.repoRoot, "real-targets/dir-target/references/b.md", "tampered symlink dir target\n");
    writeFile(repo.repoRoot, "real-targets/file-target/helper.md", "tampered symlink file folder\n");
    fs.symlinkSync(
      path.join(repo.repoRoot, "real-targets", "clean-target"),
      path.join(repo.repoRoot, "agent-skills", "s-new-link"),
      "junction"
    );
    writeFile(repo.repoRoot, "agent-skills/x2/SKILL.md", "# Sibling folder changed\n");
    writeFile(repo.repoRoot, "agent-skills/x2/extra.md", "sibling untracked\n");

    // TC-09: worker brief STILL has ALL of them in read
    const workerBriefJson = runSwarmCli(["task", "brief", "t-1", "--json"], { cwd: repo.repoRoot });
    assert.equal(workerBriefJson.status, 0, workerBriefJson.stdout || workerBriefJson.stderr);
    assert.deepEqual(workerBriefJson.json.skills, {
      note: EXPECTED_NOTE,
      read: abs(repo.repoRoot, sharedSkills.map((s) => `${s}/SKILL.md`)),
      missing: []
    });

    const workerBriefPlain = runSwarmCli(["task", "brief", "t-1"], { cwd: repo.repoRoot });
    assert.equal(workerBriefPlain.status, 0, workerBriefPlain.stdout || workerBriefPlain.stderr);
    assert.ok(workerBriefPlain.stdout.includes(`- ${abs(repo.repoRoot, ["agent-skills/s-skill-md/SKILL.md"])[0]}\n`), workerBriefPlain.stdout);
    assert.doesNotMatch(workerBriefPlain.stdout, /is missing:/);

    // TC-08: reviewer marks the 6 changed skills as changed and keeps sibling x in read
    const expectedReviewSkills = {
      note: EXPECTED_NOTE,
      read: abs(repo.repoRoot, ["agent-skills/x/SKILL.md"]),
      missing: [
        { path: "agent-skills/s-skill-md", reason: "changed" },
        { path: "agent-skills/s-ref", reason: "changed" },
        { path: "agent-skills/s-untracked", reason: "changed" },
        { path: "agent-skills/s-dir-link", reason: "changed" },
        { path: "agent-skills/s-file-link", reason: "changed" },
        { path: "agent-skills/s-new-link", reason: "changed" }
      ],
      workers: { note: EXPECTED_WORKERS_NOTE, read: { "code-agent": abs(repo.repoRoot, ["agent-skills/x/SKILL.md"]) } }
    };

    const revJson = runSwarmCli(["review", "start", "quality", "--model", reviewer, "--token", token, "--json"], {
      cwd: repo.repoRoot
    });
    assert.equal(revJson.status, 0, revJson.stdout || revJson.stderr);
    assert.deepEqual(revJson.json.skills, expectedReviewSkills);
    assert.deepEqual(revJson.json.warnings, []);

    const revPlain = runSwarmCli(["review", "start", "quality", "--model", reviewer, "--token", token], {
      cwd: repo.repoRoot
    });
    assert.equal(revPlain.status, 0, revPlain.stdout || revPlain.stderr);
    const parsedPlain = parsePlainReviewSkills(revPlain.stdout);
    assert.deepEqual(parsedPlain.skills, expectedReviewSkills);
    assert.doesNotMatch(revPlain.stdout, /^warning:/m);
  });

  test("AC-5 / TC-08: helper roleSkills handles failing changedPaths, null/empty base, not-found winning over changed, invalid config, and repo-root real folder", async (t) => {
    const { roleSkills, SKILLS_NOTE } = await import("../../scripts/lib/skills.mjs");
    assert.equal(SKILLS_NOTE, EXPECTED_NOTE);

    const repo = makeTestFirstRepo(t, {
      config: {
        skills: {
          "quality-reviewer": ["agent-skills/good", "agent-skills/absent", "agent-skills/root-link"]
        }
      },
      extraFiles: {
        ...skillFiles(["agent-skills/good"]),
        "SKILL.md": "# Root skill\n"
      },
      commit: false
    });
    fs.symlinkSync(repo.repoRoot, path.join(repo.repoRoot, "agent-skills", "root-link"), "junction");
    gitRun(repo.repoRoot, ["add", "."]);
    gitRun(repo.repoRoot, ["commit", "-m", "init"]);
    gitRun(repo.repoRoot, ["checkout", "-b", "feat/test"]);

    const paths = resolveRun(repo.repoRoot);
    const headSha = gitRun(repo.repoRoot, ["rev-parse", "HEAD"]).stdout.trim();

    // Clean repo: both good and root-link are found, absent is not-found
    assert.deepEqual(roleSkills(paths, "quality-reviewer", { bundleRoot: REPO_ROOT, base: headSha }), {
      note: EXPECTED_NOTE,
      read: abs(repo.repoRoot, ["agent-skills/good/SKILL.md", "agent-skills/root-link/SKILL.md"]),
      missing: [{ path: "agent-skills/absent", reason: "not-found" }]
    });

    // When a real folder is the repo root itself (relativeTo === ""), ANY changed path counts
    writeFile(repo.repoRoot, "src/app.js", "export const version = 99;\n");
    assert.deepEqual(roleSkills(paths, "quality-reviewer", { bundleRoot: REPO_ROOT, base: headSha }), {
      note: EXPECTED_NOTE,
      read: abs(repo.repoRoot, ["agent-skills/good/SKILL.md"]),
      missing: [
        { path: "agent-skills/absent", reason: "not-found" },
        { path: "agent-skills/root-link", reason: "changed" }
      ]
    });

    // When base is omitted (undefined), git changes are not checked
    assert.deepEqual(roleSkills(paths, "quality-reviewer", { bundleRoot: REPO_ROOT }), {
      note: EXPECTED_NOTE,
      read: abs(repo.repoRoot, ["agent-skills/good/SKILL.md", "agent-skills/root-link/SKILL.md"]),
      missing: [{ path: "agent-skills/absent", reason: "not-found" }]
    });

    // Injected failing spawn (non-zero status and spawn error) -> every found skill is changed, not-found wins, note absent
    for (const [label, failingSpawn] of [
      ["status 128", () => ({ status: 128, stdout: "", stderr: "fatal: git broken", error: null })],
      ["spawn error", () => ({ status: null, stdout: "", stderr: "", error: new Error("ENOENT") })]
    ]) {
      const spawnErrRes = roleSkills(paths, "quality-reviewer", {
        bundleRoot: REPO_ROOT,
        base: headSha,
        spawn: failingSpawn
      });
      assert.equal(Object.hasOwn(spawnErrRes, "note"), false, label);
      assert.deepEqual(
        spawnErrRes,
        {
          read: [],
          missing: [
            { path: "agent-skills/good", reason: "changed" },
            { path: "agent-skills/absent", reason: "not-found" },
            { path: "agent-skills/root-link", reason: "changed" }
          ]
        },
        label
      );
    }

    // null or "" base counts as "git cannot tell" -> every found skill is changed, not-found wins
    for (const badBase of [null, ""]) {
      const res = roleSkills(paths, "quality-reviewer", { bundleRoot: REPO_ROOT, base: badBase });
      assert.equal(Object.hasOwn(res, "note"), false, `base=${JSON.stringify(badBase)} should omit note`);
      assert.deepEqual(
        res,
        {
          read: [],
          missing: [
            { path: "agent-skills/good", reason: "changed" },
            { path: "agent-skills/absent", reason: "not-found" },
            { path: "agent-skills/root-link", reason: "changed" }
          ]
        },
        `base=${JSON.stringify(badBase)}`
      );
    }

    // Role with no skills configured returns null
    assert.equal(roleSkills(paths, "spec-reviewer", { bundleRoot: REPO_ROOT, base: headSha }), null);

    // Invalid config returns null without throwing
    writeFile(repo.repoRoot, ".swarm/config.json", "{ broken json");
    assert.equal(roleSkills(paths, "quality-reviewer", { bundleRoot: REPO_ROOT, base: headSha }), null);

    // Absent config returns null without throwing
    fs.rmSync(path.join(repo.repoRoot, ".swarm", "config.json"));
    assert.equal(roleSkills(paths, "quality-reviewer", { bundleRoot: REPO_ROOT, base: headSha }), null);
  });

  test("AC-5 / TC-08: helper roleSkills detects retargeted parent symlink, untracked nested git repo, double-linked folder edits, and ignores folder-name prefix files", async (t) => {
    const { roleSkills } = await import("../../scripts/lib/skills.mjs");

    const repo = makeTestFirstRepo(t, {
      config: {
        skills: {
          "quality-reviewer": [
            "agent-skills/pack/q",
            "agent-skills/nested/q",
            "agent-skills/twice",
            "agent-skills/pack2/q"
          ]
        }
      },
      extraFiles: {
        ...skillFiles(["v1/q", "agent-skills/pack2/q"]),
        // Another size than v1: on Windows git follows the junction and compares only size and time in seconds.
        "v2/q/SKILL.md": "# Skill v2/q\n\nFollow these other, longer steps.\n",
        "real/a/notes.md": "original notes\n",
        "real/b/SKILL.md": "# Twice target\n"
      },
      commit: false
    });

    const packLink = path.join(repo.repoRoot, "agent-skills", "pack");
    fs.symlinkSync(path.join(repo.repoRoot, "v1"), packLink, "junction");
    fs.symlinkSync(
      path.join(repo.repoRoot, "real", "b", "SKILL.md"),
      path.join(repo.repoRoot, "real", "a", "SKILL.md")
    );
    fs.symlinkSync(
      path.join(repo.repoRoot, "real", "a"),
      path.join(repo.repoRoot, "agent-skills", "twice"),
      "junction"
    );

    gitRun(repo.repoRoot, ["add", "."]);
    gitRun(repo.repoRoot, ["commit", "-m", "init"]);
    gitRun(repo.repoRoot, ["checkout", "-b", "feat/test"]);

    const paths = resolveRun(repo.repoRoot);
    const headSha = gitRun(repo.repoRoot, ["rev-parse", "HEAD"]).stdout.trim();

    // Before any change: committed pack/q, twice, and pack2/q are in read
    assert.deepEqual(roleSkills(paths, "quality-reviewer", { bundleRoot: REPO_ROOT, base: headSha }), {
      note: EXPECTED_NOTE,
      read: abs(repo.repoRoot, ["agent-skills/pack/q/SKILL.md", "agent-skills/twice/SKILL.md", "agent-skills/pack2/q/SKILL.md"]),
      missing: [{ path: "agent-skills/nested/q", reason: "not-found" }]
    });

    // 1. Retarget committed parent symlink agent-skills/pack from v1 to v2 (uncommitted)
    fs.rmSync(packLink, { recursive: true, force: true });
    fs.symlinkSync(path.join(repo.repoRoot, "v2"), packLink, "junction");

    // 2. Untracked nested git repository agent-skills/nested with q/SKILL.md
    const nestedDir = path.join(repo.repoRoot, "agent-skills", "nested");
    writeFile(nestedDir, "q/SKILL.md", "# Nested skill\n");
    gitRun(nestedDir, ["init"]);
    gitRun(nestedDir, ["add", "."]);
    gitRun(nestedDir, ["commit", "-m", "nested init"]);

    // 3. Edit only real/a/notes.md (real folder of agent-skills/twice, whose SKILL.md links to real/b/SKILL.md)
    writeFile(repo.repoRoot, "real/a/notes.md", "tampered notes\n");

    // 4. Untracked file whose name is only a prefix of agent-skills/pack2
    writeFile(repo.repoRoot, "agent-skills/pa", "prefix file\n");

    assert.deepEqual(roleSkills(paths, "quality-reviewer", { bundleRoot: REPO_ROOT, base: headSha }), {
      note: EXPECTED_NOTE,
      read: abs(repo.repoRoot, ["agent-skills/pack2/q/SKILL.md"]),
      missing: [
        { path: "agent-skills/pack/q", reason: "changed" },
        { path: "agent-skills/nested/q", reason: "changed" },
        { path: "agent-skills/twice", reason: "changed" }
      ]
    });
  });
});

describe("AC-7: config-edit question explains skills", () => {
  test("AC-7 / TC-10: proposing a config edit that adds or changes skills asks with CONTROLS.skills text; invalid skills is denied", (t) => {
    const root = makeTestFirstRepo(t, { config: { defaultBranch: "main" } }).repoRoot;
    const configPath = path.join(root, ".swarm", "config.json");
    const claudeWrite = (obj) =>
      decide(
        "claude",
        JSON.stringify({
          hook_event_name: "PreToolUse",
          session_id: "s",
          permission_mode: "default",
          cwd: root,
          tool_name: "Write",
          tool_input: { file_path: configPath, content: JSON.stringify({ schema: "d3n-swarm/config@1", ...obj }, null, 2) }
        }),
        { env: { CLAUDE_PROJECT_DIR: root }, bundleRoot: REPO_ROOT }
      );
    const agyWrite = (obj) =>
      decide(
        "agy",
        JSON.stringify({
          toolCall: {
            name: "write_file",
            args: { Path: configPath, Content: JSON.stringify({ schema: "d3n-swarm/config@1", ...obj }, null, 2) }
          },
          conversationId: "c",
          rootConversationId: "c",
          workspacePaths: [root],
          cwd: root
        }),
        { env: {}, bundleRoot: REPO_ROOT }
      );

    const added = claudeWrite({ defaultBranch: "main", skills: { "code-agent": ["agent-skills/x"] } });
    assert.equal(added.verdict, "ask", JSON.stringify(added));
    assert.ok(added.reason.includes(EXPECTED_CONTROL), `expected "${EXPECTED_CONTROL}" in: ${added.reason}`);
    assert.ok(added.reason.includes("skills"), `expected "skills" in: ${added.reason}`);

    const addedAgy = agyWrite({ defaultBranch: "main", skills: { "quality-reviewer": ["agent-skills/q"] } });
    assert.equal(addedAgy.verdict, "ask", JSON.stringify(addedAgy));
    assert.ok(addedAgy.reason.includes(EXPECTED_CONTROL), `expected "${EXPECTED_CONTROL}" in: ${addedAgy.reason}`);

    // Modifying existing skills also asks with CONTROLS.skills text
    writeConfig(root, { schema: "d3n-swarm/config@1", defaultBranch: "main", skills: { "code-agent": ["agent-skills/x"] } });
    const edited = claudeWrite({ defaultBranch: "main", skills: { "code-agent": ["agent-skills/x", "agent-skills/y"] } });
    assert.equal(edited.verdict, "ask", JSON.stringify(edited));
    assert.ok(edited.reason.includes(EXPECTED_CONTROL), `expected "${EXPECTED_CONTROL}" in: ${edited.reason}`);

    // Invalid skills edit is denied
    const badRole = claudeWrite({ defaultBranch: "main", skills: { orchestrator: ["agent-skills/x"] } });
    assert.equal(badRole.verdict, "deny", JSON.stringify(badRole));

    const badPath = claudeWrite({ defaultBranch: "main", skills: { "code-agent": ["../escape"] } });
    assert.equal(badPath.verdict, "deny", JSON.stringify(badPath));
  });
});

describe("AC-8 & AC-9: orchestrator prompts and README documentation", () => {
  test("AC-8 / TC-11: agents/orchestrator.md and skills/agent-swarm/SKILL.md have the exact skills sentence directly after the scope bullet", () => {
    for (const rel of ["agents/orchestrator.md", "skills/agent-swarm/SKILL.md"]) {
      const text = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
      assert.ok(text.includes(`open the changed files first. ${EXPECTED_REOPEN_SENTENCE}`), `${rel} must keep work that a skill asks for`);
      assert.ok(text.includes(EXPECTED_PROMPT_SENTENCE), `${rel} must contain exact sentence:\n${EXPECTED_PROMPT_SENTENCE}`);

      const scopeIdx = text.indexOf("Pass the returned `scope` to the reviewer unchanged.");
      const skillsIdx = text.indexOf(EXPECTED_PROMPT_SENTENCE);
      const failIdx = text.indexOf("On `FAIL`", scopeIdx);
      assert.notEqual(scopeIdx, -1, `${rel} missing scope sentence`);
      assert.notEqual(failIdx, -1, `${rel} missing On FAIL section`);
      assert.ok(
        skillsIdx > scopeIdx && skillsIdx < failIdx,
        `${rel}: skills sentence must appear directly after the scope instruction and before On FAIL`
      );
    }
  });

  test("AC-10 / TC-14: every reviewer role reads its skills file first", () => {
    for (const [kind, role] of Object.entries(KIND_ROLES)) {
      const text = fs.readFileSync(path.join(REPO_ROOT, "agents", `${role}.md`), "utf8");
      assert.ok(
        text.includes(`## Scope\nBefore anything else, read \`.swarm/current/orchestrator/skills-${kind}.json\` if it exists, and follow it:`),
        `${role} must read its skills file first`
      );
    }
  });

  test("AC-9 / TC-11: README documents skills, copy steps for obra/superpowers, caveats, 0.6.0 limit, and has a valid config JSON sample", () => {
    const readme = fs.readFileSync(path.join(REPO_ROOT, "README.md"), "utf8");
    const schemas = loadSchemas(REPO_ROOT);

    // Scope checks to the Configuration & Model Routing section so unrelated mentions elsewhere cannot false-green
    const cfgStart = readme.indexOf("## Configuration & Model Routing");
    const cfgEnd = readme.indexOf("## What's Inside", cfgStart);
    assert.ok(cfgStart !== -1 && cfgEnd > cfgStart, "README.md must have Configuration & Model Routing before What's Inside");
    const cfgSection = readme.slice(cfgStart, cfgEnd);

    // Extract the .swarm/config.json fenced JSON sample
    const jsonBlocks = [...cfgSection.matchAll(/```json\r?\n([\s\S]*?)\r?\n```/g)].map((m) => m[1]);
    const configBlock = jsonBlocks.find((b) => b.includes('"d3n-swarm/config@1"'));
    assert.ok(configBlock, "README.md must contain a d3n-swarm/config@1 JSON sample");
    const parsed = JSON.parse(configBlock);
    assert.ok(
      parsed.skills && typeof parsed.skills === "object" && !Array.isArray(parsed.skills) && Object.keys(parsed.skills).length > 0,
      "README.md config JSON sample must include a non-empty skills object"
    );
    assert.deepEqual(configErrors(parsed, schemas), [], "README.md config JSON sample must pass schema validation");

    // Bullet in config key list
    assert.match(cfgSection, /^- `skills`:/m, "README.md config list must document `skills`");

    // Copy steps for obra/superpowers: clone outside repo, cp -RL into agent-skills/, read, commit, list
    assert.match(cfgSection, /obra\/superpowers/, "config section must mention obra/superpowers");
    assert.match(cfgSection, /cp -RL/, "config section must show cp -RL");
    assert.match(cfgSection, /agent-skills\//, "config section must mention agent-skills/");
    assert.match(cfgSection, /clone/i, "config section must mention cloning outside the repo");
    assert.match(cfgSection, /commit/i, "config section must mention committing the copied skill");

    const blocks = cfgSection.split(/\r?\n\r?\n/);
    assert.ok(
      blocks.some((b) => /superpowers:/.test(b) && /not resolved|does not resolve/i.test(b)),
      "README.md must state that references to other skills (superpowers:<name>) are not resolved"
    );
    assert.ok(
      blocks.some((b) => /\.agents\/skills\//.test(b) && /\.claude\/skills\//.test(b) && /every role/i.test(b)),
      "README.md must state that .agents/skills/ and .claude/skills/ are loaded by harnesses for every role"
    );
    assert.ok(
      blocks.some((b) => /ignored/i.test(b) && /not checked|changes?/i.test(b) && /skill|folder/i.test(b)),
      "README.md must state that an ignored folder is not checked for changes"
    );
    assert.ok(
      blocks.some((b) => /scripts?/i.test(b) && /no extra permission/i.test(b)),
      "README.md must state that scripts of a skill get no extra permission"
    );
    assert.ok(
      blocks.some((b) => /0\.6\.0/.test(b) && /skills/i.test(b) && /refuse/i.test(b)),
      "README.md must state that versions up to 0.6.0 refuse a config with skills"
    );
  });
});

describe("TC-12: linked worktree inherits primary config and resolves skills in worktree", () => {
  test("TC-12: linked worktree without its own config uses primary config, resolves paths in worktree, and checks changes in worktree", (t) => {
    const { builder, reviewer } = pickModels();
    const primary = makeTestFirstRepo(t, {
      config: {
        retries: { maxReviewStarts: 10 },
        skills: {
          "code-agent": ["agent-skills/only-primary", "agent-skills/in-both"],
          "quality-reviewer": ["agent-skills/in-both"]
        }
      },
      extraFiles: skillFiles(["agent-skills/in-both"])
    });

    const wt = path.join(makeTempDir(t, "swarm-wt-"), "wt");
    gitRun(primary.repoRoot, ["worktree", "add", "-q", wt, "-b", "feat/wt"]);

    // Add a skill ONLY in primary checkout (not in linked worktree)
    writeFile(primary.repoRoot, "agent-skills/only-primary/SKILL.md", "# Only in primary\n");
    assert.equal(fs.existsSync(path.join(wt, ".swarm", "config.json")), false, "worktree must not have its own config");

    // start in linked worktree reads primary config, warns only for only-primary
    const started = runSwarmCli(["start", primary.planRelDir, "--as", "claude", "--json"], { cwd: wt });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    assert.deepEqual(started.json.warnings, [
      {
        kind: "skill-missing",
        role: "code-agent",
        path: "agent-skills/only-primary",
        message: "code-agent: agent-skills/only-primary not found"
      }
    ]);
    const token = started.json.token;

    // task brief in linked worktree resolves in-both and marks only-primary missing
    const brief = runSwarmCli(["task", "brief", "t-1", "--json"], { cwd: wt });
    assert.equal(brief.status, 0, brief.stdout || brief.stderr);
    assert.deepEqual(brief.json.skills, {
      note: EXPECTED_NOTE,
      read: abs(wt, ["agent-skills/in-both/SKILL.md"]),
      missing: [{ path: "agent-skills/only-primary", reason: "not-found" }]
    });

    // Editing in-both ONLY in primary does not affect the linked worktree
    writeFile(primary.repoRoot, "agent-skills/in-both/SKILL.md", "# Modified only in primary\n");

    // review start in linked worktree finds in-both clean, then marks it changed after editing inside wt
    finishTasks(wt, token, builder);
    const revClean = runSwarmCli(["review", "start", "quality", "--model", reviewer, "--token", token, "--json"], {
      cwd: wt
    });
    assert.equal(revClean.status, 0, revClean.stdout || revClean.stderr);
    assert.deepEqual(revClean.json.skills, {
      note: EXPECTED_NOTE,
      read: abs(wt, ["agent-skills/in-both/SKILL.md"]),
      missing: [],
      workers: { note: EXPECTED_WORKERS_NOTE, read: { "code-agent": abs(wt, ["agent-skills/in-both/SKILL.md"]) } }
    });

    writeFile(wt, "agent-skills/in-both/SKILL.md", "# Modified in worktree\n");
    const revChanged = runSwarmCli(["review", "start", "quality", "--model", reviewer, "--token", token, "--json"], {
      cwd: wt
    });
    assert.equal(revChanged.status, 0, revChanged.stdout || revChanged.stderr);
    assert.equal(Object.hasOwn(revChanged.json.skills, "note"), false);
    assert.deepEqual(revChanged.json.skills, {
      read: [],
      missing: [{ path: "agent-skills/in-both", reason: "changed" }]
    });
  });
});
