import nodeFs from "node:fs";
import path from "node:path";
import { matchesGlob } from "./glob.mjs";

const WIN_EXTENSIONS = /\.(exe|com|cmd|bat)$/i;
const WIN_CMD_RUNNERS = /^(npm|npx|pnpm|yarn)$/i;

export function isOnPath(program, { env = process.env, platform = process.platform, fs = nodeFs } = {}) {
  const win = platform === "win32";
  const key = win ? Object.keys(env).find((k) => k.toUpperCase() === "PATH") : "PATH";
  // Only what proc.mjs can start: Node takes no extension from PATHEXT.
  const names = !win ? [program]
    : WIN_EXTENSIONS.test(program) ? [program]
    : WIN_CMD_RUNNERS.test(program) ? [`${program}.cmd`]
    : [`${program}.exe`, `${program}.com`];
  // An empty entry would mean the current folder.
  const dirs = (env[key] ?? "").split(win ? ";" : path.delimiter).filter(Boolean);
  return dirs.some((dir) => names.some((name) => {
    const file = path.join(dir, name);
    try {
      // lstat: stat can fail for the python.exe of the Microsoft Store.
      if (win) return !fs.lstatSync(file).isDirectory();
      fs.accessSync(file, nodeFs.constants.X_OK);
      return fs.statSync(file).isFile();
    } catch {
      return false;
    }
  }));
}

function hasTestScript(repoRoot, fs) {
  try {
    const script = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"))?.scripts?.test;
    return typeof script === "string" && script.trim() !== "" && !script.includes("no test specified");
  } catch {
    return false;
  }
}

/** `null` when the run will have a test command that can start, else what to tell the user. */
export function testCommandProblem({ planObj, config, repoRoot, env = process.env, platform = process.platform, fs = nodeFs }) {
  const command = planObj.verify?.test ?? config?.verify?.test;
  const where = { env, platform, fs };

  if (command) {
    const [program] = command;
    if (/[/\\]/.test(program) || isOnPath(program, where)) return null;
    const file = planObj.verify?.test ? "plan.json" : ".swarm/config.json";
    return `the program "${program}" of verify.test (${file}) is not on PATH: install it, or give its path, such as .venv/bin/python`;
  }

  const script = hasTestScript(repoRoot, fs);
  // A task that owns package.json may still write the test script.
  const npm = isOnPath("npm", where);
  if (npm && (script || planObj.tasks.some((t) => t.globs.some((g) => matchesGlob("package.json", g))))) return null;
  const why = script ? "npm is not on PATH" : "no package.json with a test script in the repo root";
  return `no test command is set, and npm test cannot work here (${why}). Set verify.test in .swarm/config.json, for example "verify": { "test": ["python", "-m", "pytest"] }, or in plan.json for this plan only`;
}
