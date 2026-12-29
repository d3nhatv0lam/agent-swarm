import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { readRun, resolveRun, writeRun } from "../../scripts/lib/run.mjs";
import { makePlanObject, makeTestFirstRepo, runSwarmCli, seedClosable } from "./helpers.mjs";

const GOOD = "Verdict: PASS\nEvidence:\n- src/app.js:1\n";

function startRepo(t, opts) {
  const { repoRoot, planRelDir } = makeTestFirstRepo(t, opts);
  const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
  assert.equal(started.status, 0, started.stdout || started.stderr);
  const token = started.json.token;
  const paths = resolveRun(repoRoot);
  return {
    repoRoot,
    token,
    paths,
    write: (kind, text) => fs.writeFileSync(path.join(paths.currentDir, "reviews", `${kind}.md`), text, "utf8"),
    close: () => runSwarmCli(["close", "--token", token, "--json"], { cwd: repoRoot }),
    review: (kind, ...args) =>
      runSwarmCli(["review", "start", kind, ...args, "--token", token, "--json"], { cwd: repoRoot })
  };
}

function reviewFailures(res) {
  assert.equal(res.status, 2, res.stdout || res.stderr);
  return res.json.details.failures.filter((f) => f.code === "E_REVIEW_INVALID").map((f) => [f.kind, f.reason]);
}

describe("Review gate: evidence and effort", () => {
  test("AC-1 / TC-01, TC-02, TC-04: PASS without a real evidence bullet is refused", (t) => {
    const r = startRepo(t);
    seedClosable(r.repoRoot, r.token);
    const bad = {
      "verdict only": "Verdict: PASS\n",
      "empty list": "Verdict: PASS\nEvidence:\n",
      "inline text": "Verdict: PASS\nEvidence: npm test\n",
      "inline text before a bullet": "Verdict: PASS\nEvidence: npm test\n- src/app.js:1\n",
      "template bullet": "Verdict: PASS\nEvidence:\n- <`cmd` -> exit N | path:line>\n",
      "blank bullets, LF": "Verdict: PASS\nEvidence:\n- \n-  \n",
      "blank bullet, CRLF": "Verdict: PASS\r\nEvidence:\r\n- \r\n",
      "extra space before a template bullet": "Verdict: PASS\nEvidence:\n-   <path:line>\n",
      "bullet under Findings": "Verdict: PASS\nFindings:\n- src/app.js:1\nEvidence:\n",
      "bullet under a later section": "Verdict: PASS\nEvidence:\nFindings:\n- src/app.js:1\n"
    };
    for (const [name, text] of Object.entries(bad)) {
      r.write("spec", text);
      const res = r.close();
      assert.deepEqual(reviewFailures(res), [["spec", "MISSING_EVIDENCE"]], name);
      assert.equal(res.json.code, "E_REVIEW_INVALID", name);
      assert.equal(res.json.details.failures[0].rule, "R-005", name);
    }
  });

  test("AC-2 / TC-03, TC-04: one real bullet is enough", (t) => {
    const good = {
      LF: GOOD,
      "CRLF, trailing space, blank line": "Verdict: PASS\r\nEvidence: \r\n\r\n- src/app.js:1\r\n",
      "template bullet first, no final newline": "Verdict: PASS\nEvidence:\n- <path:line>\n- src/app.js:1"
    };
    for (const [name, text] of Object.entries(good)) {
      const r = startRepo(t);
      seedClosable(r.repoRoot, r.token);
      r.write("spec", text);
      const res = r.close();
      assert.equal(res.status, 0, `${name}: ${res.stdout || res.stderr}`);
    }
  });

  test("AC-3 / TC-05: missing, not PASS and stale win over missing evidence", (t) => {
    const r = startRepo(t);
    seedClosable(r.repoRoot, r.token);
    r.write("spec", "Verdict: FAIL\n");
    r.write("quality", "Evidence:\n- src/app.js:1\n");
    assert.deepEqual(reviewFailures(r.close()), [
      ["spec", "NOT_PASS"],
      ["quality", "MISSING"]
    ]);

    r.write("spec", "Verdict: PASS\n");
    r.write("quality", GOOD);
    fs.writeFileSync(path.join(r.repoRoot, "src", "app.js"), "export const version = 3;\n", "utf8");
    assert.deepEqual(reviewFailures(r.close()), [
      ["spec", "STALE"],
      ["quality", "STALE"]
    ]);
  });

  test("AC-1, AC-2 / TC-06: a ui review required through uiGlobs follows the same rule", (t) => {
    const r = startRepo(t, { config: { uiGlobs: ["src/**"] } });
    seedClosable(r.repoRoot, r.token);
    const model = readRun(r.paths).run.reviews.spec.model;
    assert.equal(r.review("ui", "--model", model).status, 0);
    r.write("ui", "Verdict: PASS\n");
    assert.deepEqual(reviewFailures(r.close()), [["ui", "MISSING_EVIDENCE"]]);
    r.write("ui", GOOD);
    const res = r.close();
    assert.equal(res.status, 0, res.stdout || res.stderr);
  });

  test("AC-4 / TC-07: review start returns effort and dispatch and stores effort", (t) => {
    const plan = makePlanObject({
      models: {
        reviewer: [
          { model: "claude:opus", effort: "high" },
          { model: "claude:opus", effort: "low" },
          { model: "generic:default" }
        ]
      }
    });
    const r = startRepo(t, { plan });
    seedClosable(r.repoRoot, r.token);

    const cases = [
      [["--model", "claude:opus", "--effort", "low"], "low", { harness: "claude", agentModel: "opus", effort: "low" }],
      [["--model", "claude:opus"], "high", { harness: "claude", agentModel: "opus", effort: "high" }],
      [["--model", "generic:default"], null, { harness: "generic", model: "default" }]
    ];
    for (const [i, [args, effort, dispatch]] of cases.entries()) {
      const kind = ["quality", "ui", "security"][i];
      const res = r.review(kind, ...args);
      assert.equal(res.status, 0, res.stdout || res.stderr);
      assert.equal(res.json.effort, effort);
      assert.deepEqual(res.json.dispatch, dispatch);
      assert.equal(readRun(r.paths).run.reviews[kind].effort, effort);
    }
  });

  test("AC-5 / TC-08: a run.json whose reviews have no effort still loads and closes", (t) => {
    const r = startRepo(t);
    seedClosable(r.repoRoot, r.token);
    const { run } = readRun(r.paths);
    const reviews = Object.fromEntries(
      Object.entries(run.reviews).map(([kind, { effort: _effort, ...rest }]) => [kind, rest])
    );
    writeRun(r.paths, { ...run, reviews }, run.rev);
    assert.equal("effort" in readRun(r.paths).run.reviews.spec, false);
    const res = r.close();
    assert.equal(res.status, 0, res.stdout || res.stderr);
  });
});

