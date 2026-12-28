/** `d3n-swarm init`: sets up a project for its first run (docs/specs/2026-12-27-project-init/contracts.md, C-06). */
import { isUtf8 } from "node:buffer";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { detectExistingInstall } from "../../install.mjs";
import { clean } from "../explain.mjs";
import { branch, git, isClean } from "../git.mjs";
import { hasSwarmRule, isWholeRule, nextGitignore } from "../gitignore.mjs";
import { runArgv } from "../proc.mjs";
import { resolveRun, runDirOf, writeFileAtomicSync } from "../run.mjs";
import { loadSchemas, readConfig } from "../schema.mjs";
import { skillsByRole, unlistedSkills } from "../skills.mjs";
import { detectTestCommands, isOnPath } from "../test-command.mjs";
import { findTrees, isProtectedBranch, protectedBranchSet } from "../worktree.mjs";
import { DEFAULT_RETRIES, SwarmError, envelope, exitFor, fail, parseFlags } from "./common.mjs";

const AUTONOMY = new Map([["", "manual"], ["1", "manual"], ["manual", "manual"], ["2", "auto"], ["auto", "auto"], ["3", "full"], ["full", "full"]]);
const UI_FILE = /\.(css|scss|less|tsx|jsx|vue|svelte)$/;
const CANCELLED = Symbol("input ended");
const GH_TIMEOUT_MS = 5000;

const badBase = (message) => fail("E_BAD_BASE", { hint: message }, message);

function lstatOrNull(file) {
  try {
    return fs.lstatSync(file);
  } catch (err) {
    if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return null;
    throw err;
  }
}

/** The bytes of a file, `null` when there is none. */
const readRaw = (file) => (lstatOrNull(file) ? fs.readFileSync(file) : null);
/** `file` as the user sees it: relative to the root, with `/`. */
const shownPath = (root, file) => path.relative(root, file).split(path.sep).join("/");
const sameBytes = (a, b) => (a === null || b === null ? a === b : a.equals(b));
const gitText = (root, args, env) => {
  const res = git(root, args, { env });
  return res.status === 0 ? String(res.stdout).trim() : null;
};

function refuseRun(root, env) {
  const tree = findTrees(root, env).trees.find((t) => lstatOrNull(runDirOf(t)));
  if (tree) fail("E_RUN_EXISTS", { path: tree }, `a run exists in ${tree}`);
}

function refuseOddFiles(swarmDir, files) {
  const dir = lstatOrNull(swarmDir);
  if (dir && !dir.isDirectory()) badBase(`${swarmDir} is not a folder`);
  for (const file of files) {
    const st = lstatOrNull(file);
    if (st && !st.isFile()) badBase(`${file} is a link or not a regular file`);
  }
}

/** Step 1: every reason why init cannot work here, before any question. */
function look({ cwd, env, bundleRoot }) {
  let paths;
  try {
    paths = resolveRun(cwd);
  } catch (err) {
    if (err?.code !== "E_NO_REPO") throw err;
    fail("E_NO_REPO", { hint: "run git init in your project first" }, err.message);
  }
  const root = paths.repoRoot;

  const dirs = gitText(root, ["rev-parse", "--git-dir", "--git-common-dir"], env)?.split("\n") ?? [];
  const [gitDir, commonDir] = dirs.map((d) => fs.realpathSync(path.resolve(root, d)));
  if (gitDir !== commonDir) {
    const { primary } = findTrees(root, env);
    badBase(primary ? `this is a linked worktree: run init in the primary checkout ${primary}` : "this is a linked worktree: run init in a checkout that is not a linked worktree");
  }

  refuseRun(root, env);

  const files = {
    gitignore: path.join(root, ".gitignore"),
    example: path.join(paths.swarmDir, "config.example.jsonc"),
    config: paths.configFile
  };
  refuseOddFiles(paths.swarmDir, Object.values(files));

  // Read before the check, so a later change is seen before the write.
  const raw = Object.fromEntries(Object.entries(files).map(([key, file]) => [key, readRaw(file)]));
  const checked = readConfig(paths, { bundleRoot });
  if (checked.status === "invalid") fail("E_PLAN_INVALID", { errors: checked.errors }, `Invalid ${shownPath(root, files.config)}`);

  // latin1 keeps every byte of a file that is not UTF-8.
  const encoding = raw.gitignore && !isUtf8(raw.gitignore) ? "latin1" : "utf8";
  return {
    root,
    swarmDir: paths.swarmDir,
    files,
    raw,
    encoding,
    existing: raw.config ? JSON.parse(raw.config.toString("utf8")) : null,
    ignoreText: raw.gitignore?.toString(encoding) ?? null
  };
}

