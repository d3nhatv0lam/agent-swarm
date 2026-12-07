param(
    [Parameter(Mandatory = $false)]
    [string]$TargetDir = (Join-Path ([System.IO.Path]::GetTempPath()) "swarm-probe")
)

# P0 probe repo: installs the bundle with ONLY the payload probe hook enabled
# (governance hook disabled so it cannot mask host behaviour).

$ErrorActionPreference = "Stop"
$BundleRoot = Split-Path -Parent $PSScriptRoot

if (Test-Path $TargetDir) {
    Write-Error "Target directory '$TargetDir' already exists. Choose a new path or delete it first."
}

$PluginDir = Join-Path $TargetDir ".agents/plugins/agent-swarm"
New-Item -ItemType Directory -Path $PluginDir -Force | Out-Null
foreach ($item in @("plugin.json", "hooks.json", "models.json", "agents", "presets", "rules", "scripts", "spec")) {
    Copy-Item -Path (Join-Path $BundleRoot $item) -Destination $PluginDir -Recurse
}

$hooksPath = Join-Path $PluginDir "hooks.json"
$hooks = Get-Content $hooksPath -Raw | ConvertFrom-Json
$hooks.'swarm-tool-governance'.enabled = $false
$hooks.'swarm-probe'.enabled = $true
$hooks | ConvertTo-Json -Depth 20 | Set-Content -Path $hooksPath -Encoding UTF8

@'
# Swarm Probe Repo

Scratch repository used to capture real hook payloads. Safe to delete.
'@ | Set-Content -Path (Join-Path $TargetDir "README.md") -Encoding UTF8

@'
export const add = (a, b) => a + b;
'@ | Set-Content -Path (Join-Path $TargetDir "math.mjs") -Encoding UTF8

Push-Location $TargetDir
try {
    git init -q -b main
    git add .
    git -c user.name="Swarm Probe" -c user.email="probe@local.invalid" commit -q -m "chore: seed probe repo"
} finally {
    Pop-Location
}

Write-Host "Probe repo ready at: $TargetDir" -ForegroundColor Green
Write-Host "Payload log: $TargetDir\.swarm\hook-probe.jsonl"
