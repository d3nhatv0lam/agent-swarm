import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { answers } from "../benchmarks/review/answers.mjs";
import { buildCase, CASE_IDS, runTests } from "../benchmarks/review/build.mjs";
import { reviewerPrompt } from "../benchmarks/review/run.mjs";
import { auditLog, parseFindings, report, scoreRun } from "../benchmarks/review/score.mjs";

const git = process.platform !== "win32";

function tempDir(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "review-benchmark-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("the key covers every case: 8 seeded, 2 clean", () => {
  assert.deepEqual(Object.keys(answers), CASE_IDS);
  assert.equal(Object.values(answers).filter((a) => a.seeded).length, 8);
  assert.equal(CASE_IDS.length, 10);
});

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

test("the two prompts differ only in the sentence that points to the skill", (t) => {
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
