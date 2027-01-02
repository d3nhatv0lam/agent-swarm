/** `try -- <program> [args]`: runs a command in a throwaway copy of the repo, so a reviewer can run the program without changing the real files. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SwarmError, envelope, exitFor, fail } from "./common.mjs";
import { contentFp, listFiles } from "../git.mjs";
import { runArgv } from "../proc.mjs";
import { resolveRun } from "../run.mjs";

const TIMEOUT_MS = 100_000; // below the 120 s after which Claude Code stops a command
const MAX_OUTPUT = 60_000;

/** Copies the tracked and the new files. Ignored ones stay out, so the user's local data and secrets do too; installed packages are linked. */
function copyRepo({ repoRoot, swarmDir }, dest) {
  for (const rel of listFiles(repoRoot)) {
    const from = path.join(repoRoot, rel), to = path.join(dest, rel);
    if (rel.startsWith(`${path.basename(swarmDir)}/`) || !fs.lstatSync(from, { throwIfNoEntry: false })) continue; // tracked, but deleted
    fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true });
    // shortcut: links only node_modules; other installed packages (such as .venv) need the same when somebody misses them
    if (path.basename(rel) !== "package.json") continue;
    const modules = path.join(path.dirname(from), "node_modules"), link = path.join(path.dirname(to), "node_modules");
    if (fs.existsSync(modules) && !fs.existsSync(link)) fs.symlinkSync(modules, link, "junction");
  }
}

export async function run(args = [], { cwd = process.cwd(), env = process.env } = {}) {
  let dir = null;
  try {
    const at = args.indexOf("--");
    const argv = args.slice(at + 1);
    if (at < 0 || argv.length === 0 || args.slice(0, at).some((a) => a !== "--json")) {
      fail("E_USAGE", {}, "Expected: try -- <program> [args]");
    }
    const paths = resolveRun(cwd);
    const fp = () => contentFp(paths.repoRoot, { excludeDirs: [paths.swarmDir] });
    const before = fp();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "d3n-try-"));
    const copy = path.join(dir, "repo"), logFile = path.join(dir, "log");
    fs.mkdirSync(copy);
    copyRepo(paths, copy);
    let exit, timedOut = false, output = "";
    try {
      ({ exit, timedOut } = await runArgv(argv, { cwd: copy, env: { ...env, PWD: copy }, timeoutMs: TIMEOUT_MS, logFile, stdin: "inherit", killGroup: true }));
      output = fs.readFileSync(logFile, "utf8");
      if (exit === 127 && !output) output = `program not found: ${argv[0]}\n`;
    } catch (err) {
      if (!err?.syscall?.startsWith("spawn")) throw err;
      exit = 126;
      output = `cannot start ${argv[0]}: ${err.code}\n`;
    }
    const repoChanged = before !== fp(); // an absolute path in the program still reaches the real files
    return {
      exitCode: exit === 0 && repoChanged ? 1 : exit,
      result: envelope({ exit, timedOut, repoChanged, truncated: output.length > MAX_OUTPUT, output: output.slice(-MAX_OUTPUT) })
    };
  } catch (err) {
    if (err instanceof SwarmError) return { exitCode: exitFor(err.code), result: envelope(err) };
    throw err;
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