/** The command of a typed answer, or why it is refused. */
function parseCommand(answer) {
  if (answer.startsWith("[")) {
    let list = null;
    try {
      list = JSON.parse(answer);
    } catch {}
    const good = Array.isArray(list) && list.length > 0 && list.every((s) => typeof s === "string" && s !== "");
    return good ? { command: list } : { reason: "a list must be JSON with one or more non-empty strings" };
  }
  if (/["'&|;<>$`\\]/.test(answer)) {
    return { reason: "no shell reads the command, so quotes and & | ; < > $ ` \\ are refused: give a JSON list such as [\"sh\",\"-c\",\"...\"]" };
  }
  return { command: answer.split(/\s+/) };
}

async function askCommand({ ask, say }, suggestions, where) {
  suggestions.forEach((c, i) => say(`  ${i + 1}. ${c.join(" ")}`));
  const enter = suggestions[0]?.join(" ") ?? "skip";
  for (;;) {
    const answer = await ask(`Test command (a number, a command, - to skip; Enter: ${clean(enter)}): `);
    if (answer === "-") return undefined;
    let command;
    if (answer === "") command = suggestions[0];
    else if (/^\d+$/.test(answer)) {
      command = suggestions[Number(answer) - 1];
      if (!command) {
        say(`there is no suggestion ${answer}`);
        continue;
      }
    } else {
      const typed = parseCommand(answer);
      if (typed.reason) {
        say(typed.reason);
        continue;
      }
      command = typed.command;
    }
    if (!command || /[/\\]/.test(command[0]) || isOnPath(command[0], where)) return command;
    for (;;) {
      const keep = await ask(`"${clean(command[0])}" is not on PATH. Enter keeps it, n asks for the command again: `);
      if (keep === "") return command;
      if (keep === "n") break;
      say("press Enter or type n");
    }
  }
}

async function askAutonomy({ ask, say }) {
  say("autonomy is how far agents go alone. With auto and full, code that no human has read is pushed as a feature branch and a draft PR.");
  for (;;) {
    const level = AUTONOMY.get(await ask("autonomy (1 manual, 2 auto, 3 full; Enter: manual): "));
    if (level) return level;
    say("answer 1, 2, 3, manual, auto or full");
  }
}

/** Step 3: what exists keeps its value; only missing keys are added. */
function buildConfig(existing, { command, autonomy, originHead, bundleRoot }) {
  const base = existing ?? {};
  const schema = loadSchemas(bundleRoot)["config.schema.json"].properties;
  const builtIn = protectedBranchSet();
  const config = {
    ...base,
    schema: base.schema ?? schema.schema.const,
    verify: { ...(command && { test: command }), timeoutSec: schema.verify.properties.timeoutSec.default, ...base.verify },
    autonomy: base.autonomy ?? autonomy,
    publish: { mode: schema.publish.properties.mode.enum[0], protectedBranches: [...builtIn], ...base.publish },
    retries: { ...DEFAULT_RETRIES, ...base.retries }
  };
  if (base.defaultBranch === undefined && originHead && !builtIn.has(originHead)) config.defaultBranch = originHead;
  return config;
}

function ignorePatterns(root, env, commands) {
  const has = (name) => lstatOrNull(path.join(root, name)) !== null;
  // Both separators: a command can hold a Windows path.
  const base = (part) => part.split(/[/\\]/).pop();
  const program = (re) => commands.some((c) => re.test(base(c[0])));
  const pytest = commands.some((c) => c.some((part) => /^pytest(\.exe)?$/.test(base(part))));
  return [
    ["node_modules/", has("package.json") || program(/^(npm|pnpm|yarn|bun)(\.cmd|\.exe)?$/)],
    ["__pycache__/", pytest || program(/^(python[\d.]*|py)(\.exe)?$/)],
    [".pytest_cache/", pytest],
    ["target/", program(/^cargo(\.exe)?$/)]
  // The "/" makes git treat a folder that is not there yet as a folder. Only exit 1 means "not ignored".
  ].filter(([pattern, wanted]) => wanted && git(root, ["check-ignore", "--no-index", "-q", pattern], { env }).status === 1)
    .map(([pattern]) => pattern);
}

function lineChanges(before, after) {
  const split = (text) => (text ?? "").split(/\r?\n/).filter(Boolean);
  const minus = (a, b) => {
    const left = [...b];
    return a.filter((line) => {
      const at = left.indexOf(line);
      if (at === -1) return true;
      left.splice(at, 1);
      return false;
    });
  };
  const [old, next] = [split(before), split(after)];
  const added = minus(next, old);
  const removed = minus(old, next);
  // The order of the rules decides what git ignores, so rules that moved are shown too.
  const stayed = (lines, changed) => minus(lines.filter(hasSwarmRule), changed);
  const [was, is] = [stayed(old, removed), stayed(next, added)];
  if (was.join("\n") === is.join("\n")) return { added, removed };
  return { added: [...added, ...is], removed: [...removed, ...was] };
}

/** Globs for the kinds of UI files that git sees in the project. */
function uiGlobsOf(root, env) {
  const files = gitText(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], env)?.split("\0") ?? [];
  return [...new Set(files.map((f) => UI_FILE.exec(f)?.[0]).filter(Boolean))].sort().map((ext) => `**/*${ext}`);
}

