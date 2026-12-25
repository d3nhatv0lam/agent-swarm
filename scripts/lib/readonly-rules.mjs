import { commandStart } from "./wrappers.mjs";

/**
 * Options that let an allowlisted "read-only" command write a file or run another program.
 * Plain spellings only, like hook-rules.mjs. Used for read-only roles.
 */

// Environment variables that make git, rg, curl or node run a program or load a config.
const RISKY_ENV = /^(GIT_\w+|PAGER|LESS\w*|RIPGREP_CONFIG_PATH|CURL_HOME|HOME|XDG_CONFIG_HOME|PATH|LD_\w+|DYLD_\w+|NODE_OPTIONS|BASH_ENV|ENV)\+?=(?!(cat)?$)/;
const SAFE_ENV = /^(GIT_(OPTIONAL_LOCKS|TERMINAL_PROMPT)=\d|(GIT_)?PAGER=(less|more)|LESS=-?[FRXSKMNi]*|NODE_OPTIONS=(\s*--(max-old-space-size=\d+|openssl-legacy-provider|no-warnings|no-deprecation))+\s*)$/;
const NO_FILE = /^(-|\/dev\/null)$/;
const CURL_FILE = ["output", "dump-header", "cookie-jar", "trace", "trace-ascii", "stderr"]; // harmless with - or /dev/null
const CURL_WRITE = [...CURL_FILE, "remote-name", "remote-name-all", "config", "libcurl", "etag-save", "hsts", "alt-svc", "ssl-sessions"];

function curlWrites(args) {
  return args.some((arg, i) => {
    if (arg.includes("%output{")) return true; // curl -w can redirect to a file
    if (arg.startsWith("--")) {
      const [name, inline] = arg.slice(2).split(/=(.*)/s);
      // curl accepts shortened option names; "cookie" is an option of its own.
      const hit = name && name !== "cookie" ? CURL_WRITE.find((o) => o === name) ?? CURL_WRITE.find((o) => o.startsWith(name)) : null;
      return Boolean(hit) && !(CURL_FILE.includes(hit) && NO_FILE.test(inline ?? args[i + 1] ?? ""));
    }
    // First writing flag in a cluster such as -sSo; stops at a flag that takes a value, so -XPOST is not -O.
    const m = /^-[^-AbCdeEFhHmPQrtTuUwxXyYzoOcDK]*([oOcDK])(.*)$/s.exec(arg);
    return Boolean(m) && !(/[ocD]/.test(m[1]) && NO_FILE.test(m[2] || (args[i + 1] ?? "")));
  });
}

function gitWrites(args) {
  const at = args[0] === "-C" ? 2 : 0;
  const sub = args[at], rest = args.slice(at + 1);
  if (rest.some((a) => /^--(output|open-files-in-pager|ext-diff)(=|$)/.test(a))) return true;
  if (sub === "grep") return rest.some((a) => /^(-[^-efmABC]*O|--op)/.test(a));
  if (sub !== "branch") return false;
  const lists = rest.some((a) => /^(-l|--list|--(no-)?(contains|merged)|--points-at)(=|$)/.test(a));
  const valued = /^--(sort|format|points-at)$/;
  return rest.some((a, i) => (valued.test(rest[i - 1] ?? "") ? false : a.startsWith("-") ? !/^(-[arvli]+|--(ignore-case|(no-)?abbrev|all|remotes|verbose|list|show-current|(no-)?contains|(no-)?merged|points-at|sort|format|(no-)?color|(no-)?column)(=.*)?)$/.test(a) : !lists));
}

/** True when the words of one command (env assignments and wrappers first) can write or execute. */
export function readOnlyCommandWrites(words, wrappers = []) {
  const i = commandStart(words, wrappers);
  if (words.slice(0, i).some((w) => RISKY_ENV.test(w) && !SAFE_ENV.test(w))) return true;
  const prog = (words[i] ?? "").toLowerCase().replace(/\.exe$/, ""), args = words.slice(i + 1);
  switch (prog) {
    case "git": return gitWrites(args);
    case "curl": return curlWrites(args);
    case "find": return args.some((a) => /^-(delete|exec|execdir|ok|okdir|fprint0?|fprintf|fls)$/.test(a));
    case "rg": return args.some((a) => /^--(pre|hostname-bin)(=|$)/.test(a));
    case "invoke-webrequest": return args.some((a) => /^-o/i.test(a));
    case "npm": case "pnpm": case "yarn": case "cargo": case "pip-audit":
      return args.some((a) => /^(--)?fix(=|$)/.test(a)) || (prog === "pip-audit" && args.some((a) => /^(-o|--output)/.test(a)));
    default: return false;
  }
}

