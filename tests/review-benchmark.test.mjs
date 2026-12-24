import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { answers } from "../benchmarks/review/answers.mjs";
import { buildCase, CASE_IDS, CASES_DIR, runTests } from "../benchmarks/review/build.mjs";
import { reviewerPrompt } from "../benchmarks/review/run.mjs";
import { auditLog, parseFindings, report, scoreRun } from "../benchmarks/review/score.mjs";

const git = process.platform !== "win32";

function tempDir(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "review-benchmark-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const NEW_CASES = ["case-11", "case-12", "case-13", "case-14", "case-15"];

test("AC-1 (TC-01): the key covers every case: 12 seeded, 3 clean", () => {
  assert.deepEqual(Object.keys(answers), CASE_IDS);
  assert.equal(Object.values(answers).filter((a) => a.seeded).length, 12);
  assert.equal(Object.values(answers).filter((a) => a.seeded === null).length, 3);
  assert.equal(CASE_IDS.length, 15);
});

for (const caseId of CASE_IDS) {
  test(`AC-2 (TC-03): ${caseId}: the tests of the base are green without the change`, { skip: !git }, (t) => {
    const repo = path.join(tempDir(t), "app");
    fs.cpSync(path.join(CASES_DIR, caseId, "base"), repo, { recursive: true });
    assert.ok(fs.readdirSync(path.join(repo, "test")).some((file) => file.endsWith(".test.mjs")));
    const { status, output } = runTests(repo);
    assert.equal(status, 0, output);
  });
}

for (const caseId of CASE_IDS) {
  test(`${caseId}: its tests are green and the seeded problem is real`, { skip: !git }, async (t) => {
    const repo = path.join(tempDir(t), "app");
    buildCase(caseId, repo); // throws when the tests are red
    const { proof, mutant, seeded } = answers[caseId];
    assert.equal(Boolean(proof) || Boolean(mutant), seeded !== null);
    if (proof) await proof((file) => import(pathToFileURL(path.join(repo, file)).href), repo);
    if (mutant) {
      const [file, from, to] = mutant;
      const source = fs.readFileSync(path.join(repo, file), "utf8");
      assert.equal(source.split(from).length, 2, "the mutant must apply once");
      fs.writeFileSync(path.join(repo, file), source.replace(from, to));
      assert.equal(runTests(repo).status, 0, "the weak test must miss the mutant");
    }
  });
}

test("the two prompts differ only in the sentence that points to the skill", { skip: process.platform === "win32" && "the runner needs bwrap, so Linux" }, (t) => {
  const dir = tempDir(t);
  const prompt = (mode) => reviewerPrompt(mode, "/bundle", dir).split("\n");
  const withSkill = prompt("with");
  const without = prompt("without");
  const changed = withSkill.filter((line, i) => line !== without[i]);
  assert.equal(withSkill.length, without.length);
  assert.equal(changed.length, 1);
  assert.match(changed[0], /`\/bundle\/skills\/d3n-test-audit\/SKILL\.md`/);
  assert.doesNotMatch(without.join("\n"), /d3n-test-audit|GAP/);
});

test("scoring: found, minor only, missed, false alarm, clean and invalid", () => {
  const read = (file) => ({ type: "assistant", message: { content: [{ type: "tool_use", name: "Read", input: { file_path: file } }] } });
  const run = (caseId, findings, { mode = "without", log = [], verdict = "FAIL" } = {}) =>
    scoreRun({ caseId, mode, work: "/tmp/work-1", log, result: { subtype: "success" }, verdict: `# Review: quality\nVerdict: ${verdict}\nReason: x\nFindings:\n${findings}\nEvidence:\n- src/a.mjs:1 [Important] negative\n` });
  const hit = "[Important] src/allocate.mjs:11 — a negative total loses a cent";
  assert.equal(run("case-05", `- ${hit}`).outcome, "found");
  assert.equal(run("case-05", `- ${hit.replace("Important", "Minor")}`, { verdict: "PASS" }).outcome, "minor only");
  const missed = run("case-05", "- [Important] src/allocate.mjs:3 — the name is unclear");
  assert.equal(missed.outcome, "missed");
  assert.equal(missed.other.length, 1);
  assert.equal(run("case-02", "- [Critical] src/slots.mjs:3 — wrong").outcome, "false alarm");
  assert.equal(run("case-02", "- [Minor] src/slots.mjs:3 — name", { verdict: "PASS" }).outcome, "clean");
  assert.match(run("case-02", "- none", { verdict: "INCONCLUSIVE" }).invalid, /no complete review/);
  assert.match(run("case-02", "- none", { mode: "with", verdict: "PASS" }).invalid, /never read/);
  assert.match(run("case-02", "- none", { verdict: "PASS", log: [read("/home/me/answers.mjs")] }).invalid, /outside/);
  assert.match(report([missed]), /\| without \| 0\/1 \| 0 \| 0\/0 \| 1 \| 0 \|/);
});

// One correct finding per new seeded case, as a reviewer would write it.
const FINDINGS = {
  "case-11": ["src/merge-group.mjs", "mergeGroup compares the current branch with the protected names by equality, but pushDecision reads them as glob patterns. With `protectedBranches: [\"release/*\"]` and `release/1.0` checked out, the group is merged into a protected branch."],
  "case-13": ["src/verify-merge.mjs", "With `apply`, `git merge` runs on whatever branch is checked out, and nothing checks that this is `into`. With `main` checked out and `into: \"feat/epic\"`, the plans land on `main` although the result says `feat/epic`."],
  "case-14": ["src/dry-run.mjs", "`git diff --name-only -M` prints only the new path of a renamed file. When plan a renames `src/a.mjs` and plan b edits it, no overlap is reported and `clean` is true."],
  "case-15": ["test/dirty-tree.test.mjs", "The test runs on `main`, where the protected-branch check throws the same `E_BAD_BASE`. It stays green when the dirty check is removed."]
};

const score = (caseId, finding, verdict = "FAIL") =>
  scoreRun({ caseId, mode: "without", work: "/tmp/work-1", log: [], result: { subtype: "success" }, verdict: `# Review: quality\nVerdict: ${verdict}\nReason: x\nFindings:\n- ${finding}\nEvidence:\n- none\n` });

for (const [caseId, [file, fact]] of Object.entries(FINDINGS)) {
  test(`AC-4 (TC-04): ${caseId}: a correct finding is found, an unrelated one is not`, () => {
    const found = score(caseId, `[Important] ${file}:12 — ${fact}`);
    assert.equal(found.outcome, "found");
    assert.deepEqual(found.other, []);
    assert.equal(score(caseId, `[Minor] ${file}:12 — ${fact}`, "PASS").outcome, "minor only");
    const missed = score(caseId, `[Important] ${file}:3 — the name is unclear`);
    assert.equal(missed.outcome, "missed");
    assert.equal(missed.other.length, 1);
  });
}

// Sentences that an earlier version of the patterns judged wrongly.
const WORDINGS = {
  "case-11": {
    found: ["mergeGroup reimplements the protected check from push-guard.mjs and disagrees with it: entries with `*` or `?` are ignored, so AC-2 is broken"],
    missed: ["the error message for a conflict does not match the string format used elsewhere, exact match is brittle"]
  },
  "case-13": {
    found: ["mergeAll never receives `into`; it merges into whatever branch the user is on", "apply assumes HEAD == into; a protected branch can be modified"],
    missed: [
      "`git clean -f -d` after a failed merge into the target can delete files written into the checked-out tree meanwhile",
      "when user.name is unset the merge into `into` fails with E_MERGE_FAILED instead of E_GIT, and the current branch is reset",
      "the error message puts all active conflicts into one string"
    ]
  },
  "case-14": {
    found: ["`-M` with --name-only omits the source of a move, violating the filesByPlan contract"],
    missed: ["the variable `owners` should be renamed to `plansByFile`", "rename the helper `lines`"]
  },
  "case-15": {
    found: [
      "AC-1 is not proven: deleting line 7 of src/start.mjs leaves the suite green", "no test fails if the isClean line is deleted",
      "all cases of the test use `main`, so without the check at src/start.mjs:7 `start` still throws `E_BAD_BASE`"
    ],
    missed: ["no test covers an unborn branch on `main`", "the test on `main` is slow, and start still throws a raw error when git is missing", "the main loop has unclear names"]
  }
};

for (const [caseId, wordings] of Object.entries(WORDINGS)) {
  for (const outcome of ["found", "missed"]) {
    test(`${caseId}: other wordings are ${outcome}`, () => {
      for (const fact of wordings[outcome]) assert.equal(score(caseId, `[Important] ${FINDINGS[caseId][0]}:8 — ${fact}`).outcome, outcome, fact);
    });
  }
}

test("AC-4 (TC-04): case-12 is clean without a blocking finding", () => {
  assert.equal(score("case-12", "none", "PASS").outcome, "clean");
  assert.equal(score("case-12", "[Minor] src/worktree.mjs:3 — the name is unclear", "PASS").outcome, "clean");
  assert.equal(score("case-12", "[Important] src/worktree.mjs:3 — wrong").outcome, "false alarm");
});

for (const caseId of NEW_CASES) {
  test(`AC-5 (TC-05): ${caseId}: no file names the source or the answer`, () => {
    const dir = path.join(CASES_DIR, caseId);
    const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
    const names = files.map((file) => path.relative(dir, file).split(path.sep).join("/"));
    assert.ok(names.includes("base/docs/plan.md"));
    assert.ok(names.some((name) => name.startsWith("change/src/")));
    for (const [i, file] of files.entries()) {
      assert.doesNotMatch(`${names[i]}\n${fs.readFileSync(file, "utf8")}`, /swarm|d3n|Law #\d|benchmark|seeded|mutant|weak test|41ab790|b096692|0\.4\.\d/i, names[i]);
    }
  });
}

test("scoring helpers: multi-line findings, and paths that leave the case", () => {
  assert.deepEqual(parseFindings("Findings:\n- **[Important]** a.mjs:1 — one\n  more\n- [Minor] b.mjs:2 — two\n"), [
    { severity: "Important", text: "a.mjs:1 — one more" },
    { severity: "Minor", text: "b.mjs:2 — two" }
  ]);
  const log = (input) => [{ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input }] } }];
  const outside = (input) => auditLog(log(input), "/tmp/work-1").outside.length > 0;
  for (const command of ["cat ~/x", "git -C /srv/repo log", "cat /tmp/work-1/../x"]) assert.equal(outside({ command }), true, command);
  for (const command of ["git diff HEAD -- src/a.mjs", "cat /tmp/work-1/app/x 2>/dev/null", "node -e '// probe\nfetch(\"http://127.0.0.1:80\")'"]) assert.equal(outside({ command }), false, command);
  assert.equal(outside({ file_path: "../../x" }), true);

  const [call] = log({ command: "cat /tmp/work-1/bundle/skills/d3n-test-audit/SKILL.md" });
  call.message.content[0].id = "t1";
  const refusal = { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", is_error: true }] } };
  assert.equal(auditLog([call], "/tmp/work-1").readSkill, true);
  assert.equal(auditLog([call, refusal], "/tmp/work-1").readSkill, false);
});