async function ghStatus(env, cwd) {
  try {
    // Not in the project: Windows looks for a program in the current folder first.
    const { exit, timedOut } = await runArgv(["gh", "auth", "status"], { cwd, env, timeoutMs: GH_TIMEOUT_MS });
    return timedOut ? null : exit === 0;
  } catch {
    return false; // found, but it cannot start
  }
}

/** Step 7. `ok: null` means unknown. */
async function runChecks({ root, swarmDir, files }, config, { env, platform, bundleRoot }) {
  const where = { env, platform };
  const soft = ["auto", "full"].includes(config?.autonomy) ? "missing" : "note";
  const check = (id, ok, text, command, level = "missing") => ({ id, ok, level, text, command });
  const commit = "git add -A; git commit";
  const uiGlobs = config?.uiGlobs === undefined ? uiGlobsOf(root, env) : [];

  let clear = null;
  try {
    clear = isClean(root, { excludeDirs: [swarmDir] });
  } catch {}
  const name = branch(root, { env });
  const home = (platform === "win32" ? env.USERPROFILE : env.HOME) || os.homedir();

  return [
    check("git-identity", ["user.name", "user.email"].every((key) => gitText(root, ["config", key], env)), "set your git name and email",
      'git config user.name "<name>"; git config user.email "<email>"'),
    check("first-commit", gitText(root, ["rev-parse", "--verify", "-q", "HEAD"], env) !== null, "make the first commit", commit),
    check("clean-tree", clear, "commit the changed files", commit),
    check("branch", !(name && isProtectedBranch(name, config)), "work on a branch that is not protected", "git switch -c feat/<name>"),
    check("hooks", detectExistingInstall({ projectRoot: root, homeDir: home }) !== null, "install the hooks and skills", "npx @d3nhatv0lam/agent-swarm"),
    check("cli", isOnPath("d3n-swarm", where) || (platform === "win32" && isOnPath("d3n-swarm.cmd", where)), "put d3n-swarm on PATH",
      "npx @d3nhatv0lam/agent-swarm --shim-dir <folder on PATH>"),
    check("origin", gitText(root, ["remote", "get-url", "origin"], env) !== null, "add the remote origin", "git remote add origin <url>", soft),
    check("gh", await ghStatus(env, bundleRoot), "log in to GitHub with gh", "gh auth login", soft),
    check("ui-globs", uiGlobs.length === 0, "name the UI files, so that a change to them needs a ui review",
      `add "uiGlobs": ${JSON.stringify(uiGlobs)} to ${shownPath(root, files.config)}`, "note")
  ];
}

