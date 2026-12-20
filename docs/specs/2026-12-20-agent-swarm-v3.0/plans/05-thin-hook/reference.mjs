/**
 * Reference for scripts/lib/hook-rules.mjs (plan 05-thin-hook, Contracts section 2; ADR-0020).
 * One scan, plain spellings only. No cwd tracking beyond protected dirs, no expansion, unknown => no hit.
 */
import path from "node:path";

const MAX_NEST = 20;
const words = (s) => s.split(" ");
const KEYWORDS = new Set(words("then do else elif if while until { ! time coproc"));
const LAUNCHERS = new Set(words("sudo env command nohup exec nice timeout xargs builtin rtk npx bunx pnpx"));
const SHELLS = new Set(words("sh bash zsh dash ksh pwsh powershell cmd"));
const OPT_IN = /^AGENT_SWARM_ALLOW_PUBLISH=/;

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
      else if (redirect) seg.redirects.push(word);
      else seg.words.push(word);
      word = redirect = null;
    };
    const endSeg = () => {
      endWord();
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
      if (c === ">" || src.startsWith("&>", i)) {
        if (word !== null && /^\d+$/.test(word)) word = null;
        endWord();
        if (c === "&") i++;
        if (/[>|!]/.test(src[i + 1] ?? "")) i++;
        if (src[i + 1] === "&") { i++; const m = /^(\d+|-)(?=[\s;|&()<>]|$)/.exec(src.slice(i + 1, i + 12)); if (m) { i += m[0].length; continue; } }
        redirect = "file";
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
      if (/\s/.test(c) || c === "<") { endWord(); continue; }
      add(c);
    }
    endSeg();
    return i;
  };
  run(0, null, 0);
  return segs;
}

