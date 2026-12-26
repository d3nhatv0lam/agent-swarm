/**
 * `d3n-swarm finish` above the draft PR: waits for the checks, merges, and runs the release commands
 * (docs/specs/2026-12-25-autonomy-full/contracts.md, C-10). `c` and `state` are described at the call in cmd/finish.mjs.
 */
import os from "node:os";
import path from "node:path";
import { git } from "./git.mjs";
import { attempt, backToDraft, commitChecks, gitEnv, mergePr, newLog, readyPr, say, seeSignals, viewPr } from "./github.mjs";
import { runArgv } from "./proc.mjs";
import { gitOrFail } from "./worktree.mjs";

const MINUTE = 60_000;
const ROUND = 30_000;
const CHECKS_LIMIT = 60 * MINUTE;
const NO_CHECKS_LIMIT = 5 * MINUTE; // many repos run no checks on their main branch, and a merged PR may never get any
const COMMAND_LIMIT = 30 * MINUTE;
const VIEW_TRIES = 5;

export async function mergeAndRelease(c, state) {
  const { wanted, level, url, release } = state;
  const { merged = null, green = false, lowered: notMerged } = state.merged ? { merged: state.merged, lowered: [] } : await merge(c, state);
  const result = (reached, lowered) => ({ level: reached, lowered, merged, released: reached === "release" });
  if (notMerged.length > 0) return result(merged ? "merge" : "draft-pr", [...state.lowered, ...notMerged]);
  if (wanted === "merge") return result("merge", []);

  let lowered = [];
  if (release.length === 0) say(c, `${url} is merged. Nothing is released, because finish.release is empty.`);
  else if (c.record.release) lowered = startedBefore(c, state, merged);
  else if (level === "release") lowered = await releaseNow(c, state, { merged, green });
  else {
    const next = state.lowered.includes("fast-forwarded") ? "" : " A human can run the command again in a terminal, or release by hand."; // finish.mjs has said what to do
    say(c, `${url} is merged, but this call may not release (${state.lowered.join(", ")}).${next}`);
  }
  if (release.length > 0 && c.record.release && lowered.length === 0) return result("release", []);
  return result("merge", [...state.lowered, ...lowered]);
}

/** Whether the watcher is out of time, or got a signal, also during the last call of `gh` or `git`. */
async function late(c) {
  if (c.deadline === undefined) return false;
  await seeSignals();
  return c.now().getTime() >= c.deadline;
}

// --- the checks ---

/**
 * Asks every 30 seconds until each name in `checks` is green, at most 60 minutes after `since`. `ask()` returns the
 * checks that are there, or `{ stop }`, which ends the wait. With `none`, it ends with these reasons when none of the
 * checks is there after 5 minutes. Returns `{ stop }`, or `{ lowered, error }`: `lowered` is empty when all are green, and
 * `error` is there when GitHub could not be asked at the end.
 */
async function waitForChecks(c, { checks, since, ask, none = null }) {
  let seen = [];
  let error;
  const isGreen = (name) => seen.some((s) => s.name === name) && seen.every((s) => s.name !== name || s.state === "success");
  for (; ; await c.sleep(ROUND)) {
    if (await late(c)) return { lowered: ["deadline"], error };
    const answer = attempt(ask);
    const { value } = answer;
    error = answer.error; // no result: ask again in the next round
    if (value?.stop) return value;
    if (value) seen = value;
    const failed = checks.filter((name) => seen.some((s) => s.name === name && s.state === "failure"));
    if (failed.length > 0) return { lowered: failed.map((name) => `checks-failed: ${name}`) };
    if (!error && checks.every(isGreen)) return { lowered: [] };
    const waited = c.now().getTime() - since;
    if (none && !error && waited >= NO_CHECKS_LIMIT && !seen.some((s) => checks.includes(s.name))) return { lowered: none };
    const hopeless = ["gh-auth", "gh-missing"].includes(error?.details.reason); // only a human can change that
    if (hopeless || waited >= CHECKS_LIMIT) return { lowered: checks.filter((name) => !isGreen(name)).map((name) => `checks-timeout: ${name}`), error };
  }
}

const WHY = {
  deadline: "the time limit of the watcher was reached",
  "checks-failed": "a check did not succeed for this commit",
  "checks-timeout": "no green result was seen for a check",
  "tree-changed": "the base branch moved, so the merged files are not the tested ones, and none of the checks ran on the merge commit"
};
const why = ({ lowered, error }) => [...lowered.map((word) => `${WHY[word.split(":")[0]]} (${word})`), ...(error ? [`GitHub could not be asked: ${error.message}`] : [])].join("; ");

// --- the merge ---

