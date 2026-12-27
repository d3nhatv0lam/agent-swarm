/**
 * Shell command scanner and dangerous-command matcher for the v3 hook (plan 05-thin-hook, Contracts section 2; ADR-0020).
 * One scan, plain spellings only. No cwd tracking beyond protected dirs, no expansion, unknown => no hit.
 */
import os from "node:os";
import path from "node:path";
import { COMMA, PS_DRIVE, TOO_LARGE, cmdletTargets, copied, isHookDir, isUpdate, plain, psProgram, scan, scanPowerShell, trimmed, unjoined, withDrivePaths, workLimit } from "./shell-scan.mjs";
import { progOf, wrapperLength } from "./wrappers.mjs";

export { withDrivePaths };
const words = (s) => s.split(" ");
const KEYWORDS = new Set(words("then do else elif if while until { ! time coproc"));
export const LAUNCHERS = new Set(words("sudo env command nohup exec nice timeout xargs builtin rtk npx bunx pnpx uvx"));
const SHELLS = new Set(words("sh bash zsh dash ksh pwsh powershell cmd"));
const OPT_IN = /^(\$env:AGENT_SWARM_ALLOW_PUBLISH(=|$)|AGENT_SWARM_ALLOW_PUBLISH=)/i;

const LAUNCHER_OPTS = { sudo: /^-[ug]$/, timeout: /^(-s|--signal)$/, xargs: /^-[Ida]$/, env: /^-[uC]$/, npx: /^(-p|--package)$/ };
const TWO_WORD = { pnpm: /^(dlx|exec)$/, yarn: /^(dlx|exec)$/, npm: /^(exec|x)$/, bun: /^x$/, uv: /^run$/, pipx: /^run$/, poetry: /^run$/, rtk: /^bypass$/ };

/** Drops keywords, NAME=value, launchers and declared wrappers; returns [program, ...args]. */
function argvOf(list, wrappers) {
  for (let i = 0; i < list.length;) {
    if (KEYWORDS.has(list[i]) || /^\w+\+?=/.test(list[i])) { i++; continue; }
    const wrapped = wrapperLength(list, i, wrappers, (a, b) => progOf(a) === progOf(b));
    if (wrapped > 0) {
      for (i += wrapped; i < list.length && list[i].startsWith("-");) i++;
      continue;
    }
    const prog = progOf(list[i]);
    const next = list[i + 1], two = Boolean(next && Object.hasOwn(TWO_WORD, prog) && TWO_WORD[prog].test(next));
    if (two || LAUNCHERS.has(prog)) {
      const valued = !two && Object.hasOwn(LAUNCHER_OPTS, prog) ? LAUNCHER_OPTS[prog] : null;
      for (i += two ? 2 : 1; i < list.length && /^(-|\d+[smh]?$|\w+=)/.test(list[i]); i++) {
        if (!two && prog === "command" && /^-[a-zA-Z]*[vV]/.test(list[i])) return [];
        if (valued?.test(list[i])) i++;
      }
    } else if (/^(python3?|py)$/.test(prog) && next === "-m") i += 2;
    else if (/^(pnpm|yarn|bun)$/.test(prog) && next && (Object.hasOwn(PUBLISH, next) || Object.hasOwn(DEPLOY, next))) i++;
    else return [prog, ...list.slice(i + 1)];
  }
  return [];
}

// Options that take a value, per program. Everything else starting with "-" is a flag.
const VALUE_OPTS = {
  git: "-C -c --git-dir --work-tree --namespace --exec-path --config-env", gh: "-R --repo", npm: "-w --workspace --prefix -C --registry --tag --otp --access",
  pnpm: "-F --filter -C --dir --registry --tag", yarn: "--cwd", bun: "--cwd", cargo: "--manifest-path --color --config -Z", docker: "-H --host -c --context --config -f --file -p --project-name --env-file",
  kubectl: "-n --namespace --context --kubeconfig --cluster --user", helm: "-n --namespace --kube-context --kubeconfig", gcloud: "--project --account --configuration", firebase: "-P --project",
  fly: "-a --app -c --config", vercel: "--cwd --scope -t --token", netlify: "--filter", uv: "--directory --project", poetry: "-C --directory -P --project", dotnet: ""
};
for (const k in VALUE_OPTS) VALUE_OPTS[k] = new Set(words(VALUE_OPTS[k]));
const ALIAS = { podman: "docker", flyctl: "fly", gradlew: "gradle", mvnw: "mvn", pip3: "pip" };

