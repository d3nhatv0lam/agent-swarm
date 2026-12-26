/**
 * A `gh` for tests. It keeps its pull requests in `state.json`, writes every call to `calls.jsonl`, and answers as
 * gh 2.108.0 does for the commands in C-10 of docs/specs/2026-12-25-autonomy-full/contracts.md. Everything else is
 * misuse: exit code 1, and `calls()` throws.
 *
 * On PATH, `gh` is a link to node itself (a copy on Windows), and NODE_OPTIONS loads this file, which then does the work instead of node.
 * This way it also starts on Windows, where Node cannot start a script or a .cmd file without a shell.
 *
 * What a test can put into the state:
 *   auth: false           not logged in
 *   fail: { "pr edit": "text" }   this command prints the text and ends with 1; its keys are those of `cmd` below
 *   answer: { "pr list": "text" } this command succeeds and prints the text, for example invalid JSON
 *   killBefore / killAfter: "pr create"   ends the calling process, once, before or after the command took effect
 *   signalAfter: "pr merge"   sends SIGTERM to the calling process, once, after the command took effect; the command still succeeds
 *   merge: "merged" | "queued" (exit code 0, but the PR stays open) | "refused"
 *   defaultBranch: "main" the one of the repository, for `gh api repos/{owner}/{repo}` ("api repo" in `cmd`) and new PRs
 *   prs: see `addPr`; `headRefOid` is the tip of the branch in the remote unless a PR sets it
 *   commits: { "<sha>": { check_runs: [{ name, status, conclusion }], statuses: [{ context, state }] } }
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const EMPTY = { defaultBranch: "main", auth: true, fail: {}, answer: {}, killBefore: null, killAfter: null, signalAfter: null, killed: 0, merge: "merged", prs: [], commits: {} };

/** Makes `gh` in the folder `bin`, which tests can share, and its files in `dir`. `remote` is the bare repository. */
export function installFakeGh({ bin, dir, remote }) {
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(dir, { recursive: true });
  const exe = path.join(bin, process.platform === "win32" ? "gh.exe" : "gh");
  if (!fs.existsSync(exe)) {
    if (process.platform !== "win32") fs.symlinkSync(process.execPath, exe);
    else fs.copyFileSync(process.execPath, exe); // Windows may refuse to delete a link to a program that runs
  }
  const log = path.join(dir, "calls.jsonl");
  const state = () => JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8"));
  const set = (patch) => fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify({ ...state(), ...patch }, null, 2));
  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify({ ...EMPTY, remote }));
  fs.writeFileSync(log, "");
  return {
    env: { PATH: `${bin}${path.delimiter}${process.env.PATH}`, NODE_OPTIONS: `--import=${pathToFileURL(import.meta.filename).href}`, FAKE_GH: dir },
    state,
    set,
    /** Every call so far: `{ cmd, args, flags, body, cwd }`. */
    calls() {
      const calls = fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
      const wrong = calls.filter((c) => c.misuse);
      if (wrong.length > 0) throw new Error(`gh was used in a way that C-10 does not allow:\n${wrong.map((c) => `gh ${c.args.join(" ")}: ${c.misuse}`).join("\n")}`);
      return calls;
    },
    /** Adds a PR that someone else opened and returns its URL. */
    addPr(pr) {
      const made = newPr(state(), pr);
      set({ prs: [...state().prs, made] });
      return made.url;
    }
  };
}

function newPr(state, pr) {
  const number = state.prs.length + 1;
  return { number, url: `https://github.com/example/demo/pull/${number}`, title: "", body: "", state: "OPEN", isDraft: true, baseRefName: state.defaultBranch, mergeCommit: null, statusCheckRollup: [], autoMerge: false, comments: [], ...pr };
}

// --- the program ---