async function init(args, ctx) {
  const { cwd = process.cwd(), env = process.env, io, bundleRoot, platform = process.platform } = ctx;
  const { flags } = parseFlags(args, { bool: ["--json"] });
  const where = { env, platform };
  const found = look({ cwd, env, bundleRoot });
  const { root, swarmDir, files, raw, encoding, existing, ignoreText } = found;

  const suggestions = detectTestCommands(root, where);
  const originHead = gitText(root, ["symbolic-ref", "-q", "refs/remotes/origin/HEAD"], env)?.replace(/^refs\/remotes\/origin\//, "");
  const propose = ({ command, autonomy, share }) => {
    const config = buildConfig(existing, { command, autonomy, originHead, bundleRoot });
    // The command of the config was not confirmed now, so only the answer and the files count.
    const commands = [command, ...suggestions].filter(Boolean);
    const gitignore = nextGitignore(ignoreText, { share, patterns: ignorePatterns(root, env, commands) });
    return { config, gitignore, ...lineChanges(ignoreText, gitignore) };
  };
  const shown = (text) => Buffer.from(text, encoding).toString("utf8");
  const skillsOf = (config) => ({ roles: skillsByRole(bundleRoot, root, config), unlisted: unlistedSkills(root, config) });

  if (flags.json || !io?.isTTY) {
    const p = propose({ command: suggestions[0], autonomy: "manual", share: false });
    fail("E_HUMAN_REQUIRED", {
      hint: "run d3n-swarm init in a terminal; nothing was written",
      root,
      config: p.config,
      gitignore: shown(p.gitignore),
      gitignoreAdded: p.added.map(shown),
      gitignoreRemoved: p.removed.map(shown),
      skills: skillsOf(p.config),
      checks: await runChecks(found, p.config, { env, platform, bundleRoot })
    }, "init asks its questions in a terminal");
  }

  const say = (text) => io.write(`${clean(text)}\n`);
  const ask = async (prompt) => {
    try {
      return (await io.readLine(prompt)).trim();
    } catch (err) {
      // Ctrl+D or Ctrl+C at a prompt.
      if (err?.code === "ABORT_ERR") throw CANCELLED;
      throw err;
    }
  };
  const done = async (config, written, cancelled) => ({
    exitCode: 0,
    result: envelope({ root, written, cancelled, skills: skillsOf(config), checks: await runChecks(found, config, { env, platform, bundleRoot }) })
  });

  const configName = shownPath(root, files.config);
  let proposal;
  let writes;
  try {
    const answers = {};
    if (!existing?.verify?.test) answers.command = await askCommand({ ask, say }, suggestions, where);
    if (!existing?.autonomy) answers.autonomy = await askAutonomy({ ask, say });
    if (!existing && (ignoreText ?? "").split("\n").filter(hasSwarmRule).every(isWholeRule)) {
      const chosen = answers.autonomy === "manual" ? "" : ` You chose autonomy ${answers.autonomy}.`;
      say(`A shared ${configName} is committed. It holds rights of agents, and a pull or a branch switch can then change them.${chosen}`);
      answers.share = ["y", "yes"].includes(await ask(`Share ${configName} with the repository? [y/N]: `));
    }
    proposal = propose(answers);

    const source = fs.readFileSync(path.join(bundleRoot, "spec", "config.example.jsonc"));
    const configChanged = !isDeepStrictEqual(proposal.config, existing);
    writes = [
      proposal.gitignore !== (ignoreText ?? "") && { key: "gitignore", content: Buffer.from(proposal.gitignore, encoding) },
      !(raw.example && raw.example.equals(source)) && { key: "example", content: source },
      configChanged && { key: "config", content: `${JSON.stringify(proposal.config, null, 2)}\n` }
    ].filter(Boolean);
    if (writes.length === 0) return done(proposal.config, [], false);

    // Step 5: the preview.
    say(`project: ${root}`);
    if (configChanged) {
      say(`${configName}:`);
      for (const line of JSON.stringify(proposal.config, null, 2).split("\n")) say(line);
    }
    if (proposal.added.length + proposal.removed.length > 0) {
      say(".gitignore:");
      for (const line of proposal.removed) say(`- ${shown(line)}`);
      for (const line of proposal.added) say(`+ ${shown(line)}`);
    }
    if (writes.some((w) => w.key === "example")) say(`${shownPath(root, files.example)}: ${raw.example ? "replaced" : "new"}`);
    if (!lstatOrNull(swarmDir)) say(`Creating ${shownPath(root, swarmDir)}/ turns on the publish gate between runs: agents then cannot push to a protected branch.`);
    if (!["y", "yes"].includes(await ask("Write these files? [y/N]: "))) return done(existing, [], true);
  } catch (err) {
    if (err !== CANCELLED) throw err;
    return done(existing, [], true);
  }

  // Step 6, with the checks again before each write.
  const written = [];
  for (const { key, content } of writes) {
    const file = files[key];
    const rel = shownPath(root, file);
    refuseRun(root, env);
    refuseOddFiles(swarmDir, [file]);
    if (!sameBytes(readRaw(file), raw[key])) badBase(`${rel} changed while init was open`);
    fs.mkdirSync(swarmDir, { recursive: true });
    writeFileAtomicSync(file, content);
    written.push(rel);
  }
  // `skill add` has its place here, after the config is written.
  return done(proposal.config, written, false);
}

export async function run(args, ctx) {
  try {
    return await init(args, ctx);
  } catch (err) {
    if (!(err instanceof SwarmError)) throw err;
    return { exitCode: exitFor(err.code), result: envelope(err) };
  }
}
