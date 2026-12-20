import { describe, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MAX_FILE_BYTES, SwarmError, hashToken } from "../../scripts/lib/cmd/common.mjs";
import { contentFp, head, listFiles, planFp } from "../../scripts/lib/git.mjs";
import { withRunLock } from "../../scripts/lib/lock.mjs";
import { archiveRun, createRun, readRun, resolveRun, writeRun } from "../../scripts/lib/run.mjs";
import {
  REPO_ROOT,
  getDeadPid,
  makeTempDir,
  makeTempRepo,
  makeTestFirstRepo,
  runSwarmCli,
  seedClosable
} from "./helpers.mjs";

function makeValidRun(repoRoot, planRelDir, token = "a".repeat(64), overrides = {}) {
  return {
    schema: "d3n-swarm/run@1",
    rev: 1,
    runId: "01-demo-20261220T120000Z",
    specId: "2026-12-20-demo",
    planId: "01-demo",
    planDir: planRelDir,
    planFp: `sha256:${"1".repeat(64)}`,
    base: head(repoRoot),
    branch: "feat/test",
    status: "ACTIVE",
    owner: {
      harness: "claude",
      tokenHash: hashToken(token),
      since: "2026-12-20T12:00:00Z"
    },
    createdAt: "2026-12-20T12:00:00Z",
    tasks: [
      {
        id: "t-1",
        role: "code-agent",
        globs: ["src/**"],
        weight: "normal",
        deps: [],
        state: "pending",
        attempts: 0,
        quotaRetries: 0,
        model: null,
        history: []
      }
    ],
    reviews: {},
    amendments: [],
    requiredReviews: ["spec", "quality"],
    verifyCmd: ["npm", "test"],
    ...overrides
  };
}

