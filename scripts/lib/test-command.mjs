import nodeFs from "node:fs";
import path from "node:path";
import { MAX_FILE_BYTES } from "./errors.mjs";
import { matchesGlob } from "./glob.mjs";
import { LOCKFILES } from "./plancheck.mjs";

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

function namesPytest(file, fs) {
  try {
    const st = fs.statSync(file);
    // A pipe would block the read.
    return st.isFile() && st.size <= MAX_FILE_BYTES && fs.readFileSync(file, "utf8").includes("pytest");
  } catch {
    return false;
  }
}

/** The test commands that the files of the root suggest, best first. Nothing is run. */
export function detectTestCommands(root, { env = process.env, platform = process.platform, fs = nodeFs } = {}) {
  const where = { env, platform, fs };
  const names = fs.readdirSync(root);
  const has = (name) => names.includes(name);
  const commands = [];
  if (hasTestScript(root, fs)) {
    const runner = ["pnpm", "yarn", "bun"].find((r) => has(LOCKFILES[r])) ?? "npm";
    commands.push(runner === "bun" ? ["bun", "run", "test"] : [runner, "test"]);
  }
  const py = !isOnPath("python", where) && isOnPath("python3", where) ? "python3" : "python";
  const pytest = has("pytest.ini") || names
    .filter((n) => /^(pyproject\.toml|setup\.cfg|tox\.ini|requirements.*\.txt)$/.test(n))
    .some((n) => namesPytest(path.join(root, n), fs));
  if (pytest) commands.push([py, "-m", "pytest"]);
  else if (["pyproject.toml", "setup.py", "requirements.txt"].some(has) || names.some((n) => n.endsWith(".py"))) {
    commands.push([py, "-m", "unittest", "discover"]);
  }
  if (has("Cargo.toml")) commands.push(["cargo", "test"]);
  if (has("go.mod")) commands.push(["go", "test", "./..."]);
  return commands;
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
  return `no test command is set, and npm test cannot work here (${why}). Run d3n-swarm init in a terminal, or set verify.test in .swarm/config.json, for example "verify": { "test": ["python", "-m", "pytest"] }, or in plan.json for this plan only`;
}
