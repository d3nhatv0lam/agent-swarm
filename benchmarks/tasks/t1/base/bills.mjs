#!/usr/bin/env node
import { run } from "./src/cli.mjs";

const { code, out, err } = run(process.argv.slice(2), { file: process.env.BILLS_FILE ?? "bills.json", today: process.env.BILLS_TODAY });
if (out) process.stdout.write(`${out}\n`);
if (err) process.stderr.write(`${err}\n`);
process.exitCode = code;