describe("AC-3 / TC-02, TC-03, TC-05, TC-06: state, lock, archive, and fingerprints", () => {
  test("TC-02: run.json exact 1,048,576 bytes accepted; 1,048,577 bytes -> E_STATE_CORRUPT", (t) => {
    const { repoRoot, planRelDir } = makeTempRepo(t);
    const paths = resolveRun(repoRoot);
    const run = makeValidRun(repoRoot, planRelDir);
    createRun(paths, run, { planJson: "{}", planMd: "", contracts: {} });

    const baseJson = JSON.stringify(run);
    const baseLen = Buffer.byteLength(baseJson, "utf8");
    assert.ok(baseLen < MAX_FILE_BYTES);

    const exact = baseJson + " ".repeat(MAX_FILE_BYTES - baseLen);
    assert.equal(Buffer.byteLength(exact, "utf8"), 1048576);
    fs.writeFileSync(paths.runFile, exact, "utf8");
    const readOk = readRun(paths);
    assert.equal(readOk.run.runId, run.runId);

    fs.writeFileSync(paths.runFile, `${exact} `, "utf8");
    assert.equal(fs.statSync(paths.runFile).size, 1048577);
    assert.throws(
      () => readRun(paths),
      (err) => err instanceof SwarmError && err.code === "E_STATE_CORRUPT"
    );
  });

  test("TC-02 & TC-03: writeRun bumps rev 1->2 and rejects stale expectedRev with E_STALE_REV", (t) => {
    const { repoRoot, planRelDir } = makeTempRepo(t);
    const paths = resolveRun(repoRoot);
    const run = makeValidRun(repoRoot, planRelDir);
    createRun(paths, run, { planJson: "{}", planMd: "", contracts: {} });

    const first = writeRun(paths, { ...run, status: "PAUSED" }, 1);
    assert.equal(first.run.rev, 2);
    assert.equal(readRun(paths).run.rev, 2);
    assert.equal(readRun(paths).run.status, "PAUSED");

    assert.throws(
      () => writeRun(paths, { ...run, status: "ACTIVE" }, 1),
      (err) => err instanceof SwarmError && err.code === "E_STALE_REV"
    );
  });

  test("TC-06: stray run.json.tmp-* crash artifact does not affect readRun", (t) => {
    const { repoRoot, planRelDir } = makeTempRepo(t);
    const paths = resolveRun(repoRoot);
    const run = makeValidRun(repoRoot, planRelDir);
    createRun(paths, run, { planJson: "{}", planMd: "", contracts: {} });

    fs.writeFileSync(path.join(paths.currentDir, "run.json.tmp-99999-deadbeef"), "{truncated", "utf8");
    const loaded = readRun(paths);
    assert.equal(loaded.run.runId, run.runId);
    assert.equal(loaded.run.rev, 1);
  });

  test("TC-05 / AC-3: symlinked run.json throws E_STATE_CORRUPT", (t) => {
    const { repoRoot, planRelDir } = makeTempRepo(t);
    const paths = resolveRun(repoRoot);
    const run = makeValidRun(repoRoot, planRelDir);
    createRun(paths, run, { planJson: "{}", planMd: "", contracts: {} });

    const externalTarget = path.join(makeTempDir(t, "swarm-sym-"), "real-run.json");
    fs.copyFileSync(paths.runFile, externalTarget);
    fs.unlinkSync(paths.runFile);
    fs.symlinkSync(externalTarget, paths.runFile);

    assert.throws(
      () => readRun(paths),
      (err) => err instanceof SwarmError && err.code === "E_STATE_CORRUPT"
    );
  });

  test("TC-03 / AC-3: live-pid lock fails fast with E_LOCK_BUSY (CLI exit 73); dead-pid lock on same host reclaimed", (t) => {
    const { repoRoot, planDir, planRelDir } = makeTestFirstRepo(t);
    const token = "c".repeat(64);
    const paths = resolveRun(repoRoot);
    const run = makeValidRun(repoRoot, planRelDir, token, {
      planFp: planFp(planDir, []),
      verifyCmd: [process.execPath, "--test"],
      tasks: [
        {
          id: "t-test",
          role: "test-agent",
          globs: ["tests/**"],
          weight: "normal",
          deps: [],
          state: "pending",
          attempts: 0,
          quotaRetries: 0,
          model: null,
          history: []
        },
        {
          id: "t-1",
          role: "code-agent",
          globs: ["src/**"],
          weight: "normal",
          deps: ["t-test"],
          state: "pending",
          attempts: 0,
          quotaRetries: 0,
          model: null,
          history: []
        }
      ]
    });
    createRun(paths, run, {
      planJson: fs.readFileSync(path.join(planDir, "plan.json"), "utf8"),
      planMd: fs.readFileSync(path.join(planDir, "plan.md"), "utf8"),
      contracts: {},
      planFp: run.planFp
    });
    seedClosable(repoRoot, token);

    fs.writeFileSync(
      paths.lockFile,
      JSON.stringify({ pid: process.pid, host: os.hostname(), token: "live-lock", at: new Date().toISOString() }),
      "utf8"
    );

    assert.throws(
      () => withRunLock(paths, () => "nope"),
      (err) => err instanceof SwarmError && err.code === "E_LOCK_BUSY"
    );

    const cliRes = runSwarmCli(["close", "--token", token, "--json"], { cwd: repoRoot });
    assert.equal(cliRes.status, 73, `expected exit 73 on live lock, got ${cliRes.status}: ${cliRes.stdout} ${cliRes.stderr}`);
    assert.equal(cliRes.json?.ok, false);
    assert.equal(cliRes.json?.code, "E_LOCK_BUSY");

    // Different host must NOT be reclaimed even if pid is dead
    const deadPid = getDeadPid();
    fs.writeFileSync(
      paths.lockFile,
      JSON.stringify({ pid: deadPid, host: `${os.hostname()}-other`, token: "other-host", at: new Date().toISOString() }),
      "utf8"
    );
    assert.throws(
      () => withRunLock(paths, () => "nope"),
      (err) => err instanceof SwarmError && err.code === "E_LOCK_BUSY"
    );

    // Same host + dead pid -> reclaimed
    fs.writeFileSync(
      paths.lockFile,
      JSON.stringify({ pid: deadPid, host: os.hostname(), token: "dead-lock", at: new Date().toISOString() }),
      "utf8"
    );
    const reclaimed = withRunLock(paths, () => "reclaimed-ok");
    assert.equal(reclaimed, "reclaimed-ok");
    assert.equal(fs.existsSync(paths.lockFile), false);
  });

  test("TC-03: duplicate createRun throws E_RUN_EXISTS and leaves no .current-tmp-* dir behind", (t) => {
    const { repoRoot, planRelDir } = makeTempRepo(t);
    const paths = resolveRun(repoRoot);
    const run = makeValidRun(repoRoot, planRelDir);

    // Pre-seed a stale tmp dir with a dead pid to confirm cleanup
    fs.mkdirSync(paths.swarmDir, { recursive: true });
    const staleTmp = path.join(paths.swarmDir, `.current-tmp-${getDeadPid()}-abcdef01`);
    fs.mkdirSync(staleTmp);

    createRun(paths, run, { planJson: "{}", planMd: "", contracts: {} });
    assert.equal(fs.existsSync(staleTmp), false, "stale dead-pid tmp dir should be cleaned up");

    assert.throws(
      () => createRun(paths, run, { planJson: "{}", planMd: "", contracts: {} }),
      (err) => err instanceof SwarmError && err.code === "E_RUN_EXISTS"
    );

    const leftovers = fs.readdirSync(paths.swarmDir).filter((n) => n.startsWith(".current-tmp-"));
    assert.deepEqual(leftovers, []);
  });

  test("TC-06 / AC-7: archiveRun with injected EXDEV throws E_ARCHIVE_FAILED and leaves currentDir intact", (t) => {
    const { repoRoot, planRelDir } = makeTempRepo(t);
    const paths = resolveRun(repoRoot);
    const run = makeValidRun(repoRoot, planRelDir);
    createRun(paths, run, { planJson: "{}", planMd: "", contracts: {} });

    const exdevRename = () => {
      const err = new Error("EXDEV: cross-device link not permitted");
      err.code = "EXDEV";
      throw err;
    };

    assert.throws(
      () =>
        archiveRun(paths, {
          outcome: "aborted",
          specId: run.specId,
          runId: run.runId,
          renameSync: exdevRename,
          bundleRoot: REPO_ROOT
        }),
      (err) => err instanceof SwarmError && err.code === "E_ARCHIVE_FAILED"
    );

    assert.equal(fs.existsSync(paths.currentDir), true);
    assert.equal(readRun(paths).run.runId, run.runId);
    assert.equal(fs.existsSync(path.join(paths.archiveDir, run.specId, run.runId)), false);
    assert.equal(fs.existsSync(paths.archiveDir), false, "archiveDir must not be left behind on EXDEV");
  });

  test("R-030/R-031: withRunLock, writeRun, and archiveRun refuse E_NO_RUN without creating phantom currentDir", (t) => {
    const { repoRoot, planRelDir } = makeTempRepo(t);
    const paths = resolveRun(repoRoot);
    const run = makeValidRun(repoRoot, planRelDir);
    createRun(paths, run, { planJson: "{}", planMd: "", contracts: {} });

    archiveRun(paths, {
      outcome: "closed",
      specId: run.specId,
      runId: run.runId,
      expectedRev: 1,
      bundleRoot: REPO_ROOT
    });
    assert.equal(fs.existsSync(paths.currentDir), false);

    assert.throws(
      () => withRunLock(paths, () => "should-not-run"),
      (err) => err instanceof SwarmError && err.code === "E_NO_RUN"
    );
    assert.equal(fs.existsSync(paths.currentDir), false, "withRunLock must not create phantom currentDir");

    assert.throws(
      () => writeRun(paths, run, 1),
      (err) => err instanceof SwarmError && err.code === "E_NO_RUN"
    );
    assert.equal(fs.existsSync(paths.currentDir), false, "writeRun must not create phantom currentDir");

    assert.throws(
      () =>
        archiveRun(paths, {
          outcome: "aborted",
          specId: run.specId,
          runId: run.runId,
          expectedRev: 1,
          bundleRoot: REPO_ROOT
        }),
      (err) => err instanceof SwarmError && err.code === "E_NO_RUN"
    );
    assert.equal(fs.existsSync(paths.currentDir), false, "archiveRun must not create phantom currentDir");
  });

  test("AC-5/AC-6: archiveRun enforces expectedRev, runId, and check callback under lock", (t) => {
    const { repoRoot, planRelDir } = makeTempRepo(t);
    const paths = resolveRun(repoRoot);
    const run = makeValidRun(repoRoot, planRelDir);
    createRun(paths, run, { planJson: "{}", planMd: "", contracts: {} });

    // Simulate interleaved resume/pause/takeover bumping rev from 1 to 2
    writeRun(paths, { ...run, status: "PAUSED" }, 1);
    assert.equal(readRun(paths).run.rev, 2);

    // Stale expectedRev -> E_STALE_REV and currentDir stays intact at rev 2
    assert.throws(
      () =>
        archiveRun(paths, {
          outcome: "closed",
          specId: run.specId,
          runId: run.runId,
          expectedRev: 1,
          bundleRoot: REPO_ROOT
        }),
      (err) => err instanceof SwarmError && err.code === "E_STALE_REV"
    );
    assert.equal(fs.existsSync(paths.currentDir), true);
    assert.equal(readRun(paths).run.rev, 2);

    // Mismatched runId -> E_STALE_REV and currentDir stays intact
    assert.throws(
      () =>
        archiveRun(paths, {
          outcome: "closed",
          specId: run.specId,
          runId: "01-demo-20990101T000000Z",
          expectedRev: 2,
          bundleRoot: REPO_ROOT
        }),
      (err) => err instanceof SwarmError && err.code === "E_STALE_REV"
    );
    assert.equal(fs.existsSync(paths.currentDir), true);
    assert.equal(readRun(paths).run.rev, 2);

    // Failing check callback (e.g. E_NOT_OWNER) -> rethrows and leaves currentDir intact
    assert.throws(
      () =>
        archiveRun(paths, {
          outcome: "closed",
          specId: run.specId,
          runId: run.runId,
          expectedRev: 2,
          check: () => {
            throw new SwarmError("E_NOT_OWNER", {}, "token rotated");
          },
          bundleRoot: REPO_ROOT
        }),
      (err) => err instanceof SwarmError && err.code === "E_NOT_OWNER"
    );
    assert.equal(fs.existsSync(paths.currentDir), true);
    assert.equal(readRun(paths).run.rev, 2);
  });

  test("C-03: contentFp hashes sorted non-excluded files and ignores swarmDir and specDir", (t) => {
    const { repoRoot, specDir } = makeTempRepo(t);
    const paths = resolveRun(repoRoot);

    const fp1 = contentFp(repoRoot, { excludeDirs: [paths.swarmDir, specDir] });
    assert.match(fp1, /^sha256:[0-9a-f]{64}$/);

    // Verify exact C-03 formula on current files
    const relSpec = path.relative(repoRoot, specDir).split(path.sep).join("/");
    const files = listFiles(repoRoot).filter(
      (p) => p !== ".swarm" && !p.startsWith(".swarm/") && p !== relSpec && !p.startsWith(`${relSpec}/`)
    );
    const expectedHash = crypto.createHash("sha256");
    for (const p of files) {
      const fileHex = crypto.createHash("sha256").update(fs.readFileSync(path.join(repoRoot, p))).digest("hex");
      expectedHash.update(`${p}\0${fileHex}\n`, "utf8");
    }
    assert.equal(fp1, `sha256:${expectedHash.digest("hex")}`);

    // Changes inside swarmDir or specDir do not change contentFp
    fs.mkdirSync(paths.swarmDir, { recursive: true });
    fs.writeFileSync(path.join(paths.swarmDir, "scratch.txt"), "ignored\n", "utf8");
    fs.writeFileSync(path.join(specDir, "notes.md"), "spec note\n", "utf8");
    const fp2 = contentFp(repoRoot, { excludeDirs: [paths.swarmDir, specDir] });
    assert.equal(fp2, fp1);

    // Modifying a tracked file changes contentFp
    fs.writeFileSync(path.join(repoRoot, "src", "app.js"), "export const version = 2;\n", "utf8");
    const fp3 = contentFp(repoRoot, { excludeDirs: [paths.swarmDir, specDir] });
    assert.notEqual(fp3, fp1);
  });

  test("C-03: planFp normalizes CRLF to LF and rejects contract paths escaping spec dir", (t) => {
    const { planDir, specDir } = makeTempRepo(t, {
      contracts: {
        "contracts/a.txt": "line1\nline2\n",
        "contracts/b.txt": "beta\n"
      }
    });

    const fpLf = planFp(planDir, ["contracts/b.txt", "contracts/a.txt"]);
    const fpSorted = planFp(planDir, ["contracts/a.txt", "contracts/b.txt"]);
    assert.match(fpLf, /^sha256:[0-9a-f]{64}$/);
    assert.equal(fpLf, fpSorted, "contract ordering must be canonical");

    // Rewrite plan.json, plan.md, and contract with CRLF -> identical planFp
    for (const p of [
      path.join(planDir, "plan.json"),
      path.join(planDir, "plan.md"),
      path.join(specDir, "contracts", "a.txt")
    ]) {
      const content = fs.readFileSync(p, "utf8").replace(/\n/g, "\r\n");
      fs.writeFileSync(p, content, "utf8");
    }
    const fpCrlf = planFp(planDir, ["contracts/a.txt", "contracts/b.txt"]);
    assert.equal(fpCrlf, fpLf, "CRLF must normalize to LF in planFp");

    // Changing contract content changes planFp
    fs.writeFileSync(path.join(specDir, "contracts", "a.txt"), "line1\nline2-changed\n", "utf8");
    assert.notEqual(planFp(planDir, ["contracts/a.txt", "contracts/b.txt"]), fpLf);

    // Escaping spec dir -> E_PLAN_INVALID
    assert.throws(
      () => planFp(planDir, ["../../../README.md"]),
      (err) => err instanceof SwarmError && err.code === "E_PLAN_INVALID"
    );
  });

  test("regression: archiveRun({ corrupt: true }) refuses valid run with E_STALE_REV and leaves currentDir intact", (t) => {
    const { repoRoot, planRelDir } = makeTempRepo(t);
    const paths = resolveRun(repoRoot);
    const run = makeValidRun(repoRoot, planRelDir);
    createRun(paths, run, { planJson: "{}", planMd: "", contracts: {} });

    assert.throws(
      () => archiveRun(paths, { corrupt: true, bundleRoot: REPO_ROOT }),
      (err) => err instanceof SwarmError && err.code === "E_STALE_REV"
    );

    assert.equal(fs.existsSync(paths.currentDir), true);
    assert.equal(readRun(paths).run.runId, run.runId);
    assert.equal(fs.existsSync(path.join(paths.archiveDir, "_corrupt")), false);
  });

  test("regression: withRunLock leaves no .tmp-* lock artifacts in currentDir after success", (t) => {
    const { repoRoot, planRelDir } = makeTempRepo(t);
    const paths = resolveRun(repoRoot);
    const run = makeValidRun(repoRoot, planRelDir);
    createRun(paths, run, { planJson: "{}", planMd: "", contracts: {} });

    const res = withRunLock(paths, () => "locked-ok");
    assert.equal(res, "locked-ok");
    assert.equal(fs.existsSync(paths.lockFile), false);

    const tmpArtifacts = fs.readdirSync(paths.currentDir).filter((name) => name.includes(".tmp-"));
    assert.deepEqual(tmpArtifacts, []);
  });
});
