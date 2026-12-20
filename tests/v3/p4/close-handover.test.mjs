import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as closeCmd from "../../../scripts/lib/cmd/close.mjs";
import { MAX_FILE_BYTES } from "../../../scripts/lib/cmd/common.mjs";
import { head } from "../../../scripts/lib/git.mjs";
import { readRun, resolveRun } from "../../../scripts/lib/run.mjs";
import {
  makeCmdCtx,
  makeTempDir,
  makeTestFirstRepo,
  runSwarmCli,
  seedClosable,
  toPosix
} from "../helpers.mjs";

describe("P4 AC-8 / TC-09: close handover atomic pre-write, 1 MB final cap, and deleted docs/LESSONS.md", () => {
  test("AC-8 / TC-09: tmp handover write failure before archive leaves current/ and draft intact, and retry close succeeds", async (t) => {
    const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const tok = started.json.token;
    const paths = resolveRun(repoRoot);
    seedClosable(repoRoot, tok);

    const handoverPath = path.join(planDir, "handover.md");
    const originalDraft = "## Pitfalls & Lessons\n- keep draft intact\nLessons: none — retry test\n";
    fs.writeFileSync(handoverPath, originalDraft, "utf8");

    const failingFs = {
      ...fs,
      writeFileSync() {
        const err = new Error("ENOSPC: write blocked");
        err.code = "ENOSPC";
        throw err;
      },
      writeSync() {
        const err = new Error("ENOSPC: write blocked");
        err.code = "ENOSPC";
        throw err;
      }
    };

    const res = await closeCmd.run(["--token", tok, "--json"], makeCmdCtx(repoRoot, { fs: failingFs }));
    assert.equal(res.exitCode, 2);
    assert.equal(res.result?.code, "E_ARCHIVE_FAILED");
    assert.equal(res.result?.details?.reason, "handover write failed");
    assert.equal(res.result?.details?.archived, undefined);
    assert.equal(fs.existsSync(paths.currentDir), true, "current/ must remain intact when tmp write fails");
    assert.equal(fs.readFileSync(handoverPath, "utf8"), originalDraft, "draft handover must remain untouched");
    const leftoverTmps = fs.readdirSync(planDir).filter((n) => n.startsWith(".handover.md.tmp-"));
    assert.deepEqual(leftoverTmps, [], "no leftover tmp handover files after failed write");

    // Second close succeeds cleanly
    const retry = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(retry.status, 0, retry.stdout || retry.stderr);
    assert.equal(retry.json?.ok, true);
    assert.equal(fs.existsSync(paths.currentDir), false);
    assert.ok(fs.readFileSync(handoverPath, "utf8").startsWith("Outcome: closed\n"));
  });

  test("AC-8 / TC-09: archiveRun rename failure removes pre-written .handover.md.tmp-* and rethrows E_ARCHIVE_FAILED", async (t) => {
    const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const tok = started.json.token;
    const paths = resolveRun(repoRoot);
    seedClosable(repoRoot, tok);

    const handoverPath = path.join(planDir, "handover.md");
    const originalDraft = "## Pitfalls & Lessons\n- archive fail\nLessons: none — archive fail\n";
    fs.writeFileSync(handoverPath, originalDraft, "utf8");

    const failArchiveFs = {
      ...fs,
      renameSync(src, dest) {
        if (path.resolve(dest) !== path.resolve(handoverPath)) {
          const err = new Error("EXDEV: archive rename failed");
          err.code = "EXDEV";
          throw err;
        }
        return fs.renameSync(src, dest);
      }
    };

    const res = await closeCmd.run(["--token", tok, "--json"], makeCmdCtx(repoRoot, { fs: failArchiveFs }));
    assert.equal(res.exitCode, 2);
    assert.equal(res.result?.code, "E_ARCHIVE_FAILED");
    assert.equal(fs.existsSync(paths.currentDir), true, "current/ must remain when archive fails");
    assert.equal(fs.readFileSync(handoverPath, "utf8"), originalDraft, "draft handover must remain untouched");
    const leftoverTmps = fs.readdirSync(planDir).filter((n) => n.startsWith(".handover.md.tmp-"));
    assert.deepEqual(leftoverTmps, [], "tmp handover file must be removed when archiveRun fails");
  });

  test("AC-8 / TC-09: final handover rename failure after archive reports details.archived and details.pending starting with Outcome: closed", async (t) => {
    const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t);
    const baseSha = head(repoRoot);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const tok = started.json.token;
    const paths = resolveRun(repoRoot);
    seedClosable(repoRoot, tok);

    const handoverPath = path.join(planDir, "handover.md");
    const originalDraft = "## Pitfalls & Lessons\n- recovery\nLessons: none — rename fail\n";
    fs.writeFileSync(handoverPath, originalDraft, "utf8");

    const failHandoverRenameFs = {
      ...fs,
      renameSync(src, dest) {
        if (path.resolve(dest) === path.resolve(handoverPath)) {
          const err = new Error("EACCES: handover rename blocked");
          err.code = "EACCES";
          throw err;
        }
        return fs.renameSync(src, dest);
      }
    };

    const res = await closeCmd.run(
      ["--token", tok, "--json"],
      makeCmdCtx(repoRoot, { fs: failHandoverRenameFs })
    );
    assert.equal(res.exitCode, 2);
    assert.equal(res.result?.code, "E_ARCHIVE_FAILED");
    assert.equal(res.result?.details?.reason, "handover write failed");
    assert.equal(typeof res.result?.details?.archived, "string");
    assert.ok(res.result.details.archived.length > 0);
    assert.equal(typeof res.result?.details?.pending, "string");
    assert.ok(res.result.details.pending.length > 0);
    assert.equal(path.isAbsolute(res.result.details.pending), false, "details.pending must be repo-relative");

    assert.equal(fs.existsSync(paths.currentDir), false, "current/ was archived");
    assert.equal(fs.existsSync(path.join(repoRoot, res.result.details.archived, "run.json")), true);

    const pendingAbs = path.join(repoRoot, res.result.details.pending);
    assert.equal(fs.existsSync(pendingAbs), true, "pending tmp handover must be kept for recovery");
    const pendingText = fs.readFileSync(pendingAbs, "utf8");
    assert.equal(
      pendingText,
      `Outcome: closed\nRun: ${started.json.runId}\nBase: ${baseSha}\n\n${originalDraft}`
    );
    assert.equal(fs.readFileSync(handoverPath, "utf8"), originalDraft, "original draft untouched on rename fail");
  });

  test("AC-8 / TC-09: final handover of exact 1 MB closes and spec status reports CLOSED; 1 byte more -> E_NO_LESSONS (NO_HANDOVER)", (t) => {
    const { repoRoot, specDir, planDir, planRelDir } = makeTestFirstRepo(t, { withSpecJson: true });
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const tok = started.json.token;
    const paths = resolveRun(repoRoot);
    seedClosable(repoRoot, tok);

    const { run: runObj } = readRun(paths);
    const header = `Outcome: closed\nRun: ${runObj.runId}\nBase: ${runObj.base}\n\n`;
    const prefix = "## Pitfalls & Lessons\n- size boundary\nLessons: none — size check\n";
    const padBytes = MAX_FILE_BYTES - Buffer.byteLength(header, "utf8") - Buffer.byteLength(prefix, "utf8");
    assert.ok(padBytes > 0);

    const handoverPath = path.join(planDir, "handover.md");

    // 1 byte over MAX_FILE_BYTES (final UTF-8 size) while draft itself is < 1 MB -> NO_HANDOVER
    const overDraft = prefix + "a".repeat(padBytes + 1);
    assert.ok(Buffer.byteLength(overDraft, "utf8") < MAX_FILE_BYTES);
    assert.equal(Buffer.byteLength(header + overDraft, "utf8"), MAX_FILE_BYTES + 1);
    fs.writeFileSync(handoverPath, overDraft, "utf8");

    const overRes = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(overRes.status, 2);
    assert.equal(overRes.json?.code, "E_NO_LESSONS");
    assert.equal(overRes.json?.rule, "R-009");
    assert.ok(
      overRes.json?.details?.failures?.some(
        (f) => f.code === "E_NO_LESSONS" && f.rule === "R-009" && f.reason === "NO_HANDOVER"
      ),
      `expected NO_HANDOVER for final size MAX_FILE_BYTES+1, got ${JSON.stringify(overRes.json)}`
    );
    assert.equal(fs.existsSync(paths.currentDir), true);

    // Exactly MAX_FILE_BYTES -> closes and spec status reports CLOSED
    const exactDraft = prefix + "a".repeat(padBytes);
    assert.equal(Buffer.byteLength(header + exactDraft, "utf8"), MAX_FILE_BYTES);
    fs.writeFileSync(handoverPath, exactDraft, "utf8");

    const okRes = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(okRes.status, 0, okRes.stdout || okRes.stderr);
    assert.equal(okRes.json?.ok, true);
    assert.equal(fs.statSync(handoverPath).size, MAX_FILE_BYTES);

    const specRel = toPosix(path.relative(repoRoot, specDir));
    const statusRes = runSwarmCli(["spec", "status", specRel, "--json"], { cwd: repoRoot });
    assert.equal(statusRes.status, 0, statusRes.stdout || statusRes.stderr);
    assert.equal(statusRes.json?.plans?.find((p) => p.id === "01-demo")?.status, "CLOSED");
  });

  test("AC-8 / TC-09: deleted (or symlinked) docs/LESSONS.md fails with NO_LESSONS_CHANGE unless Lessons: none line is present", (t) => {
    const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t, {
      extraFiles: { "docs/LESSONS.md": "# Lessons\n- existing\n" }
    });
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
    const tok = started.json.token;
    seedClosable(repoRoot, tok);

    const handoverPath = path.join(planDir, "handover.md");
    const lessonsPath = path.join(repoRoot, "docs", "LESSONS.md");
    fs.writeFileSync(handoverPath, "## Pitfalls & Lessons\n- deleted lessons\n", "utf8");
    fs.unlinkSync(lessonsPath);

    // Deleted docs/LESSONS.md without Lessons: none -> NO_LESSONS_CHANGE
    const delRes = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(delRes.status, 2);
    assert.equal(delRes.json?.code, "E_NO_LESSONS");
    assert.equal(delRes.json?.rule, "R-009");
    assert.ok(
      delRes.json?.details?.failures?.some(
        (f) => f.code === "E_NO_LESSONS" && f.rule === "R-009" && f.reason === "NO_LESSONS_CHANGE"
      ),
      `expected NO_LESSONS_CHANGE when docs/LESSONS.md deleted, got ${JSON.stringify(delRes.json)}`
    );

    // Symlinked docs/LESSONS.md (not regular file) -> NO_LESSONS_CHANGE (POSIX)
    if (process.platform !== "win32") {
      const extLessons = path.join(makeTempDir(t, "swarm-p4-lessons-"), "LESSONS.md");
      fs.writeFileSync(extLessons, "# External\n", "utf8");
      fs.symlinkSync(extLessons, lessonsPath);
      const symRes = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
      assert.equal(symRes.status, 2);
      assert.equal(symRes.json?.code, "E_NO_LESSONS");
      assert.ok(
        symRes.json?.details?.failures?.some(
          (f) => f.code === "E_NO_LESSONS" && f.reason === "NO_LESSONS_CHANGE"
        )
      );
      fs.unlinkSync(lessonsPath);
    }

    // With Lessons: none — <reason>, close succeeds even while docs/LESSONS.md is deleted
    fs.writeFileSync(
      handoverPath,
      "## Pitfalls & Lessons\n- deleted lessons\nLessons: none — retired lessons file\n",
      "utf8"
    );
    const okRes = runSwarmCli(["close", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(okRes.status, 0, okRes.stdout || okRes.stderr);
    assert.equal(okRes.json?.ok, true);
  });
});
