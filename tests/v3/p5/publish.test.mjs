import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { MAX_FILE_BYTES } from "../../../scripts/lib/cmd/common.mjs";
import { resolveRun } from "../../../scripts/lib/run.mjs";
import { decide, render } from "../../../scripts/lib/run-hook.mjs";
import { REPO_ROOT, gitRun, makeTempDir, makeTempRepo, runSwarmCli } from "../helpers.mjs";

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  delete env.SWARM_ROLE;
  delete env.AGENT_SWARM_ALLOW_PUBLISH;
  delete env.CLAUDE_PROJECT_DIR;
  return { ...env, ...extra };
}

function makePayload(harness, cwd, command, opts = {}) {
  if (harness === "claude") {
    const p = {
      session_id: opts.sessionId ?? "root-1",
      cwd,
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command }
    };
    if (opts.omitPermissionMode !== true) {
      p.permission_mode = opts.permissionMode ?? "default";
    }
    if (opts.agentId) p.agent_id = opts.agentId;
    if (opts.agentType) p.agent_type = opts.agentType;
    return p;
  }
  if (harness === "codex") {
    const p = {
      session_id: opts.sessionId ?? "root-1",
      cwd,
      hook_event_name: "PreToolUse",
      tool_name: "shell",
      tool_input: { command: ["bash", "-lc", command] }
    };
    if (opts.agentId) p.agent_id = opts.agentId;
    if (opts.agentType) p.agent_type = opts.agentType;
    return p;
  }
  if (harness === "agy") {
    const rootId = opts.rootConversationId ?? "root-1";
    return {
      conversationId: opts.conversationId ?? rootId,
      rootConversationId: rootId,
      cwd,
      workspacePaths: [opts.workspacePath ?? cwd],
      hookEventName: "PreToolUse",
      toolCall: {
        name: "run_command",
        args: { CommandLine: command, Cwd: cwd }
      }
    };
  }
  throw new Error(`Unknown harness: ${harness}`);
}

function runRendered(harness, cwd, command, { envExtra = {}, payloadOpts = {} } = {}) {
  const payload = makePayload(harness, cwd, command, payloadOpts);
  const res = decide(harness, JSON.stringify(payload), {
    env: cleanEnv(envExtra),
    bundleRoot: REPO_ROOT
  });
  const out = render(harness, res);
  return { res, out, payload };
}

function assertRenderedVerdict(harness, res, out, wantVerdict, label) {
  assert.equal(res.verdict, wantVerdict, `${label}: decide() verdict (reason=${res.reason ?? ""})`);
  if (wantVerdict === "pass") {
    assert.equal(out.exitCode, 0, `${label}: pass exitCode`);
    assert.equal(out.stdout, "", `${label}: pass stdout`);
    assert.equal(out.stderr, "", `${label}: pass stderr`);
    return "";
  }
  if (harness === "claude") {
    assert.equal(out.exitCode, 0, `${label}: claude exitCode`);
    assert.equal(out.stderr, "", `${label}: claude stderr`);
    const parsed = JSON.parse(out.stdout);
    assert.equal(parsed.hookSpecificOutput?.permissionDecision, wantVerdict, `${label}: claude permissionDecision`);
    return String(parsed.hookSpecificOutput?.permissionDecisionReason ?? "");
  }
  if (harness === "agy") {
    assert.equal(out.exitCode, 0, `${label}: agy exitCode`);
    assert.equal(out.stderr, "", `${label}: agy stderr`);
    const parsed = JSON.parse(out.stdout);
    const wantDecision = wantVerdict === "ask" ? "force_ask" : "deny";
    assert.equal(parsed.decision, wantDecision, `${label}: agy decision`);
    return String(parsed.reason ?? "");
  }
  if (harness === "codex") {
    assert.notEqual(wantVerdict, "ask", `${label}: codex must never ask`);
    assert.equal(out.exitCode, 2, `${label}: codex deny exitCode`);
    assert.equal(out.stdout, "", `${label}: codex deny stdout`);
    assert.ok(out.stderr.length > 0, `${label}: codex deny stderr`);
    return out.stderr;
  }
  throw new Error(`Unknown harness: ${harness}`);
}

