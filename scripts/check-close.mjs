#!/usr/bin/env node
/**
 * check-close: Phase 4 swarm close gate & diff fingerprint helper (v2.1, E8/E14).
 * Usage: node scripts/check-close.mjs [--repo <root>] [--fingerprint] [--json]
 * Exit: 0 CLOSE_OK / fingerprint printed · 2 CLOSE_BLOCKED / missing Base Commit · 1 usage / invalid repo directory.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkClose, computeReviewFingerprint } from "./lib/review.mjs";

function parseArgs(argv) {
  let repo = null;
  let json = false;
  let fingerprint = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") {
      json = true;
    } else if (arg === "--fingerprint") {
      fingerprint = true;
    } else if (arg === "--repo") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) return { error: "Missing value for --repo" };
      repo = next;
      i++;
    } else {
      return { error: `Unknown argument "${arg}"` };
    }
  }
  return { repo, json, fingerprint, error: null };
}

export function runCli(argv = process.argv.slice(2), { stdout = process.stdout, stderr = process.stderr } = {}) {
  const parsed = parseArgs(argv);
  if (parsed.error) {
    stderr.write(`Usage: check-close [--repo <root>] [--fingerprint] [--json] (${parsed.error})\n`);
    return 1;
  }
  const repoRoot = path.resolve(parsed.repo ?? process.cwd());
  let st;
  try {
    st = fs.statSync(repoRoot);
  } catch (err) {
    stderr.write(`[check-close] cannot access repo "${repoRoot}": ${err.code ?? err.message}\n`);
    return 1;
  }
  if (!st.isDirectory()) {
    stderr.write(`[check-close] "${repoRoot}" is not a directory\n`);
    return 1;
  }

  if (parsed.fingerprint) {
    const fp = computeReviewFingerprint(repoRoot);
    if (parsed.json) {
      stdout.write(`${JSON.stringify(fp, null, 2)}\n`);
    } else if (fp.ok) {
      stdout.write(`${fp.fingerprint}\n`);
    } else {
      stderr.write(`[check-close] ${fp.error}\n`);
    }
    return fp.ok ? 0 : 2;
  }

  const result = checkClose(repoRoot);
  if (parsed.json) {
    stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    const uiLabel = result.ui ?? (result.uiRequired ? "MISSING" : "NOT_REQUIRED");
    if (result.ok) {
      stdout.write(
        `CLOSE_OK (spec: ${result.spec}, quality: ${result.quality}, qualityRequired: ${result.qualityRequired}, ui: ${uiLabel}, uiRequired: ${result.uiRequired})\n`
      );
    } else {
      stdout.write(
        `CLOSE_BLOCKED (spec: ${result.spec ?? "MISSING"}, quality: ${result.quality ?? "MISSING"}, qualityRequired: ${result.qualityRequired}, ui: ${uiLabel}, uiRequired: ${result.uiRequired})\n${result.reasons.map((r) => `  - ${r}`).join("\n")}\n`
      );
    }
  }
  return result.ok ? 0 : 2;
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  process.exitCode = runCli();
}
