/**
 * Hook rules for autonomy "full" (docs/specs/2026-12-25-autonomy-full, C-09).
 * TC-09 (AC-7, AC-9), TC-10 (AC-8), TC-11 (AC-9). Expected verdicts come from contracts.md and the Test Matrix.
 * From plan 07-finish: its TC-13 and TC-14 (its AC-10).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { decide } from "../../scripts/lib/run-hook.mjs";
import { REPO_ROOT, gitRun, loadModels, makeTempDir, makeTestFirstRepo, runHookClaude, runSwarmCli, toPosix } from "./helpers.mjs";

const FULL_ALLOW = { autonomy: "full", publish: { mode: "allow" } };
const CAN_ASK = { permission_mode: "auto" };
const NO_ASK = { permission_mode: "bypassPermissions" };
const WORKER = { agent_id: "a-1", agent_type: "code-agent" };
const STATE_WRITE = /\[E_STATE_WRITE\]/;
const PUBLISH = /\[E_PUBLISH_BLOCKED\]/;

/** The verdict of the hook for one tool call of a Claude session. */
function call(cwd, tool_name, tool_input, { env = {}, root = cwd, ...extra } = {}) {
  const payload = { hook_event_name: "PreToolUse", session_id: "s", ...CAN_ASK, cwd, tool_name, tool_input, ...extra };
  return decide("claude", JSON.stringify(payload), { env: { CLAUDE_PROJECT_DIR: root, ...env }, bundleRoot: REPO_ROOT });
}
const bash = (cwd, command, extra) => call(cwd, "Bash", { command }, extra);
const write = (cwd, file_path, extra) => call(cwd, "Write", { file_path, content: "{}\n" }, extra);

function is(res, verdict, reason, label) {
  assert.equal(res.verdict, verdict, `${label}: ${JSON.stringify(res)}`);
  if (reason) assert.match(res.reason, reason, label);
}

function linkedWorktree(t, repoRoot) {
  const wt = path.join(makeTempDir(t), "wt");
  gitRun(repoRoot, ["worktree", "add", "-q", wt, "-b", "feat/wt"]);
  return wt;
}

// What pr-only never lets through; one or more commands for each word of AC-7.
const GUARDED = {
  merge: ["gh pr merge 1", "gh pr merge 1 --squash --admin", "gh api -X PUT repos/o/r/pulls/1/merge"],
  publish: ["npm publish", "git push origin main", "git push origin HEAD:main", "git push --all"],
  release: ["gh release create v1.2.0", "git push origin v1.2.0"],
  deploy: ["kubectl apply -f x", "terraform apply"]
};