const READERS = new Set(["cat", "ls", "grep", "rg", "git grep", "head", "tail", "wc", "cut", "echo", "get-content", "get-childitem", "select-string"]);
const PS_ALIASES = new Map([["gc", "get-content"], ["type", "get-content"], ["gci", "get-childitem"], ["dir", "get-childitem"], ["sls", "select-string"]]);
// The short options that take a value, for the programs whose first argument is a search pattern.
const VALUED = { grep: "ABCmdDef", "git grep": "ABCmef", rg: "ABCmefgtTjMErd", "select-string": "" };

/**
 * For a command that only reads: the words to check as paths. Else null.
 * `argv` is the command without wrappers and without the `-C <dir>` of git.
 */
export function readingPaths(argv, isPowerShell, viaRtk) {
  let prog = argv[0] ?? "", args = argv.slice(1);
  if (prog.includes(" ")) return null;
  const lower = prog.toLowerCase();
  if (isPowerShell) prog = PS_ALIASES.get(lower) ?? lower;
  else if (lower.includes("-")) prog = lower; // cmdlets ignore case
  if (prog === "git" && args[0] === "grep") [prog, args] = ["git grep", args.slice(1)];
  if (!READERS.has(prog) && !(prog === "read" && viaRtk)) return null;
  if (prog === "echo") return [];

  const valued = Object.hasOwn(VALUED, prog) ? VALUED[prog] : null; // null: no pattern
  const cluster = valued && new RegExp(`^-[^-${valued}]*([${valued}])(.*)$`, "s");
  const paths = [];
  let next = null; // the next word is a "pattern", a "value", or "unclear": the value of an option or not
  let at = -1, noPattern = false, options = true;
  for (const arg of args) {
    const was = next;
    next = null;
    if (was === "pattern") continue;
    if (was !== "value" && options && arg === "--") { options = false; continue; }
    if (was === "value" || !options || arg.length < 2 || arg[0] !== "-") {
      if (at < 0 && was === "unclear") noPattern = true; // any later word could then be the pattern, so all are checked
      else if (at < 0 && !was) at = paths.length;
      paths.push(arg);
      continue;
    }
    const attached = /^-(?:-[^=]*=|[a-z]+:)(.+)$/is.exec(arg)?.[1];
    if (prog === "select-string") {
      const name = arg.slice(1).split(":")[0].toLowerCase();
      if (name === "pattern") {
        noPattern = true;
        if (!attached) next = "pattern";
      } else if (attached) paths.push(attached);
      else next = name === "path" || name === "literalpath" ? "value" : "unclear";
    } else if (valued && arg.startsWith("--")) {
      const name = arg.slice(2).split("=")[0];
      const isRegexp = name.length > 2 && "regexp".startsWith(name); // GNU accepts shortened names
      if (isRegexp || (name.length > 2 && "file".startsWith(name)) || (prog === "rg" && name === "files")) noPattern = true;
      if (!arg.includes("=")) next = isRegexp ? "pattern" : "unclear";
      else if (!isRegexp && attached) paths.push(attached);
    } else if (valued) {
      const [, letter, rest] = cluster.exec(arg) ?? [];
      if (letter === "e" || letter === "f") noPattern = true;
      if (letter && !rest) next = letter === "e" ? "pattern" : "value";
      else if (letter === "f") paths.push(rest);
    } else if (attached) paths.push(attached);
  }
  if (valued !== null && !noPattern && at >= 0) paths.splice(at, 1);
  // PowerShell reads `a,b` as two paths, also when the harness does not name the shell of a cmdlet.
  return isPowerShell || prog.includes("-") ? paths.flatMap((p) => p.split(/, ?/)).filter(Boolean) : paths;
}
