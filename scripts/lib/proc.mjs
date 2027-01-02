import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fail } from "./errors.mjs";

const IS_POSIX = process.platform !== "win32";
const WIN_CMD_RUNNERS = new Set(["npm", "npx", "pnpm", "yarn"]);

export function resolveArgv(argv, platform = process.platform) {
  if (platform !== "win32" || !Array.isArray(argv) || argv.length === 0) return argv;
  const cmd = argv[0];
  if (
    typeof cmd === "string" &&
    !cmd.includes("/") &&
    !cmd.includes("\\") &&
    !path.win32.extname(cmd) &&
    WIN_CMD_RUNNERS.has(cmd.toLowerCase())
  ) {
    return [`${cmd}.cmd`, ...argv.slice(1)];
  }
  return argv;
}

/** Node starts .cmd and .bat files only through a shell, which takes one line. */
export function cmdLine([program, ...args]) {
  const bad = args.find((a) => /[\r\n]|%[^%]+%/.test(a));
  if (bad !== undefined) fail("E_PLAN_INVALID", { argument: bad }, "On Windows, an argument of a .cmd program cannot hold a line break or %NAME%");
  const quote = (a) => `"${a.replace(/(\\*)"/g, '$1$1""').replace(/(\\+)$/, "$1$1")}"`;
  // A quoted name that cmd.exe finds on PATH makes `%~dp0` in npm.cmd the current folder, so only a path gets quotes
  const start = /^[\w.-]+$/.test(program) ? program : quote(program.replaceAll("/", "\\"));
  return [start, ...args.map((a) => (/^[\w@./:\\-]+$/.test(a) ? a : quote(a)))].join(" ");
}

function assertAllowedCommand(argv) {
  if (!Array.isArray(argv) || argv.length === 0 || typeof argv[0] !== "string" || argv[0].length === 0) {
    fail("E_PLAN_INVALID", { argv }, "Command argv must be a non-empty string array");
  }
  const base = path.basename(argv[0]).toLowerCase();
  if (base === "git" || base === "git.exe") {
    fail("E_PLAN_INVALID", { command: argv[0] }, "Refusing to execute git through proc.mjs");
  }
}

export async function runArgv(
  argv,
  { cwd, env = process.env, timeoutMs, logFile, append = false, stdin = "ignore", killGroup = false } = {}
) {
  assertAllowedCommand(argv);
  const resolved = resolveArgv(argv);

  let fd = null;
  if (logFile !== undefined && logFile !== null) {
    const openFlags =
      fs.constants.O_WRONLY |
      fs.constants.O_CREAT |
      (append ? fs.constants.O_APPEND : fs.constants.O_TRUNC) |
      (fs.constants.O_NOFOLLOW ?? 0);
    fd = fs.openSync(logFile, openFlags, 0o644);
  }
  let fdClosed = fd === null;

  const closeFd = () => {
    if (fdClosed) return;
    fdClosed = true;
    try {
      fs.closeSync(fd);
    } catch {}
  };

  return await new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;

    const cleanup = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      closeFd();
    };

    const settle = (value) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };

    const rejectOnce = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    let child;
    try {
      const viaShell = !IS_POSIX && /\.(cmd|bat)$/i.test(resolved[0]);
      child = spawn(viaShell ? cmdLine(resolved) : resolved[0], viaShell ? [] : resolved.slice(1), {
        shell: viaShell,
        cwd,
        env,
        detached: IS_POSIX,
        stdio: fd === null ? [stdin, "ignore", "ignore"] : [stdin, fd, fd]
      });
    } catch (err) {
      if (err?.code === "ENOENT") {
        settle({ exit: 127, timedOut: false });
        return;
      }
      rejectOnce(err);
      return;
    }

    if (typeof timeoutMs === "number" && timeoutMs > 0) {
      timer = setTimeout(() => {
        if (child.pid) {
          try {
            if (IS_POSIX) {
              process.kill(-child.pid, "SIGKILL");
            } else {
              spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore", windowsHide: true });
            }
          }
          // Process group may already be gone
          catch {}
        }
        settle({ exit: 124, timedOut: true });
      }, timeoutMs);
    }

    child.on("error", (err) => {
      if (err?.code === "ENOENT") {
        settle({ exit: 127, timedOut: false });
        return;
      }
      rejectOnce(err);
    });

    child.on("exit", (code, signal) => {
      // shortcut: a server that the program left behind is stopped only on POSIX; Windows needs a job object
      if (killGroup && IS_POSIX) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {} // nothing was left
      }
      if (code !== null) {
        settle({ exit: code, timedOut: false });
        return;
      }
      const sigNum = signal ? os.constants.signals[signal] : undefined;
      settle({
        exit: typeof sigNum === "number" ? 128 + sigNum : 128,
        timedOut: false
      });
    });
  });
}

/** Runs `npm` or `npx` in the home folder, so a repository's .npmrc cannot choose the registry. */
export function runNpm(tool, args, { env, capture = false }) {
  const out = capture ? "pipe" : 2; // stdout stays free for the command's own result
  const opts = {
    cwd: os.homedir(),
    env: { ...env, NoDefaultCurrentDirectoryInExePath: "1" },
    encoding: "utf8",
    stdio: ["ignore", out, out],
    windowsHide: true
  };
  if (process.platform !== "win32") return spawnSync(tool, args, opts);
  return spawnSync(cmdLine([`${tool}.cmd`, ...args]), { ...opts, shell: true });
}
