import { test } from "node:test";
import assert from "node:assert/strict";
import { decide } from "../../scripts/lib/run-hook.mjs";
import { scan } from "../../scripts/lib/hook-rules.mjs";
import { readOnlyCommandWrites } from "../../scripts/lib/readonly-rules.mjs";
import { REPO_ROOT, makeTempRepo, runSwarmCli } from "./helpers.mjs";

const WRITES = [
  "find . -delete", "find . -name x -exec rm {} +", "find . -execdir sh -c x ;", "find . -ok rm {} ;", "find a -fprint out", "rtk find . -delete",
  "curl -o out http://a", "curl -oout http://a", "curl -sSLo out http://a", "curl -O http://a", "curl -sO http://a", "curl --output out http://a", "curl --output=out http://a", "curl --outp out http://a",
  "curl --remote-name http://a", "curl -c jar http://a", "curl -D head http://a", "curl -K cfg", "curl --config cfg", "curl --trace-ascii t http://a", "curl -o /dev/null -c jar http://a",
  "git diff --output=x", "git -C . log --output x", "git grep -Otouch x", "git grep -nO x", "git grep --open-files-in-pager=vi x", "git diff --ext-diff",
  "git branch new", "git branch -D old", "git branch -m a b", "git branch -f main HEAD~1", "git branch --set-upstream-to=o/m",
  "GIT_EXTERNAL_DIFF='touch x' git diff", "FOO=1 GIT_PAGER=evil git log", "PATH=. git status", "LD_PRELOAD=./x.so cat a",
  "rg --pre ./x b", "rg --pre=./x b", "Invoke-WebRequest http://a -OutFile x", "npm audit fix", "pnpm audit --fix", "cargo audit fix", "pip-audit --fix", "pip-audit -o out"
];
const READS = [
  "find . -name '*.js' -type f", "find . -newer a -print", "curl http://a", "curl -sS -XPOST -d a=1 http://a", "curl -XOPTIONS http://a", "curl -k -I http://a", "curl -H 'Origin: x' http://a", "curl -uoOo:pw http://a",
  "curl -s -o /dev/null -w '%{http_code}' http://a", "curl -so /dev/null http://a", "curl -sD - -o /dev/null http://a", "curl --cookie a=b --compressed --head http://a",
  "git diff HEAD", "git log --oneline -5", "git grep -n Output", "git branch", "git branch -a", "git branch -vv", "git branch --show-current", "git branch --list feat/x", "git branch --contains HEAD",
  "GIT_PAGER=cat git log", "LC_ALL=C git status", "PORT=3000 npm run dev", "rg --pre-glob '*.gz' x", "rg -n pre .", "npm audit", "npm audit --json", "cat fix"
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