/** Drops keywords, NAME=value and launchers; returns [program, ...args]. */
function argvOf(list) {
  let w = list;
  while (w.length) {
    const prog = w[0].split(/[/\\]/).pop().replace(/\.(exe|cmd)$/i, "").toLowerCase();
    if (KEYWORDS.has(w[0]) || /^\w+\+?=/.test(w[0])) w = w.slice(1);
    else if (LAUNCHERS.has(prog)) { w = w.slice(1); while (w.length && /^(-|\d+[smh]?$|\w+=)/.test(w[0])) w = w.slice(1); }
    else if (/^(pnpm|yarn)$/.test(prog) && w[1] === "dlx") w = w.slice(2);
    else return [prog, ...w.slice(1)];
  }
  return w;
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

/** Positional words. `lead` stops reading value options after the first `lead` positionals. */
function positionals(prog, args) {
  const out = [], valued = VALUE_OPTS[prog];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--") break;
    if (args[i].startsWith("-")) { if (valued?.has(args[i])) i++; } else out.push(args[i]);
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
const HARMLESS = /^--(dry-run(=.*)?|help)$/;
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
  if (/^(python3?|py)$/.test(prog) && args[0] === "-m" && args[1] === "pip") return /^(install|uninstall)$/.test(args[2]) ? "deps" : null;
  const hit = (table) => (Object.hasOwn(table, prog) ? table[prog] : []).some((p) => p.every((v, i) => pos[i] === v));
  if (hit(PUBLISH) || (prog === "docker" && /^(build|buildx|compose)$/.test(pos[0]) && args.includes("--push"))) return "publish";
  if ((prog === "mvn" && pos.includes("deploy")) || (prog === "gradle" && pos.some((p) => /(^|:)publish$/.test(p)))) return "publish";
  if (prog === "gh" && pos[0] === "api" && pos.some((p) => /\/pulls\/[^/]+\/merge$/.test(p)) && /(^| )(-X ?|--method[ =])PUT( |$)/i.test(args.join(" "))) return "publish";
  if (hit(DEPLOY) || (prog === "vercel" && args.includes("--prod"))) return "deploy";
  if (!args.some((a) => FROZEN.test(a)) && (hit(DEPS) || (prog === "yarn" && pos.length === 0 && args.length === 0))) return "deps";
  return null;
}

function gitGroup(args) {
  let i = 0;
  while (i < args.length && args[i].startsWith("-")) i += VALUE_OPTS.git.has(args[i]) ? 2 : 1;
  const sub = args[i], rest = args.slice(i + 1);
  if (sub === "push" && rest.includes("-n")) return null;
  if (sub === "push" || (sub === "subtree" && rest[0] === "push")) return "publish";
  if (sub === "clean") return rest.some((a) => /^(-[a-zA-Z]*f|--force$)/.test(a)) && !rest.some((a) => /^-[a-zA-Z]*n/.test(a)) ? "lose" : null;
  if (sub === "stash") return /^(list|show)$/.test(rest[0] ?? "") ? null : "lose";
  if (sub === "restore") return rest.includes("--staged") && !rest.includes("--worktree") ? null : "lose";
  if (sub === "reset" && rest.includes("--hard")) return "lose";
  return HISTORY.has(sub) ? "history" : null;
}

const HOOK_FILE = /(^|\/)(\.claude\/settings(\.local)?\.json|\.codex\/(hooks\.json|config\.toml)|\.agents\/hooks\.json)$/i;
const STATE = /(^|\/)\.swarm($|\/?[*{]|\/(current|archive)($|[/*{])|\/config\.json$)/i;

/** "state" | "bundle" | "hookConfig" | null. Absolute paths count only inside the repo or a protected root; ~ never does. */
function protectedGroup(raw, { repoRoot, protectedRoots }) {
  if (!raw || /^(~|\$HOME|\$\{HOME\})/.test(raw)) return null;
  let p = path.posix.normalize(raw.replace(/^(\$PWD|\$\{PWD\})(?=\/)/, "."));
  if (p.length > 1) p = p.replace(/\/$/, "");
  const inside = (root) => Boolean(root) && (p === root || p.startsWith(root + "/"));
  if (protectedRoots.some(inside)) return "bundle";
  if (p.startsWith("/")) { if (!inside(repoRoot)) return null; p = p.slice(repoRoot.length + 1); }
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
  const prog = argv[0];
  let args = argv.slice(1);
  if (prog === "git") {
    const i = args.findIndex((a) => /^(rm|mv|restore|checkout)$/.test(a));
    if (args.includes("--cached") || (args[i] === "restore" && args.includes("--staged") && !args.includes("--worktree"))) return [];
    return i < 0 ? [] : args.slice(i + 1).filter((a) => !a.startsWith("-"));
  }
  if (prog === "sed" || prog === "perl") {
    if (!args.some((a) => /^(-[a-zA-Z0]*i|--in-place)/.test(a))) return [];
    const scripted = args.findIndex((a) => /^(-[a-zA-Z0]*e|--expression|-f|--file)$/.test(a));
    if (scripted >= 0) args = args.filter((_, i) => i !== scripted + 1);
    const files = args.filter((a) => !a.startsWith("-"));
    return scripted >= 0 || args.some((a) => /^--expression=/.test(a)) ? files : files.slice(1);
  }
  if (!WRITERS.has(prog)) return [];
  if (prog === "dd") return args.filter((a) => a.startsWith("of=")).map((a) => a.slice(3));
  const t = args.findIndex((a) => a === "-t");
  const plain = args.filter((a) => !a.startsWith("-"));
  let out = LAST_ONLY.has(prog) ? [t >= 0 ? args[t + 1] : plain.at(-1)] : plain;
  if (MAKERS.has(prog)) out = out.filter((p) => !isHookDir(p));
  if ((LAST_ONLY.has(prog) || /^(mv|move|move-item)$/.test(prog)) && isHookDir(plain.at(-1) ?? "")) {
    const dir = plain.at(-1).replace(/\/$/, ""); // into .claude/: judged by the resulting file name
    out = [...out.filter((p) => p !== plain.at(-1)), ...plain.slice(0, -1).map((p) => `${dir}/${path.posix.basename(p)}`)];
  }
  return out;
}

/**
 * @returns {{hits: {group: string, argv: string[], cd?: string|null, branch?: object|null}[], writes: string[]}}
 * group: publish | optIn | deploy | deps | history | lose | state | bundle | hookConfig | installer
 */
export function inspect(command, { repoRoot = null, protectedRoots = [], cwd = null } = {}) {
  const hits = [], writes = [];
  const opts = { repoRoot, protectedRoots };
  // Where a later `git push` runs. cd: relative or absolute path, null = unreadable. branch: {name, sure}, null = unreadable, undefined = unchanged.
  const at = { cd: ".", branch: undefined };
  const moves = (prog, args) => {
    if (/^(cd|pushd|chdir|set-location)$/.test(prog)) {
      const to = args.find((a) => !a.startsWith("-"));
      at.cd = at.cd === null && !to?.startsWith("/") ? null : !to || /^~|[$*]/.test(to) ? null : path.posix.isAbsolute(to) ? to : path.posix.join(at.cd, to);
      at.branch = undefined;
    } else if (prog === "gh" && args[0] === "pr" && args[1] === "checkout") at.branch = null;
    else if (prog === "git" && /^(checkout|switch)$/.test(args[0]) && !args.includes("--")) {
      const i = args.findIndex((a) => /^(-[bBcC]|--create|--force-create|--orphan)$/.test(a));
      const pos = args.slice(1).filter((a) => !a.startsWith("-"));
      const name = i > 0 ? args[i + 1] : pos.length === 1 && args.at(-1) !== "-" ? pos[0] : undefined;
      if (name) at.branch = /[$*]/.test(name) ? null : { name, sure: i > 0 };
      else if (pos.length < 2) at.branch = null;
    }
  };
  const visit = (segs, depth) => {
    let base = ""; // set by `cd` into a path that names a protected directory
    const write = (target, argv) => {
      let full = base && !/^[/~$]/.test(target) ? `${base}/${target}` : target;
      if (cwd && at.cd !== null && path.posix.normalize(full).startsWith("../")) full = path.posix.resolve(cwd, base ? "." : at.cd, full);
      writes.push(full);
      const group = protectedGroup(full, opts);
      if (group) hits.push({ group, argv });
    };
    for (const seg of segs) {
      const argv = argvOf(seg.words);
      if (seg.words.slice(0, seg.words.length - argv.length + 1).some((w) => OPT_IN.test(w)) || (/^(export|declare|typeset|setx?)$/.test(argv[0]) && argv.slice(1).some((w) => /^AGENT_SWARM_ALLOW_PUBLISH(=|$)/.test(w)))) hits.push({ group: "optIn", argv: seg.words });
      for (const r of seg.redirects) if (r !== "/dev/null" && !/^(nul|\$null)$/i.test(r)) write(r, seg.words);
      if (!argv.length) continue;
      const prog = argv[0];
      moves(prog, argv.slice(1));
      if (/^(cd|pushd|chdir|set-location)$/.test(prog)) {
        const to = argv.slice(1).find((a) => !a.startsWith("-")) ?? "~";
        const next = path.posix.normalize(base && !/^[/~$]/.test(to) ? `${base}/${to}` : to);
        base = /(^|\/)\.(swarm|claude|codex|agents)(\/|$)/.test(next) && !/^(~|\$HOME)/.test(next) ? next : "";
        continue;
      }
      if (depth < 3 && (SHELLS.has(prog) || prog === "eval")) {
        const i = prog === "eval" ? 0 : argv.findIndex((a, k) => k > 0 && /^(-[a-z]*c|-command|\/c)$/i.test(a));
        const rest = argv.slice(i + 1);
        if (i >= 0 && rest.length) {
          // One quoted script is scanned; a harness that joined an argv array leaves plain words.
          const script = prog === "eval" || prog === "cmd" ? rest.join(" ") : /\s/.test(rest[0]) ? rest[0] : null;
          visit(script !== null ? scan(script) : [{ words: rest, redirects: [] }], depth + 1);
        }
        continue;
      }
      const group = ruleGroup(argv);
      if (group) hits.push({ group, argv, cd: at.cd, branch: at.branch });
      if ((prog === "node" && /(^|\/)(self-update|install)\.mjs$/.test(argv.slice(1).find((a) => !a.startsWith("-")) ?? "")) || (/^agent-swarm(@.*)?$/.test(prog) && argv[1] === "install")) hits.push({ group: "installer", argv });
      for (const target of targetsOf(argv)) write(target, argv);
    }
  };
  if (typeof command === "string") visit(scan(command), 0);
  return { hits, writes };
}