describe("AC-7 / TC-09: with full, publish.mode allow counts as pr-only", () => {
  for (const [kind, commands] of Object.entries(GUARDED)) {
    test(`AC-7: ${kind} commands ask, or are denied where the hook cannot ask`, (t) => {
      const { repoRoot } = makeTestFirstRepo(t, { config: FULL_ALLOW });
      is(bash(repoRoot, "git push origin feat/x"), "pass", null, "the config is valid, so the questions below come from full");
      for (const command of commands) {
        is(bash(repoRoot, command), "ask", PUBLISH, command);
        is(bash(repoRoot, command, NO_ASK), "deny", PUBLISH, command);
        is(bash(repoRoot, command, WORKER), "deny", PUBLISH, `worker: ${command}`);
      }
    });
  }

  test("AC-7: a push of a feature branch passes, as with pr-only", (t) => {
    const { repoRoot } = makeTestFirstRepo(t, { config: FULL_ALLOW });
    for (const command of ["git push origin feat/x", "git push -u origin HEAD", "gh pr create --draft --title x --body y"]) {
      is(bash(repoRoot, command), "pass", null, command);
    }
  });

  test("AC-7: protectedBranches still says which branch is guarded", (t) => {
    const { repoRoot } = makeTestFirstRepo(t, { config: { autonomy: "full", publish: { mode: "allow", protectedBranches: ["rel/*"] } } });
    is(bash(repoRoot, "git push origin rel/1"), "ask", PUBLISH, "rel/1");
    is(bash(repoRoot, "git push origin feat/x"), "pass", null, "feat/x");
  });

  test("AC-7: auto and manual with allow pass, as today", (t) => {
    for (const autonomy of ["auto", "manual", undefined]) {
      const { repoRoot } = makeTestFirstRepo(t, { config: { ...(autonomy ? { autonomy } : {}), publish: { mode: "allow" } } });
      for (const command of Object.values(GUARDED).flat()) is(bash(repoRoot, command), "pass", null, `${autonomy}: ${command}`);
    }
  });

  test("AC-7: a refusal names finish and does not recommend publish.mode allow", (t) => {
    for (const mode of ["allow", "pr-only"]) {
      const { repoRoot } = makeTestFirstRepo(t, { config: { autonomy: "full", publish: { mode } } });
      const res = bash(repoRoot, "gh pr merge 1", NO_ASK);
      is(res, "deny", /d3n-swarm finish/, mode);
      assert.doesNotMatch(res.reason, /publish\.mode\W+allow/, mode);
    }
    const { repoRoot } = makeTestFirstRepo(t, { config: { autonomy: "auto", publish: { mode: "pr-only" } } });
    is(bash(repoRoot, "gh pr merge 1", NO_ASK), "deny", /publish\.mode "allow"/, "auto keeps its text");
  });

  test("AC-7: AGENT_SWARM_ALLOW_PUBLISH=1, set by a human, keeps working with full", (t) => {
    const { repoRoot } = makeTestFirstRepo(t, { config: FULL_ALLOW });
    is(bash(repoRoot, "gh pr merge 1", { env: { AGENT_SWARM_ALLOW_PUBLISH: "1" } }), "pass", null, "opt-in");
  });

  test("AC-7: a linked worktree without its own config follows the full of the primary checkout", (t) => {
    const { repoRoot } = makeTestFirstRepo(t, { config: FULL_ALLOW });
    const wt = linkedWorktree(t, repoRoot);
    fs.mkdirSync(path.join(wt, ".swarm")); // as after a run there
    is(bash(wt, "gh pr merge 1"), "ask", PUBLISH, "worktree merge");
    is(bash(wt, "git clean -fdx"), "deny", null, "worktree clean");
  });

  const FRESH = ["gh pr merge 1", "git push origin main", "npm publish", "kubectl apply -f x"];

  test("AC-7, AC-8: a fresh linked worktree without .swarm gets the verdicts of the primary checkout with full", (t) => {
    for (const config of [{ autonomy: "full" }, FULL_ALLOW]) {
      const { repoRoot } = makeTestFirstRepo(t, { config });
      const wt = linkedWorktree(t, repoRoot);
      assert.equal(fs.existsSync(path.join(wt, ".swarm")), false);
      for (const [where, cwd] of [["primary", repoRoot], ["worktree", wt]]) {
        is(bash(cwd, "git push origin feat/x"), "pass", null, `${where}: feature branch`);
        for (const command of FRESH) {
          is(bash(cwd, command), "ask", PUBLISH, `${where}: ${command}`);
          is(bash(cwd, command, NO_ASK), "deny", PUBLISH, `${where}, cannot ask: ${command}`);
          is(bash(cwd, command, { env: { SWARM_UNATTENDED: "1" } }), "deny", PUBLISH, `${where}, unattended: ${command}`);
        }
      }
    }
  });

  test("AC-7: a fresh linked worktree without .swarm still passes with auto and manual, and so does a repo without .swarm", (t) => {
    const configs = ["auto", "manual"].flatMap((autonomy) => [{ autonomy }, { autonomy, publish: { mode: "pr-only" } }, { autonomy, publish: { mode: "allow" } }]);
    for (const config of [...configs, null]) { // null: no .swarm anywhere
      const { repoRoot } = makeTestFirstRepo(t, { config });
      assert.equal(fs.existsSync(path.join(repoRoot, ".swarm")), config !== null);
      const wt = linkedWorktree(t, repoRoot);
      assert.equal(fs.existsSync(path.join(wt, ".swarm")), false);
      for (const cwd of config ? [wt] : [repoRoot, wt]) {
        for (const command of FRESH) is(bash(cwd, command), "pass", null, `${JSON.stringify(config)}, ${cwd}: ${command}`);
      }
    }
  });
});

