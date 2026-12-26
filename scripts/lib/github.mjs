/**
 * How `finish` talks to GitHub (docs/specs/2026-12-25-autonomy-full/contracts.md, C-10). `c` is the one of cmd/finish.mjs.
 * - Every call of `gh`. Each checks the exit code and the JSON and throws `E_UNATTENDED_BLOCKED` with the reason
 *   `gh-missing`, `gh-auth` or `gh-failed` when GitHub could not be asked, or refused. So an empty answer really means
 *   "there is none".
 * - What cmd/finish.mjs and finish-merge.mjs both need around these calls: `blocked`, `outputOf`, `attempt`, `say`,
 *   `gitEnv`, `backToDraft`, `newLog` and `seeSignals`.
 */
import { spawnSync } from "node:child_process";
import { setImmediate as turn } from "node:timers/promises";
import { SwarmError, fail } from "./errors.mjs";
import { withoutLogins } from "./finish-plan.mjs";
import { git } from "./git.mjs";
import { validate } from "./schema.mjs";

const TIMEOUT_MS = 120_000;
const MAX_TEXT = 2000;

const object = (properties, required = Object.keys(properties)) => ({ type: "object", required, properties });
const COMMIT = { type: "string", pattern: "^[0-9a-f]{40}$" };
const URL = { type: "string", pattern: "^https?://[^\\s]+$" };
const NAME = { type: "string", minLength: 1 };
const BOOL = { type: "boolean" };
const ENTRIES = { type: "array", items: { type: "object" } };
const LIST = { type: "array", items: object({ url: URL, isDraft: BOOL, isCrossRepository: BOOL, baseRefName: NAME }) };
const VIEW = object({
  state: { enum: ["OPEN", "CLOSED", "MERGED"] },
  isDraft: BOOL,
  headRefName: NAME,
  headRefOid: COMMIT,
  baseRefName: NAME,
  mergeCommit: { anyOf: [{ type: "null" }, object({ oid: COMMIT })] },
  statusCheckRollup: { anyOf: [{ type: "null" }, ENTRIES] }
});

/** Stops `finish` with one of the reasons in C-10. */
export function blocked(reason, text, details = {}) {
  fail("E_UNATTENDED_BLOCKED", { reason, hint: text, ...details }, text);
}

/** The end of what a program printed. */
export const outputOf = (res) => withoutLogins(res.stderr || res.error?.message || res.stdout || `exit code ${res.status}`).trim().slice(-MAX_TEXT);

/** What a call to GitHub gave, as `{ value }`, or `{ error }` when GitHub could not be asked or refused. */
export function attempt(call) {
  try {
    return { value: call() };
  } catch (err) {
    if (err instanceof SwarmError) return { error: err };
    throw err;
  }
}

/**
 * The environment for git commands that use the network: without a human at a terminal, they must not wait for a password.
 * With the watcher, ssh must not ask either; an ssh command that the user has set stays.
 */
export function gitEnv(c) {
  if (c.io.isTTY === true && !c.watcher) return c.env;
  const env = { ...c.env, GIT_TERMINAL_PROMPT: "0" };
  if (!c.watcher || env.GIT_SSH_COMMAND || env.GIT_SSH) return env;
  if (git(c.paths.repoRoot, ["config", "core.sshCommand"], { ...c.gitOpts, env }).stdout?.trim()) return env;
  return { ...env, GIT_SSH_COMMAND: "ssh -o BatchMode=yes" };
}

/** Tells the human one sentence, whatever the result says. */
export const say = (c, text) => c.io.write(`${text.replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, " ")}\n`);

/** Makes an empty log for `runArgv`, which only its owner can read; `runArgv` keeps the mode of a file that exists. */
export function newLog(c, file) {
  c.fs.rmSync(file, { force: true });
  c.fs.writeFileSync(file, "", { flag: "wx", mode: 0o600 });
}

/**
 * Lets Node handle a signal that came during a synchronous call of `gh` or `git`; it does so only in the poll phase of its
 * event loop. Code that goes on after a child has ended is in that phase already, and then the first turn ends before
 * the next poll. So it takes two.
 */
export async function seeSignals() {
  await turn();
  await turn();
}

