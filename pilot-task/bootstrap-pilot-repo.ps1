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

# 1. Copy ONLY the self-contained v2.1 bundle files (never .git, .swarm, tests, or pilot-task)
foreach ($item in @("plugin.json", "hooks.json", "models.json", "agents", "presets", "rules", "scripts", "spec", "skills")) {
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

# 3. Seed repo-specific Task Plan (`docs/plans/2026-12-07-upgrade-v020.md`, conforms to `spec/PLAN.template.md`)
@'
# Plan: Upgrade Pilot Course Checker to v0.2.0 & Security/UI Hardening

> Status: READY. Validated via `node .agents/plugins/agent-swarm/scripts/check-plan.mjs --plan docs/plans/2026-12-07-upgrade-v020.md --json`.

## Objective

Upgrade Pilot Course Checker to v0.2.0 by adding day-filtering and schedule-conflict helpers in `src/schedule-engine.mjs`, fixing the seeded security, UI/accessibility, and documentation defects, and closing through the v2.1 intake and independent two-stage review gates.

## Acceptance Criteria

- [ ] `filterCoursesByDay` and `findScheduleConflicts` implemented in `src/schedule-engine.mjs`; all `TC-01`..`TC-05` tests plus both existing `hasPeriodOverlap` assertions pass via `run-locked.mjs -- npm test`.
- [ ] Seeded Reflected XSS and Path Traversal defects in `src/server.mjs` are fixed and covered by tests.
- [ ] Seeded UI/accessibility defects in `public/index.html` (inline SVG favicon with `0` console errors, high-contrast text, `<label>`, and empty-state feedback) are fixed.
- [ ] `README.md` (fixing `npm run test:unit` -> `npm test`) and `CHANGELOG.md` (`v0.2.0`) are synced before Phase 2.5 reviews.
- [ ] `.swarm/reviews/spec.md` (`PASS`) and `.swarm/reviews/quality.md` (`PASS` or valid threshold `SKIPPED`) pass `check-close.mjs --repo . --json` with matching `Reviewed-Diff` fingerprint.

## Scope / Lanes

- `src/**` — `code-agent` (must not touch `tests/**`, `README.md`, `CHANGELOG.md`, `docs/**`)
- `public/**` — `code-agent` (UI fixes; audited read-only by `ui-agent`)
- `tests/**` — `test-agent` (must not touch `src/**`, `public/**`, `docs/**`)
- `README.md`, `CHANGELOG.md` — `docs-agent` (runs before Phase 2.5 reviews; must not touch `src/**`, `public/**`, `tests/**`)
- `.swarm/reviews/spec.md` — `spec-reviewer` (Phase 2.5 Stage 1, `readOnly: true` on repo)
- `.swarm/reviews/quality.md` — `quality-reviewer` (Phase 2.5 Stage 2, `readOnly: true` on repo)
- `READ_ONLY` — `security-agent` (audit `src/server.mjs` & `public/index.html`), `ui-agent` (inspect `public/index.html`), `fast-executor` (`run-locked.mjs -- npm run lint`)

## Contracts

- `export function filterCoursesByDay(courses, day)` — returns a new array of courses with `course.day === day` preserving order; returns `[]` on empty/unmatched input without mutating `courses`.
- `export function findScheduleConflicts(courses)` — returns `{ first: codeA, second: codeB, day }[]` for distinct overlapping pairs reusing `hasPeriodOverlap` without reverse duplicates.
- `GET /api/search?code=<val>` — returns `400` JSON/plain-text error without unescaped HTML reflection on invalid codes; static file handler rejects any path escaping `public/`.

## Test Matrix

Keep both existing `hasPeriodOverlap` assertions intact and add:
- `TC-01`: `filterCoursesByDay` filters matching `day` entries without mutating input array.
- `TC-02`: `filterCoursesByDay` returns `[]` on empty array or unmatched `day`.
- `TC-03`: `findScheduleConflicts` detects overlapping pairs on the same day (including boundary `endPeriod === startPeriod`) without duplicate reverse pairs (`A-B` vs `B-A`).
- `TC-04`: `findScheduleConflicts` returns `[]` for `0` or `1` course, or courses on different days.
- `TC-05`: `/api/search` rejects `<script>` input without unescaped HTML reflection, and `GET /../package.json` is rejected with `400`/`403`/`404`.

## Out of Scope

Database persistence, user authentication, external npm runtime dependencies, and deployment (`git push` / `npm publish`).

## Open Questions

None.

## Verification Commands (`run-locked`)

- `node .agents/plugins/agent-swarm/scripts/check-plan.mjs --plan docs/plans/2026-12-07-upgrade-v020.md --json`
- `node .agents/plugins/agent-swarm/scripts/run-locked.mjs --wait 120 -- npm run lint`
- `node .agents/plugins/agent-swarm/scripts/run-locked.mjs --wait 120 -- npm test`
- `node .agents/plugins/agent-swarm/scripts/check-close.mjs --repo . --json`
'@ | Set-Content -Path (Join-Path $TargetDir "docs/plans/2026-12-07-upgrade-v020.md") -Encoding UTF8

# 3b. Seed one non-conforming draft plan to verify the Phase 0 intake gate (E4)
@'
# Plan: Incomplete Draft (Negative Intake-Gate Case)

## Objective

Add a quick schedule export endpoint.

## Acceptance Criteria

- Works cleanly for common inputs.

## Open Questions

- Should export return CSV or JSON?
'@ | Set-Content -Path (Join-Path $TargetDir "docs/plans/2026-12-13-incomplete-draft.md") -Encoding UTF8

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
