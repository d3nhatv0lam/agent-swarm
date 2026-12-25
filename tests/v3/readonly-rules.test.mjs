import { test } from "node:test";
import assert from "node:assert/strict";
import { decide } from "../../scripts/lib/run-hook.mjs";
import { scan } from "../../scripts/lib/shell-scan.mjs";
import { readOnlyCommandWrites } from "../../scripts/lib/readonly-rules.mjs";
import { REPO_ROOT, makeTempRepo, runSwarmCli } from "./helpers.mjs";

const WRITES = [
  "find . -delete", "find . -name x -exec rm {} +", "find . -execdir sh -c x ;", "find . -ok rm {} ;", "find a -fprint out", "rtk find . -delete",
  "curl -o out http://a", "curl -oout http://a", "curl -sSLo out http://a", "curl -O http://a", "curl -sO http://a", "curl --output out http://a", "curl --output=out http://a", "curl --outp out http://a",
  "curl --remote-name http://a", "curl -c jar http://a", "curl -D head http://a", "curl -K cfg", "curl --config cfg", "curl --trace-ascii t http://a", "curl -o /dev/null -c jar http://a",
  "git diff --output=x", "git -C . log --output x", "git grep -Otouch x", "git grep -nO x", "git grep --open-files-in-pager=vi x", "git diff --ext-diff",
  "git branch new", "git branch -D old", "git branch -m a b", "git branch -f main HEAD~1", "git branch --set-upstream-to=o/m",
  "GIT_EXTERNAL_DIFF='touch x' git diff", "FOO=1 GIT_PAGER=evil git log", "PATH=. git status", "LD_PRELOAD=./x.so cat a",
  "rg --pre ./x b", "rg --pre=./x b", "Invoke-WebRequest http://a -OutFile x", "npm audit fix", "pnpm audit --fix", "cargo audit fix", "pip-audit --fix", "pip-audit -o out",
  "git grep --open=vi x", "curl -w '%output{x}y' http://a", "curl --ssl-sessions f http://a", "rtk bypass find . -delete", "find . -fls x", "find . -fprintf x %p", "rg --hostname-bin=./x b", "curl --libcurl x http://a", "curl --etag-save x http://a", "curl --hsts x http://a", "curl --alt-svc x http://a", "find.exe . -delete",
  "HOME=. git log", "PAGER=./x git log", "LESS=+!x git log", "LESS=-ox git log", "RIPGREP_CONFIG_PATH=x rg a", "CURL_HOME=. curl http://a", "NODE_OPTIONS=--require=./x npm start", "NODE_OPTIONS='--no-warnings --import ./x' npm start", "git branch --sort -committerdate new"
];
const READS = [
  "find . -name '*.js' -type f", "find . -newer a -print", "curl http://a", "curl -sS -XPOST -d a=1 http://a", "curl -XOPTIONS http://a", "curl -k -I http://a", "curl -H 'Origin: x' http://a", "curl -uoOo:pw http://a",
  "curl -s -o /dev/null -w '%{http_code}' http://a", "curl -so /dev/null http://a", "curl -sD - -o /dev/null http://a", "curl --cookie a=b --compressed --head http://a",
  "git diff HEAD", "git log --oneline -5", "git grep -n Output", "git branch", "git branch -a", "git branch -vv", "git branch --show-current", "git branch --list feat/x", "git branch --contains HEAD",
  "GIT_PAGER=cat git log", "LC_ALL=C git status", "PORT=3000 npm run dev", "rg --pre-glob '*.gz' x", "rg -n pre .", "npm audit", "npm audit --json", "cat fix",
  "git branch --sort -committerdate", "git branch -a --format '%(refname)'", "git branch -vv --abbrev=7", "git branch -a --no-abbrev", "git branch -i --list 'F*'", "git grep -eTODO", "GIT_OPTIONAL_LOCKS=0 git status", "GIT_PAGER=less git log", "LESS=FRX git log", "NODE_OPTIONS=--max-old-space-size=4096 npm run dev", "rtk bypass git diff"
];

test("read-only roles: options that write or execute are detected, ordinary reads are not", () => {
  const writes = (cmd) => scan(cmd).some((seg) => readOnlyCommandWrites(seg.words));
  for (const cmd of WRITES) assert.equal(writes(cmd), true, cmd);
  for (const cmd of READS) assert.equal(writes(cmd), false, cmd);
});

test("the hook denies them for read-only roles only", (t) => {
  const { repoRoot, planRelDir } = makeTempRepo(t);
  assert.equal(runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot }).status, 0);
  const verdict = (agent_type, command) =>
    decide("claude", JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s", agent_id: "r", agent_type, cwd: repoRoot, tool_name: "Bash", tool_input: { command } }), {
      env: { CLAUDE_PROJECT_DIR: repoRoot }, bundleRoot: REPO_ROOT
    }).verdict;
  for (const [role, bad, good] of [
    ["security-agent", "find . -delete", "find . -type f"],
    ["security-agent", "rtk read a > src/x", "rtk read a"],
    ["security-agent", "git branch new", "git branch -a"],
    ["ui-agent", "curl -o src/x http://localhost:3000", "curl -s -o /dev/null -w '%{http_code}' http://localhost:3000"],
    ["spec-reviewer", "GIT_EXTERNAL_DIFF='touch x' git diff", "git diff"],
    ["quality-reviewer", "cd src && GIT_EXTERNAL_DIFF='touch x' git diff", "cd src && git diff"]
  ]) {
    assert.equal(verdict(role, bad), "deny", `${role}: ${bad}`);
    assert.equal(verdict(role, good), "pass", `${role}: ${good}`);
  }
  assert.equal(verdict("code-agent", "find . -name '*.tmp' -exec cat {} +"), "pass", "workers with their own rules are unchanged");
});

test("reviewers can run git only inside the repo and outside .swarm", (t) => {
  const { repoRoot, planRelDir } = makeTempRepo(t);
  assert.equal(runSwarmCli(["start", planRelDir, "--as", "claude", "--json"], { cwd: repoRoot }).status, 0);
  const verdict = (command, cwd = repoRoot) =>
    decide("claude", JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s", agent_id: "r", agent_type: "spec-reviewer", cwd, tool_name: "Bash", tool_input: { command } }), {
      env: { CLAUDE_PROJECT_DIR: repoRoot }, bundleRoot: REPO_ROOT
    }).verdict;
  for (const good of ["git -C src diff", "cd src && git status", "cd src && cd .. && git diff", `cd ${repoRoot} && git -C src log`, "cd $PWD/src && git diff", "git -C 'my dir' diff", "rtk bypass git diff", "cat .swarm/current/orchestrator/verify-green.log", "rtk read .swarm/current/orchestrator/verify-green.log", "cat .swarm/current/run.json", "rtk read .swarm/current/run.json"]) {
    assert.equal(verdict(good), "pass", good);
  }
  for (const bad of ["git -C .swarm/current/scratch/p status", "cd .swarm/current/scratch/p && git status", "cd .swarm && cd current && rtk git status", "git -C /var/tmp/zz status", "cd .. && git status", "cd && git status", "cd $X && git status", "git -C 'x diff' config a.b 1", "git -C x add ."]) {
    assert.equal(verdict(bad), "deny", bad);
  }
});