function validConfig(publish, extra = {}) {
  return {
    schema: "d3n-swarm/config@1",
    verify: { test: ["node"], timeoutSec: 60 },
    publish,
    ...extra
  };
}

function setupRepoKind(t, kind, active) {
  const repo = makeTempRepo(t, { branch: "feat/test" });
  const { repoRoot, planRelDir } = repo;
  const paths = resolveRun(repoRoot);

  if (kind === "noSwarm") {
    assert.equal(active, false, "noSwarm has no ACTIVE variant");
    return repoRoot;
  }

  if (active) {
    const started = runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot });
    assert.equal(started.status, 0, started.stdout || started.stderr);
  } else {
    fs.mkdirSync(paths.swarmDir, { recursive: true });
  }

  if (kind === "noConfig") {
    return repoRoot;
  }
  if (kind === "allow") {
    fs.writeFileSync(paths.configFile, `${JSON.stringify(validConfig({ mode: "allow" }), null, 2)}\n`, "utf8");
  } else if (kind === "customProtected") {
    fs.writeFileSync(
      paths.configFile,
      `${JSON.stringify(validConfig({ mode: "pr-only", protectedBranches: ["release/*"] }), null, 2)}\n`,
      "utf8"
    );
  } else if (kind === "broken") {
    fs.writeFileSync(paths.configFile, "{broken json", "utf8");
  } else if (kind === "oversized") {
    const pad = " ".repeat(MAX_FILE_BYTES + 64);
    fs.writeFileSync(paths.configFile, `${JSON.stringify(validConfig({ mode: "allow" }))}${pad}`, "utf8");
  } else if (kind === "symlinked") {
    const ext = makeTempDir(t, "swarm-cfg-sym-");
    const extFile = path.join(ext, "config.json");
    fs.writeFileSync(extFile, `${JSON.stringify(validConfig({ mode: "allow" }), null, 2)}\n`, "utf8");
    fs.symlinkSync(extFile, paths.configFile);
  } else {
    throw new Error(`Unknown repo kind: ${kind}`);
  }
  return repoRoot;
}

const MATRIX_COMMANDS = [
  "git push origin main",
  "git push origin feat/x",
  "git push",
  "git push origin $B",
  "gh pr merge 1",
  "npm publish",
  "terraform apply"
];

function expected({ harness, kind, optIn, active, cmd }) {
  if (active) return "deny";
  if (kind === "noSwarm") return "pass";
  if (optIn || kind === "allow") return "pass";
  const askOrDeny = harness === "codex" ? "deny" : "ask";
  if (kind === "broken" || kind === "oversized" || kind === "symlinked") return askOrDeny;
  if (cmd === "git push origin feat/x" || cmd === "git push") return "pass";
  if (cmd === "git push origin main") return kind === "customProtected" ? "pass" : askOrDeny;
  return askOrDeny;
}