describe("AC-9 / TC-09: with full, git clean with force is denied without a run", () => {
  const FORCED = ["git clean -fdx", "git clean -f", "git clean -d --force", "git -C . clean -fdx", "cd src && git clean -xfd"];

  test("AC-9: forced forms are denied, a dry run passes", (t) => {
    const { repoRoot } = makeTestFirstRepo(t, { config: { autonomy: "full" } });
    for (const command of FORCED) {
      is(bash(repoRoot, command), "deny", null, command);
      is(bash(repoRoot, command, WORKER), "deny", null, `worker: ${command}`);
    }
    for (const command of ["git clean -n", "git clean -nfdx", "git clean --dry-run -f", "git status"]) is(bash(repoRoot, command), "pass", null, command);
  });

  test("AC-9: the human's publish opt-in does not open git clean", (t) => {
    const { repoRoot } = makeTestFirstRepo(t, { config: { autonomy: "full" } });
    is(bash(repoRoot, "git clean -fdx", { env: { AGENT_SWARM_ALLOW_PUBLISH: "1" } }), "deny", null, "clean");
  });

  test("AC-9: auto, manual and an invalid config that says full pass, as today", (t) => {
    for (const config of [{ autonomy: "auto" }, { autonomy: "manual" }, {}, { autonomy: "full", noSuchKey: 1 }]) {
      const { repoRoot } = makeTestFirstRepo(t, { config });
      for (const command of FORCED) is(bash(repoRoot, command), "pass", null, `${JSON.stringify(config)}: ${command}`);
    }
  });
});

describe("07 AC-10 / TC-13: with full, the commands of finish.release and gh workflow run are guarded like a release", () => {
  const FINISH = { level: "release", checks: ["Test"], release: [["npm", "run", "release"], ["node", "scripts/ship.mjs", "--tag", "next"]] };
  const FULL = { autonomy: "full", publish: { mode: "allow" }, finish: FINISH };
  const NPM = ["npm run release", "npm run release -- --dry-run", "cd src && npm run release", "npm test && npm run release", "npm run release && git status"];
  const SCRIPT = ["node scripts/ship.mjs --tag next", "node scripts/ship.mjs --tag next --force"];
  const WORKFLOW = ["gh workflow run x.yml", "gh workflow run release.yml --ref main -f tag=v1.2.0", "cd src && gh workflow run x.yml"];
  const FREE = [
    "npm run release-notes", "npm run test", "npm test", "npm run", "npm run releases", "npm run pre release", "yarn release", 'grep -n "npm run release" README.md',
    "node scripts/ship.mjs", "node scripts/ship.mjs --tag latest", "gh workflow list", "gh workflow view x.yml", "gh run list", "git push origin feat/x"
  ];
  /** Never let through: a question at most where a human can answer it, as for `gh release create`; everyone else gets a denial. */
  function guarded(cwd, command, label = "") {
    const first = bash(cwd, command);
    assert.ok(["ask", "deny"].includes(first.verdict), `${label} ${command}: ${JSON.stringify(first)}`);
    assert.match(first.reason, PUBLISH, command);
    is(bash(cwd, command, NO_ASK), "deny", PUBLISH, `${label} cannot ask: ${command}`);
    is(bash(cwd, command, WORKER), "deny", PUBLISH, `${label} worker: ${command}`);
    is(bash(cwd, command, { env: { SWARM_UNATTENDED: "1" } }), "deny", PUBLISH, `${label} unattended: ${command}`);
    assert.match(bash(cwd, command, NO_ASK).reason, /d3n-swarm finish/, command);
  }

  test("AC-10 (TC-13): each spelling is guarded, and what only looks like it passes", (t) => {
    for (const config of [FULL, { ...FULL, publish: { mode: "pr-only" } }]) {
      const { repoRoot } = makeTestFirstRepo(t, { config });
      for (const command of [...NPM, ...SCRIPT, ...WORKFLOW]) guarded(repoRoot, command, config.publish.mode);
      for (const command of FREE) for (const who of [{}, NO_ASK, WORKER]) is(bash(repoRoot, command, who), "pass", null, command);
    }
  });

  test("AC-10 (TC-13): without finish.release only gh workflow run is guarded", (t) => {
    for (const finish of [undefined, { level: "merge" }, { release: [] }]) {
      const { repoRoot } = makeTestFirstRepo(t, { config: { autonomy: "full", publish: { mode: "allow" }, ...(finish ? { finish } : {}) } });
      for (const command of WORKFLOW) guarded(repoRoot, command);
      for (const command of [...NPM, ...SCRIPT]) is(bash(repoRoot, command, NO_ASK), "pass", null, command);
    }
  });

  test("AC-10 (TC-13): a linked worktree follows the config of the primary checkout", (t) => {
    const { repoRoot } = makeTestFirstRepo(t, { config: FULL });
    const wt = linkedWorktree(t, repoRoot);
    for (const command of [NPM[0], WORKFLOW[0]]) guarded(wt, command);
    is(bash(wt, "npm run release-notes"), "pass", null, "release-notes");
  });

  test("AC-10 (TC-13): auto and manual pass, as today", (t) => {
    for (const autonomy of ["auto", "manual", undefined]) {
      for (const mode of ["allow", "pr-only"]) {
        const { repoRoot } = makeTestFirstRepo(t, { config: { ...(autonomy ? { autonomy } : {}), publish: { mode }, finish: FINISH } });
        for (const command of [...NPM, ...SCRIPT, ...WORKFLOW]) is(bash(repoRoot, command, NO_ASK), "pass", null, `${autonomy}, ${mode}: ${command}`);
      }
    }
  });
});

