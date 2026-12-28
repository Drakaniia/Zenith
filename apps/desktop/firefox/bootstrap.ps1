# Clones pinned Mozilla Firefox release source (shallow) and syncs Zenith's overlay.
#   powershell -NoProfile -ExecutionPolicy Bypass -File apps/desktop/firefox/bootstrap.ps1 [-Branch <tag-or-branch>] [-Release]
param(
  [string]$Branch = '',
  [switch]$Release
)
$ErrorActionPreference = 'Stop'

$firefoxDir = $PSScriptRoot
$desktopDir = Resolve-Path (Join-Path $firefoxDir '..')
$engineDir = Join-Path $desktopDir 'engine'

if (-not $Branch) {
  $upstreamFile = Join-Path $firefoxDir 'upstream.json'
  $upstream = Get-Content -LiteralPath $upstreamFile -Raw | ConvertFrom-Json
  $Branch = $upstream.tag
}

if (-not (Test-Path -LiteralPath (Join-Path $engineDir 'mach'))) {
  Write-Output "Cloning mozilla-firefox/firefox ($Branch, depth=50) into $engineDir..."
  & git clone -c core.autocrlf=false --branch $Branch --depth 50 --single-branch https://github.com/mozilla-firefox/firefox.git $engineDir
  if ($LASTEXITCODE -ne 0) { throw "git clone failed ($LASTEXITCODE)" }
}

& (Join-Path $firefoxDir 'sync-overlay.ps1')

if ($Release) {
  $primaryDer = Join-Path $firefoxDir 'src\toolkit\mozapps\update\updater\release_primary.der'
  if (-not (Test-Path -LiteralPath $primaryDer)) {
    throw "Missing MAR public cert at $primaryDer. Run scripts/generate-mar-keys.ps1 and commit the *.der files first."
  }
  Write-Output "Bootstrapping Mozilla full C++ build toolchains..."
  & (Join-Path $firefoxDir 'run-mach.ps1') -Release --no-interactive bootstrap --application-choice=browser --no-system-changes
  if ($LASTEXITCODE -ne 0) { throw "mach bootstrap failed ($LASTEXITCODE)" }
} elseif (-not (Test-Path -LiteralPath "$env:USERPROFILE\.mozbuild\mozmake\mozmake.exe")) {
  Write-Output "Bootstrapping Mozilla artifact build toolchains..."
  & (Join-Path $firefoxDir 'run-mach.ps1') --no-interactive bootstrap --application-choice=browser_artifact_mode --no-system-changes
  if ($LASTEXITCODE -ne 0) { throw "mach bootstrap failed ($LASTEXITCODE)" }
}