const VALUE = "value";
const FLAGS = {
  "auth status": { "--active": true, "--hostname": VALUE },
  "pr list": { "--head": VALUE, "--state": VALUE, "--base": VALUE, "--limit": VALUE, "--json": VALUE },
  "pr create": { "--draft": true, "--title": VALUE, "--body": VALUE, "--body-file": VALUE, "--head": VALUE, "--base": VALUE },
  "pr edit": { "--title": VALUE, "--body": VALUE, "--body-file": VALUE },
  "pr comment": { "--body": VALUE, "--body-file": VALUE },
  "pr view": { "--json": VALUE },
  "pr ready": { "--undo": true },
  "pr merge": { "--squash": true, "--merge": true, "--rebase": true, "--match-head-commit": VALUE, "--disable-auto": true },
  api: { "--method": VALUE, "--header": VALUE }
};
const SHORT = { "-H": "--head", "-B": "--base", "-t": "--title", "-b": "--body", "-F": "--body-file", "-d": "--draft", "-s": "--squash", "-m": "--merge", "-r": "--rebase", "-X": "--method", "-L": "--limit" };
const FIELDS = ["autoMergeRequest", "baseRefName", "body", "headRefName", "headRefOid", "isCrossRepository", "isDraft", "mergeCommit", "number", "state", "statusCheckRollup", "title", "url"];
const IDENTITY = { GIT_AUTHOR_NAME: "GitHub", GIT_AUTHOR_EMAIL: "noreply@example.com", GIT_COMMITTER_NAME: "GitHub", GIT_COMMITTER_EMAIL: "noreply@example.com" };

class Answer extends Error {
  constructor(code, text, misuse) {
    super(text);
    Object.assign(this, { code, misuse });
  }
}
const refuse = (text, code = 1) => {
  throw new Answer(code, text);
};
const misuse = (text) => {
  throw new Answer(1, text, text);
};

function parse(args) {
  const cmd = args[0] === "api" ? "api" : args.slice(0, 2).join(" ");
  if (!Object.hasOwn(FLAGS, cmd)) misuse(`unknown command "${cmd}"`);
  const flags = {};
  const rest = [];
  const words = args.slice(cmd.split(" ").length);
  for (let i = 0; i < words.length; i++) {
    if (!words[i].startsWith("-") || words[i] === "-") {
      rest.push(words[i]);
      continue;
    }
    const [, given, value] = /^([^=]+)(?:=([\s\S]*))?$/.exec(words[i]);
    const name = SHORT[given] ?? given;
    const kind = Object.hasOwn(FLAGS[cmd], name) ? FLAGS[cmd][name] : misuse(`unknown flag: ${given}`);
    if (kind === VALUE) flags[name] = value ?? words[++i] ?? misuse(`flag needs an argument: ${given}`);
    else flags[name] = value === undefined || value === "true";
  }
  if (rest.length > 1) misuse(`accepts at most 1 arg, received ${rest.length}`);
  if (cmd === "api" && /^\/?repos\/[^/]+\/[^/]+$/.test(rest[0] ?? "")) return { cmd: "api repo", flags, target: rest[0] };
  return { cmd: cmd === "pr ready" && flags["--undo"] ? "pr ready --undo" : cmd === "pr merge" && flags["--disable-auto"] ? "pr merge --disable-auto" : cmd, flags, target: rest[0] };
}