/** Returns `{ merged, green, lowered }`; `green`: this call merged it after its checks. Without `merged`, the PR is a draft again, unless GitHub refused that or did not answer, or it is merged with another commit. */
async function merge(c, { url, base, commit, checks, mergeMethod }) {
  let arrived = false;
  const mergedPr = (pr) => (pr.headRefOid === commit ? { merged: pr.mergeCommit, into: pr.baseRefName } : { lowered: ["merge-failed"], other: pr.headRefOid });
  /** The checks of the tested commit, or why there will be no merge. */
  const look = () => {
    const pr = viewPr(c, url);
    if (pr.state === "MERGED") return pr.mergeCommit ? { stop: mergedPr(pr) } : []; // without the commit: ask again
    if (pr.state !== "OPEN") return { stop: { lowered: ["merge-failed"], text: `it is ${pr.state.toLowerCase()}` } };
    if (pr.baseRefName !== base) return { stop: { lowered: ["no-confirmation"], text: `it now goes into ${pr.baseRefName}, but ${base} was allowed` } };
    if (pr.headRefOid === commit) arrived = true;
    else if (arrived) return { stop: { lowered: ["merge-failed"], text: `someone pushed ${pr.headRefOid} to its branch, but ${commit} was tested` } };
    return pr.headRefOid === commit ? pr.checks : []; // GitHub may show the commit before the push for a moment
  };
  const since = c.now().getTime();
  const wait = async () => {
    const res = await waitForChecks(c, { checks, since, ask: look });
    if (res.stop) return res.stop;
    return res.lowered.length > 0 ? { lowered: res.lowered, text: why(res) } : null;
  };
  const end = ({ merged, into, green, lowered = [], text, other }) => {
    if (merged) {
      c.save({ merged, madeReady: false });
      if (into === base) return { merged, green, lowered };
      say(c, `${url} was merged into ${into}, but ${base} was allowed. Nothing is released; look at that merge.`);
      return { merged, lowered: ["no-confirmation"] };
    }
    if (other) {
      say(c, `${url} is merged already, but with the commit ${other}, and ${commit} was tested. finish releases nothing of it: look at that merge.`);
      return { lowered };
    }
    say(c, `${url} was not merged: ${text}. Look at the PR, then merge it by hand or run the command again.`);
    backToDraft(c, url);
    return { lowered };
  };

  const before = await wait();
  if (before) return end(before);
  c.save({ madeReady: true });
  const { error: notReady } = attempt(() => readyPr(c, url));
  if (notReady) return end({ lowered: ["merge-failed"], text: notReady.message });
  const after = await wait(); // a human may have changed the PR, and "ready" can start its checks again
  if (after) return end(after);
  if (await late(c)) return end({ lowered: ["deadline"], text: why({ lowered: ["deadline"] }) });

  const { error } = attempt(() => mergePr(c, url, { method: mergeMethod, commit }));
  // Only GitHub knows whether it is merged, whatever the exit code was.
  for (let i = 1; i <= VIEW_TRIES; i++) {
    const { value: pr } = attempt(() => viewPr(c, url));
    if (pr?.state === "MERGED" && pr.mergeCommit) return end({ ...mergedPr(pr), green: true });
    if (pr && pr.state !== "MERGED") {
      return end(error ? { lowered: ["merge-failed"], text: error.message } : { lowered: ["merge-queued"], text: "GitHub accepted the merge but did not do it at once, as with a merge queue or auto-merge" });
    }
    if (i < VIEW_TRIES) await c.sleep(ROUND);
  }
  // Trying does no harm: GitHub refuses to make a merged PR a draft, and then the next call goes on from the merge.
  say(c, `GitHub did not say whether ${url} is merged. finish now tries to turn it back into a draft, which works only while it is open; if that fails, it may be merged already. Look at the PR, then run the command again: it goes on from what GitHub says then.`);
  backToDraft(c, url);
  return { lowered: ["merge-failed"] };
}

// --- the release ---

/** Exists when a release command was started for this merge, because each one writes to it. */
const logOf = (c, merged) => path.join(c.autoDir, `finish-release-${merged}.log`);

/** Never runs a command. Returns [] when the release of this very merge is complete, else the reason. */
function startedBefore(c, { release }, merged) {
  const { startedAt, done, failed } = c.record.release;
  if (done === release.length && failed === null && c.fs.existsSync(logOf(c, merged))) return [];
  say(c, `A release was started before, at ${startedAt}, and came as far as ${done} of ${release.length} commands${failed ? ` (${failed})` : ""}. No release command runs again: check by hand what was published, and do the rest by hand.`);
  return ["release-started-before"];
}