/** Positional words before `--`, skipping flags and known value options. */
function positionals(prog, args, skip = (a) => VALUE_OPTS[prog]?.has(a)) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    if (prog && args[i] === "--") break;
    if (args[i].startsWith("-")) { if (skip(args[i], args[i + 1])) i++; } else out.push(args[i]);
  }
  return out;
}

// program: [verb paths matched at the first positionals]
const PUBLISH = {
  npm: "publish|stage publish|stage approve", pnpm: "publish", yarn: "publish", bun: "publish", cargo: "publish", uv: "publish", poetry: "publish", changeset: "publish", twine: "upload", gem: "push", dotnet: "nuget push",
  docker: "push|image push|compose push|manifest push", gh: "pr merge|release create|release new"
};
const DEPLOY = {
  kubectl: "apply|delete", helm: "install|upgrade", terraform: "apply|destroy", vercel: "deploy", netlify: "deploy", firebase: "deploy", fly: "deploy", gcloud: "run deploy|app deploy|functions deploy"
};
const DEPS = {
  npm: "install|i|add|in|ins|inst|insta|instal|isnt|isnta|isntal|isntall|it|install-test|link|ln|uninstall|remove|rm|un|update|up|upgrade|dedupe|audit fix", pnpm: "install|i|add|remove|rm|update|up|upgrade|dedupe", yarn: "install|add|remove|up|upgrade|dedupe", bun: "install|i|add|remove|rm|update",
  pip: "install|uninstall", uv: "add|remove|lock|sync|pip install|pip uninstall", poetry: "add|remove|update|lock|install", cargo: "add|remove|rm|update", go: "get|install|mod tidy|mod edit|mod init|mod vendor", dotnet: "add package|remove package"
};
for (const t of [PUBLISH, DEPLOY, DEPS]) for (const k in t) t[k] = t[k].split("|").map(words);
const HARMLESS = /^--(help|dry-run(=(?!(none|false)$).+)?)$/;
const FROZEN = /^--(frozen-lockfile|immutable|locked|frozen)$/;
const HISTORY = new Set(words("commit rebase reset cherry-pick merge am revert pull switch checkout"));

function ruleGroup(argv) {
  const prog = ALIAS[argv[0]] ?? argv[0], args = argv.slice(1);
  if (args.some((a) => HARMLESS.test(a))) return null;
  if (prog === "git") return gitGroup(args);
  let pos = positionals(prog, args);
  if (prog === "yarn" && pos[0] === "workspace") pos = pos.slice(2);
  if (prog === "yarn" && pos[0] === "npm") pos = pos.slice(1);
  if (prog === "gcloud" && /^(alpha|beta)$/.test(pos[0])) pos = pos.slice(1);
  const hit = (table) => (Object.hasOwn(table, prog) ? table[prog] : []).some((p) => p.every((v, i) => pos[i] === v));
  if (hit(PUBLISH) || (prog === "docker" && /^(build|buildx|compose)$/.test(pos[0]) && args.includes("--push"))) return "publish";
  if ((prog === "mvn" && pos.includes("deploy")) || (prog === "gradle" && pos.some((p) => /(^|:)publish$/.test(p)))) return "publish";
  if (prog === "gh" && pos[0] === "api" && pos.some((p) => /\/pulls\/[^/]+\/merge$/.test(p)) && /(^| )(-X ?|--method[ =])PUT( |$)/i.test(args.join(" "))) return "publish";
  if (prog === "gh" && pos[0] === "workflow" && pos[1] === "run") return "release";
  if (hit(DEPLOY) || (prog === "vercel" && args.includes("--prod"))) return "deploy";
  if (!args.some((a) => FROZEN.test(a)) && (hit(DEPS) || (prog === "yarn" && pos.length === 0 && args.length === 0))) return "deps";
  return null;
}

export function gitSub(args) {
  let i = 0;
  while (i < args.length && args[i].startsWith("-")) i += VALUE_OPTS.git.has(args[i]) ? 2 : 1;
  return [args[i], args.slice(i + 1)];
}

