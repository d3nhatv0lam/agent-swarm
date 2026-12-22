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

/** True when the words of one command (env assignments first, `rtk` prefix allowed) can write or execute. */
export function readOnlyCommandWrites(words) {
  let i = 0;
  for (; i < words.length && /^\w+\+?=/.test(words[i]); i++) if (RISKY_ENV.test(words[i]) && !SAFE_ENV.test(words[i])) return true;
  if (words[i] === "rtk") i += words[i + 1] === "bypass" ? 2 : 1;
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