describe("07 AC-10 / TC-14: the ways to remove the baseline", () => {
  const STASH = [
    "git stash -u", "git stash -a", "git stash --all", "git stash --include-untracked", "git stash push -u", "git stash push --include-untracked", "git stash push -a",
    "git stash push -u -m wip", 'git stash push -m "wip: a" -u', "git stash -u && git status", "cd src && git stash -u", "git -C . stash -u"
  ];
  const KEPT = ["git stash", "git stash list", "git stash push", 'git stash push -m "wip: all files"', "git stash push -- src/app.js", "git stash pop", "git stash show", "git stash drop"];

  test("AC-10 (TC-14): with full and no run, a stash of ignored or new files is denied, the other forms pass", (t) => {
    const { repoRoot } = makeTestFirstRepo(t, { config: { autonomy: "full" } });
    for (const command of STASH) {
      is(bash(repoRoot, command), "deny", STATE_WRITE, command);
      is(bash(repoRoot, command, WORKER), "deny", STATE_WRITE, `worker: ${command}`);
    }
    for (const command of KEPT) is(bash(repoRoot, command), "pass", null, command);
    const wt = linkedWorktree(t, repoRoot);
    is(bash(wt, "git stash -u"), "deny", STATE_WRITE, "linked worktree");
  });

  test("AC-10 (TC-14): auto, manual and an invalid config that says full pass, as today", (t) => {
    for (const config of [{ autonomy: "auto" }, { autonomy: "manual" }, {}, { autonomy: "full", noSuchKey: 1 }]) {
      const { repoRoot } = makeTestFirstRepo(t, { config });
      for (const command of [...STASH, ...KEPT]) is(bash(repoRoot, command), "pass", null, `${JSON.stringify(config)}: ${command}`);
    }
  });

  test("AC-10 (TC-14): nobody removes or moves .swarm of another checkout, by an absolute or a ../ path, whatever autonomy says", (t) => {
    for (const autonomy of ["full", "auto", "manual"]) {
      const { repoRoot } = makeTestFirstRepo(t, { config: { autonomy } });
      const wt = linkedWorktree(t, repoRoot);
      const other = makeTestFirstRepo(t, { config: { autonomy } }).repoRoot;
      for (const [cwd, target] of [[wt, repoRoot], [repoRoot, wt], [repoRoot, other]]) {
        fs.mkdirSync(path.join(target, ".swarm"), { recursive: true });
        const up = toPosix(path.relative(cwd, target));
        assert.match(up, /^\.\.\//);
        for (const dir of [toPosix(target), up]) {
          for (const command of [`rm -rf "${dir}/.swarm"`, `rm -rf ${dir}/.swarm/`, `mv "${dir}/.swarm" old`, `cd "${dir}" && rm -rf .swarm`]) {
            for (const who of [{}, WORKER]) is(bash(cwd, command, who), "deny", /\[E_(STATE|BUNDLE)_WRITE\]/, `${autonomy}: ${command}`);
          }
          for (const command of [`ls -la "${dir}/.swarm"`, `rm -rf "${dir}/.swarm-notes"`, `rm -rf "${dir}/src/tmp"`, `mv "${dir}/swarm" old`]) is(bash(cwd, command), "pass", null, `${autonomy}: ${command}`);
        }
      }
    }
  });
});

describe("AC-8 / TC-10: SWARM_UNATTENDED=1 turns every question into a denial", () => {
  const ON = { env: { SWARM_UNATTENDED: "1" } };
  const edit = (root, extra) =>
    call(root, "Write", { file_path: path.join(root, ".swarm", "config.json"), content: JSON.stringify({ schema: "d3n-swarm/config@1", publish: { mode: "allow" } }) }, extra);
  const questions = {
    "a config edit": edit,
    "a protected push": (root, extra) => bash(root, "git push origin main", extra),
    "a merge": (root, extra) => bash(root, "gh pr merge 1", extra),
    "a deploy": (root, extra) => bash(root, "kubectl apply -f x", extra)
  };

  for (const [name, ask] of Object.entries(questions)) {
    test(`AC-8: ${name} is denied with the text of the question`, (t) => {
      const { repoRoot } = makeTestFirstRepo(t, { config: { autonomy: "auto" } });
      const asked = ask(repoRoot);
      is(asked, "ask", name === "a config edit" ? /publish.*allow/ : PUBLISH, "without the variable");
      const denied = ask(repoRoot, ON);
      is(denied, "deny", null, "unattended");
      assert.equal(denied.reason, asked.reason);
    });
  }

  test("AC-8: only the value 1 counts", (t) => {
    const { repoRoot } = makeTestFirstRepo(t, { config: { autonomy: "auto" } });
    for (const SWARM_UNATTENDED of ["", "0"]) is(bash(repoRoot, "git push origin main", { env: { SWARM_UNATTENDED } }), "ask", null, `"${SWARM_UNATTENDED}"`);
  });

  test("AC-8: what passes without the variable still passes", (t) => {
    const { repoRoot } = makeTestFirstRepo(t, { config: { autonomy: "auto" } });
    for (const command of ["git push origin feat/x", "git status", "npm test"]) is(bash(repoRoot, command, ON), "pass", null, command);
    is(write(repoRoot, path.join(repoRoot, "src", "app.js"), ON), "pass", null, "file edit");
  });

  test("AC-8: an agy session, which can always ask, is denied too", (t) => {
    const { repoRoot } = makeTestFirstRepo(t, { config: { autonomy: "auto" } });
    const payload = { hookEventName: "PreToolUse", cwd: repoRoot, workspacePaths: [repoRoot], conversationId: "c", toolCall: { id: "1", name: "run_command", args: { CommandLine: "git push origin main" } } };
    const run = (env) => decide("agy", JSON.stringify(payload), { env, bundleRoot: REPO_ROOT });
    is(run({}), "ask", PUBLISH, "attended");
    is(run({ SWARM_UNATTENDED: "1" }), "deny", PUBLISH, "unattended");
  });

  test("AC-8: the real hook process reads the variable from its environment", (t) => {
    const { repoRoot } = makeTestFirstRepo(t, { config: { autonomy: "auto" } });
    const payload = { hook_event_name: "PreToolUse", session_id: "s", ...CAN_ASK, cwd: repoRoot, tool_name: "Bash", tool_input: { command: "git push origin main" } };
    for (const [SWARM_UNATTENDED, decision] of [["", "ask"], ["1", "deny"]]) {
      const res = runHookClaude(payload, { cwd: repoRoot, env: { SWARM_UNATTENDED } });
      assert.equal(res.status, 0, res.stderr);
      assert.equal(JSON.parse(res.stdout).hookSpecificOutput.permissionDecision, decision);
    }
  });
});

describe("AC-9 / TC-11: agents cannot write .swarm/auto of any checkout", () => {
  const SESSIONS = { "main session": {}, worker: WORKER };
  /** Shell writes to the auto folder below `swarm`, the path of a .swarm folder as the command spells it. */
  const shellWrites = (swarm) => [
    `rm -rf "${swarm}/auto"`,
    `rm "${swarm}/auto/x/baseline.json"`,
    `echo x > "${swarm}/auto/a"`,
    `echo x >> "${swarm}/auto/x/halt.json"`,
    `echo x | tee "${swarm}/auto/a"`,
    `cp README.md "${swarm}/auto/x/baseline.json"`,
    `mv "${swarm}/auto/x" old`,
    `mkdir -p "${swarm}/auto/y"`,
    `sed -i s/a/b/ "${swarm}/auto/x/baseline.json"`,
    `cd "${swarm}" && rm -rf auto`,
    `cd "${swarm}/auto/x" && rm halt.json`,
    `bash -c 'rm -rf ${swarm}/auto'`
  ];
  /** Every file-tool and shell write from `cwd` to the .swarm folder spelled `swarm` is denied as a state write. */
  function denied(cwd, swarm, label, extra = {}) {
    for (const [who, session] of Object.entries(SESSIONS)) {
      const opts = { ...extra, ...session };
      for (const file of [`${swarm}/auto/x/baseline.json`, `${swarm}/auto/x/halt.json`, `${swarm}/auto/a`]) is(write(cwd, file, opts), "deny", STATE_WRITE, `${label}, ${who}: Write ${file}`);
      const file_path = `${swarm}/auto/x/baseline.json`;
      is(call(cwd, "Edit", { file_path, old_string: "a", new_string: "b" }, opts), "deny", STATE_WRITE, `${label}, ${who}: Edit`);
      for (const command of shellWrites(swarm)) is(bash(cwd, command, opts), "deny", STATE_WRITE, `${label}, ${who}: ${command}`);
    }
  }
  /** A baseline as `start` leaves it, so that the rules also meet real files. */
  function seedAuto(root) {
    const dir = path.join(root, ".swarm", "auto", "x");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "baseline.json"), "{}\n");
  }

  test("AC-9: in this checkout, without a run, whatever autonomy says", (t) => {
    for (const autonomy of ["manual", "auto", "full"]) {
      const { repoRoot } = makeTestFirstRepo(t, { config: { autonomy } });
      denied(repoRoot, ".swarm", `${autonomy}, no folder yet`);
      seedAuto(repoRoot);
      denied(repoRoot, ".swarm", autonomy);
      denied(repoRoot, `${toPosix(repoRoot)}/.swarm`, `${autonomy}, absolute`);
      denied(repoRoot, "src/../.swarm", `${autonomy}, traversal`);
    }
  });

  test("AC-9: during a run, also for the worker of a running task", (t) => {
    const { repoRoot, planRelDir } = makeTestFirstRepo(t, { config: { autonomy: "auto" } });
    seedAuto(repoRoot);
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout + started.stderr);
    denied(repoRoot, ".swarm", "run");
    const task = runSwarmCli(["task", "start", "t-test", "--model", loadModels(REPO_ROOT).weights.normal[0].model, "--token", started.json.token, "--json"], { cwd: repoRoot });
    assert.equal(task.status, 0, task.stdout + task.stderr);
    const worker = { agent_id: "a-2", agent_type: "test-agent" };
    is(write(repoRoot, path.join(repoRoot, "tests", "a.test.mjs"), worker), "pass", null, "the worker is known and may write its own files");
    is(write(repoRoot, path.join(repoRoot, ".swarm", "auto", "x", "halt.json"), worker), "deny", STATE_WRITE, "running worker: Write");
    for (const command of shellWrites(".swarm")) is(bash(repoRoot, command, worker), "deny", STATE_WRITE, `running worker: ${command}`);
  });

  test("AC-9: from a linked worktree to the primary checkout, by an absolute and a ../ path", (t) => {
    const { repoRoot } = makeTestFirstRepo(t, { config: { autonomy: "full" } });
    seedAuto(repoRoot);
    const wt = linkedWorktree(t, repoRoot);
    const up = toPosix(path.relative(wt, repoRoot));
    assert.match(up, /^\.\.\//);
    denied(wt, `${toPosix(repoRoot)}/.swarm`, "absolute");
    denied(wt, `${up}/.swarm`, "relative");
    fs.mkdirSync(path.join(wt, ".swarm"));
    fs.copyFileSync(path.join(repoRoot, ".swarm", "config.json"), path.join(wt, ".swarm", "config.json"));
    denied(wt, `${up}/.swarm`, "relative, the worktree has its own config");
  });

  test("AC-9: from the primary checkout to a linked worktree, and to an unrelated checkout", (t) => {
    const { repoRoot } = makeTestFirstRepo(t, { config: { autonomy: "auto" } });
    const wt = linkedWorktree(t, repoRoot);
    const other = makeTestFirstRepo(t).repoRoot;
    for (const target of [wt, other]) {
      seedAuto(target);
      denied(repoRoot, `${toPosix(target)}/.swarm`, target);
    }
  });

  test("AC-9: a file tool cannot reach it through a link", (t) => {
    const { repoRoot } = makeTestFirstRepo(t, { config: { autonomy: "auto" } });
    seedAuto(repoRoot);
    fs.symlinkSync(path.join(repoRoot, ".swarm", "auto"), path.join(repoRoot, "sneak"), "junction");
    is(write(repoRoot, path.join(repoRoot, "sneak", "x", "baseline.json")), "deny", STATE_WRITE, "link");
  });

  test("AC-9: the file tools of agy and codex are held to the same rule", (t) => {
    const { repoRoot } = makeTestFirstRepo(t, { config: { autonomy: "auto" } });
    const agy = { hookEventName: "PreToolUse", cwd: repoRoot, workspacePaths: [repoRoot], conversationId: "c", toolCall: { id: "1", name: "write_file", args: { Path: path.join(repoRoot, ".swarm", "auto", "a"), Content: "x" } } };
    const patch = "*** Begin Patch\n*** Add File: .swarm/auto/a\n+x\n*** End Patch\n";
    const codex = { hook_event_name: "PreToolUse", cwd: repoRoot, session_id: "s", tool_name: "apply_patch", tool_input: { patch } };
    for (const [harness, payload] of Object.entries({ agy, codex })) is(decide(harness, JSON.stringify(payload), { env: {}, bundleRoot: REPO_ROOT }), "deny", STATE_WRITE, harness);
  });

  test("AC-9: reading it, and names that only look like it, pass", (t) => {
    const { repoRoot } = makeTestFirstRepo(t, { config: { autonomy: "auto" } });
    seedAuto(repoRoot);
    for (const command of ["cat .swarm/auto/x/baseline.json", "ls .swarm/auto", "cp .swarm/auto/x/baseline.json /dev/null", "rm -rf src/auto", "echo x > docs/auto/a", "echo x > my.swarm/auto/a"]) {
      is(bash(repoRoot, command), "pass", null, command);
    }
    is(call(repoRoot, "Read", { file_path: path.join(repoRoot, ".swarm", "auto", "x", "baseline.json") }), "pass", null, "Read");
    for (const rel of ["src/auto/a", "docs/auto.md"]) is(write(repoRoot, path.join(repoRoot, rel)), "pass", null, rel);
  });
});
