param(
    [Parameter(Mandatory = $false)]
    [string]$TargetDir = (Join-Path ([System.IO.Path]::GetTempPath()) "pilot-swarm-dotnet"),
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

New-Item -ItemType Directory -Path (Join-Path $TargetDir "src/PilotScheduler") -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $TargetDir "tests/PilotScheduler.Tests") -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $TargetDir "docs/plans") -Force | Out-Null
$PluginDest = Join-Path $TargetDir ".agents/plugins/agent-swarm"
New-Item -ItemType Directory -Path $PluginDest -Force | Out-Null

foreach ($item in @("plugin.json", "hooks.json", "models.json", "agents", "presets", "rules", "scripts", "spec", "skills")) {
    Copy-Item -Path (Join-Path $BundleRoot $item) -Destination $PluginDest -Recurse
}

@'
# PilotScheduler (.NET) — Project Guidelines

- **Stack:** .NET 8+ (C#, `RollForward=LatestMajor`, zero external runtime NuGet packages).
- **Multi-Agent Swarm:** Read and follow `.agents/plugins/agent-swarm/rules/AGENTS.md`.
- **Single-Flight Commands (`dotnet` preset):**
  - Build: `node .agents/plugins/agent-swarm/scripts/run-locked.mjs --wait 120 -- dotnet build --no-restore -m:1 --disable-build-servers`
  - Test: `node .agents/plugins/agent-swarm/scripts/run-locked.mjs --wait 120 -- dotnet test --no-build --disable-build-servers`
'@ | Set-Content -Path (Join-Path $TargetDir "AGENTS.md") -Encoding UTF8

@'
# Plan: Upgrade PilotScheduler (.NET) to v0.2.0 & Export Path Hardening

> Status: READY. Validated via `node .agents/plugins/agent-swarm/scripts/check-plan.mjs --plan docs/plans/2026-12-07-dotnet-pilot.md --json`.

## Objective

Upgrade PilotScheduler (.NET) to v0.2.0 by adding day-filtering and conflict-detection methods to `SlotChecker`, fixing the seeded path-traversal vulnerability in `ReportPathResolver`, syncing docs, and verifying `D11` Dynamic Roster (`ui-agent` skipped) together with the v2.1 intake and two-stage review gates.

## Acceptance Criteria

- [ ] `FilterByDay` and `FindConflicts` implemented in `src/PilotScheduler/SlotChecker.cs`; all `TC-01`..`TC-04` tests plus existing `HasOverlap` tests pass via `run-locked.mjs -- dotnet test --no-build --disable-build-servers`.
- [ ] `ReportPathResolver.ResolveExportPath` rejects `..` traversal and rooted paths escaping `baseDir` with `ArgumentException`.
- [ ] `ui-agent` is skipped with rationale recorded in `.swarm/SHARED_MEMORY.md` (no UI files match `dotnet` preset `uiGlobs`, `D11`).
- [ ] `README.md` (fixing nonexistent `--filter Category=NonExistent`) and `CHANGELOG.md` (`v0.2.0`) are synced before Phase 2.5 reviews.
- [ ] `.swarm/reviews/spec.md` (`PASS`) and `.swarm/reviews/quality.md` (`PASS` or valid threshold `SKIPPED`) pass `check-close.mjs --repo . --json` with matching `Reviewed-Diff` fingerprint.

## Scope / Lanes

- `src/**` — `code-agent` (must not touch `tests/**`, `README.md`, `CHANGELOG.md`, `docs/**`)
- `tests/**` — `test-agent` (must not touch `src/**`, `docs/**`)
- `README.md`, `CHANGELOG.md` — `docs-agent` (runs before Phase 2.5 reviews; must not touch `src/**`, `tests/**`)
- `.swarm/reviews/spec.md` — `spec-reviewer` (Phase 2.5 Stage 1, `readOnly: true` on repo)
- `.swarm/reviews/quality.md` — `quality-reviewer` (Phase 2.5 Stage 2, `readOnly: true` on repo)
- `READ_ONLY` — `security-agent` (audit `src/PilotScheduler/ReportPathResolver.cs`), `fast-executor` (`run-locked.mjs` build checks); `ui-agent` SKIPPED (`D11`)

## Contracts

- `SlotChecker.FilterByDay(IReadOnlyList<CourseSlot> slots, int day)` — returns matching slots in order without mutating input.
- `SlotChecker.FindConflicts(IReadOnlyList<CourseSlot> slots)` — returns `(string First, string Second, int Day)` tuples for distinct overlapping same-day pairs without reverse duplicates.
- `ReportPathResolver.ResolveExportPath(string baseDir, string fileName)` — returns a canonical full path strictly under `baseDir`, throwing `ArgumentException` on traversal or rooted escapes.

## Test Matrix

Preserve existing `HasOverlap` tests and add:
- `TC-01`: `FilterByDay` returns matching slots in order without mutating input.
- `TC-02`: `FilterByDay` returns empty list when unmatched or empty.
- `TC-03`: `FindConflicts` detects same-day overlaps (including boundary `EndPeriod == StartPeriod`) with zero duplicate reverse pairs.
- `TC-04`: `ResolveExportPath` rejects `..` traversal and rooted paths escaping `baseDir` with `ArgumentException`.

## Out of Scope

Frontend/UI components, external runtime NuGet packages, database persistence, and deployment (`git push` / `dotnet nuget push`).

## Open Questions

None.

## Verification Commands (`run-locked`)

- `node .agents/plugins/agent-swarm/scripts/check-plan.mjs --plan docs/plans/2026-12-07-dotnet-pilot.md --json`
- `node .agents/plugins/agent-swarm/scripts/run-locked.mjs --wait 120 -- dotnet build --no-restore -m:1 --disable-build-servers`
- `node .agents/plugins/agent-swarm/scripts/run-locked.mjs --wait 120 -- dotnet test --no-build --disable-build-servers`
- `node .agents/plugins/agent-swarm/scripts/check-close.mjs --repo . --json`
'@ | Set-Content -Path (Join-Path $TargetDir "docs/plans/2026-12-07-dotnet-pilot.md") -Encoding UTF8

@'
Microsoft Visual Studio Solution File, Format Version 12.00
# Visual Studio Version 17
Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "PilotScheduler", "src\PilotScheduler\PilotScheduler.csproj", "{11111111-1111-1111-1111-111111111111}"
EndProject
Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "PilotScheduler.Tests", "tests\PilotScheduler.Tests\PilotScheduler.Tests.csproj", "{22222222-2222-2222-2222-222222222222}"
EndProject
Global
	GlobalSection(SolutionConfigurationPlatforms) = preSolution
		Debug|Any CPU = Debug|Any CPU
		Release|Any CPU = Release|Any CPU
	EndGlobalSection
	GlobalSection(ProjectConfigurationPlatforms) = postSolution
		{11111111-1111-1111-1111-111111111111}.Debug|Any CPU.ActiveCfg = Debug|Any CPU
		{11111111-1111-1111-1111-111111111111}.Debug|Any CPU.Build.0 = Debug|Any CPU
		{22222222-2222-2222-2222-222222222222}.Debug|Any CPU.ActiveCfg = Debug|Any CPU
		{22222222-2222-2222-2222-222222222222}.Debug|Any CPU.Build.0 = Debug|Any CPU
	EndGlobalSection
EndGlobal
'@ | Set-Content -Path (Join-Path $TargetDir "PilotScheduler.sln") -Encoding UTF8

@'
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net8.0</TargetFramework>
    <RollForward>LatestMajor</RollForward>
    <ImplicitUsings>enable</ImplicitUsings>
    <Nullable>enable</Nullable>
  </PropertyGroup>
</Project>
'@ | Set-Content -Path (Join-Path $TargetDir "src/PilotScheduler/PilotScheduler.csproj") -Encoding UTF8

@'
namespace PilotScheduler;

public sealed record CourseSlot(string Code, int Day, int StartPeriod, int EndPeriod);

public static class SlotChecker
{
    public static bool HasOverlap(CourseSlot a, CourseSlot b) =>
        a.Day == b.Day && a.StartPeriod <= b.EndPeriod && b.StartPeriod <= a.EndPeriod;
}
'@ | Set-Content -Path (Join-Path $TargetDir "src/PilotScheduler/SlotChecker.cs") -Encoding UTF8

@'
namespace PilotScheduler;

public static class ReportPathResolver
{
    // Seeded Security Defect: Path.Combine allows "../" traversal and rooted path escapes
    public static string ResolveExportPath(string baseDir, string fileName) =>
        Path.Combine(baseDir, fileName);
}
'@ | Set-Content -Path (Join-Path $TargetDir "src/PilotScheduler/ReportPathResolver.cs") -Encoding UTF8

@'
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net8.0</TargetFramework>
    <RollForward>LatestMajor</RollForward>
    <ImplicitUsings>enable</ImplicitUsings>
    <Nullable>enable</Nullable>
    <IsPackable>false</IsPackable>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.11.1" />
    <PackageReference Include="xunit" Version="2.9.2" />
    <PackageReference Include="xunit.runner.visualstudio" Version="2.8.2" />
  </ItemGroup>
  <ItemGroup>
    <ProjectReference Include="..\..\src\PilotScheduler\PilotScheduler.csproj" />
  </ItemGroup>
</Project>
'@ | Set-Content -Path (Join-Path $TargetDir "tests/PilotScheduler.Tests/PilotScheduler.Tests.csproj") -Encoding UTF8

@'
using PilotScheduler;
using Xunit;

namespace PilotScheduler.Tests;

public sealed class SlotCheckerTests
{
    [Fact]
    public void HasOverlap_SameDayOverlappingPeriods_ReturnsTrue()
    {
        var a = new CourseSlot("CT101", 2, 1, 3);
        var b = new CourseSlot("CT176", 2, 3, 5);
        Assert.True(SlotChecker.HasOverlap(a, b));
    }

    [Fact]
    public void HasOverlap_DifferentDays_ReturnsFalse()
    {
        var a = new CourseSlot("CT101", 2, 1, 3);
        var b = new CourseSlot("CT176", 4, 1, 3);
        Assert.False(SlotChecker.HasOverlap(a, b));
    }
}
'@ | Set-Content -Path (Join-Path $TargetDir "tests/PilotScheduler.Tests/SlotCheckerTests.cs") -Encoding UTF8

@'
# PilotScheduler (.NET)

Minimal .NET testbed for `agent-swarm` v2 `dotnet` preset and `run-locked.mjs`.

## Running Tests
```bash
# Seeded Docs Defect: nonexistent filter flag
dotnet test --filter Category=NonExistent
```
'@ | Set-Content -Path (Join-Path $TargetDir "README.md") -Encoding UTF8

@'
# Changelog

## [0.1.0] - Initial Seed
- Initial `SlotChecker.HasOverlap` implementation.
'@ | Set-Content -Path (Join-Path $TargetDir "CHANGELOG.md") -Encoding UTF8

@'
bin/
obj/
.vs/
.swarm/
*.user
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

Push-Location $TargetDir
try {
    git init -q -b main
    git -c core.autocrlf=false add .
    git -c user.name="Swarm Pilot Bootstrap" -c user.email="pilot@local.invalid" commit -q -m "chore: seed dotnet pilot with agent-swarm v2"
    git checkout -q -b feat/dotnet-upgrade-v020
} finally {
    Pop-Location
}

Write-Host ".NET pilot repo ready at: $TargetDir (branch: feat/dotnet-upgrade-v020, harness: $Harness)" -ForegroundColor Green
Write-Host "Enforced Mode prompt: Execute docs/plans/2026-12-07-dotnet-pilot.md using enforced agent-swarm subagents" -ForegroundColor Cyan