function gitGroup(args) {
  const [sub, rest] = gitSub(args);
  if (sub === "push" && rest.includes("-n")) return null;
  if (sub === "push" || (sub === "subtree" && rest[0] === "push")) return "publish";
  if (sub === "clean") return rest.some((a) => /^(-[a-zA-Z]*f|--force$)/.test(a)) && !rest.some((a) => /^-[a-zA-Z]*n/.test(a)) ? "lose" : null;
  if (sub === "stash") return /^(list|show)$/.test(rest[0] ?? "") ? null : "lose";
  if (sub === "restore") return rest.some((a) => /^(--staged|-S)$/.test(a)) && !rest.includes("--worktree") ? null : "lose";
  if (sub === "reset" && rest.includes("--hard")) return "lose";
  if (sub === "worktree") return !rest[0] || rest[0] === "list" ? null : "history";
  return HISTORY.has(sub) ? "history" : null;
}

const HOOK_FILE = /(^|\/)(\.claude\/settings(\.local)?\.json|\.codex\/(hooks\.json|config\.toml)|\.agents\/hooks\.json)$/i;
const STATE = /(^|\/)\.swarm($|\/?[*{]|\/(current|archive|auto)($|[/*{])|\/config\.json$)/i;
const PROTECTED_DIR = /(^|\/)\.(swarm|claude|codex|agents)(\/|$)/i;
const REMOVERS = new Set(words("rm rmdir rd del erase unlink remove-item mv move move-item rename ren rename-item"));
const fold = (p) => (/^[a-z]:/i.test(p) ? p.toLowerCase() : p), inRoot = (p, root) => Boolean(root) && (fold(p) === fold(root) || fold(p).startsWith(fold(root) + "/"));
const expandHome = (p) => p.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, () => os.homedir().replaceAll("\\", "/"));

const DRIVE = /^[A-Za-z]:[/\\]/;

/** "state" | "bundle" | "hookConfig" | null. Absolute and ~ paths count only inside the repo or a protected root, but one with a drive counts anywhere, because the repo may have a second name there; ~ only inside a protected root. */
function protectedGroup(raw, prog, { repoRoot, protectedRoots, isCheckout, fromCwd = false }) {
  let p = path.posix.normalize(expandHome(raw ?? "").replace(/^(\$PWD|\$\{PWD\})(?=\/)/, ".")).replace(/(.)\/$/, "$1");
  if (protectedRoots.some((r) => inRoot(p, r))) return "bundle";
  if (/\/\.swarm\/(config\.json$|auto($|[/*{]))/i.test(p)) return "state"; // any checkout's
  if (REMOVERS.has(prog) && /\/\.swarm($|\/?[*{])/i.test(p) && isCheckout(p.replace(/\/\.swarm[^/]*(\/[^/]*)?$/i, "/"))) return "state";
  if (/^(~|\$HOME|\$\{HOME\})/.test(raw)) return null;
  if (p.startsWith("/") || (fromCwd && DRIVE.test(p))) { if (!inRoot(p, repoRoot)) return null; p = p.slice(repoRoot.length + 1); }
  if (/(^|\/)\.agents\/plugins\/agent-swarm($|\/)/.test(p)) return "bundle";
  if (STATE.test(p)) return "state";
  return HOOK_FILE.test(p) || /(^|\/)\.(claude|codex)(\/?\*)?$/.test(p) ? "hookConfig" : null;
}

const WRITERS = new Set(words("rm mv cp tee touch mkdir rmdir ln chmod chown truncate install dd rename shred unlink rsync del copy move erase ren rd md set-content add-content clear-content out-file remove-item move-item copy-item new-item rename-item"));
const LAST_ONLY = new Set(words("cp copy install rsync"));
const MAKERS = new Set(words("mkdir md touch new-item"));
// Names that PowerShell or cmd run themselves. The others get a comma as part of the argument, as in `chmod u+x,g+x`.
const TAKES_LIST = new Set(words("rm rmdir rd del erase mv move cp copy md mkdir ren").concat([...WRITERS].filter((w) => /-(item|content|file)$/.test(w))));
const PATH_PARAM = /^(-(?:pspath|path?|l\w*|des\w*|filep\w*)):(.*)$/is;

/** Splits `-Path:a` and the lists of PowerShell; elsewhere a comma is a comma again. */
function psArgs(argv, ps) {
  if (SHELLS.has(argv[0])) return argv; // the command inside decides
  if (!TAKES_LIST.has(argv[0]) && !(ps && /^(set-location|pushd)$/.test(argv[0]))) return (ps ? argv.flatMap((a) => a.split(/(?<=\0) | (?=\0)/)) : argv).map(plain);
  return argv.flatMap((a) => PATH_PARAM.exec(a)?.slice(1) ?? [a]).flatMap((a) => (/^-|\{/.test(a) ? [plain(a)] : a.split(/ ?\0 ?/))).filter(Boolean);
}

/** Programs whose arguments the rules judge. */
export const CHECKED = new Set([
  ...words("git gh sed perl node python python3 py eval export declare typeset set setx cd pushd popd chdir set-location mvn gradle agent-swarm"),
  ...SHELLS, ...WRITERS, ...[PUBLISH, DEPLOY, DEPS, ALIAS, TWO_WORD].flatMap(Object.keys)
]);

/** Write targets of one command, with the rule exceptions for hook-config directories applied. `words` are the arguments with their list marks. */
function targetsOf(argv, words, ps, spend) {
  const prog = argv[0], args = argv.slice(1);
  if (ps && /^(mkdir|md)$/.test(prog)) return cmdletTargets("new-item", words, ps, spend);
  if (/-(item|content|file)$/.test(prog) || (ps && prog === "tee")) return WRITERS.has(prog) ? cmdletTargets(prog, words, ps, spend) : [];
  if (prog === "git") {
    const [sub, rest] = gitSub(args);
    if (!/^(rm|mv|restore|checkout)$/.test(sub ?? "")) return [];
    if ((sub === "rm" && rest.includes("--cached")) || (sub === "restore" && rest.some((a) => /^(--staged|-S)$/.test(a)) && !rest.includes("--worktree"))) return [];
    return rest.filter((a) => !a.startsWith("-"));
  }
  if (prog === "sed" || prog === "perl") {
    if (!args.some((a) => /^(-[a-zA-Z0]*i|--in-place)/.test(a))) return [];
    const opt = /^(-[a-zA-Z0]*e|--expression|-f|--file)$/;
    const files = positionals(null, args, (a, next) => opt.test(a) || (/^(-[a-zA-Z0]*i|--in-place)$/.test(a) && next === ""));
    return args.some((a) => opt.test(a) || /^--expression=/.test(a)) ? files : files.slice(1);
  }
  if (!WRITERS.has(prog)) return [];
  if (prog === "dd") return args.filter((a) => a.startsWith("of=")).map((a) => a.slice(3)).filter(Boolean);
  const plain = prog === "rsync" ? positionals(null, args, (a) => /^(--exclude|--include|--exclude-from|-e)$/.test(a)) : args.filter((a) => !a.startsWith("-"));
  const isCopy = LAST_ONLY.has(prog), isMove = /^(mv|move)$/.test(prog), isMode = prog === "chmod" && /^([0-7]{1,5}|[ugoa]*[-+=][-+=,rwxXstugoa]*)$/.test(plain[0] ?? "");
  if (isCopy || isMove) {
    const t = prog === "rsync" ? -1 : args.findIndex((a) => a === "-t" || /^-des\w*$/i.test(a));
    const dest = t >= 0 ? args[t + 1] : plain.at(-1);
    const sources = t >= 0 ? args.filter((a, i) => i !== t + 1 && !a.startsWith("-")) : plain.slice(0, -1);
    if (!dest) return isMove ? sources : [];
    return copied(sources, dest, isMove);
  }
  return MAKERS.has(prog) ? plain.filter((p) => !isHookDir(p)) : plain.slice(isMode ? 1 : 0);
}

/** `release`: the commands that only `d3n-swarm finish` may run. @returns {{hits: {group: string, argv: string[], moved?: boolean}[], writes: string[], writeEntries: {target: string, isMaker: boolean}[], tooLarge: boolean}} with `tooLarge` the rest of the command is not judged */
export function inspect(command, { repoRoot = null, protectedRoots = [], cwd = null, wrappers = [], release = [], longName = () => null, isCheckout = () => false, shell = null } = {}) {
  protectedRoots = protectedRoots.map((r) => r.replaceAll("\\", "/")); const hits = [], writes = [], writeEntries = [], onDrive = DRIVE.test(cwd ?? repoRoot ?? "");
  const slashed = (p) => (p && onDrive ? p.replaceAll("\\", "/").replace(/\/$/, "") : p); // elsewhere a backslash is part of the name
  const opts = { repoRoot: slashed(repoRoot), protectedRoots, isCheckout };
  const isRooted = (p) => /^[/~$]/.test(p) || (onDrive && DRIVE.test(p));
  const keepBase = (p) => (p && (protectedRoots.some((r) => inRoot(expandHome(p), r)) || (!/^(~|\$HOME)/.test(p) && PROTECTED_DIR.test(p))) ? p : "");
  const normDir = (p) => (p ? path.posix.normalize(p.replace(/\\/g, "/")).replace(/(.)\/$/, "$1") : "");
  // `.swarm` is also `SWARM~1` on Windows; only the file system knows which name is meant.
  const initCwd = cwd ? normDir(cwd) : "";
  // What a `cd` in the command adds to each path. An ordinary folder is free: the number of targets bounds it.
  const added = (dir) => Math.max(0, dir.length - Math.max(initCwd.length, 1024));
  const long = (word, dir) => (!onDrive || !/~\d/.test(word) ? word : word.split("/").map((part, i, all) => {
    if (!/^[^~]{1,6}~\d+(\.[^.~]{1,3})?$/.test(part)) return part;
    const p = expandHome(all.slice(0, i + 1).join("/")).replace(/^(\$PWD|\$\{PWD\})(?=\/)/, ".");
    spend(p.length + added(dir));
    return longName(path.posix.normalize(isRooted(p) ? p : `${dir}/${p}`)) ?? part;
  }).join("/"));
  // In PowerShell `\a` is on the drive of the current folder.
  const located = (word, dir, ps) => long(ps && onDrive && /^\/(?!\/)/.test(word) ? (cwd ?? repoRoot).slice(0, 2) + word : word, dir);
  const spend = workLimit(), starts = release.map((entry) => argvOf(entry, wrappers)).filter((entry) => entry.length > 0);
  let moved = false;
  const moves = (prog, args) => {
    if (/^(cd|pushd|popd|chdir|set-location)$/.test(prog) || (prog === "gh" && args[0] === "pr" && args[1] === "checkout")) return true;
    if (prog !== "git") return false;
    const [sub, rest] = gitSub(args);
    return sub === "switch" || (sub === "checkout" && !(rest.includes("--") && rest.at(-1) !== "--"));
  };
  const visit = (segs, depth, base, curDir, ps) => {
    /** Every target passes here, also null and names that are no files: the first line counts what is built or kept for each. */
    const write = (word, argv, isMaker = false) => {
      spend((word?.length ?? 0) + base.length + added(curDir), 1);
      if (word === null) return;
      if (ps && PS_DRIVE.test(word)) {
        if (/^env:\/?AGENT_SWARM_ALLOW_PUBLISH$/i.test(word) && argv[0] !== "remove-item") hits.push({ group: "optIn", argv });
        return;
      }
      const target = located(word, curDir, ps);
      let full = base && !isRooted(target) ? `${base}/${target}` : target;
      const fromCwd = Boolean(cwd) && !moved && path.posix.normalize(full).startsWith("../");
      if (fromCwd) full = path.posix.normalize(`${slashed(cwd)}/${full}`);
      writes.push(full);
      writeEntries.push({ target: curDir && !/^[/~$]/.test(target) && !DRIVE.test(target) ? path.posix.normalize(`${curDir}/${target}`) : target, isMaker });
      const group = protectedGroup(full, argv[0], { ...opts, fromCwd }) ?? (/^(rm|rmdir|rd|del|remove-item)$/.test(argv[0]) && protectedRoots.some((r) => inRoot(r, trimmed(expandHome(full)))) ? "bundle" : null);
      // The guard lets a worker create its own task folder. It checks the target from here and from the start folder, since a `cd` may fail or end with its subshell.
      if (group) hits.push({ group, argv, ...(isMaker && /^(mkdir|md)$/.test(argv[0]) ? { mkdir: [writeEntries.at(-1).target, target] } : {}) });
    };
    for (const seg of segs) {
      if (seg.tooDeep) throw TOO_LARGE;
      if (/^\$(\(\))?$/.test(seg.words[0]) && !seg.redirects.length) continue; // an unknown program or a value: no rule knows it
      const own = argvOf(seg.words.map(unjoined), wrappers);
      if (ps && own.length) own[0] = psProgram(own[0], seg.words.at(-own.length));
      const argv = psArgs(own, ps).map((a) => long(a, curDir));
      const lead = seg.words.slice(0, seg.words.length - own.length);
      if (seg.words.slice(0, lead.length + 1).some((w) => OPT_IN.test(w) && (!ps || w.endsWith("="))) || (/^(export|declare|typeset|setx?)$/.test(argv[0]) && argv.slice(1).some((w) => /^AGENT_SWARM_ALLOW_PUBLISH(=|$)/.test(w)))) hits.push({ group: "optIn", argv: seg.words.map(plain) });
      const said = seg.redirects.length ? seg.words.map(plain) : [];
      for (const r of seg.redirects) if (r !== "/dev/null" && !/^(nul|\$null)$/i.test(r)) write(plain(r), said);
      if (wrappers.length > 0 && depth < 3) {
        // abc "git push" or abc "CI=1 git push": the wrapper may pass the text to a shell
        for (const w of [...lead, seg.words[lead.length] ?? ""]) if (/\s/.test(w)) visit(ps ? scanPowerShell(w) : scan(w), depth + 1, base, curDir, ps);
      }
      if (!argv.length) continue;
      const prog = argv[0], args = argv.slice(1);
      moved ||= moves(prog, args);
      if (/^(cd|pushd|chdir|set-location)$/.test(prog)) {
        if (!lead.every((w) => KEYWORDS.has(w) || /^(command|builtin|-p|\w+\+?=.*)$/s.test(w))) continue; // `sudo cd x` does not move this shell
        spend(added(curDir) + base.length);
        const to = located(args.find((a) => !a.startsWith("-")) ?? "~", curDir, ps);
        base = keepBase(path.posix.normalize(base && !isRooted(to) ? `${base}/${to}` : to).replace(/(.)\/$/, "$1"));
        curDir = /^(~|\$HOME|\$\{HOME\})/.test(to) ? to : normDir(to.startsWith("/") || DRIVE.test(to) || !curDir ? to : `${curDir}/${to}`);
        continue;
      }
      if (starts.some((entry) => entry.every((w, i) => argv[i]?.replace(/^\.\//, "") === w.replace(/^\.\//, "")))) hits.push({ group: "release", argv });
      if (depth < 3 && (SHELLS.has(prog) || prog === "eval" || (ps && prog === "iex"))) {
        const raw = (seg.raw ?? seg.words).slice(lead.length); // a backslash is no separator in bash
        const i = /^(eval|iex)$/.test(prog) ? 0 : raw.findIndex((a, k) => k > 0 && /^(-[a-z]*c|-command|\/c)$/i.test(a));
        const rest = raw.slice(i + 1);
        if (i < 0 || !rest.length) continue;
        if (ps && /^(iex|pwsh|powershell)$/.test(prog)) {
          const end = visit(scanPowerShell(rest.filter((a) => prog !== "iex" || !/^-c\w*$/i.test(a)).map(plain).join(" ")), depth + 1, base, curDir, ps);
          if (prog === "iex") [base, curDir] = end;
          continue;
        }
        const script = prog === "eval" || prog === "cmd" ? rest.join(" ") : /\s/.test(rest[0]) ? rest[0] : null;
        // PowerShell gets one text and splits its lists, also when bash saw words.
        if (script === null && shell === "bash" && onDrive && /^(pwsh|powershell)$/.test(prog)) rest.forEach((w, k) => { rest[k] = w.replaceAll(",", COMMA); });
        if (script === null) [base, curDir] = visit([{ words: rest, redirects: [] }], depth + 1, base, curDir);
        else {
          const bash = [plain(script), ...(ps && onDrive ? [withDrivePaths(plain(script), false)] : [])]; // the readings of the Bash tool
          for (const text of (ps || onDrive) && /^(pwsh|powershell|cmd)$/.test(prog) ? [withDrivePaths(script)] : bash) visit(scan(text), depth + 1, base, curDir);
        }
        continue;
      }
      const group = ruleGroup(argv);
      if (group) hits.push({ group, argv, moved });
      const at = prog === "node" ? args.findIndex((a) => !a.startsWith("-")) : -1;
      if (!args.some((a) => HARMLESS.test(a)) && (/^agent-swarm([@#].*)?$/.test(prog) || isUpdate(prog, args, at) || (at >= 0 && /(^|[\\/])(self-update|install)\.mjs$/.test(args[at]) && !args.slice(0, at).some((a) => a === "--check" || a === "-c")))) hits.push({ group: "installer", argv });
      for (const target of targetsOf(argv, seg.words.slice(lead.length + 1), ps, spend)) write(target, argv, MAKERS.has(prog));
    }
    return [base, curDir];
  };
  const ps = shell === "powershell";
  let tooLarge = false;
  try {
    if (typeof command === "string") visit(ps ? scanPowerShell(command) : scan(command), 0, keepBase(initCwd), initCwd, ps);
  } catch (err) {
    if (err !== TOO_LARGE) throw err;
    tooLarge = true;
  }
  return { hits, writes, writeEntries, tooLarge };
}