describe("task reopen waits for all required reviews once spec has passed", () => {
  const BAD = "Verdict: FAIL\nFindings:\n- [Important] src/app.js:1\nEvidence:\n- src/app.js:1\n";
  function setup(t, config = {}, reviews = ["spec", "quality", "ui"]) {
    const r = startRepo(t, { plan: makePlanObject({ reviews }), config });
    seedClosable(r.repoRoot, r.token);
    const { run } = readRun(r.paths);
    const code = run.tasks.find((x) => x.role === "code-agent").id;
    /** The reviews on the present files: a verdict, "" for one that is still running, null for one not started. */
    const set = (verdicts, change = () => {}) => {
      const { run: now } = readRun(r.paths);
      for (const [kind, text] of Object.entries(verdicts)) {
        if (text === null) delete now.reviews[kind];
        else now.reviews[kind] = { ...now.reviews.spec };
        r.write(kind, text ?? "");
      }
      change(now);
      writeRun(r.paths, now, now.rev);
    };
    const reopen = (id = code) => runSwarmCli(["task", "reopen", id, "--token", r.token, "--json"], { cwd: r.repoRoot });
    const held = (pending) => {
      const before = fs.readFileSync(r.paths.runFile, "utf8");
      const res = reopen();
      assert.equal(res.json?.code, "E_REVIEW_INVALID", res.stdout || res.stderr);
      assert.deepEqual(res.json.details.pending, pending);
      assert.equal(fs.readFileSync(r.paths.runFile, "utf8"), before);
    };
    const free = () => { const res = reopen(); assert.equal(res.status, 0, res.stdout || res.stderr); };
    return { ...r, run, code, set, reopen, held, free };
  }

  test("a missing, running or stale review holds it back; any verdict on these files frees it", (t) => {
    const r = setup(t);
    r.set({ quality: BAD, ui: null });
    r.held(["ui"]);
    r.set({ ui: "" });
    r.held(["ui"]);
    r.set({ ui: GOOD }, (run) => { run.reviews.ui.contentFp = `sha256:${"0".repeat(64)}`; });
    r.held(["ui"]);
    r.set({ ui: GOOD }, (run) => { run.reviews.ui.planFp = `sha256:${"0".repeat(64)}`; });
    r.held(["ui"]);
    r.set({ ui: "Verdict: INCONCLUSIVE\nReason: no browser\n" });
    r.free();
  });

  test("the second task of a round is free, also while the first is open or after it changed files", (t) => {
    const r = setup(t);
    r.set({ quality: BAD, ui: BAD });
    r.free();
    r.set({ ui: null });
    const other = r.run.tasks.find((x) => x.id !== r.code).id;
    assert.equal(r.reopen(other).status, 0);
  });

  test("a spec review that failed, or passed on other files or another plan, holds nothing back", (t) => {
    for (const [text, change] of [
      [BAD, () => {}],
      [GOOD, (run) => { run.reviews.spec.contentFp = `sha256:${"0".repeat(64)}`; }],
      [GOOD, (run) => { run.reviews.spec.planFp = `sha256:${"0".repeat(64)}`; }]
    ]) {
      const r = setup(t);
      r.set({ spec: text, ui: null }, change);
      r.free();
    }
  });

  test("a review at its start limit is not waited for", (t) => {
    const r = setup(t, { retries: { maxReviewStarts: 2 } });
    r.set({ quality: BAD, ui: "" }, (run) => { run.reviews.ui.attempts = 2; });
    r.free();
  });

  test("a ui review that only uiGlobs asks for is waited for too", (t) => {
    const r = setup(t, { uiGlobs: ["src/**"] }, ["spec", "quality"]);
    fs.writeFileSync(path.join(r.repoRoot, "src/app.js"), "export const version = 9;\n");
    const { model } = r.run.reviews.spec;
    assert.equal(r.review("spec", "--model", model).status, 0);
    r.write("spec", GOOD);
    r.set({ quality: BAD });
    r.held(["ui"]);
  });
});
