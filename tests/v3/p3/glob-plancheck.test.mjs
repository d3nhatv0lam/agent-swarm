import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { FIX_HINTS, MAX_FILE_BYTES, RULE_OF, SwarmError } from "../../../scripts/lib/cmd/common.mjs";
import { globsIntersect } from "../../../scripts/lib/glob.mjs";
import { allowedWrite, attribute } from "../../../scripts/lib/perm.mjs";
import {
  DEFAULT_TEST_GLOBS,
  checkPlan,
  checkSpec,
  isClosed,
  isTestShaped,
  lessonsFailure,
  loadTestGlobs,
  specStatus
} from "../../../scripts/lib/plancheck.mjs";
import { resolveRun } from "../../../scripts/lib/run.mjs";
import { loadSchemas } from "../../../scripts/lib/schema.mjs";
import {
  REPO_ROOT,
  makePlanObject,
  makeSpecObject,
  makeTempDir,
  makeTempRepo
} from "../helpers.mjs";

const CANONICAL_KIND_ORDER = [
  "schema",
  "missing",
  "plan-id",
  "duplicate",
  "unknown-dep",
  "unknown-ac",
  "cycle",
  "overlap",
  "test-glob",
  "contract",
  "glob-too-long"
];

function writeJson(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(obj, null, 2)}\n`, "utf8");
}

function makePlanFixture(dir, planObj, { planMd = "# Plan\n" } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  if (planObj !== null) {
    writeJson(path.join(dir, "plan.json"), planObj);
  }
  if (planMd !== null) {
    fs.writeFileSync(path.join(dir, "plan.md"), planMd, "utf8");
  }
}

function withTestTask(planObj, acs = planObj.acs.map((ac) => ac.id)) {
  const testTask = { id: "t-tests", role: "test-agent", globs: ["tests/**"], weight: "normal", deps: [], acs };
  const builders = planObj.tasks.map((task) => ({ ...task, deps: [...(task.deps ?? []), testTask.id] }));
  return { ...planObj, tasks: [...builders, testTask] };
}

describe("P3 AC-1, AC-2, AC-4, AC-8 / TC-01..TC-08: glob intersection, plancheck, specStatus, lessons, attribution", () => {
  test("AC-1, AC-2 / TC-02: globsIntersect exact NFA semantics and symmetry", () => {
    const cases = [
      ["src/**", "**/*.test.*", true],
      ["src/*.js", "**/*.test.*", true],
      ["src/a.js", "src/b.js", false],
      ["tests/**", "tests/v3/x.mjs", true],
      ["a/**/b", "a/b", true],
      ["src/*", "src/a/b", false],
      ["a/?.js", "a/x.js", true],
      ["a/?.js", "a/xy.js", false],
      ["a/?.js", "a//.js", false],
      ["**/foo.js", "foo.js", true],
      ["**/*.js", "**/*.ts", false],
      ["src/**", "docs/**", false],
      ["./src/*.js", "src/index.js", true]
    ];

    for (const [a, b, expected] of cases) {
      assert.equal(globsIntersect(a, b), expected, `globsIntersect(${a}, ${b}) expected ${expected}`);
      assert.equal(globsIntersect(b, a), expected, `globsIntersect(${b}, ${a}) symmetry expected ${expected}`);
    }
  });

  test("AC-2 / TC-02, TC-05: DEFAULT_TEST_GLOBS, isTestShaped, and loadTestGlobs", (t) => {
    const schemas = loadSchemas(REPO_ROOT);
    assert.deepEqual(DEFAULT_TEST_GLOBS, schemas["config.schema.json"].properties.testGlobs.default);

    // TC-02: test-shaped vs non-test-shaped
    assert.equal(isTestShaped("tests/**", DEFAULT_TEST_GLOBS), "tests/**");
    assert.equal(isTestShaped("tests/v3/*.mjs", DEFAULT_TEST_GLOBS), "tests/**");
    assert.equal(isTestShaped("src/a.test.js", DEFAULT_TEST_GLOBS), "**/*.test.*");
    assert.equal(isTestShaped("**/*.spec.*", DEFAULT_TEST_GLOBS), "**/*.spec.*");
    assert.equal(isTestShaped("src/**", DEFAULT_TEST_GLOBS), null);
    assert.equal(isTestShaped("agents/*.md", DEFAULT_TEST_GLOBS), null);
    assert.equal(isTestShaped("**", DEFAULT_TEST_GLOBS), null);

    // Custom testGlobs
    assert.equal(isTestShaped("spec/foo.js", ["spec/**"]), "spec/**");
    assert.equal(isTestShaped("tests/foo.js", ["spec/**"]), null);

    // loadTestGlobs: absent config -> DEFAULT_TEST_GLOBS
    const { repoRoot } = makeTempRepo(t);
    const paths = resolveRun(repoRoot);
    assert.deepEqual(loadTestGlobs(paths, { schemas, fs }), DEFAULT_TEST_GLOBS);

    // Valid config without testGlobs key -> DEFAULT_TEST_GLOBS
    writeJson(paths.configFile, {
      schema: "d3n-swarm/config@1",
      verify: { test: ["npm", "test"] }
    });
    assert.deepEqual(loadTestGlobs(paths, { schemas, fs }), DEFAULT_TEST_GLOBS);

    // Valid config with custom testGlobs
    writeJson(paths.configFile, {
      schema: "d3n-swarm/config@1",
      verify: { test: ["npm", "test"] },
      testGlobs: ["spec/**", "**/*_test.go"]
    });
    assert.deepEqual(loadTestGlobs(paths, { schemas, fs }), ["spec/**", "**/*_test.go"]);

    // Invalid config -> E_PLAN_INVALID with {kind: "schema", file: "config.json"}
    writeJson(paths.configFile, { schema: "wrong@1" });
    assert.throws(
      () => loadTestGlobs(paths, { schemas, fs }),
      (err) =>
        err instanceof SwarmError &&
        err.code === "E_PLAN_INVALID" &&
        Array.isArray(err.details?.errors) &&
        err.details.errors.some((e) => e.kind === "schema" && e.file === "config.json")
    );
  });

  test("AC-4, AC-8 / TC-05, TC-06: isClosed checks regular file, <= 1 MB, and CRLF-tolerant Outcome: closed", (t) => {
    const root = makeTempDir(t, "swarm-p3-closed-");
    const specDir = path.join(root, "2026-12-20-demo");
    const planDir = path.join(specDir, "plans", "01-a");
    fs.mkdirSync(planDir, { recursive: true });
    const handoverPath = path.join(planDir, "handover.md");

    // Missing
    assert.equal(isClosed(specDir, "01-a", fs), false);

    // Draft handover
    fs.writeFileSync(handoverPath, "## Pitfalls & Lessons\n- note\n", "utf8");
    assert.equal(isClosed(specDir, "01-a", fs), false);

    // LF closed
    fs.writeFileSync(handoverPath, "Outcome: closed\nRun: r1\n", "utf8");
    assert.equal(isClosed(specDir, "01-a", fs), true);

    // CRLF closed
    fs.writeFileSync(handoverPath, "Outcome: closed\r\nRun: r1\r\n", "utf8");
    assert.equal(isClosed(specDir, "01-a", fs), true);

    // > 1 MB rejected
    const bigHeader = "Outcome: closed\n";
    fs.writeFileSync(
      handoverPath,
      bigHeader + "x".repeat(MAX_FILE_BYTES - Buffer.byteLength(bigHeader, "utf8") + 1),
      "utf8"
    );
    assert.equal(isClosed(specDir, "01-a", fs), false);

    // Symlink rejected
    const realClosed = path.join(root, "real-closed.md");
    fs.writeFileSync(realClosed, "Outcome: closed\n", "utf8");
    fs.unlinkSync(handoverPath);
    fs.symlinkSync(realClosed, handoverPath);
    assert.equal(isClosed(specDir, "01-a", fs), false);
  });

  test("AC-1, AC-2, AC-3 / TC-01, TC-02, TC-03, TC-05: checkPlan error kinds, SCC cycles, sorting, boundaries, and AC warnings", (t) => {
    const schemas = loadSchemas(REPO_ROOT);
    const root = makeTempDir(t, "swarm-p3-plancheck-");
    const specDir = path.join(root, "2026-12-20-demo");
    const opts = { schemas, testGlobs: DEFAULT_TEST_GLOBS, fs };

    // TC-01: missing plan.md
    {
      const pDir = path.join(specDir, "plans", "01-no-md");
      makePlanFixture(pDir, makePlanObject({ id: "01-no-md" }), { planMd: null });
      const res = checkPlan(pDir, opts);
      assert.ok(res.errors.some((e) => e.kind === "missing" && e.file === "plan.md"));
    }

    // TC-01: empty tasks -> schema error
    {
      const pDir = path.join(specDir, "plans", "01-empty-tasks");
      makePlanFixture(pDir, makePlanObject({ id: "01-empty-tasks", tasks: [] }));
      const res = checkPlan(pDir, opts);
      assert.ok(res.errors.some((e) => e.kind === "schema" && e.file === "plan.json"));
    }

    // TC-02: AC count boundaries (10 ok, 11 warn, 15 warn, 16 schema error)
    for (const count of [10, 11, 15, 16]) {
      const id = `01-ac-${count}`;
      const pDir = path.join(specDir, "plans", id);
      const acs = Array.from({ length: count }, (_, i) => ({
        id: `AC-${i + 1}`,
        ears: `WHEN event ${i + 1} occurs THE SYSTEM SHALL satisfy AC-${i + 1}.`
      }));
      makePlanFixture(pDir, withTestTask(makePlanObject({ id, acs })));
      const res = checkPlan(pDir, opts);
      if (count <= 10) {
        assert.deepEqual(res.errors, []);
        assert.deepEqual(res.warnings, []);
      } else if (count <= 15) {
        assert.deepEqual(res.errors, []);
        assert.deepEqual(res.warnings, [{ kind: "ac-count", count }]);
      } else {
        assert.ok(res.errors.some((e) => e.kind === "schema" && e.file === "plan.json"));
      }
    }

    // TC-02: glob length boundary (256 ok, 257 glob-too-long)
    {
      const glob256 = `src/${"a".repeat(252)}`;
      assert.equal(glob256.length, 256);
      const pOk = path.join(specDir, "plans", "01-glob-256");
      makePlanFixture(
        pOk,
        makePlanObject({
          id: "01-glob-256",
          tasks: [{ id: "t-1", role: "code-agent", globs: [glob256], weight: "normal", deps: [], acs: ["AC-1"] }]
        })
      );
      assert.deepEqual(checkPlan(pOk, opts).errors, []);

      const glob257 = `src/${"a".repeat(253)}`;
      assert.equal(glob257.length, 257);
      const pLong = path.join(specDir, "plans", "01-glob-257");
      makePlanFixture(
        pLong,
        makePlanObject({
          id: "01-glob-257",
          tasks: [{ id: "t-1", role: "code-agent", globs: [glob257], weight: "normal", deps: [], acs: ["AC-1"] }]
        })
      );
      const res = checkPlan(pLong, opts);
      assert.ok(res.errors.some((e) => e.kind === "glob-too-long" && e.task === "t-1" && e.glob === glob257));
    }

    // TC-03: duplicate task id, duplicate AC id (each listed once), 2 disjoint cycles + finished node edge (B.3), self-loop, 2 overlaps
    {
      const pDir = path.join(specDir, "plans", "01-cycles-dups");
      const plan = makePlanObject({
        id: "01-cycles-dups",
        acs: [
          { id: "AC-1", ears: "WHEN a THE SYSTEM SHALL b." },
          { id: "AC-1", ears: "WHEN c THE SYSTEM SHALL d." },
          { id: "AC-1", ears: "WHEN e THE SYSTEM SHALL f." }
        ],
        tasks: [
          { id: "a", role: "code-agent", globs: ["src/a/**"], weight: "normal", deps: ["b"], acs: ["AC-1"] },
          { id: "b", role: "code-agent", globs: ["src/b/**"], weight: "normal", deps: ["a"], acs: ["AC-1"] },
          { id: "c", role: "code-agent", globs: ["src/c/**"], weight: "normal", deps: ["d", "a"], acs: ["AC-1"] },
          { id: "d", role: "code-agent", globs: ["src/d/**"], weight: "normal", deps: ["c"], acs: ["AC-1"] },
          { id: "e", role: "code-agent", globs: ["src/e/**"], weight: "normal", deps: ["a", "b"], acs: ["AC-1"] },
          { id: "dup", role: "code-agent", globs: ["src/o1/**"], weight: "normal", deps: [], acs: ["AC-1"] },
          { id: "dup", role: "code-agent", globs: ["src/o2/**"], weight: "normal", deps: [], acs: ["AC-1"] },
          { id: "o-a", role: "code-agent", globs: ["pkg/x/**"], weight: "normal", deps: [], acs: ["AC-1"] },
          { id: "o-b", role: "code-agent", globs: ["pkg/x/sub/**", "pkg/y/**"], weight: "normal", deps: [], acs: ["AC-1"] },
          { id: "o-c", role: "code-agent", globs: ["pkg/y/file.js"], weight: "normal", deps: [], acs: ["AC-1"] }
        ]
      });
      makePlanFixture(pDir, plan);
      const res = checkPlan(pDir, opts);

      const dupTasks = res.errors.filter((e) => e.kind === "duplicate" && e.of === "task" && e.id === "dup");
      const dupAcs = res.errors.filter((e) => e.kind === "duplicate" && e.of === "ac" && e.id === "AC-1");
      assert.equal(dupTasks.length, 1, `duplicate task id must be listed once: ${JSON.stringify(dupTasks)}`);
      assert.equal(dupAcs.length, 1, `duplicate AC id must be listed once: ${JSON.stringify(dupAcs)}`);

      const cycles = res.errors.filter((e) => e.kind === "cycle");
      assert.equal(cycles.length, 2, `expected 2 cyclic SCC entries (B.3), got ${JSON.stringify(cycles)}`);
      assert.deepEqual(
        cycles.map((c) => c.ids),
        [
          ["a", "b"],
          ["c", "d"]
        ]
      );

      const overlaps = res.errors.filter((e) => e.kind === "overlap");
      assert.equal(overlaps.length, 2, `expected 2 overlap entries, got ${JSON.stringify(overlaps)}`);
      for (const ov of overlaps) {
        assert.equal(typeof ov.a?.task, "string");
        assert.equal(typeof ov.a?.glob, "string");
        assert.equal(typeof ov.b?.task, "string");
        assert.equal(typeof ov.b?.glob, "string");
      }
    }

    // Self-loop and 3-node cycle witness starts at lexicographically smallest id without repeating
    {
      const pDir = path.join(specDir, "plans", "01-self-and-tri");
      makePlanFixture(
        pDir,
        makePlanObject({
          id: "01-self-and-tri",
          tasks: [
            { id: "s", role: "code-agent", globs: ["src/s/**"], weight: "normal", deps: ["s"], acs: ["AC-1"] },
            { id: "m", role: "code-agent", globs: ["src/m/**"], weight: "normal", deps: ["z"], acs: ["AC-1"] },
            { id: "z", role: "code-agent", globs: ["src/z/**"], weight: "normal", deps: ["k"], acs: ["AC-1"] },
            { id: "k", role: "code-agent", globs: ["src/k/**"], weight: "normal", deps: ["m"], acs: ["AC-1"] }
          ]
        })
      );
      const res = checkPlan(pDir, opts);
      const cycles = res.errors.filter((e) => e.kind === "cycle");
      assert.equal(cycles.length, 2);
      const tri = cycles.find((c) => c.ids.length === 3);
      const self = cycles.find((c) => c.ids.length === 1);
      assert.ok(tri && self, `expected 1-node and 3-node cycles, got ${JSON.stringify(cycles)}`);
      assert.deepEqual(self.ids, ["s"]);
      assert.equal(tri.ids[0], "k");
      assert.equal(new Set(tri.ids).size, 3);
      assert.deepEqual([...tri.ids].sort(), ["k", "m", "z"]);
    }

    // TC-05: contract paths (../x, /abs, symlink outside specDir) + canonical sort order across all kinds
    {
      const outsideFile = path.join(root, "outside-secret.txt");
      fs.writeFileSync(outsideFile, "secret\n", "utf8");
      const symContract = path.join(specDir, "contracts", "escape-link.txt");
      fs.mkdirSync(path.dirname(symContract), { recursive: true });
      fs.symlinkSync(outsideFile, symContract);

      const pDir = path.join(specDir, "plans", "01-multi-errors");
      const longGlob = `src/${"q".repeat(253)}`;
      makePlanFixture(
        pDir,
        makePlanObject({
          id: "01-wrong-id",
          contracts: ["../outside-secret.txt", outsideFile, "contracts/escape-link.txt", "contracts/missing.txt"],
          tasks: [
            { id: "t-1", role: "code-agent", globs: ["tests/**", longGlob], weight: "normal", deps: ["no-dep"], acs: ["AC-99"] },
            { id: "t-2", role: "code-agent", globs: ["src/shared/**"], weight: "normal", deps: ["t-3"], acs: ["AC-1"] },
            { id: "t-3", role: "code-agent", globs: ["src/shared/a.js"], weight: "normal", deps: ["t-2"], acs: ["AC-1"] }
          ]
        })
      );
      const res = checkPlan(pDir, opts);

      assert.ok(res.errors.some((e) => e.kind === "plan-id"));
      assert.ok(res.errors.some((e) => e.kind === "unknown-dep" && e.from === "t-1" && e.dep === "no-dep"));
      assert.ok(res.errors.some((e) => e.kind === "unknown-ac" && e.task === "t-1" && e.ac === "AC-99"));
      assert.ok(res.errors.some((e) => e.kind === "cycle"));
      assert.ok(res.errors.some((e) => e.kind === "overlap"));
      assert.ok(
        res.errors.some((e) => e.kind === "test-glob" && e.task === "t-1" && e.glob === "tests/**" && e.testGlob === "tests/**")
      );
      const contractErrors = res.errors.filter((e) => e.kind === "contract");
      assert.equal(contractErrors.length, 4, `expected 4 contract errors, got ${JSON.stringify(contractErrors)}`);
      assert.ok(res.errors.some((e) => e.kind === "glob-too-long" && e.task === "t-1" && e.glob === longGlob));

      // Verify errors are sorted in canonical kind order
      const indices = res.errors.map((e) => CANONICAL_KIND_ORDER.indexOf(e.kind));
      for (let i = 0; i < indices.length; i++) {
        assert.ok(indices[i] >= 0, `unexpected error kind: ${res.errors[i].kind}`);
        if (i > 0) {
          assert.ok(
            indices[i - 1] <= indices[i],
            `errors out of canonical kind order at ${i}: ${res.errors[i - 1].kind} before ${res.errors[i].kind}`
          );
        }
      }
    }
  });

  test("AC-1, AC-4 / TC-01, TC-03, TC-05, TC-07: checkSpec and specStatus precedence, waves, and group overlap", (t) => {
    const schemas = loadSchemas(REPO_ROOT);
    const root = makeTempDir(t, "swarm-p3-spec-");
    const opts = { schemas, testGlobs: DEFAULT_TEST_GLOBS, fs };

    // TC-01: spec.json with empty plans -> schema error
    {
      const sDir = path.join(root, "2026-12-20-empty");
      writeJson(path.join(sDir, "spec.json"), makeSpecObject({ id: "2026-12-20-empty", plans: [] }));
      const res = checkSpec(sDir, opts);
      assert.ok(res.errors.some((e) => e.kind === "schema" && e.file === "spec.json"));
    }

    // TC-03: duplicate plan id, unknown plan dep, plan cycle, and cross-plan group overlap (including test tasks)
    {
      const sDir = path.join(root, "2026-12-20-group");
      writeJson(
        path.join(sDir, "spec.json"),
        makeSpecObject({
          id: "2026-12-20-group",
          plans: [
            { id: "01-p1", group: "g1" },
            { id: "02-p2", group: "g1" },
            { id: "03-p3", group: "g2" }
          ]
        })
      );
      makePlanFixture(
        path.join(sDir, "plans", "01-p1"),
        makePlanObject({
          id: "01-p1",
          tasks: [{ id: "t-test", role: "test-agent", globs: ["tests/v3/**"], weight: "normal", deps: [], acs: ["AC-1"] }]
        })
      );
      makePlanFixture(
        path.join(sDir, "plans", "02-p2"),
        makePlanObject({
          id: "02-p2",
          tasks: [{ id: "t-test", role: "test-agent", globs: ["tests/v3/sub/**"], weight: "normal", deps: [], acs: ["AC-1"] }]
        })
      );
      makePlanFixture(
        path.join(sDir, "plans", "03-p3"),
        makePlanObject({
          id: "03-p3",
          tasks: [{ id: "t-test", role: "test-agent", globs: ["tests/v3/**"], weight: "normal", deps: [], acs: ["AC-1"] }]
        })
      );

      const res = checkSpec(sDir, opts);
      const overlaps = res.errors.filter((e) => e.kind === "overlap");
      assert.equal(
        overlaps.length,
        1,
        `expected exactly 1 cross-plan overlap within group g1 (not g2), got ${JSON.stringify(overlaps)}`
      );
    }

    // TC-03: duplicate plan id + plan-dep cycle + unknown plan dep
    {
      const sDir = path.join(root, "2026-12-20-dag-err");
      writeJson(
        path.join(sDir, "spec.json"),
        makeSpecObject({
          id: "2026-12-20-dag-err",
          plans: [
            { id: "01-a", deps: ["02-b"] },
            { id: "02-b", deps: ["01-a", "99-missing"] },
            { id: "01-a" }
          ]
        })
      );
      makePlanFixture(path.join(sDir, "plans", "01-a"), makePlanObject({ id: "01-a" }));
      makePlanFixture(path.join(sDir, "plans", "02-b"), makePlanObject({ id: "02-b" }));
      const res = checkSpec(sDir, opts);
      assert.equal(res.errors.filter((e) => e.kind === "duplicate" && e.id === "01-a").length, 1);
      assert.ok(res.errors.some((e) => e.kind === "unknown-dep" && e.from === "02-b" && e.dep === "99-missing"));
      assert.ok(res.errors.some((e) => e.kind === "cycle" && JSON.stringify(e.ids) === JSON.stringify(["01-a", "02-b"])));
    }

    // TC-05 & TC-07: specStatus precedence & diamond DAG waves
    {
      const sDir = path.join(root, "2026-12-20-diamond");
      writeJson(
        path.join(sDir, "spec.json"),
        makeSpecObject({
          id: "2026-12-20-diamond",
          plans: [
            { id: "01-a" },
            { id: "02-b", deps: ["01-a"] },
            { id: "03-c", deps: ["01-a"] },
            { id: "04-d", deps: ["02-b", "03-c"] }
          ]
        })
      );
      for (const id of ["01-a", "02-b", "03-c", "04-d"]) {
        makePlanFixture(path.join(sDir, "plans", id), makePlanObject({ id }));
      }
      // Make 01-a CLOSED even with broken plan.json (TC-07)
      fs.writeFileSync(path.join(sDir, "plans", "01-a", "plan.json"), "{broken", "utf8");
      fs.writeFileSync(path.join(sDir, "plans", "01-a", "handover.md"), "Outcome: closed\n", "utf8");

      const chk = checkSpec(sDir, opts);
      assert.deepEqual(chk.errors, []);
      const p01Chk = chk.plans.find((p) => p.id === "01-a");
      assert.equal(p01Chk.closed, true);
      assert.deepEqual(p01Chk.errors, []);

      // With no run: 01-a CLOSED, 02-b READY, 03-c READY, 04-d BLOCKED, waves [[01-a],[02-b,03-c],[04-d]]
      const stNoRun = specStatus(sDir, { ...opts, run: null });
      assert.equal(stNoRun.specId, "2026-12-20-diamond");
      assert.equal(stNoRun.run, null);
      assert.deepEqual(stNoRun.waves, [["01-a"], ["02-b", "03-c"], ["04-d"]]);
      const byId = Object.fromEntries(stNoRun.plans.map((p) => [p.id, p]));
      assert.equal(byId["01-a"].status, "CLOSED");
      assert.equal(byId["01-a"].wave, 0);
      assert.equal(byId["02-b"].status, "READY");
      assert.equal(byId["02-b"].wave, 1);
      assert.equal(byId["03-c"].status, "READY");
      assert.equal(byId["03-c"].wave, 1);
      assert.equal(byId["04-d"].status, "BLOCKED");
      assert.equal(byId["04-d"].wave, 2);

      // With ACTIVE run on 02-b -> ACTIVE
      const stActive = specStatus(sDir, {
        ...opts,
        run: { planId: "02-b", specId: "2026-12-20-diamond", status: "ACTIVE" }
      });
      assert.equal(stActive.plans.find((p) => p.id === "02-b").status, "ACTIVE");
      assert.deepEqual(stActive.run, { planId: "02-b", status: "ACTIVE" });

      // Corrupt run -> no plan ACTIVE
      const stCorrupt = specStatus(sDir, { ...opts, run: { corrupt: true } });
      assert.deepEqual(stCorrupt.run, { corrupt: true });
      assert.equal(stCorrupt.plans.some((p) => p.status === "ACTIVE"), false);

      // Break 04-d (which ALSO has open deps 02-b and 03-c): INVALID beats BLOCKED, wave is null (TC-07)
      fs.writeFileSync(path.join(sDir, "plans", "04-d", "plan.json"), "{broken", "utf8");
      const stInv = specStatus(sDir, { ...opts, run: null });
      const p04 = stInv.plans.find((p) => p.id === "04-d");
      assert.equal(p04.status, "INVALID");
      assert.equal(p04.wave, null);
    }
  });

  test("AC-8 / TC-01, TC-02: lessonsFailure covers NO_SECTION, EMPTY_SECTION, NO_LESSONS_CHANGE, em-dash boundary, and LESSONS.md change", () => {
    assert.equal(lessonsFailure("# Handover\nNothing here\n", []), "NO_SECTION");
    assert.equal(lessonsFailure("## Pitfalls & Lessons\n\n   \n", []), "EMPTY_SECTION");
    assert.equal(
      lessonsFailure("## Pitfalls & Lessons\n\n## Next Heading\n- content\nLessons: none — x\n", []),
      "EMPTY_SECTION"
    );
    assert.equal(lessonsFailure("## Pitfalls & Lessons\n- hit edge case\n", []), "NO_LESSONS_CHANGE");
    assert.equal(
      lessonsFailure("## Pitfalls & Lessons\n- hit edge case\nLessons: none\n", []),
      "NO_LESSONS_CHANGE"
    );
    assert.equal(
      lessonsFailure("## Pitfalls & Lessons\n- hit edge case\nLessons: none — \n", []),
      "NO_LESSONS_CHANGE"
    );
    assert.equal(lessonsFailure("## Pitfalls & Lessons\n- hit edge case\nLessons: none — x\n", []), null);
    assert.equal(lessonsFailure("## Pitfalls & Lessons\n- hit edge case\nLessons: none - x\n", []), null);
    assert.equal(lessonsFailure("## Pitfalls & Lessons\n- hit edge case\nLessons: none -- x\n", []), null);
    assert.equal(lessonsFailure("## Pitfalls & Lessons\n- hit edge case\nLessons: none: x\n", []), null);
    for (const mark of ["-", "*", "+"]) assert.equal(lessonsFailure(`## Pitfalls & Lessons\n${mark} Lessons: none — x\n`, []), null);
    for (const line of ["- Lessons: none", "- Lessons: none — ", "- No Lessons: none — x", "-Lessons: none — x"]) {
      assert.equal(lessonsFailure(`## Pitfalls & Lessons\n${line}\n`, []), "NO_LESSONS_CHANGE", line);
    }
    assert.equal(
      lessonsFailure("## Pitfalls & Lessons\r\n- hit edge case\r\nLessons: none — x\r\n", []),
      null
    );
    assert.equal(
      lessonsFailure("## Pitfalls & Lessons\n- hit edge case\n", ["docs/LESSONS.md"]),
      null
    );
  });

  test("AC-2, AC-8 / TC-08: attribute() excludes builders from test paths and treats docs/LESSONS.md as orchestrator-owned", (t) => {
    // 1. Builder src/** cannot own src/a.test.js -> unowned stray
    {
      const run = {
        planDir: "docs/specs/2026-12-20-demo/plans/01-demo",
        tasks: [{ id: "t-code", role: "code-agent", globs: ["src/**"], state: "running" }]
      };
      const res = attribute(run, ["src/a.test.js", "src/app.js", "docs/LESSONS.md"], {
        hashOf: () => "sha256:1",
        testGlobs: DEFAULT_TEST_GLOBS
      });
      assert.deepEqual(res.byTask, { "t-code": ["src/app.js"] });
      assert.deepEqual(res.strays, [{ path: "src/a.test.js", reason: "unowned" }]);
    }

    // 2. Same path with both running builder src/** and running test-agent src/*.test.js -> attributed to test-agent (not ambiguous)
    {
      const run = {
        planDir: "docs/specs/2026-12-20-demo/plans/01-demo",
        tasks: [
          { id: "t-code", role: "code-agent", globs: ["src/**"], state: "running" },
          { id: "t-test", role: "test-agent", globs: ["src/*.test.js"], state: "running" }
        ]
      };
      const res = attribute(run, ["src/a.test.js"], {
        hashOf: () => "sha256:1",
        testGlobs: DEFAULT_TEST_GLOBS
      });
      assert.deepEqual(res.byTask, { "t-code": [], "t-test": ["src/a.test.js"] });
      assert.deepEqual(res.strays, []);
    }

    // 3. docs/LESSONS.md is orchestrator-owned even if a task owns docs/**, and allowedWrite permits orchestrator only
    {
      const { repoRoot } = makeTempRepo(t);
      const paths = resolveRun(repoRoot);
      const run = {
        planDir: "docs/specs/2026-12-20-demo/plans/01-demo",
        tasks: [{ id: "t-docs", role: "docs-agent", globs: ["docs/**"], state: "running" }]
      };
      const attr = attribute(run, ["docs/LESSONS.md"], {
        hashOf: () => "sha256:1",
        testGlobs: DEFAULT_TEST_GLOBS
      });
      assert.deepEqual(attr.byTask, { "t-docs": [] });
      assert.deepEqual(attr.strays, []);

      const lessonsAbs = path.join(repoRoot, "docs", "LESSONS.md");
      assert.equal(allowedWrite(run, "orchestrator", lessonsAbs, { paths }), true);
      const codeRun = {
        planDir: "docs/specs/2026-12-20-demo/plans/01-demo",
        tasks: [{ id: "t-code", role: "code-agent", globs: ["src/**"], state: "running" }]
      };
      assert.equal(allowedWrite(codeRun, "code-agent", lessonsAbs, { paths }), false);
    }

    // Contracts §2: FIX_HINTS and RULE_OF entries
    assert.equal(typeof FIX_HINTS.E_TEST_GLOB_IN_BUILDER, "string");
    assert.ok(FIX_HINTS.E_TEST_GLOB_IN_BUILDER.length > 0);
    assert.equal(typeof FIX_HINTS.E_NO_LESSONS, "string");
    assert.ok(FIX_HINTS.E_NO_LESSONS.length > 0);
    assert.equal(RULE_OF.E_TEST_GLOB_IN_BUILDER, "R-004");
    assert.equal(RULE_OF.E_NO_LESSONS, "R-009");
    assert.equal(new SwarmError("E_DEPS_OPEN").rule, null);
  });

  test("AC-1, AC-4: non-object plan.json (null, [], 42) fails checkPlan with schema error on plan.json and reports INVALID in specStatus", (t) => {
    const schemas = loadSchemas(REPO_ROOT);
    const root = makeTempDir(t, "swarm-p3-nonobj-");
    const specDir = path.join(root, "2026-12-20-nonobj");
    const opts = { schemas, testGlobs: DEFAULT_TEST_GLOBS, fs };

    const cases = [
      ["01-null", "null"],
      ["02-array", "[]"],
      ["03-number", "42"]
    ];
    writeJson(
      path.join(specDir, "spec.json"),
      makeSpecObject({
        id: "2026-12-20-nonobj",
        plans: cases.map(([id]) => ({ id }))
      })
    );

    for (const [id, raw] of cases) {
      const pDir = path.join(specDir, "plans", id);
      fs.mkdirSync(pDir, { recursive: true });
      fs.writeFileSync(path.join(pDir, "plan.json"), `${raw}\n`, "utf8");
      fs.writeFileSync(path.join(pDir, "plan.md"), "# Plan\n", "utf8");

      const res = checkPlan(pDir, opts);
      assert.ok(
        res.errors.some((e) => e.kind === "schema" && e.file === "plan.json"),
        `checkPlan for plan.json=${raw} must return schema error on plan.json, got ${JSON.stringify(res.errors)}`
      );
    }

    const st = specStatus(specDir, { ...opts, run: null });
    for (const [id, raw] of cases) {
      const row = st.plans.find((p) => p.id === id);
      assert.equal(row?.status, "INVALID", `specStatus for plan.json=${raw} must report INVALID`);
      assert.equal(row?.wave, null);
    }
  });

  test("AC-4: ACTIVE and PAUSED beat INVALID in specStatus when plan.json is broken", (t) => {
    const schemas = loadSchemas(REPO_ROOT);
    const root = makeTempDir(t, "swarm-p3-prec-");
    const specDir = path.join(root, "2026-12-20-prec");
    const opts = { schemas, testGlobs: DEFAULT_TEST_GLOBS, fs };

    writeJson(
      path.join(specDir, "spec.json"),
      makeSpecObject({
        id: "2026-12-20-prec",
        plans: [{ id: "01-broken" }]
      })
    );
    const pDir = path.join(specDir, "plans", "01-broken");
    fs.mkdirSync(pDir, { recursive: true });
    fs.writeFileSync(path.join(pDir, "plan.json"), "{broken", "utf8");
    fs.writeFileSync(path.join(pDir, "plan.md"), "# Plan\n", "utf8");

    const stActive = specStatus(specDir, {
      ...opts,
      run: { planId: "01-broken", specId: "2026-12-20-prec", status: "ACTIVE" }
    });
    assert.equal(stActive.plans.find((p) => p.id === "01-broken")?.status, "ACTIVE");

    const stPaused = specStatus(specDir, {
      ...opts,
      run: { planId: "01-broken", specId: "2026-12-20-prec", status: "PAUSED" }
    });
    assert.equal(stPaused.plans.find((p) => p.id === "01-broken")?.status, "PAUSED");
  });

  test("AC-2: builder glob ./tests/** yields test-glob error from checkPlan with glob ./tests/**", (t) => {
    const schemas = loadSchemas(REPO_ROOT);
    const root = makeTempDir(t, "swarm-p3-dotslash-");
    const pDir = path.join(root, "2026-12-20-demo", "plans", "01-dotslash");
    makePlanFixture(
      pDir,
      makePlanObject({
        id: "01-dotslash",
        tasks: [{ id: "t-1", role: "code-agent", globs: ["./tests/**"], weight: "normal", deps: [], acs: ["AC-1"] }]
      })
    );

    assert.equal(isTestShaped("./tests/**", DEFAULT_TEST_GLOBS), "tests/**");
    const res = checkPlan(pDir, { schemas, testGlobs: DEFAULT_TEST_GLOBS, fs });
    assert.ok(
      res.errors.some(
        (e) => e.kind === "test-glob" && e.task === "t-1" && e.glob === "./tests/**" && e.testGlob === "tests/**"
      ),
      `expected test-glob error for ./tests/**, got ${JSON.stringify(res.errors)}`
    );
  });

  test("AC-1: builder glob over 256 chars starting with tests/ yields glob-too-long and no test-glob entry", (t) => {
    const schemas = loadSchemas(REPO_ROOT);
    const root = makeTempDir(t, "swarm-p3-long-test-glob-");
    const pDir = path.join(root, "2026-12-20-demo", "plans", "01-long-test");
    const longTestGlob = `tests/${"a".repeat(251)}`;
    assert.equal(longTestGlob.length, 257);

    makePlanFixture(
      pDir,
      makePlanObject({
        id: "01-long-test",
        tasks: [{ id: "t-1", role: "code-agent", globs: [longTestGlob], weight: "normal", deps: [], acs: ["AC-1"] }]
      })
    );

    const res = checkPlan(pDir, { schemas, testGlobs: DEFAULT_TEST_GLOBS, fs });
    assert.ok(
      res.errors.some((e) => e.kind === "glob-too-long" && e.task === "t-1" && e.glob === longTestGlob),
      `expected glob-too-long error, got ${JSON.stringify(res.errors)}`
    );
    assert.equal(
      res.errors.some((e) => e.kind === "test-glob" && e.glob === longTestGlob),
      false,
      `expected no test-glob error for over-long glob, got ${JSON.stringify(res.errors)}`
    );
  });

  test("ac-untested: checkPlan names every AC that no test-agent task lists, in plan order", (t) => {
    const root = makeTempDir(t, "swarm-p3-untested-");
    const opts = { schemas: loadSchemas(REPO_ROOT), testGlobs: DEFAULT_TEST_GLOBS, fs };
    const acList = (...nums) => nums.map((n) => ({ id: `AC-${n}`, ears: `WHEN event ${n} occurs THE SYSTEM SHALL react.` }));
    const task = (id, role, acs, deps = []) => ({
      id,
      role,
      globs: [`${role === "test-agent" ? "tests" : "src"}/${id}/**`],
      weight: "normal",
      deps,
      acs
    });
    const check = (id, overrides) => {
      const pDir = path.join(root, "2026-12-20-demo", "plans", id);
      makePlanFixture(pDir, makePlanObject({ id, ...overrides }));
      return checkPlan(pDir, opts);
    };
    const build = task("build", "code-agent", ["AC-1"]);
    const buildAfterA = task("build", "code-agent", ["AC-1"], ["a"]);

    const cases = [
      ["01-partial", acList(1, 2), [buildAfterA, task("a", "test-agent", ["AC-1"])], [{ kind: "ac-untested", acs: ["AC-2"] }]],
      // Plan order, not id order
      ["01-no-tests", acList(3, 1, 2), [build], [{ kind: "ac-untested", acs: ["AC-3", "AC-1", "AC-2"] }]],
      ["01-split", acList(1, 2), [buildAfterA, task("a", "test-agent", ["AC-1"]), task("b", "test-agent", ["AC-2"])], []],
      ["01-docs-only", acList(1, 2), [task("docs", "docs-agent", ["AC-1"])], []],
      [
        "01-many",
        acList(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11),
        [buildAfterA, task("a", "test-agent", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => `AC-${n}`))],
        [
          { kind: "ac-count", count: 11 },
          { kind: "ac-untested", acs: ["AC-11"] }
        ]
      ]
    ];
    for (const [id, acs, tasks, expected] of cases) {
      const res = check(id, { acs, tasks });
      assert.deepEqual(res.errors, [], id);
      assert.deepEqual(res.warnings, expected, id);
    }

    // Missing acs is valid; malformed acs stays a schema error. Neither counts as coverage, even a bare "AC-1" string.
    for (const [id, badAcs, errorKinds] of [
      ["01-acs-missing", undefined, []],
      ["01-acs-string", "AC-1", ["schema"]],
      ["01-acs-null", null, ["schema"]]
    ]) {
      const res = check(id, { acs: acList(1), tasks: [build, task("a", "test-agent", badAcs)] });
      assert.deepEqual(res.errors.map((e) => e.kind), errorKinds, id);
      assert.deepEqual(res.warnings, [{ kind: "ac-untested", acs: ["AC-1"] }], id);
    }
  });

  test("code-before-tests: checkPlan names the code tasks that wait for no test of their ACs", (t) => {
    const root = makeTempDir(t, "swarm-p3-order-");
    const opts = { schemas: loadSchemas(REPO_ROOT), testGlobs: DEFAULT_TEST_GLOBS, fs };
    const acs = [1, 2].map((n) => ({ id: `AC-${n}`, ears: `WHEN event ${n} occurs THE SYSTEM SHALL react.` }));
    const task = (id, role, taskAcs, deps = []) => ({ id, role, globs: [`${role === "test-agent" ? "tests" : "src"}/${id}/**`], weight: "normal", deps, acs: taskAcs });
    const code = (id, taskAcs, deps) => task(id, "code-agent", taskAcs, deps);
    const tests = (id, taskAcs, deps) => task(id, "test-agent", taskAcs, deps);
    const warn = (id, ...taskAcs) => ({ kind: "code-before-tests", task: id, acs: taskAcs });
    const both = ["AC-1", "AC-2"];

    const cases = [
      ["01-parallel", [code("a", both), tests("t", both)], [warn("a", ...both)]],
      ["01-repeated-ac", [code("a", ["AC-1", "AC-1"]), tests("t", both)], [warn("a", "AC-1")]],
      ["01-direct", [code("a", both, ["t"]), tests("t", both)], []],
      ["01-indirect", [code("a", both, ["m"]), code("m", ["AC-1"], ["d"]), task("d", "docs-agent", ["AC-1"], ["t"]), tests("t", both)], []],
      // Waiting for the tests of another AC is not enough
      ["01-other-ac", [code("a", both, ["t"]), tests("t", ["AC-1"]), tests("u", ["AC-2"])], [warn("a", "AC-2")]],
      ["01-tests-last", [code("a", both), tests("t", both, ["a"])], [warn("a", ...both)]],
      // A later end-to-end test of an AC that already has tests first is fine
      ["01-e2e-later", [code("a", both, ["t"]), tests("t", both), tests("e2e", both, ["a"])], []],
      ["01-each-task", [code("a", ["AC-1"]), code("b", ["AC-2"]), tests("t", both)], [warn("a", "AC-1"), warn("b", "AC-2")]],
      // An AC without a test task is reported once, as ac-untested
      ["01-no-tests", [code("a", both)], [{ kind: "ac-untested", acs: both }]],
      ["01-no-acs", [code("a", undefined), tests("t", both)], []],
      ["01-docs", [task("d", "docs-agent", both), tests("t", both)], []]
    ];
    for (const [id, tasks, expected] of cases) {
      const pDir = path.join(root, "2026-12-20-demo", "plans", id);
      makePlanFixture(pDir, makePlanObject({ id, acs, tasks }));
      const res = checkPlan(pDir, opts);
      assert.deepEqual(res.errors, [], id);
      assert.deepEqual(res.warnings, expected, id);
    }

    // A cycle must end the walk, not hang it
    const pDir = path.join(root, "2026-12-20-demo", "plans", "01-cycle");
    makePlanFixture(pDir, makePlanObject({ id: "01-cycle", acs, tasks: [code("a", both, ["b"]), code("b", both, ["a"]), tests("t", both)] }));
    const res = checkPlan(pDir, opts);
    assert.deepEqual(res.errors.map((e) => e.kind), ["cycle"]);
    assert.deepEqual(res.warnings, [warn("a", ...both), warn("b", ...both)]);
  });

  test("the plan.json example of d3n-plan-intake passes without a warning, and its code waits for its tests", (t) => {
    const skill = fs.readFileSync(path.join(REPO_ROOT, "skills", "d3n-plan-intake", "SKILL.md"), "utf8");
    const example = JSON.parse(/```json\r?\n([\s\S]*?)```/.exec(skill)[1]);
    const pDir = path.join(makeTempDir(t, "swarm-p3-example-"), "2026-12-20-demo", "plans", example.id);
    makePlanFixture(pDir, example);
    const res = checkPlan(pDir, { schemas: loadSchemas(REPO_ROOT), testGlobs: DEFAULT_TEST_GLOBS, fs });
    assert.deepEqual([res.errors, res.warnings], [[], []]);
    assert.deepEqual(example.tasks.find((x) => x.role === "code-agent").deps, ["tests"]);
  });

  test("ac-untested: the existing v3.0 plans emit no such warning", () => {
    const plansDir = path.join(REPO_ROOT, "docs", "specs", "2026-12-20-agent-swarm-v3.0", "plans");
    const ids = fs.readdirSync(plansDir).filter((id) => fs.existsSync(path.join(plansDir, id, "plan.json")));
    assert.equal(ids.length, 6);
    for (const id of ids) {
      const { warnings } = checkPlan(path.join(plansDir, id));
      assert.deepEqual(warnings.filter((w) => w.kind === "ac-untested"), [], id);
    }
  });
});
