/**
 * Shell command scanner and dangerous-command matcher for the v3 hook (plan 05-thin-hook, Contracts section 2; ADR-0020).
 * One scan, plain spellings only. No cwd tracking beyond protected dirs, no expansion, unknown => no hit.
 */
import os from "node:os";
import path from "node:path";

const MAX_NEST = 20;
const words = (s) => s.split(" ");
const KEYWORDS = new Set(words("then do else elif if while until { ! time coproc"));
const LAUNCHERS = new Set(words("sudo env command nohup exec nice timeout xargs builtin rtk npx bunx pnpx uvx"));
const SHELLS = new Set(words("sh bash zsh dash ksh pwsh powershell cmd"));
const OPT_IN = /^(\$env:AGENT_SWARM_ALLOW_PUBLISH(=|$)|AGENT_SWARM_ALLOW_PUBLISH=)/i;

/** Segments {words, redirects}; text of $(…) and `…` is scanned as commands, heredoc bodies are dropped. */
export function scan(src) {
  const segs = [];
  const run = (start, close, depth) => {
    let seg = { words: [], redirects: [] };
    let word = null, redirect = null, parens = 0, i = start;
    const heredocs = [];
    const add = (s) => { word = (word ?? "") + s; };
    const endWord = () => {
      if (word === null) return;
      if (redirect === "heredoc") heredocs.push(word);
      else if (redirect === "file") seg.redirects.push(word);
      else if (!redirect) seg.words.push(word);
      word = redirect = null;
    };
    const endSeg = () => {
      endWord();
      redirect = null;
      if (seg.words.length || seg.redirects.length) segs.push(seg);
      seg = { words: [], redirects: [] };
    };
    const joined = () => { const m = /^\\\r?\n/.exec(src.slice(i, i + 3)); if (m) i += m[0].length - 1; return Boolean(m); }; // line continuation
    const nested = () => { // at "$(" or "`"
      const tick = src[i] === "`";
      i = run(i + (tick ? 1 : 2), tick ? "`" : ")", depth + 1);
      add("$()");
    };
    const opens = () => depth < MAX_NEST && (src.startsWith("$(", i) || (src[i] === "`" && close !== "`"));
    for (; i < src.length; i++) {
      const c = src[i];
      if (c === "\\") { if (!joined()) add(src[++i] ?? ""); continue; }
      if (c === "'") { const e = src.indexOf("'", i + 1); add(src.slice(i + 1, e < 0 ? src.length : e)); i = e < 0 ? src.length : e; continue; }
      if (c === '"') {
        add("");
        for (i++; i < src.length && src[i] !== '"'; i++) {
          if (opens()) nested();
          else if (src[i] === "\\") { if (!joined()) add(src[++i] ?? ""); }
          else add(src[i]);
        }
        continue;
      }
      if (opens()) { nested(); continue; }
      if (c === close && parens === 0) { endSeg(); return i; }
      if (c === "#" && word === null) { const e = src.indexOf("\n", i); if (e < 0) break; i = e - 1; continue; }
      if (src.startsWith("<<<", i)) { endWord(); i += 2; continue; }
      if (src.startsWith("<<", i)) { endWord(); i += src[i + 2] === "-" ? 2 : 1; redirect = "heredoc"; continue; }
      if (c === "<" || c === ">" || src.startsWith("&>", i)) {
        if (word !== null && /^\d+$/.test(word)) word = null;
        endWord();
        if (c === "<" && src[i + 1] === ">") continue;
        if (c === "&") i++;
        if (c !== "<" && /[>|!]/.test(src[i + 1] ?? "")) i++;
        if (src[i + 1] === "&") { i++; const m = /^(\d+|-)(?=[\s;|&()<>]|$)/.exec(src.slice(i + 1, i + 12)); if (m) { i += m[0].length; continue; } }
        redirect = c === "<" ? "in" : "file";
        continue;
      }
      if (c === "\n") {
        endSeg();
        while (heredocs.length) {
          const tag = heredocs.shift();
          for (let done = false; !done && i < src.length;) {
            const e = src.indexOf("\n", i + 1), end = e < 0 ? src.length : e;
            done = src.slice(i + 1, end).trim() === tag;
            i = end;
          }
        }
        continue;
      }
      if (c === "(") parens++;
      if (c === ")" && parens > 0) parens--;
      if (/[;|&()`]/.test(c)) { endSeg(); continue; }
      if (/\s/.test(c)) { endWord(); continue; }
      add(c);
    }
    endSeg();
    return i;
  };
  run(0, null, 0);
  return segs;
}

const LAUNCHER_OPTS = { sudo: /^-[ug]$/, timeout: /^(-s|--signal)$/, xargs: /^-[Ida]$/, env: /^-[uC]$/, npx: /^(-p|--package)$/ };
const TWO_WORD = { pnpm: /^(dlx|exec)$/, yarn: /^(dlx|exec)$/, npm: /^(exec|x)$/, bun: /^x$/, uv: /^run$/, pipx: /^run$/, poetry: /^run$/, rtk: /^bypass$/ };

/** Drops keywords, NAME=value and launchers; returns [program, ...args]. */
function argvOf(list) {
  for (let i = 0; i < list.length;) {
    if (KEYWORDS.has(list[i]) || /^\w+\+?=/.test(list[i])) { i++; continue; }
    const prog = list[i].split(/[/\\]/).pop().replace(/(?<=.)@.*/, "").replace(/\.(exe|cmd)$/i, "").toLowerCase();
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
  npm: "publish", pnpm: "publish", yarn: "publish", bun: "publish", cargo: "publish", uv: "publish", poetry: "publish", changeset: "publish", twine: "upload", gem: "push", dotnet: "nuget push",
  docker: "push|image push|compose push|manifest push", gh: "pr merge|release create|release new"
};
const DEPLOY = {
  kubectl: "apply|delete", helm: "install|upgrade", terraform: "apply|destroy", vercel: "deploy", netlify: "deploy", firebase: "deploy", fly: "deploy", gcloud: "run deploy|app deploy|functions deploy"
};
const DEPS = {
  npm: "install|i|add|uninstall|remove|rm|un|update|up|upgrade|dedupe|audit fix", pnpm: "install|i|add|remove|rm|update|up|upgrade|dedupe", yarn: "install|add|remove|up|upgrade|dedupe", bun: "install|i|add|remove|rm|update",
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
  if (hit(DEPLOY) || (prog === "vercel" && args.includes("--prod"))) return "deploy";
  if (!args.some((a) => FROZEN.test(a)) && (hit(DEPS) || (prog === "yarn" && pos.length === 0 && args.length === 0))) return "deps";
  return null;
}

function gitSub(args) {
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
const STATE = /(^|\/)\.swarm($|\/?[*{]|\/(current|archive)($|[/*{])|\/config\.json$)/i;
const PROTECTED_DIR = /(^|\/)\.(swarm|claude|codex|agents)(\/|$)/;
const fold = (p) => (/^[a-z]:/i.test(p) ? p.toLowerCase() : p), inRoot = (p, root) => Boolean(root) && (fold(p) === fold(root) || fold(p).startsWith(fold(root) + "/"));
const expandHome = (p) => p.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, () => os.homedir().replaceAll("\\", "/"));

/** "state" | "bundle" | "hookConfig" | null. Absolute and ~ paths count only inside the repo or a protected root; ~ only inside a protected root. */
function protectedGroup(raw, { repoRoot, protectedRoots }) {
  let p = path.posix.normalize(expandHome(raw ?? "").replace(/^(\$PWD|\$\{PWD\})(?=\/)/, ".")).replace(/(.)\/$/, "$1");
  if (protectedRoots.some((r) => inRoot(p, r))) return "bundle";
  if (/^(~|\$HOME|\$\{HOME\})/.test(raw)) return null;
  if (p.startsWith("/")) { if (!inRoot(p, repoRoot)) return null; p = p.slice(repoRoot.length + 1); }
  if (/(^|\/)\.agents\/plugins\/agent-swarm($|\/)/.test(p)) return "bundle";
  if (STATE.test(p)) return "state";
  return HOOK_FILE.test(p) || /(^|\/)\.(claude|codex)(\/?\*)?$/.test(p) ? "hookConfig" : null;
}
const isHookDir = (p) => /(^|\/)\.(claude|codex)(\/?\*)?\/?$/.test(p);

const WRITERS = new Set(words("rm mv cp tee touch mkdir rmdir ln chmod chown truncate install dd rename shred unlink rsync del copy move erase ren rd md set-content add-content clear-content out-file remove-item move-item copy-item new-item rename-item"));
const LAST_ONLY = new Set(words("cp copy copy-item install rsync"));
const MAKERS = new Set(words("mkdir md touch new-item"));

/** Write targets of one command, with the rule exceptions for hook-config directories applied. */
function targetsOf(argv) {
  const prog = argv[0], args = argv.slice(1);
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
  const isCopy = LAST_ONLY.has(prog), isMove = /^(mv|move|move-item)$/.test(prog);
  if (isCopy || isMove) {
    const t = prog === "rsync" ? -1 : args.findIndex((a) => a === "-t");
    const dest = t >= 0 ? args[t + 1] : plain.at(-1);
    const sources = t >= 0 ? args.filter((a, i) => i !== t + 1 && !a.startsWith("-")) : plain.slice(0, -1);
    if (!dest) return isMove ? sources : [];
    if (isHookDir(dest)) {
      const dir = dest.replace(/\/$/, ""); // into .claude/: judged by the resulting file name
      return [...(isMove ? sources : []), ...sources.map((p) => `${dir}/${path.posix.basename(p)}`)];
    }
    return isMove ? [...sources, dest] : [dest];
  }
  return MAKERS.has(prog) ? plain.filter((p) => !isHookDir(p)) : plain;
}

/** @returns {{hits: {group: string, argv: string[], moved?: boolean}[], writes: string[], writeEntries: {target: string, isMaker: boolean}[]}} */
export function inspect(command, { repoRoot = null, protectedRoots = [], cwd = null } = {}) {
  protectedRoots = protectedRoots.map((r) => r.replaceAll("\\", "/")); const hits = [], writes = [], writeEntries = [], opts = { repoRoot, protectedRoots };
  const keepBase = (p) => (p && (protectedRoots.some((r) => inRoot(expandHome(p), r)) || (!/^(~|\$HOME)/.test(p) && PROTECTED_DIR.test(p))) ? p : "");
  const normDir = (p) => (p ? path.posix.normalize(p.replace(/\\/g, "/")).replace(/(.)\/$/, "$1") : "");
  let moved = false;
  const moves = (prog, args) => {
    if (/^(cd|pushd|popd|chdir|set-location)$/.test(prog) || (prog === "gh" && args[0] === "pr" && args[1] === "checkout")) return true;
    if (prog !== "git") return false;
    const [sub, rest] = gitSub(args);
    return sub === "switch" || (sub === "checkout" && !(rest.includes("--") && rest.at(-1) !== "--"));
  };
  const visit = (segs, depth, base, curDir) => {
    const write = (target, argv, isMaker = false) => {
      let full = base && !/^[/~$]/.test(target) ? `${base}/${target}` : target;
      if (cwd && !moved && path.posix.normalize(full).startsWith("../")) full = path.posix.resolve(cwd, full);
      writes.push(full);
      writeEntries.push({ target: curDir && !/^[/~$]/.test(target) && !/^[A-Za-z]:[/\\]/.test(target) ? path.posix.normalize(`${curDir}/${target}`) : target, isMaker });
      const group = protectedGroup(full, opts) ?? (/^(rm|rmdir|rd|del|remove-item)$/.test(argv[0]) && protectedRoots.some((r) => inRoot(r, expandHome(full).replace(/(\/\*?)+$/, ""))) ? "bundle" : null);
      if (group) hits.push({ group, argv });
    };
    for (const seg of segs) {
      const argv = argvOf(seg.words);
      if (seg.words.slice(0, seg.words.length - argv.length + 1).some((w) => OPT_IN.test(w)) || (/^(export|declare|typeset|setx?)$/.test(argv[0]) && argv.slice(1).some((w) => /^AGENT_SWARM_ALLOW_PUBLISH(=|$)/.test(w)))) hits.push({ group: "optIn", argv: seg.words });
      for (const r of seg.redirects) if (r !== "/dev/null" && !/^(nul|\$null)$/i.test(r)) write(r, seg.words, false);
      if (!argv.length) continue;
      const prog = argv[0], args = argv.slice(1);
      moved ||= moves(prog, args);
      if (/^(cd|pushd|chdir|set-location)$/.test(prog)) {
        const to = args.find((a) => !a.startsWith("-")) ?? "~";
        base = keepBase(path.posix.normalize(base && !/^[/~$]/.test(to) ? `${base}/${to}` : to).replace(/(.)\/$/, "$1"));
        curDir = /^(~|\$HOME|\$\{HOME\})/.test(to) ? to : normDir(/^[/]|^[A-Za-z]:[/\\]/.test(to) || !curDir ? to : `${curDir}/${to}`);
        continue;
      }
      if (depth < 3 && (SHELLS.has(prog) || prog === "eval")) {
        const i = prog === "eval" ? 0 : argv.findIndex((a, k) => k > 0 && /^(-[a-z]*c|-command|\/c)$/i.test(a));
        const rest = argv.slice(i + 1);
        if (i >= 0 && rest.length) {
          const script = prog === "eval" || prog === "cmd" ? rest.join(" ") : /\s/.test(rest[0]) ? rest[0] : null;
          if (script !== null) visit(scan(script), depth + 1, base, curDir);
          else [base, curDir] = visit([{ words: rest, redirects: [] }], depth + 1, base, curDir);
        }
        continue;
      }
      const group = ruleGroup(argv);
      if (group) hits.push({ group, argv, moved });
      const at = prog === "node" ? args.findIndex((a) => !a.startsWith("-")) : -1;
      if (!args.some((a) => HARMLESS.test(a)) && (/^agent-swarm([@#].*)?$/.test(prog) || (at >= 0 && /(^|\/)(self-update|install)\.mjs$/.test(args[at]) && !args.slice(0, at).some((a) => a === "--check" || a === "-c")))) hits.push({ group: "installer", argv });
      for (const target of targetsOf(argv)) write(target, argv, MAKERS.has(prog));
    }
    return [base, curDir];
  };
  const initCwd = cwd ? normDir(cwd) : "";
  if (typeof command === "string") visit(scan(command), 0, keepBase(initCwd), initCwd);
  return { hits, writes, writeEntries };
}
