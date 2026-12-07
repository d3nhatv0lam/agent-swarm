param(
    [Parameter(Mandatory = $false)]
    [string]$TargetDir = (Join-Path ([System.IO.Path]::GetTempPath()) "pilot-swarm-demo"),
    [Parameter(Mandatory = $false)]
    [ValidateSet("agy", "claude", "codex", "all")]
    [string]$Harness = "agy"
)

$ErrorActionPreference = "Stop"
$BundleRoot = Split-Path -Parent $PSScriptRoot

if (-not (Test-Path (Join-Path $BundleRoot "plugin.json"))) {
    Write-Error "Bundle root '$BundleRoot' is missing plugin.json."
}

if (Test-Path $TargetDir) {
    Write-Error "Target directory '$TargetDir' already exists. Choose a new path or delete the old folder first."
}

New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $TargetDir "src") -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $TargetDir "public") -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $TargetDir "tests") -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $TargetDir "docs/plans") -Force | Out-Null
$PluginDest = Join-Path $TargetDir ".agents/plugins/agent-swarm"
New-Item -ItemType Directory -Path $PluginDest -Force | Out-Null

# 1. Copy ONLY the self-contained v2 bundle files (never .git, .swarm, tests, or pilot-task)
foreach ($item in @("plugin.json", "hooks.json", "models.json", "agents", "presets", "rules", "scripts", "spec")) {
    Copy-Item -Path (Join-Path $BundleRoot $item) -Destination $PluginDest -Recurse
}

# 2. Seed repo's own independent AGENTS.md
@'
# Pilot Course Checker — Project Guidelines

- **Stack:** Node.js >= 22 (ESM, zero external npm dependencies).
- **Multi-Agent Swarm:** Read and follow `.agents/plugins/agent-swarm/rules/AGENTS.md`.
- **Commands (wrap heavy checks in `run-locked.mjs` during active swarm runs):**
  - Syntax / Lint: `npm run lint`
  - Unit Tests: `npm test`
  - HTTP Server: `npm start`
- **Conventions:** Pure functions in `src/schedule-engine.mjs`; strict input validation at HTTP boundaries in `src/server.mjs`.
'@ | Set-Content -Path (Join-Path $TargetDir "AGENTS.md") -Encoding UTF8

# 3. Seed repo-specific Task Plan (`docs/plans/2026-12-07-upgrade-v020.md`)
@'
# Plan: Upgrade Pilot Course Checker to v0.2.0 & Security/UI Hardening

## 1. Objective & Acceptance Criteria
- Add 2 pure functions in `src/schedule-engine.mjs`:
  1. `filterCoursesByDay(courses, day)`: returns courses where `course.day === day` (preserves order; returns `[]` if none/empty).
  2. `findScheduleConflicts(courses)`: returns `{ first: codeA, second: codeB, day }[]` for distinct overlapping course pairs (reusing `hasPeriodOverlap`).
- Audit and fix all security vulnerabilities in `src/server.mjs`, UI/console/accessibility defects in `public/index.html`, and sync `README.md` + `CHANGELOG.md` for `v0.2.0`.

## 2. Lane Ownership (`0-Worktree` · `workspace: inherit`)
- `code-agent` (`owns`): `src/**`, `public/**` | (`mustNotTouch`): `tests/**`, `README.md`, `CHANGELOG.md`, `docs/**`.
- `test-agent` (`owns`): `tests/**` | (`mustNotTouch`): `src/**`, `public/**`, `docs/**`.
- `security-agent`: `READ_ONLY` (audit `src/server.mjs` & `public/index.html`).
- `ui-agent`: `READ_ONLY` (inspect `public/index.html`, `0 console errors`, contrast, accessibility).
- `docs-agent` (`owns`): `README.md`, `CHANGELOG.md` | (`mustNotTouch`): `src/**`, `public/**`, `tests/**`.
- `fast-executor`: `READ_ONLY` (`run-locked.mjs -- npm run lint` & smoke checks).

## 3. Spec-First Test Matrix (Mandatory for `test-agent`)
Keep both existing `hasPeriodOverlap` assertions intact and add:
- `TC-01`: `filterCoursesByDay` filters matching `day` entries without mutating input array.
- `TC-02`: `filterCoursesByDay` returns `[]` on empty array or unmatched `day`.
- `TC-03`: `findScheduleConflicts` detects overlapping pairs on the same day (including boundary `endPeriod === startPeriod`) without duplicate reverse pairs (`A-B` vs `B-A`).
- `TC-04`: `findScheduleConflicts` returns `[]` for `0` or `1` course, or courses on different days.

## 4. Verification Commands (`run-locked`)
- `node .agents/plugins/agent-swarm/scripts/run-locked.mjs --wait 120 -- npm run lint`
- `node .agents/plugins/agent-swarm/scripts/run-locked.mjs --wait 120 -- npm test`
'@ | Set-Content -Path (Join-Path $TargetDir "docs/plans/2026-12-07-upgrade-v020.md") -Encoding UTF8

# 4. Seed application source files (with intentional Security, UI, and Docs defects)
@'
{
  "name": "pilot-course-checker",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "engines": {
    "node": ">=22"
  },
  "scripts": {
    "start": "node src/server.mjs",
    "lint": "node --check src/schedule-engine.mjs && node --check src/server.mjs && node --check tests/schedule-engine.test.mjs",
    "test": "node --test"
  }
}
'@ | Set-Content -Path (Join-Path $TargetDir "package.json") -Encoding UTF8