function gh(c, args, input = "") {
  const name = `gh ${args.slice(0, 2).join(" ")}`;
  const res = (c.spawn ?? spawnSync)("gh", args, {
    cwd: c.paths.repoRoot,
    // Colors would make the JSON unreadable, and a question would wait for ever.
    env: { ...c.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1", CLICOLOR_FORCE: undefined, GH_FORCE_TTY: undefined },
    encoding: "utf8",
    input,
    timeout: TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true
  });
  if (res.error?.code === "ENOENT") blocked("gh-missing", "The GitHub CLI `gh` is not on PATH: install it, then run the command again");
  if (res.status === 0 && !res.error) return String(res.stdout ?? "");
  const text = outputOf(res);
  if (res.status === 4 || /HTTP 401\b/.test(text)) blocked("gh-auth", `gh is not logged in: run gh auth login, then run the command again (${text})`);
  return blocked("gh-failed", `${name} failed: ${text}`);
}

function ghJson(c, args, schema) {
  const text = gh(c, args);
  let problem;
  try {
    const value = JSON.parse(text);
    const { ok, errors } = validate(schema, value);
    if (ok) return value;
    problem = errors.map((e) => `${e.path}: ${e.message}`).join("; ");
  } catch {
    problem = "it is not JSON";
  }
  return blocked("gh-failed", `gh ${args.slice(0, 2).join(" ")} gave an answer that cannot be used: ${problem}`);
}

/**
 * A check run or a commit status as `{ name, state }`: "success", "pending" or "failure". Only success is green, so a
 * skipped or neutral check is a "failure".
 */
function checkOf(entry) {
  const lower = (v) => String(v ?? "").toLowerCase();
  const isStatus = Object.hasOwn(entry, "context");
  const pending = isStatus ? ["pending", "expected"].includes(lower(entry.state)) : lower(entry.status) !== "completed";
  const good = lower(isStatus ? entry.state : entry.conclusion) === "success";
  return { name: isStatus ? entry.context : entry.name, state: pending ? "pending" : good ? "success" : "failure" };
}

/** The open PRs of this branch, `[{ url, isDraft, baseRefName }]`, without those that a fork opened from a branch of the same name. */
export function listOpenPrs(c, branch) {
  const list = ghJson(c, ["pr", "list", "--head", branch, "--state", "open", "--limit", "100", "--json", "url,isDraft,isCrossRepository,baseRefName"], LIST);
  return list.filter((pr) => !pr.isCrossRepository);
}

/** `{ state, isDraft, headRefName, headRefOid, baseRefName, mergeCommit: sha | null, checks: [{ name, state }] }`. */
export function viewPr(c, url) {
  const { mergeCommit, statusCheckRollup, ...pr } = ghJson(c, ["pr", "view", url, "--json", Object.keys(VIEW.properties).join(",")], VIEW);
  return { ...pr, mergeCommit: mergeCommit?.oid ?? null, checks: (statusCheckRollup ?? []).map(checkOf) };
}

export const defaultBranchOf = (c) => ghJson(c, ["api", "repos/{owner}/{repo}"], object({ default_branch: NAME })).default_branch;

/** Returns the URL. */
export function createDraftPr(c, { branch, base, title, body }) {
  const out = gh(c, ["pr", "create", "--draft", "--head", branch, "--base", base, "--title", title, "--body-file", "-"], body);
  const url = out.trim().split(/\s+/).pop();
  if (!validate(URL, url).ok) blocked("gh-failed", "gh pr create did not print the URL of the PR; the next call looks for it");
  return url;
}

export const editPr = (c, url, { title, body }) => void gh(c, ["pr", "edit", url, "--title", title, "--body-file", "-"], body);
export const readyPr = (c, url) => void gh(c, ["pr", "ready", url]);
export const undoReadyPr = (c, url) => void gh(c, ["pr", "ready", url, "--undo"]);

/** `method`: "squash", "merge" or "rebase". No error is no proof of a merge: ask `viewPr` afterwards. */
export const mergePr = (c, url, { method, commit }) => void gh(c, ["pr", "merge", url, `--${method}`, "--match-head-commit", commit]);
export const disableAutoMerge = (c, url) => void gh(c, ["pr", "merge", url, "--disable-auto"]);

/**
 * Undoes what `finish` did to the PR. A PR that a human made ready stays ready. When it fails,
 * `c.record.madeReady` stays true, so that the next call does not take it for the work of a human.
 */
export function backToDraft(c, url) {
  if (!c.record.madeReady) return;
  attempt(() => disableAutoMerge(c, url)); // fails when there is none
  const { error } = attempt(() => undoReadyPr(c, url));
  if (error) return say(c, `${url} could not be turned back into a draft: ${error.message}. The next call tries it again; until then, someone could merge it.`);
  c.save({ madeReady: false });
}

/** All check runs and statuses of a commit, `[{ name, state }]` as in `viewPr`. Empty: there are none (yet). */
export function commitChecks(c, sha) {
  const all = (what, key) => {
    const found = [];
    for (let page = 1; ; page++) {
      const res = ghJson(c, ["api", `repos/{owner}/{repo}/commits/${sha}/${what}?per_page=100&page=${page}`], object({ total_count: { type: "integer" }, [key]: ENTRIES }));
      found.push(...res[key].map(checkOf));
      if (res[key].length === 0 || found.length >= res.total_count) return found;
    }
  };
  return [...all("check-runs", "check_runs"), ...all("status", "statuses")];
}
