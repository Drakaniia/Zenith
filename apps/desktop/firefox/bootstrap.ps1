# Clones pinned Mozilla Firefox release source (shallow) and syncs Zenith's overlay.
#   powershell -NoProfile -ExecutionPolicy Bypass -File apps/desktop/firefox/bootstrap.ps1 [-Branch release]
param(
  [string]$Branch = 'release'
)
$ErrorActionPreference = 'Stop'

$firefoxDir = $PSScriptRoot
$desktopDir = Resolve-Path (Join-Path $firefoxDir '..')
$engineDir = Join-Path $desktopDir 'engine'

if (-not (Test-Path -LiteralPath (Join-Path $engineDir 'mach'))) {
  Write-Output "Cloning mozilla-firefox/firefox ($Branch, depth=50) into $engineDir..."
  & git clone -c core.autocrlf=false --branch $Branch --depth 50 --single-branch https://github.com/mozilla-firefox/firefox.git $engineDir
  if ($LASTEXITCODE -ne 0) { throw "git clone failed ($LASTEXITCODE)" }
}

& (Join-Path $firefoxDir 'sync-overlay.ps1')

if (-not (Test-Path -LiteralPath "$env:USERPROFILE\.mozbuild\mozmake\mozmake.exe")) {
  Write-Output "Bootstrapping Mozilla artifact build toolchains..."
  & (Join-Path $firefoxDir 'run-mach.ps1') --no-interactive bootstrap --application-choice=browser_artifact_mode --no-system-changes
  if ($LASTEXITCODE -ne 0) { throw "mach bootstrap failed ($LASTEXITCODE)" }
}