describe("AC-4 / TC-03: publish protection matrix, sessions, permission modes, and branch-dependent pushes", () => {
  test("AC-4 / TC-03: claude, codex, and agy publish matrix with rendered output and literal row cross-checks", (t) => {
    const kinds = ["noSwarm", "noConfig", "allow", "customProtected", "broken", "oversized", "symlinked"];
    const repos = new Map();
    for (const kind of kinds) {
      repos.set(`${kind}:idle`, setupRepoKind(t, kind, false));
      if (kind !== "noSwarm") {
        repos.set(`${kind}:active`, setupRepoKind(t, kind, true));
      }
    }

    // Hardcoded literal rows cross-checking expected() itself (>= 15 rows)
    const literalRows = [
      { harness: "claude", kind: "noSwarm", optIn: false, active: false, cmd: "git push origin main", want: "pass" },
      { harness: "claude", kind: "noSwarm", optIn: false, active: false, cmd: "npm publish", want: "pass" },
      { harness: "codex", kind: "noSwarm", optIn: false, active: false, cmd: "terraform apply", want: "pass" },
      { harness: "claude", kind: "noConfig", optIn: false, active: false, cmd: "git push origin main", want: "ask" },
      { harness: "codex", kind: "noConfig", optIn: false, active: false, cmd: "git push origin main", want: "deny" },
      { harness: "agy", kind: "noConfig", optIn: false, active: false, cmd: "git push origin main", want: "ask" },
      { harness: "claude", kind: "noConfig", optIn: false, active: false, cmd: "git push origin feat/x", want: "pass" },
      { harness: "claude", kind: "noConfig", optIn: false, active: false, cmd: "git push", want: "pass" },
      { harness: "claude", kind: "noConfig", optIn: false, active: false, cmd: "git push origin $B", want: "ask" },
      { harness: "claude", kind: "noConfig", optIn: true, active: false, cmd: "gh pr merge 1", want: "pass" },
      { harness: "claude", kind: "noConfig", optIn: true, active: true, cmd: "git push origin feat/x", want: "deny" },
      { harness: "codex", kind: "allow", optIn: false, active: false, cmd: "npm publish", want: "pass" },
      { harness: "claude", kind: "allow", optIn: false, active: true, cmd: "git push", want: "deny" },
      { harness: "claude", kind: "customProtected", optIn: false, active: false, cmd: "git push origin main", want: "pass" },
      { harness: "claude", kind: "broken", optIn: false, active: false, cmd: "git push origin feat/x", want: "ask" },
      { harness: "codex", kind: "oversized", optIn: false, active: false, cmd: "git push", want: "deny" },
      { harness: "claude", kind: "symlinked", optIn: false, active: false, cmd: "git push origin feat/x", want: "ask" },
      { harness: "claude", kind: "symlinked", optIn: true, active: false, cmd: "git push origin main", want: "pass" }
    ];
    for (const row of literalRows) {
      assert.equal(expected(row), row.want, `expected() mismatch for literal row ${JSON.stringify(row)}`);
    }

    // Full matrix for claude and codex
    for (const harness of ["claude", "codex"]) {
      for (const kind of kinds) {
        const states = kind === "noSwarm" ? [false] : [false, true];
        for (const active of states) {
          const cwd = repos.get(`${kind}:${active ? "active" : "idle"}`);
          for (const optIn of [false, true]) {
            const envExtra = optIn ? { AGENT_SWARM_ALLOW_PUBLISH: "1" } : {};
            for (const cmd of MATRIX_COMMANDS) {
              const want = expected({ harness, kind, optIn, active, cmd });
              const label = `${harness} ${kind} active=${active} optIn=${optIn} "${cmd}"`;
              const { res, out } = runRendered(harness, cwd, cmd, { envExtra });
              assertRenderedVerdict(harness, res, out, want, label);
            }
          }
        }
      }
    }

    // customProtected also guards release/*
    {
      const cwd = repos.get("customProtected:idle");
      const claudeRel = runRendered("claude", cwd, "git push origin release/1.0");
      assertRenderedVerdict("claude", claudeRel.res, claudeRel.out, "ask", "customProtected release/1.0 claude");
      const codexRel = runRendered("codex", cwd, "git push origin release/1.0");
      assertRenderedVerdict("codex", codexRel.res, codexRel.out, "deny", "customProtected release/1.0 codex");
    }

    // agy plain cases: noSwarm, noConfig, allow, active run
    for (const [kind, active] of [
      ["noSwarm", false],
      ["noConfig", false],
      ["allow", false],
      ["noConfig", true]
    ]) {
      const cwd = repos.get(`${kind}:${active ? "active" : "idle"}`);
      for (const cmd of MATRIX_COMMANDS) {
        const want = expected({ harness: "agy", kind, optIn: false, active, cmd });
        const label = `agy ${kind} active=${active} "${cmd}"`;
        const { res, out } = runRendered("agy", cwd, cmd);
        assertRenderedVerdict("agy", res, out, want, label);
      }
    }
  });

  test("AC-4 / TC-03: subagent and SWARM_ROLE sessions deny protected push and pass unprotected push when idle", (t) => {
    const cwd = setupRepoKind(t, "noConfig", false);
    const sessionCases = [
      {
        label: "subagent",
        optsFor: (h) =>
          h === "agy"
            ? { payloadOpts: { conversationId: "child-1", rootConversationId: "root-1" } }
            : { payloadOpts: { agentId: "sub-1", agentType: "code-agent" } }
      },
      {
        label: "SWARM_ROLE=code-agent",
        optsFor: () => ({ envExtra: { SWARM_ROLE: "code-agent" } })
      }
    ];

    for (const harness of ["claude", "codex", "agy"]) {
      for (const sc of sessionCases) {
        const mainCall = runRendered(harness, cwd, "git push origin main", sc.optsFor(harness));
        assertRenderedVerdict(harness, mainCall.res, mainCall.out, "deny", `${harness} ${sc.label} push main`);

        const featCall = runRendered(harness, cwd, "git push origin feat/x", sc.optsFor(harness));
        assertRenderedVerdict(harness, featCall.res, featCall.out, "pass", `${harness} ${sc.label} push feat/x`);
      }
    }
  });

  test("AC-4 / TC-03: claude permission_mode gates ask vs deny (including missing key)", (t) => {
    const cwd = setupRepoKind(t, "noConfig", false);
    const modeRows = [
      { mode: "default", want: "ask" },
      { mode: "acceptEdits", want: "ask" },
      { mode: "plan", want: "ask" },
      { mode: "auto", want: "ask" },
      { mode: "bypassPermissions", want: "deny" },
      { mode: "dontAsk", want: "deny" },
      { mode: "new-mode", want: "deny" },
      { omit: true, want: "deny" }
    ];

    for (const row of modeRows) {
      const payloadOpts = row.omit ? { omitPermissionMode: true } : { permissionMode: row.mode };
      const { res, out, payload } = runRendered("claude", cwd, "git push origin main", { payloadOpts });
      if (row.omit) {
        assert.equal(Object.hasOwn(payload, "permission_mode"), false, "missing-key case must omit permission_mode");
      }
      assertRenderedVerdict("claude", res, out, row.want, `claude permission_mode=${row.omit ? "<omitted>" : row.mode}`);
    }
  });

  test("AC-4 / TC-03: self opt-in is denied with E_PUBLISH_BLOCKED in idle, ACTIVE run, and no-.swarm repo", (t) => {
    const repos = [
      ["idle .swarm", setupRepoKind(t, "noConfig", false)],
      ["ACTIVE run", setupRepoKind(t, "noConfig", true)],
      ["no .swarm", setupRepoKind(t, "noSwarm", false)]
    ];
    const cmds = [
      "AGENT_SWARM_ALLOW_PUBLISH=1 git push origin main",
      "export AGENT_SWARM_ALLOW_PUBLISH=1"
    ];

    for (const [label, cwd] of repos) {
      for (const cmd of cmds) {
        const { res, out } = runRendered("claude", cwd, cmd);
        const reason = assertRenderedVerdict("claude", res, out, "deny", `self opt-in ${label}: ${cmd}`);
        assert.ok(reason.includes("[E_PUBLISH_BLOCKED]"), `${label}: missing [E_PUBLISH_BLOCKED] in ${reason}`);
        assert.ok(reason.includes("[Law #5]"), `${label}: missing [Law #5] in ${reason}`);
      }
    }
  });

  test("AC-4 / TC-03: config.defaultBranch is protected in addition to protectedBranches", (t) => {
    const cwd = setupRepoKind(t, "noConfig", false);
    const paths = resolveRun(cwd);
    fs.writeFileSync(
      paths.configFile,
      `${JSON.stringify(validConfig({ mode: "pr-only", protectedBranches: ["release/*"] }, { defaultBranch: "develop" }), null, 2)}\n`,
      "utf8"
    );

    for (const [cmd, want] of [
      ["git push origin develop", "ask"],
      ["git push origin release/2.0", "ask"],
      ["git push origin main", "pass"],
      ["git push origin feat/x", "pass"]
    ]) {
      const { res, out } = runRendered("claude", cwd, cmd);
      assertRenderedVerdict("claude", res, out, want, `defaultBranch=${cmd}`);
    }
  });

  test("AC-4 / TC-03: branch-dependent pushes on main, feat/test, subfolders, worktree, and after movement", (t) => {
    const mk = (branch) => {
      const r = makeTempRepo(t, { branch }).repoRoot;
      fs.mkdirSync(path.join(r, ".swarm"), { recursive: true });
      return r;
    };
    const feat = mk("feat/test");
    const main = mk("main");
    const other = mk("feat/z");
    gitRun(main, ["branch", "feat/old"]);
    gitRun(feat, ["worktree", "add", "-q", path.join(feat, "wt"), "main"]);

    const cases = [
      // On main
      [main, "git push", "ask"],
      [main, "git push -u origin HEAD", "ask"],
      [main, "cd src && git push", "ask"],
      [main, "git checkout README.md && git push", "ask"],
      [main, "git checkout main -- README.md && git push", "ask"],
      [main, "git push origin feat/a", "pass"],
      [main, "git checkout -b feat/y && git commit -am x && git push -u origin HEAD", "ask"],
      [main, "git checkout feat/old && git push", "ask"],
      [main, "git switch -c x main && git push -u origin HEAD", "ask"],
      [main, "git checkout $B && git push", "ask"],
      [main, "gh pr checkout 5 && git push", "ask"],
      // Subfolder cwd -> by current branch
      [path.join(main, "src"), "git push", "ask"],
      [path.join(feat, "src"), "git push", "pass"],
      [path.join(feat, "src"), "rm -rf ../.swarm", "deny"],
      [path.join(feat, "src"), "rm -rf ../../x/.swarm", "pass"],
      // On feat/test
      [feat, "git push", "pass"],
      [feat, "cd wt && git push", "ask"],
      [feat, `cd ${main} && git push`, "ask"],
      [feat, `bash -c "cd ${main} && git push"`, "ask"],
      [path.join(feat, "wt"), "cd .. && git push", "pass"],
      [feat, `cd ${feat} && git push`, "ask"],
      [feat, `cd ${feat} && git add -A && git commit -m "x" && git push`, "ask"],
      [feat, "git fetch origin && git rebase origin/main && git push --force-with-lease", "pass"],
      // Movement inside (), $(), pushd/popd, bash -c on both main and feat
      [main, `(cd ${other} && git pull) && git push`, "ask"],
      [main, `(cd ${other} && git status); git push`, "ask"],
      [main, `V=$(cd ${other} && git describe) && git push`, "ask"],
      [main, `pushd ${other} && popd && git push`, "ask"],
      [main, `bash -c 'cd ${other}' && git push`, "ask"],
      [feat, `(cd ${other} && git pull) && git push`, "ask"],
      [feat, `(cd ${other} && git status); git push`, "ask"],
      [feat, `V=$(cd ${other} && git describe) && git push`, "ask"],
      [feat, `pushd ${other} && popd && git push`, "ask"],
      [feat, `bash -c 'cd ${other}' && git push`, "ask"],
      // Checkout/switch followed by cd on feat
      [feat, "git checkout main && cd src && git push", "ask"],
      [feat, "git switch main && cd src && git push origin HEAD", "ask"],
      // Explicit target or non-branch-switching commands on feat
      [feat, `cd ${feat} && git push origin feat/test`, "pass"],
      [feat, "git checkout -b n && git push -u origin n", "pass"],
      [feat, "git checkout -- README.md && git push", "pass"],
      [feat, "git add . && git commit -m x && git push", "pass"]
    ];

    for (const [cwd, cmd, want] of cases) {
      const { res, out } = runRendered("claude", cwd, cmd);
      assertRenderedVerdict("claude", res, out, want, `${path.basename(cwd)}: ${cmd}`);
    }
  });

  test("AC-4 / TC-03: publish reasons carry [E_PUBLISH_BLOCKED], [Law #5], cut commands > 120 chars, and respect ordering", (t) => {
    const idleCwd = setupRepoKind(t, "noConfig", false);
    const activeCwd = setupRepoKind(t, "noConfig", true);
    const longRef = `feat/${"a".repeat(160)}`;
    const longCmd = `git push origin main ${longRef}`;

    for (const [label, cwd, want] of [
      ["idle ask", idleCwd, "ask"],
      ["active deny", activeCwd, "deny"]
    ]) {
      const { res, out } = runRendered("claude", cwd, longCmd);
      const reason = assertRenderedVerdict("claude", res, out, want, label);
      assert.ok(reason.includes("[E_PUBLISH_BLOCKED]"), `${label}: missing [E_PUBLISH_BLOCKED]`);
      assert.ok(reason.includes("[Law #5]"), `${label}: missing [Law #5]`);
      assert.equal(reason.includes(longRef), false, `${label}: command > 120 chars must be cut`);
    }

    // Ordering (Contracts §3): state write beats publish
    for (const [label, cwd] of [
      ["idle ordering", idleCwd],
      ["active ordering", activeCwd]
    ]) {
      const { res, out } = runRendered("claude", cwd, "git push origin main && rm -rf .swarm");
      const reason = assertRenderedVerdict("claude", res, out, "deny", label);
      assert.ok(reason.includes("[E_STATE_WRITE]"), `${label}: expected [E_STATE_WRITE], got ${reason}`);
    }
  });

  test("AC-4, AC-8 / TC-03: at most one git branch lookup per hook call", { skip: process.platform === "win32" && "the fake git is a POSIX script" }, (t) => {
    const findRealGit = () => {
      const dirs = String(process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
      for (const dir of dirs) {
        const candidate = path.join(dir, "git");
        try {
          fs.accessSync(candidate, fs.constants.X_OK);
          if (fs.statSync(candidate).isFile()) return candidate;
        } catch {}
      }
      return "/usr/bin/git";
    };

    const binDir = makeTempDir(t, "swarm-fake-git-");
    const logFile = path.join(binDir, "symbolic-ref.log");
    const realGit = findRealGit();
    const shQuote = (s) => `'${s.replaceAll("'", "'\\''")}'`;
    const wrapperPath = path.join(binDir, "git");
    fs.writeFileSync(
      wrapperPath,
      [
        "#!/bin/sh",
        'for arg in "$@"; do',
        '  if [ "$arg" = "symbolic-ref" ]; then',
        `    printf '%s\\n' "symbolic-ref" >> ${shQuote(logFile)}`,
        "    break",
        "  fi",
        "done",
        `exec ${shQuote(realGit)} "$@"`
      ].join("\n") + "\n",
      { mode: 0o755 }
    );

    const cwd = setupRepoKind(t, "noConfig", false);
    const { res, out } = runRendered("claude", cwd, "git push origin HEAD && git push upstream HEAD", {
      envExtra: { PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}` }
    });
    assertRenderedVerdict("claude", res, out, "pass", "double HEAD push on feat/test");

    assert.equal(fs.existsSync(logFile), true, "expected fake git wrapper to log symbolic-ref lookup");
    const lines = fs.readFileSync(logFile, "utf8").trim().split(/\r?\n/).filter(Boolean);
    assert.equal(lines.length, 1, `expected exactly 1 symbolic-ref lookup, got ${lines.length}`);
  });
});