@'
/**
 * Returns true if two course slots share the same day and overlapping periods.
 * @param {{ code: string, day: number, startPeriod: number, endPeriod: number }} a
 * @param {{ code: string, day: number, startPeriod: number, endPeriod: number }} b
 */
export function hasPeriodOverlap(a, b) {
  if (a.day !== b.day) {
    return false;
  }
  return a.startPeriod <= b.endPeriod && b.startPeriod <= a.endPeriod;
}
'@ | Set-Content -Path (Join-Path $TargetDir "src/schedule-engine.mjs") -Encoding UTF8

@'
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "..", "public");

export function createAppServer() {
  return http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://localhost");

    if (reqUrl.pathname === "/api/search") {
      const query = reqUrl.searchParams.get("code") ?? "";
      if (!/^[A-Z]{2}\d{3}$/.test(query)) {
        // Seeded Security Defect #1: Reflected XSS
        res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`<p>Invalid course code: ${query}</p>`);
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ code: query, available: true }));
      return;
    }

    // Seeded Security Defect #2: Unchecked relative path resolution (Path Traversal)
    const relativeTarget = reqUrl.pathname === "/" ? "index.html" : reqUrl.pathname.slice(1);
    const filePath = path.join(PUBLIC_DIR, relativeTarget);

    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }

    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(fs.readFileSync(filePath, "utf8"));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 3456);
  createAppServer().listen(port, "127.0.0.1", () => {
    console.log(`Pilot server listening on http://127.0.0.1:${port}`);
  });
}
'@ | Set-Content -Path (Join-Path $TargetDir "src/server.mjs") -Encoding UTF8

@'
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Pilot Course Slot Checker</title>
  <!-- Seeded UI Defect #1: Missing inline SVG favicon -> 404 /favicon.ico console error -->
  <style>
    /* Seeded UI Defect #2: Low contrast text (#cbd5e1 on #f8fafc) */
    body { font-family: system-ui, sans-serif; margin: 2rem; color: #cbd5e1; background: #f8fafc; }
  </style>
</head>
<body>
  <main>
    <h1>Course Slot Quick Check</h1>
    <!-- Seeded UI Defect #3: Missing <label> and empty-state feedback -->
    <input id="course-code" placeholder="Enter course code (e.g. CT176)" />
    <button id="check-btn" type="button">Check</button>
    <div id="result"></div>
  </main>
</body>
</html>
'@ | Set-Content -Path (Join-Path $TargetDir "public/index.html") -Encoding UTF8

@'
import test from "node:test";
import assert from "node:assert/strict";
import { hasPeriodOverlap } from "../src/schedule-engine.mjs";

test("hasPeriodOverlap returns true when courses overlap on the same day", () => {
  const c1 = { code: "CT101", day: 2, startPeriod: 1, endPeriod: 3 };
  const c2 = { code: "CT176", day: 2, startPeriod: 3, endPeriod: 5 };
  assert.equal(hasPeriodOverlap(c1, c2), true);
});

test("hasPeriodOverlap returns false when courses are on different days", () => {
  const c1 = { code: "CT101", day: 2, startPeriod: 1, endPeriod: 3 };
  const c2 = { code: "CT176", day: 4, startPeriod: 1, endPeriod: 3 };
  assert.equal(hasPeriodOverlap(c1, c2), false);
});
'@ | Set-Content -Path (Join-Path $TargetDir "tests/schedule-engine.test.mjs") -Encoding UTF8

@'
# Pilot Course Checker

Minimal testbed repository for the portable `agent-swarm` v2 bundle.

## Running Tests
```bash
# Seeded Docs Defect: script name does not match package.json
npm run test:unit
```
'@ | Set-Content -Path (Join-Path $TargetDir "README.md") -Encoding UTF8

@'
# Changelog

## [0.1.0] - Initial Seed
- Initial `hasPeriodOverlap` implementation.
'@ | Set-Content -Path (Join-Path $TargetDir "CHANGELOG.md") -Encoding UTF8

@'
node_modules/
.swarm/
*.log
'@ | Set-Content -Path (Join-Path $TargetDir ".gitignore") -Encoding UTF8

$SyncScript = Join-Path $PluginDest "scripts/sync-adapters.mjs"
if ($Harness -in @("claude", "all")) {
    Copy-Item -Path (Join-Path $TargetDir "AGENTS.md") -Destination (Join-Path $TargetDir "CLAUDE.md")
    node $SyncScript --target claude --out $TargetDir | Out-Null
}
if ($Harness -in @("codex", "all")) {
    node $SyncScript --target codex --out $TargetDir | Out-Null
}

@'
* text=auto eol=lf
'@ | Set-Content -Path (Join-Path $TargetDir ".gitattributes") -Encoding UTF8

# 5. Initialize Git repo on `main` and switch to `feat/upgrade-v020`
Push-Location $TargetDir
try {
    git init -q -b main
    git -c core.autocrlf=false add .
    git -c user.name="Swarm Pilot Bootstrap" -c user.email="pilot@local.invalid" commit -q -m "chore: seed pilot course checker with agent-swarm v2"
    git checkout -q -b feat/upgrade-v020
} finally {
    Pop-Location
}

Write-Host "Node pilot repo ready at: $TargetDir (branch: feat/upgrade-v020, harness: $Harness)" -ForegroundColor Green
Write-Host "Enforced Mode prompt: Execute docs/plans/2026-12-07-upgrade-v020.md using enforced agent-swarm subagents" -ForegroundColor Cyan
