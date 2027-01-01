#!/usr/bin/env node
// `node score.mjs check t1` proves the hidden tests on the reference and its broken copies. `node score.mjs report t1 [results]` scores saved runs.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PARALLEL = 3;

/** The names of the hidden tests that pass and fail on one app. */
export async function hidden(task, app) {
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const files = fs.readdirSync(path.join(HERE, task)).filter((f) => f.endsWith(".test.mjs")).map((f) => path.join(HERE, task, f));
  const child = spawn("node", ["--test", "--test-reporter=tap", ...files], { env: { ...env, APP_DIR: app, OLD_APP_DIR: path.join(HERE, task, "base") }, stdio: ["ignore", "pipe", "ignore"], timeout: 900_000 });
  const lines = [...(await text(child.stdout)).matchAll(/^ *(not ok|ok) \d+ - (.*\[(?:serious|minor)\].*)$/gm)];
  return { passed: lines.filter((l) => l[1] === "ok").map((l) => l[2]), failed: lines.filter((l) => l[1] === "not ok").map((l) => l[2]) };
}

async function check(task) {
  const dir = path.join(HERE, task);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "tasks-"));
  try {
    const copy = (name) => {
      const app = path.join(temp, name);
      fs.cpSync(path.join(dir, "base"), app, { recursive: true });
      if (name !== "base") fs.cpSync(path.join(dir, "reference"), app, { recursive: true });
      return app;
    };
    const base = await hidden(task, copy("base"));
    console.log(`unchanged app: ${base.passed.length} pass, ${base.failed.length} fail`);
    const reference = await hidden(task, copy("reference"));
    console.log(`reference: ${reference.passed.length} pass, ${reference.failed.length} fail`, reference.failed);
    let ok = reference.failed.length === 0 && reference.passed.length > 0;
    const { BROKEN } = await import(path.join(dir, "broken.mjs"));
    const queue = Object.entries(BROKEN).entries();
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
      for (const [i, [name, [file, ...pairs]]] of queue) {
        const app = copy(`broken-${i}`);
        let source = fs.readFileSync(path.join(app, file), "utf8");
        for (let k = 0; k < pairs.length; k += 2) {
          if (source.split(pairs[k]).length !== 2) throw new Error(`${name}: the text to break is not there exactly once`);
          source = source.replace(pairs[k], () => pairs[k + 1]);
        }
        fs.writeFileSync(path.join(app, file), source);
        const { failed } = await hidden(task, app);
        if (failed.length === 0) ok = false;
        console.log(`broken, ${name}: ${failed.length} fail${failed.length ? "" : "  <-- NOT FOUND"}`);
      }
    }));
    process.exitCode = ok ? 0 : 1;
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

async function report(task, results = path.join(HERE, "results")) {
  const dir = path.join(path.resolve(results), task);
  for (const name of fs.readdirSync(dir).sort()) {
    const run = JSON.parse(fs.readFileSync(path.join(dir, name, "run.json"), "utf8"));
    const { passed, failed } = await hidden(task, path.join(dir, name, "app"));
    console.log(`${name}: hidden ${passed.length}/${passed.length + failed.length}, serious failures ${failed.filter((f) => f.includes("[serious]")).length}, $${run.cost.toFixed(2)}, ${run.minutes.toFixed(1)} min, replies ${run.replies}, ${run.end}`);
    for (const f of failed) console.log(`  not ok: ${f}`);
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, task = "t1", results] = process.argv.slice(2);
  if (mode === "check") await check(task);
  else if (mode === "report") await report(task, results);
  else { console.error("Usage: node benchmarks/tasks/score.mjs check|report [t1] [results]"); process.exit(2); }
}
