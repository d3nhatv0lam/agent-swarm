import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as abortCmd from "../../scripts/lib/cmd/abort.mjs";
import * as amendCmd from "../../scripts/lib/cmd/amend.mjs";
import { RULE_OF, SwarmError } from "../../scripts/lib/cmd/common.mjs";
import * as ownerCmd from "../../scripts/lib/cmd/owner.mjs";
import { withRunLock } from "../../scripts/lib/lock.mjs";
import { loadModels } from "../../scripts/lib/models.mjs";
import { readRun, resolveRun } from "../../scripts/lib/run.mjs";
import { decide } from "../../scripts/lib/run-hook.mjs";
import {
  REPO_ROOT,
  getDeadPid,
  makeCmdCtx,
  makeMockIo,
  makePlanObject,
  makeTempDir,
  makeTempRepo,
  makeTestFirstRepo,
  runSwarmCli,
  seedGreen,
  seedRed
} from "./helpers.mjs";

describe("AC-10 / TC-08: Plan 02 failure recovery scenarios (a)–(j)", () => {
  test("AC-10(a): worker dies mid-edit -> stays running, resume lists it, task done still gates diff", (t) => {
    const { repoRoot, planRelDir } = makeTestFirstRepo(t);
    const models = loadModels(REPO_ROOT);
    const m = models.weights.normal[0].model;

    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);

    seedRed(repoRoot, started.json.token);
    const tStart = runSwarmCli(
      ["task", "start", "t-1", "--model", m, "--token", started.json.token, "--json"],
      { cwd: repoRoot }
    );
    assert.equal(tStart.status, 0, tStart.stdout || tStart.stderr);

    // Worker writes one in-scope file and one out-of-scope file, then crashes
    fs.writeFileSync(path.join(repoRoot, "src", "work.js"), "export const x = 1;\n", "utf8");
    fs.writeFileSync(path.join(repoRoot, "stray.txt"), "oops\n", "utf8");

    const resumed = runSwarmCli(["resume", "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(resumed.status, 0, resumed.stdout || resumed.stderr);
    assert.deepEqual(resumed.json.running, ["t-1"]);

    const paths = resolveRun(repoRoot);
    assert.equal(readRun(paths).run.tasks.find((x) => x.id === "t-1").state, "running");

    // task done with new token still gates diff and rejects stray.txt
    const badDone = runSwarmCli(["task", "done", "t-1", "--token", resumed.json.token, "--json"], {
      cwd: repoRoot
    });
    assert.equal(badDone.status, 2);
    assert.equal(badDone.json.code, "E_OUT_OF_SCOPE");
    assert.deepEqual(badDone.json.details.paths, [{ path: "stray.txt", reason: "unowned" }]);

    // After removing stray, task done succeeds and records src/work.js
    fs.unlinkSync(path.join(repoRoot, "stray.txt"));
    seedGreen(repoRoot, resumed.json.token);
    const okDone = runSwarmCli(["task", "done", "t-1", "--token", resumed.json.token, "--json"], {
      cwd: repoRoot
    });
    assert.equal(okDone.status, 0, okDone.stdout || okDone.stderr);
    assert.equal(okDone.json.ok, true);
    assert.equal(okDone.json.files, 2);
    const after = readRun(paths).run.tasks.find((x) => x.id === "t-1");
    assert.equal(after.state, "done");
    assert.match(after.files["src/work.js"], /^sha256:[0-9a-f]{64}$/);
  });

  test("AC-10(b): quota fallback -> task fail --exit quota then task start next model keeps attempts=0, quotaRetries=1", (t) => {
    const { repoRoot, planRelDir } = makeTestFirstRepo(t);
    const models = loadModels(REPO_ROOT);
    assert.ok(models.weights.normal.length >= 2, "normal weight must have at least 2 models");
    const m1 = models.weights.normal[0].model;
    const m2 = models.weights.normal[1].model;

    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0);
    const tok = started.json.token;

    seedRed(repoRoot, tok);
    const s1 = runSwarmCli(["task", "start", "t-1", "--model", m1, "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(s1.status, 0);

    const f1 = runSwarmCli(["task", "fail", "t-1", "--exit", "quota", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(f1.status, 0, f1.stdout || f1.stderr);
    assert.equal(f1.json.ok, true);
    assert.equal(f1.json.state, "failed");
    assert.equal(f1.json.attempts, 0);
    assert.equal(f1.json.quotaRetries, 1);

    const s2 = runSwarmCli(["task", "start", "t-1", "--model", m2, "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(s2.status, 0, s2.stdout || s2.stderr);

    const task = readRun(resolveRun(repoRoot)).run.tasks.find((x) => x.id === "t-1");
    assert.equal(task.state, "running");
    assert.equal(task.model, m2);
    assert.equal(task.attempts, 0);
    assert.equal(task.quotaRetries, 1);
  });

  test("AC-10(c): human takeover --as agy invalidates old token with E_NOT_OWNER", async (t) => {
    const { repoRoot, planRelDir } = makeTestFirstRepo(t);
    const models = loadModels(REPO_ROOT);
    const m = models.weights.normal[0].model;

    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0);
    const oldToken = started.json.token;

    const took = await ownerCmd.takeover(
      ["--as", "agy", "--json"],
      makeCmdCtx(repoRoot, { io: makeMockIo(["01-demo"]) })
    );
    assert.equal(took.exitCode, 0);
    assert.equal(took.result.ok, true);
    assert.equal(readRun(resolveRun(repoRoot)).run.owner.harness, "agy");

    const oldStart = runSwarmCli(["task", "start", "t-1", "--model", m, "--token", oldToken, "--json"], {
      cwd: repoRoot
    });
    assert.equal(oldStart.status, 2);
    assert.equal(oldStart.json.code, "E_NOT_OWNER");

    seedRed(repoRoot, took.result.token);
    const newStart = runSwarmCli(["task", "start", "t-1", "--model", m, "--token", took.result.token, "--json"], {
      cwd: repoRoot
    });
    assert.equal(newStart.status, 0, newStart.stdout || newStart.stderr);
  });

  test("AC-10(d) / TC-06: test file rewritten or reverted to base after done -> E_OUT_OF_SCOPE (done-task-changed)", (t) => {
    const plan = makePlanObject({
      id: "01-demo",
      tasks: [
        {
          id: "t-test",
          role: "test-agent",
          globs: ["tests/**"],
          weight: "normal",
          deps: [],
          acs: ["AC-1"]
        },
        {
          id: "t-code",
          role: "code-agent",
          globs: ["src/**"],
          weight: "normal",
          deps: ["t-test"],
          acs: ["AC-1"]
        }
      ]
    });
    const baseTestContent = "export const baseTest = 1;\n";
    const newTestContent = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'import { version } from "../src/app.js";',
      'test("AC-1: version is 2", () => { assert.equal(version, 2); });',
      ""
    ].join("\n");
    const { repoRoot, planRelDir } = makeTestFirstRepo(t, {
      plan,
      extraFiles: { "tests/base.test.mjs": baseTestContent }
    });
    const models = loadModels(REPO_ROOT);
    const m = models.weights.normal[0].model;

    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0);
    const tok = started.json.token;

    assert.equal(
      runSwarmCli(["task", "start", "t-test", "--model", m, "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );
    const newTestPath = path.join(repoRoot, "tests", "new.test.mjs");
    const baseTestPath = path.join(repoRoot, "tests", "base.test.mjs");
    fs.writeFileSync(newTestPath, newTestContent, "utf8");
    fs.writeFileSync(baseTestPath, "export const baseTest = 2;\n", "utf8");
    assert.equal(
      runSwarmCli(["task", "done", "t-test", "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );
    seedRed(repoRoot, tok);

    assert.equal(
      runSwarmCli(["task", "start", "t-code", "--model", m, "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );
    fs.writeFileSync(path.join(repoRoot, "src", "app.js"), "export const version = 2;\n", "utf8");

    // 1. Rewrite tests/new.test.mjs after t-test is done
    fs.writeFileSync(newTestPath, "export const v = 999;\n", "utf8");
    const tampered = runSwarmCli(["task", "done", "t-code", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(tampered.status, 2);
    assert.equal(tampered.json.code, "E_OUT_OF_SCOPE");
    assert.deepEqual(tampered.json.details.paths, [
      { path: "tests/new.test.mjs", reason: "done-task-changed" }
    ]);

    // Restore new.test.mjs, then revert base.test.mjs back to base commit content (TC-06: absent from git diff)
    fs.writeFileSync(newTestPath, newTestContent, "utf8");
    fs.writeFileSync(baseTestPath, baseTestContent, "utf8");
    const reverted = runSwarmCli(["task", "done", "t-code", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(reverted.status, 2);
    assert.equal(reverted.json.code, "E_OUT_OF_SCOPE");
    assert.deepEqual(reverted.json.details.paths, [
      { path: "tests/base.test.mjs", reason: "done-task-changed" }
    ]);
  });

  test("AC-10(e): two error fails -> blocked -> E_ATTEMPTS_EXHAUSTED -> plan amend --reset-task -> pending", async (t) => {
    const { repoRoot, planRelDir } = makeTestFirstRepo(t);
    const models = loadModels(REPO_ROOT);
    const m = models.weights.normal[0].model;

    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0);
    const tok = started.json.token;
    seedRed(repoRoot, tok);

    // Attempt 1 -> failed
    assert.equal(
      runSwarmCli(["task", "start", "t-1", "--model", m, "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );
    const f1 = runSwarmCli(["task", "fail", "t-1", "--exit", "error", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(f1.status, 0);
    assert.equal(f1.json.state, "failed");
    assert.equal(f1.json.attempts, 1);

    // Attempt 2 -> blocked
    assert.equal(
      runSwarmCli(["task", "start", "t-1", "--model", m, "--token", tok, "--json"], { cwd: repoRoot }).status,
      0
    );
    const f2 = runSwarmCli(["task", "fail", "t-1", "--exit", "error", "--token", tok, "--json"], { cwd: repoRoot });
    assert.equal(f2.status, 0);
    assert.equal(f2.json.state, "blocked");
    assert.equal(f2.json.attempts, 2);

    // task start on blocked -> E_ATTEMPTS_EXHAUSTED
    const blockedStart = runSwarmCli(["task", "start", "t-1", "--model", m, "--token", tok, "--json"], {
      cwd: repoRoot
    });
    assert.equal(blockedStart.status, 2);
    assert.equal(blockedStart.json.code, "E_ATTEMPTS_EXHAUSTED");
    assert.equal(blockedStart.json.rule, "R-040");

    // plan amend --reset-task t-1 -> pending, attempts 0, reset history event
    const amended = await amendCmd.amend(
      ["--reason", "reset blocked task", "--reset-task", "t-1", "--token", tok, "--json"],
      makeCmdCtx(repoRoot)
    );
    assert.equal(amended.exitCode, 0, JSON.stringify(amended));
    assert.equal(amended.result.ok, true);
    assert.deepEqual(amended.result.reset, ["t-1"]);

    const task = readRun(resolveRun(repoRoot)).run.tasks.find((x) => x.id === "t-1");
    assert.equal(task.state, "pending");
    assert.equal(task.attempts, 0);
    assert.equal(task.history.at(-1).event, "reset");

    seedRed(repoRoot, tok);
    const retryStart = runSwarmCli(["task", "start", "t-1", "--model", m, "--token", tok, "--json"], {
      cwd: repoRoot
    });
    assert.equal(retryStart.status, 0, retryStart.stdout || retryStart.stderr);
  });

  test("AC-10(f) / TC-03: agy PostToolUse(invoke_subagent) writes current/sessions.json, dedups, skips non-workers, and authorizes child Write", (t) => {
    const { repoRoot, planRelDir } = makeTestFirstRepo(t);
    const models = loadModels(REPO_ROOT);
    const m = models.weights.normal[0].model;

    const started = runSwarmCli(["start", planRelDir, "--as", "agy", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0);
    seedRed(repoRoot, started.json.token);
    assert.equal(
      runSwarmCli(["task", "start", "t-1", "--model", m, "--token", started.json.token, "--json"], { cwd: repoRoot })
        .status,
      0
    );

    const postEvent = (typeName, childId) =>
      JSON.stringify({
        hookEventName: "PostToolUse",
        conversationId: "root-agy-1",
        rootConversationId: "root-agy-1",
        cwd: repoRoot,
        workspacePaths: [repoRoot],
        toolCall: { name: "invoke_subagent", args: { TypeName: typeName } },
        result: { conversationId: childId }
      });

    // Record code-agent child twice (TC-03: duplicate keeps 1 entry)
    assert.equal(decide("agy", postEvent("code-agent", "child-1"), { env: {}, bundleRoot: REPO_ROOT }).verdict, "pass");
    const paths = resolveRun(repoRoot);
    const firstSnap = JSON.parse(fs.readFileSync(paths.sessionsFile, "utf8"));
    assert.equal(firstSnap.sessions["child-1"].role, "code-agent");
    assert.equal(firstSnap.sessions["child-1"].parentId, "root-agy-1");
    assert.equal(typeof firstSnap.sessions["child-1"].ts, "string");

    assert.equal(decide("agy", postEvent("code-agent", "child-1"), { env: {}, bundleRoot: REPO_ROOT }).verdict, "pass");
    const secondSnap = JSON.parse(fs.readFileSync(paths.sessionsFile, "utf8"));
    assert.deepEqual(Object.keys(secondSnap.sessions), ["child-1"]);
    assert.equal(secondSnap.sessions["child-1"].ts, firstSnap.sessions["child-1"].ts);

    // Non-worker roles (research, orchestrator) are skipped
    decide("agy", postEvent("research", "child-research"), { env: {}, bundleRoot: REPO_ROOT });
    decide("agy", postEvent("orchestrator", "child-orch"), { env: {}, bundleRoot: REPO_ROOT });
    const afterSkipped = JSON.parse(fs.readFileSync(paths.sessionsFile, "utf8"));
    assert.deepEqual(Object.keys(afterSkipped.sessions), ["child-1"]);

    // Child Write inside running code-agent glob passes
    const writeInScope = JSON.stringify({
      hookEventName: "PreToolUse",
      conversationId: "child-1",
      rootConversationId: "root-agy-1",
      cwd: repoRoot,
      workspacePaths: [repoRoot],
      toolCall: { name: "write_file", args: { Path: path.join(repoRoot, "src", "feat.js"), Content: "export const a = 1;\n" } }
    });
    const res = decide("agy", writeInScope, { env: {}, bundleRoot: REPO_ROOT });
    assert.notEqual(res.verdict, "deny", `mapped agy child write should pass: ${res.reason}`);
  });

  test("AC-10(g) / Contracts §8 D2: corrupt abort through symlinked .swarm/current archives link itself and leaves target untouched", async (t) => {
    const { repoRoot, planRelDir } = makeTempRepo(t);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0);

    const paths = resolveRun(repoRoot);
    const outsideDir = makeTempDir(t, "swarm-sym-target-");
    const validRunBytes = fs.readFileSync(paths.runFile);
    const lockBytes = Buffer.from(
      JSON.stringify({ pid: process.pid, host: os.hostname(), token: "ext-lock", at: "2026-12-20T12:00:00Z" }),
      "utf8"
    );
    fs.writeFileSync(path.join(outsideDir, "run.json"), validRunBytes);
    fs.writeFileSync(path.join(outsideDir, "run.lock"), lockBytes);

    // Replace real currentDir with a symlink pointing to outsideDir
    fs.rmSync(paths.currentDir, { recursive: true, force: true });
    fs.symlinkSync(outsideDir, paths.currentDir);

    const aborted = await abortCmd.abort(["--json"], makeCmdCtx(repoRoot, { io: makeMockIo(["abort"]) }));
    assert.equal(aborted.exitCode, 0, JSON.stringify(aborted));
    assert.equal(aborted.result.ok, true);
    assert.match(aborted.result.archived, /\/_corrupt\/\d{8}T\d{6}Z$/);

    const archivedPath = path.join(repoRoot, aborted.result.archived);
    assert.equal(fs.lstatSync(archivedPath).isSymbolicLink(), true, "archived entry must be the symlink itself");
    assert.equal(fs.existsSync(paths.currentDir), false);
    assert.deepEqual(fs.readFileSync(path.join(outsideDir, "run.json")), validRunBytes);
    assert.deepEqual(fs.readFileSync(path.join(outsideDir, "run.lock")), lockBytes);
  });

  test("AC-10(h) / Contracts §8 D3: lock reclaim race restores live holder, falls back on EPERM, and preserves .stale.* on failure", (t) => {
    const host = os.hostname();
    const deadPid = getDeadPid();

    // 1. Live holder restored via EPERM -> wx fallback
    {
      const dir = makeTempDir(t, "swarm-lock-race-1-");
      const currentDir = path.join(dir, ".swarm", "current");
      fs.mkdirSync(currentDir, { recursive: true });
      const lockFile = path.join(currentDir, "run.lock");
      fs.writeFileSync(lockFile, JSON.stringify({ pid: deadPid, host, token: "dead", at: "2026-12-20T12:00:00Z" }));
      const live = JSON.stringify({ pid: process.pid, host, token: "live-wx", at: "2026-12-20T12:00:01Z" });

      let raced = false;
      assert.throws(
        () =>
          withRunLock({ lockFile }, () => "no", {
            fs: {
              renameSync(src, dst) {
                if (!raced && src === lockFile) {
                  raced = true;
                  fs.writeFileSync(lockFile, live);
                }
                return fs.renameSync(src, dst);
              },
              linkSync() {
                const e = new Error("EPERM");
                e.code = "EPERM";
                throw e;
              }
            }
          }),
        (err) => err instanceof SwarmError && err.code === "E_LOCK_BUSY" && err.details.stale === undefined
      );
      assert.equal(JSON.parse(fs.readFileSync(lockFile, "utf8")).token, "live-wx");
    }

    // 2. Unrecoverable restore keeps .stale.* and carries details.stale
    {
      const dir = makeTempDir(t, "swarm-lock-race-2-");
      const currentDir = path.join(dir, ".swarm", "current");
      fs.mkdirSync(currentDir, { recursive: true });
      const lockFile = path.join(currentDir, "run.lock");
      fs.writeFileSync(lockFile, JSON.stringify({ pid: deadPid, host, token: "dead", at: "2026-12-20T12:00:00Z" }));
      const live = JSON.stringify({ pid: process.pid, host, token: "live-kept", at: "2026-12-20T12:00:01Z" });

      let raced = false;
      let err = null;
      try {
        withRunLock({ lockFile }, () => "no", {
          fs: {
            renameSync(src, dst) {
              if (!raced && src === lockFile) {
                raced = true;
                fs.writeFileSync(lockFile, live);
              }
              return fs.renameSync(src, dst);
            },
            linkSync(src, dst) {
              if (src.includes(".stale.") && dst === lockFile) {
                const e = new Error("EACCES");
                e.code = "EACCES";
                throw e;
              }
              return fs.linkSync(src, dst);
            }
          }
        });
      } catch (e) {
        err = e;
      }
      assert.ok(err instanceof SwarmError && err.code === "E_LOCK_BUSY");
      assert.equal(typeof err.details.stale, "string");
      assert.equal(fs.existsSync(err.details.stale), true);
    }
  });

  test("AC-10(i) / Contracts §8 D4, D7: non-SwarmError under --json, idempotent pause, and PAUSED resume --as other harness", async (t) => {
    // D7: pause on PAUSED run returns {ok: true, status: "PAUSED"} with no prompt and rev unchanged,
    // and PAUSED resume --as <other harness> -> E_TAKEOVER_REQUIRED
    {
      const { repoRoot, planRelDir } = makeTempRepo(t);
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0);
      const paths = resolveRun(repoRoot);

      const p1 = await ownerCmd.pause(["--json"], makeCmdCtx(repoRoot, { io: makeMockIo(["01-demo"]) }));
      assert.equal(p1.exitCode, 0);
      const revAfterPause = readRun(paths).run.rev;

      const ioNoPrompt = makeMockIo([], { isTTY: false });
      const p2 = await ownerCmd.pause(["--json"], makeCmdCtx(repoRoot, { io: ioNoPrompt }));
      assert.equal(p2.exitCode, 0);
      assert.deepEqual(p2.result, { ok: true, status: "PAUSED" });
      assert.equal(ioNoPrompt.prompts.length, 0);
      assert.equal(readRun(paths).run.rev, revAfterPause);

      const ioOther = makeMockIo(["01-demo"], { isTTY: true });
      const wrongResume = await ownerCmd.resume(["--as", "agy", "--json"], makeCmdCtx(repoRoot, { io: ioOther }));
      assert.equal(wrongResume.exitCode, 2);
      assert.equal(wrongResume.result.code, "E_TAKEOVER_REQUIRED");
      assert.equal(wrongResume.result.rule, "R-025");
      assert.equal(ioOther.prompts.length, 0);
    }

    // D4: non-SwarmError under --json prints one JSON object {ok: false, code: "E_INTERNAL", rule: null, ...} and exits 1
    {
      const { repoRoot, planRelDir } = makeTempRepo(t);
      const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
      assert.equal(started.status, 0);

      // Point .git/HEAD to an unborn branch so resolveRun succeeds, readRun succeeds, and head() throws plain Error
      fs.writeFileSync(path.join(repoRoot, ".git", "HEAD"), "ref: refs/heads/nonexistent-branch\n", "utf8");

      const jsonRes = runSwarmCli(["status", "--json"], { cwd: repoRoot });
      assert.equal(jsonRes.status, 1, `expected exit 1, got ${jsonRes.status}: ${jsonRes.stdout} ${jsonRes.stderr}`);
      const lines = jsonRes.stdout.trim().split("\n");
      assert.equal(lines.length, 1, `expected single JSON object, got: ${jsonRes.stdout}`);
      const parsed = JSON.parse(lines[0]);
      assert.equal(parsed.ok, false);
      assert.equal(parsed.code, "E_INTERNAL");
      assert.equal(parsed.rule, null);
      assert.equal(typeof parsed.message, "string");
      assert.deepEqual(parsed.details, {});

      const plainRes = runSwarmCli(["status"], { cwd: repoRoot });
      assert.equal(plainRes.status, 1);
      assert.equal(plainRes.stdout.trim(), "");
      assert.ok(plainRes.stderr.trim().length > 0);
    }
  });

  test("AC-10(j) / Contracts §8 D8: RULE_OF loads shipped constitution, rejects mutation, returns undefined for unknown", () => {
    assert.equal(RULE_OF.E_PAUSED, "R-035");
    assert.equal(Reflect.set(RULE_OF, "E_PAUSED", "x"), false);
    assert.equal(RULE_OF.E_PAUSED, "R-035");
    assert.equal(RULE_OF.E_NOPE, undefined);
  });
});