/** Runs the release commands at the merge commit. Only for a `finish.json` without a release. Returns [] or the reasons why it is not complete. */
async function releaseNow(c, { url, commit, checks, release }, { merged, green }) {
  const notReleased = (lowered, text) => {
    say(c, `${merged} is merged but not released: ${text}`);
    return lowered;
  };
  const { repoRoot } = c.paths;
  const tooLate = () => notReleased(["deadline"], `${WHY.deadline} before the release began. No release command was started. To release later, run d3n-swarm finish ${c.specRel} in a terminal, or start d3n-swarm auto again.`);
  if (await late(c)) return tooLate();
  const again = "No release command was started, so you can run the command again.";
  const dir = c.fs.mkdtempSync(path.join(os.tmpdir(), "d3n-release-"));
  const tree = path.join(dir, "worktree");
  try {
    try {
      gitOrFail(repoRoot, ["fetch", "--no-tags", "--no-recurse-submodules", "origin", merged], { ...c.gitOpts, env: gitEnv(c) });
      const [now, tested] = gitOrFail(repoRoot, ["rev-parse", `${merged}^{tree}`, `${commit}^{tree}`], c.gitOpts).trim().split(/\s+/);
      const same = now === tested;
      if (!same || !green) {
        const ofTested = () => {
          const pr = viewPr(c, url);
          return pr.headRefOid === commit ? pr.checks : [];
        };
        const none = same ? checks.map((name) => `checks-timeout: ${name}`) : ["tree-changed"];
        const res = await waitForChecks(c, { checks, since: c.now().getTime(), ask: same ? ofTested : () => commitChecks(c, merged), none });
        if (res.lowered.length > 0) return notReleased(res.lowered, `${why(res)}. ${again} It releases when the checks are green on ${same ? commit : merged}.`);
      }
      gitOrFail(repoRoot, ["worktree", "add", "--detach", tree, merged], c.gitOpts);
      if (await late(c)) return tooLate();
      await bootstrap(c, tree);
    } catch (err) {
      return notReleased(["release-failed: 0"], `${err.message}. ${again}`);
    }
    if (await late(c)) return tooLate(); // the last moment: after the record, a release is finished
    return await runCommands(c, release, { merged, cwd: tree });
  } finally {
    removeTree(c, dir, tree);
  }
}

async function bootstrap(c, cwd) {
  const { bootstrap: argv = [], bootstrapTimeoutSec = 300 } = c.config.worktree ?? {};
  if (argv.length === 0) return;
  const logFile = path.join(c.autoDir, "finish-bootstrap.log");
  const failed = await runCommand(c, argv, { cwd, timeoutMs: Math.min(bootstrapTimeoutSec * 1000, 2 ** 31 - 1), logFile });
  if (failed) throw new Error(`worktree.bootstrap ${failed}; its output is in ${logFile}`);
}

async function runCommands(c, commands, { merged, cwd }) {
  const logFile = logOf(c, merged);
  // From here on no call ever runs a release command again, because publishing twice cannot be undone.
  c.save({ release: { startedAt: c.now().toISOString(), done: 0, failed: null } });
  for (const [i, argv] of commands.entries()) {
    const failed = await runCommand(c, argv, { cwd, timeoutMs: COMMAND_LIMIT, logFile, append: i > 0 });
    if (failed) {
      const text = `command ${i + 1}, ${JSON.stringify(argv)}, ${failed}`;
      c.save({ release: { ...c.record.release, failed: text } });
      say(c, `${merged} is merged, but the release stopped after ${i} of ${commands.length} commands: ${text}. Its output is in ${logFile}. No release command runs again: check by hand what was published, and do the rest by hand.`);
      return [`release-failed: ${i + 1}`];
    }
    c.save({ release: { ...c.record.release, done: i + 1 } });
  }
  return [];
}

/** Returns null, or how the command failed. */
async function runCommand(c, argv, options) {
  const { SWARM_SESSION_ID, ...env } = c.env; // the watcher ends what carries it, and nothing may cut off a release
  try {
    if (!options.append) newLog(c, options.logFile);
    const { exit, timedOut } = await runArgv(argv, { ...options, env });
    if (timedOut) return `ran longer than ${Math.round(options.timeoutMs / 1000)} seconds and was stopped`;
    return exit === 0 ? null : `ended with exit code ${exit}`;
  } catch (err) {
    return `could not be started: ${err.message}`;
  }
}

/** git also forgets a worktree whose folder is gone. A failure here must not hide what the release did. */
function removeTree(c, dir, tree) {
  try {
    c.fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    git(c.paths.repoRoot, ["worktree", "remove", "--force", tree], c.gitOpts);
  } catch (err) {
    say(c, `The temporary worktree ${tree} could not be removed: ${err.message}. Delete it, then run git worktree prune.`);
  }
}
