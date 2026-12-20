import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as closeCmd from "../../../scripts/lib/cmd/close.mjs";
import { MAX_FILE_BYTES } from "../../../scripts/lib/cmd/common.mjs";
import * as ownerCmd from "../../../scripts/lib/cmd/owner.mjs";
import { head } from "../../../scripts/lib/git.mjs";
import { readRun, resolveRun } from "../../../scripts/lib/run.mjs";
import {
  commitFile,
  makeCmdCtx,
  makeMockIo,
  makeTempDir,
  makeTempRepo,
  makeTestFirstRepo,
  runSwarmCli,
  seedClosable
} from "../helpers.mjs";

describe("P3 AC-8 / TC-01, TC-02, TC-03, TC-05, TC-06, TC-09: close lessons gate (R-009) and docs/LESSONS.md", () => {
  test("AC-8 / TC-09: close with every gate failing lists E_NO_LESSONS last with rule R-009", async (t) => {
    const { repoRoot, planDir, planRelDir } = makeTempRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0);
    await ownerCmd.pause(["--json"], makeCmdCtx(repoRoot, { io: makeMockIo(["01-demo"]) }));
    commitFile(repoRoot, "drift.txt", "moved\n");
    fs.writeFileSync(path.join(planDir, "plan.md"), "# Plan changed\n", "utf8");

    const res = runSwarmCli(["close", "--token", "0".repeat(64), "--json"], { cwd: repoRoot });
    assert.equal(res.status, 2);
    const failures = res.json?.details?.failures ?? [];
    assert.ok(failures.length >= 2);
    const last = failures[failures.length - 1];
    assert.equal(last.code, "E_NO_LESSONS");
    assert.equal(last.rule, "R-009");
    assert.equal(last.reason, "NO_HANDOVER");
  });

  test("AC-8 / TC-01, TC-02, TC-05, TC-09: E_NO_LESSONS reasons leave run.json byte-identical", (t) => {
    const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0);
    const tok = started.json.token;
    const paths = resolveRun(repoRoot);
    seedClosable(repoRoot, tok);

    const handoverPath = path.join(planDir, "handover.md");
    const runBytesBefore = fs.readFileSync(paths.runFile);

    const assertLessonsFail = (expectedReason, label) => {
      const res = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(res.status, 2, `${label} must exit 2`);
      assert.equal(res.json?.code, "E_NO_LESSONS", `${label} must return E_NO_LESSONS`);
      assert.equal(res.json?.rule, "R-009", `${label} must carry rule R-009`);
      assert.ok(
        res.json?.details?.failures?.some(
          (f) => f.code === "E_NO_LESSONS" && f.rule === "R-009" && f.reason === expectedReason
        ),
        `${label} expected reason ${expectedReason}, got ${JSON.stringify(res.json)}`
      );
      assert.deepEqual(fs.readFileSync(paths.runFile), runBytesBefore, `${label} must leave run.json byte-identical`);
    };

    // 1. Missing handover -> NO_HANDOVER (TC-01)
    fs.rmSync(handoverPath, { force: true });
    assertLessonsFail("NO_HANDOVER", "missing handover");

    // 2. Symlink to valid draft -> NO_HANDOVER (TC-05)
    const externalDraft = path.join(makeTempDir(t, "swarm-p3-sym-"), "draft.md");
    fs.writeFileSync(externalDraft, "## Pitfalls & Lessons\n- external\nLessons: none — x\n", "utf8");
    fs.symlinkSync(externalDraft, handoverPath);
    assertLessonsFail("NO_HANDOVER", "symlink handover");
    fs.unlinkSync(handoverPath);

    // 3. Dangling symlink -> NO_HANDOVER (TC-05)
    const missingTarget = path.join(makeTempDir(t, "swarm-p3-dangle-"), "nope.md");
    fs.symlinkSync(missingTarget, handoverPath);
    assertLessonsFail("NO_HANDOVER", "dangling symlink handover");
    fs.unlinkSync(handoverPath);

    // 4. > 1 MB handover -> NO_HANDOVER (TC-05)
    const validPrefix = "## Pitfalls & Lessons\n- big\nLessons: none — big\n";
    fs.writeFileSync(
      handoverPath,
      validPrefix + "a".repeat(MAX_FILE_BYTES - Buffer.byteLength(validPrefix, "utf8") + 1),
      "utf8"
    );
    assertLessonsFail("NO_HANDOVER", ">1 MB handover");

    // 5. Missing section -> NO_SECTION
    fs.writeFileSync(handoverPath, "# Draft\n- notes only\nLessons: none — x\n", "utf8");
    assertLessonsFail("NO_SECTION", "missing section");

    // 6. Empty section (EOF and before next heading) -> EMPTY_SECTION (TC-01)
    fs.writeFileSync(handoverPath, "## Pitfalls & Lessons\n\n   \n", "utf8");
    assertLessonsFail("EMPTY_SECTION", "empty section at EOF");
    fs.writeFileSync(handoverPath, "## Pitfalls & Lessons\n\n## Other\n- text\nLessons: none — x\n", "utf8");
    assertLessonsFail("EMPTY_SECTION", "empty section before next heading");

    // 7. No LESSONS.md change & invalid none lines -> NO_LESSONS_CHANGE (TC-02)
    fs.writeFileSync(handoverPath, "## Pitfalls & Lessons\n- learned\n", "utf8");
    assertLessonsFail("NO_LESSONS_CHANGE", "no LESSONS.md change");
    fs.writeFileSync(handoverPath, "## Pitfalls & Lessons\n- learned\nLessons: none -- x\n", "utf8");
    assertLessonsFail("NO_LESSONS_CHANGE", "double hyphen instead of em-dash");
    fs.writeFileSync(handoverPath, "## Pitfalls & Lessons\n- learned\nLessons: none — \n", "utf8");
    assertLessonsFail("NO_LESSONS_CHANGE", "em-dash without reason text");
  });

  test("AC-8 / TC-06: editing docs/LESSONS.md after review start does not stale reviews or trigger E_OUT_OF_SCOPE and satisfies R-009", (t) => {
    const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t, {
      extraFiles: { "docs/LESSONS.md": "# Lessons\n" }
    });
    const baseSha = head(repoRoot);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0);
    const tok = started.json.token;
    seedClosable(repoRoot, tok);

    // Replace draft with one that relies on docs/LESSONS.md change (NO `Lessons: none —` line)
    const draft = "# Plan 01 Handover\n\n## Pitfalls & Lessons\n- Recorded in docs/LESSONS.md\n";
    fs.writeFileSync(path.join(planDir, "handover.md"), draft, "utf8");
    // Edit docs/LESSONS.md AFTER reviews started
    fs.writeFileSync(path.join(repoRoot, "docs", "LESSONS.md"), "# Lessons\n- New lesson\n", "utf8");

    const res = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(res.status, 0, res.stdout || res.stderr);
    assert.equal(res.json?.ok, true);

    // Prepends Outcome/Run/Base and preserves draft body
    const finalHandover = fs.readFileSync(path.join(planDir, "handover.md"), "utf8");
    assert.equal(
      finalHandover,
      `Outcome: closed\nRun: ${started.json.runId}\nBase: ${baseSha}\n\n${draft}`
    );

    // TC-03: close twice -> second E_NO_RUN
    const second = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(second.status, 2);
    assert.equal(second.json?.code, "E_NO_RUN");
  });

  test("AC-8 / TC-06: handover write failure before archive returns E_ARCHIVE_FAILED and leaves draft untouched", async (t) => {
    const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0);
    const tok = started.json.token;
    const paths = resolveRun(repoRoot);
    seedClosable(repoRoot, tok);

    const handoverPath = path.join(planDir, "handover.md");
    const originalDraft = "## Pitfalls & Lessons\n- keep me intact\nLessons: none — test\n";
    fs.writeFileSync(handoverPath, originalDraft, "utf8");

    const failingFs = {
      ...fs,
      writeFileSync() {
        const err = new Error("EACCES: write blocked");
        err.code = "EACCES";
        throw err;
      }
    };

    const res = await closeCmd.run(["--token", tok, "--json"], makeCmdCtx(repoRoot, { fs: failingFs }));
    assert.equal(res.exitCode, 2);
    assert.equal(res.result?.code, "E_ARCHIVE_FAILED");
    assert.equal(res.result?.details?.reason, "handover write failed");
    assert.equal(res.result?.details?.archived, undefined);
    assert.equal(fs.existsSync(paths.currentDir), true);
    assert.equal(fs.readFileSync(handoverPath, "utf8"), originalDraft, "draft handover must remain untouched");
  });

  test("AC-8: pre-existing closed handover refuses E_ARCHIVE_FAILED (handover exists) after failure list", (t) => {
    const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0);
    const tok = started.json.token;
    const paths = resolveRun(repoRoot);
    seedClosable(repoRoot, tok);
    const revBefore = readRun(paths).run.rev;

    fs.writeFileSync(
      path.join(planDir, "handover.md"),
      "Outcome: closed\r\n## Pitfalls & Lessons\r\n- done\r\nLessons: none — x\r\n",
      "utf8"
    );

    const res = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(res.status, 2);
    assert.equal(res.json?.code, "E_ARCHIVE_FAILED");
    assert.equal(res.json?.details?.reason, "handover exists");
    assert.equal(fs.existsSync(paths.currentDir), true);
    assert.equal(readRun(paths).run.rev, revBefore);
  });
});