function runGh(args) {
  const dir = process.env.FAKE_GH;
  const stateFile = path.join(dir, "state.json");
  const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  const save = () => fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
  const log = (entry) => fs.appendFileSync(path.join(dir, "calls.jsonl"), `${JSON.stringify({ args, cwd: process.cwd(), ...entry })}\n`);

  let call;
  try {
    call = parse(args);
  } catch (err) {
    log({ misuse: err.misuse });
    throw err;
  }
  const { cmd, flags, target } = call;
  if (flags["--body-file"] !== undefined) flags["--body"] = fs.readFileSync(flags["--body-file"] === "-" ? 0 : flags["--body-file"], "utf8");
  log({ cmd, flags, target, body: flags["--body"] ?? null });

  const kill = (when) => {
    if (state[when] !== cmd) return;
    state[when] = null;
    state.killed++;
    save();
    process.kill(process.ppid, "SIGKILL");
    process.exit(1);
  };
  const git = (gitArgs, opts = {}) => spawnSync("git", gitArgs, { encoding: "utf8", ...opts, env: { ...process.env, ...IDENTITY, NODE_OPTIONS: "" } });
  const remote = (...gitArgs) => {
    const res = git(["--git-dir", state.remote, ...gitArgs]);
    return res.status === 0 ? res.stdout.trim() : null;
  };
  const tip = (branch) => remote("rev-parse", "--verify", "--quiet", `refs/heads/${branch}`);
  const here = () => git(["symbolic-ref", "--short", "HEAD"]).stdout.trim() || refuse("could not determine current branch: not on any branch");
  const headOf = (pr) => pr.headRefOid ?? tip(pr.headRefName);
  const pick = (pr) => {
    const all = { ...pr, headRefOid: headOf(pr), isCrossRepository: false, autoMergeRequest: pr.autoMerge ? { mergeMethod: "SQUASH" } : null };
    const names = flags["--json"]?.split(",") ?? misuse("the fake answers only with --json");
    for (const name of names) if (!FIELDS.includes(name)) misuse(`Unknown JSON field: "${name}"`);
    return Object.fromEntries(names.sort().map((name) => [name, all[name]]));
  };
  const find = () => {
    const wanted = target ?? here();
    const named = state.prs.filter((p) => [p.url, String(p.number), p.headRefName].includes(wanted));
    return named.find((p) => p.state === "OPEN") ?? named.at(-1) ?? refuse(`no pull requests found for branch "${wanted}"`);
  };
  const checkText = () => {
    if ((flags["--title"]?.length ?? 0) > 256) refuse("GraphQL: Title is too long (maximum is 256 characters)");
    if ((flags["--body"]?.length ?? 0) > 65536) refuse("GraphQL: Body is too long (maximum is 65536 characters)");
  };

  if (!state.auth) refuse(cmd === "auth status" ? "You are not logged into any GitHub hosts. To log in, run: gh auth login" : "To get started with GitHub CLI, please run:  gh auth login", cmd === "auth status" ? 1 : 4);
  if (Object.hasOwn(state.fail, cmd)) refuse(state.fail[cmd]);
  if (Object.hasOwn(state.answer, cmd)) return state.answer[cmd];
  kill("killBefore");

  const DO = {
    "auth status": () => "github.com\n  ✓ Logged in to github.com account example (keyring)",
    "pr list"() {
      const want = (flags["--state"] ?? "open").toUpperCase();
      if (!["OPEN", "CLOSED", "MERGED", "ALL"].includes(want)) misuse(`invalid argument "${want}" for "--state"`);
      const found = state.prs.filter((p) => (want === "ALL" || p.state === want) && (flags["--head"] === undefined || p.headRefName === flags["--head"]) && (flags["--base"] === undefined || p.baseRefName === flags["--base"]));
      return JSON.stringify(found.reverse().slice(0, Number(flags["--limit"] ?? 30)).map(pick));
    },
    "pr create"() {
      if (!flags["--draft"]) misuse("a PR must be created as a draft");
      if (flags["--title"] === undefined || flags["--body"] === undefined) misuse("must provide `--title` and `--body` when not running interactively");
      checkText();
      const head = flags["--head"] ?? here();
      const base = flags["--base"] ?? state.defaultBranch;
      const open = state.prs.find((p) => p.state === "OPEN" && p.headRefName === head && p.baseRefName === base);
      if (open) refuse(`a pull request for branch "${head}" into branch "${base}" already exists:\n${open.url}`);
      if (!tip(head) || !tip(base)) refuse(`pull request create failed: GraphQL: Head sha can't be blank, Base sha can't be blank, Head ref must be a branch, No commits between ${base} and ${head}`);
      if (remote("rev-list", "--count", `${tip(base)}..${tip(head)}`) === "0") refuse(`pull request create failed: GraphQL: No commits between ${base} and ${head}`);
      const pr = newPr(state, { title: flags["--title"], body: flags["--body"], headRefName: head, baseRefName: base });
      state.prs.push(pr);
      return pr.url;
    },
    "pr edit"() {
      checkText();
      const pr = find();
      if (flags["--title"] !== undefined) pr.title = flags["--title"];
      if (flags["--body"] !== undefined) pr.body = flags["--body"];
      return pr.url;
    },
    "pr comment"() {
      const pr = find();
      pr.comments.push(flags["--body"] ?? misuse("a comment needs --body or --body-file"));
      return `${pr.url}#issuecomment-${pr.comments.length}`;
    },
    "pr view": () => JSON.stringify(pick(find())),
    "pr ready"() {
      const pr = find();
      if (pr.state !== "OPEN") refuse(`X Pull request #${pr.number} is ${pr.state.toLowerCase()}. Only draft pull requests can be marked as "ready for review"`);
      pr.isDraft = false;
      return "";
    },
    "pr ready --undo"() {
      const pr = find();
      if (pr.state !== "OPEN") refuse(`X Pull request #${pr.number} is ${pr.state.toLowerCase()}. Only open pull requests can be converted to "draft"`);
      pr.isDraft = true;
      return "";
    },
    "pr merge --disable-auto"() {
      find().autoMerge = false;
      return "";
    },
    "pr merge"() {
      const methods = ["--squash", "--merge", "--rebase"].filter((m) => flags[m]);
      if (methods.length !== 1) misuse("exactly one of --merge, --rebase, or --squash is required when not running interactively");
      const pr = find();
      if (pr.state === "MERGED") return `! Pull request #${pr.number} was already merged`;
      if (pr.state === "CLOSED") refuse(`X Pull request #${pr.number} is closed`);
      if (pr.isDraft) refuse("GraphQL: Pull Request is still a draft (mergePullRequest)");
      const head = headOf(pr);
      if (flags["--match-head-commit"] !== undefined && flags["--match-head-commit"] !== head) refuse("GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)");
      if (state.merge === "refused") refuse("GraphQL: Pull Request is not mergeable (mergePullRequest)");
      if (state.merge === "queued") {
        pr.autoMerge = true;
        return "";
      }
      const base = tip(pr.baseRefName);
      const tree = remote("merge-tree", "--write-tree", base, head) ?? refuse(`X Pull request #${pr.number} is not mergeable: the merge commit cannot be cleanly created`);
      // shortcut: a rebase makes one commit instead of one per commit, until a test needs the single ones
      const oid = remote("commit-tree", tree, "-p", base, ...(methods[0] === "--merge" ? ["-p", head] : []), "-m", `${pr.title} (#${pr.number})`);
      remote("update-ref", `refs/heads/${pr.baseRefName}`, oid);
      Object.assign(pr, { state: "MERGED", headRefOid: head, mergeCommit: { oid } });
      return "";
    },
    "api repo"() {
      if ((flags["--method"] ?? "GET") !== "GET") misuse("the fake answers only GET");
      return JSON.stringify({ name: "demo", full_name: "example/demo", default_branch: state.defaultBranch });
    },
    api() {
      if ((flags["--method"] ?? "GET") !== "GET") misuse("the fake answers only GET");
      const [, sha, what] = /^\/?repos\/[^/]+\/[^/]+\/commits\/([0-9a-f]{40})\/(check-runs|status)(\?.*)?$/.exec(target ?? "") ?? misuse(`unknown endpoint ${target}`);
      if (remote("cat-file", "-t", sha) !== "commit") refuse(`gh: No commit found for SHA: ${sha} (HTTP 422)`);
      const { check_runs = [], statuses = [] } = state.commits[sha] ?? {};
      const query = new URLSearchParams(target.split("?")[1]);
      const size = Math.min(Number(query.get("per_page") ?? 30), 100);
      const onPage = (list) => list.slice((Number(query.get("page") ?? 1) - 1) * size).slice(0, size);
      if (what === "check-runs") return JSON.stringify({ total_count: check_runs.length, check_runs: onPage(check_runs) });
      return JSON.stringify({ state: statuses.length === 0 || statuses.some((s) => s.state === "pending") ? "pending" : statuses.every((s) => s.state === "success") ? "success" : "failure", statuses: onPage(statuses), sha, total_count: statuses.length });
    }
  };
  let text;
  try {
    text = DO[cmd]();
  } catch (err) {
    if (err.misuse) log({ misuse: err.misuse });
    throw err;
  }
  save();
  kill("killAfter");
  if (state.signalAfter === cmd) {
    state.signalAfter = null;
    save();
    process.kill(process.ppid, "SIGTERM");
  }
  return text;
}

if (/^gh(\.exe)?$/i.test(path.basename(process.argv0))) {
  let code = 0;
  try {
    const [first, ...rest] = process.argv.slice(1);
    const text = runGh([path.basename(first ?? ""), ...rest]); // node makes a path of the first word
    if (text) fs.writeSync(1, `${text}\n`);
  } catch (err) {
    fs.writeSync(2, `${err.message}\n`);
    code = err.code ?? 1;
    if (typeof code !== "number") code = 1;
  }
  process.exit(code);
}
