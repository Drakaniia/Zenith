# Syncs Zenith's overlay and runs a Firefox Artifact Build (or full build with -Release) via MozillaBuild.
#   powershell -NoProfile -ExecutionPolicy Bypass -File apps/desktop/firefox/build.ps1 [-Release] [-Run]
param(
  [switch]$Release,
  [switch]$Run
)
$ErrorActionPreference = 'Stop'

$firefoxDir = $PSScriptRoot
& (Join-Path $firefoxDir 'sync-overlay.ps1')
& (Join-Path $firefoxDir 'run-mach.ps1') -Release:$Release build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

if (-not $Release) {
  & (Join-Path $firefoxDir 'patch-icons.ps1')
}

$helperBin = Join-Path $firefoxDir '..\..\companion\target\x86_64-pc-windows-msvc\release\zenith-helper.exe'
if (-not (Test-Path -LiteralPath $helperBin)) {
  $helperBin = Join-Path $firefoxDir '..\..\companion\target\release\zenith-helper.exe'
}
$distBin = Join-Path $firefoxDir '..\engine\obj-zenith\dist\bin'
if ((Test-Path -LiteralPath $helperBin) -and (Test-Path -LiteralPath $distBin)) {
  $installedHelper = Join-Path $distBin 'zenith-helper.exe'
  # An active browser can hold the identical helper open during overlay builds.
  if (!(Test-Path -LiteralPath $installedHelper) -or
      (Get-FileHash -LiteralPath $installedHelper).Hash -ne (Get-FileHash -LiteralPath $helperBin).Hash) {
    Copy-Item -LiteralPath $helperBin -Destination $installedHelper -Force
  }
}

if ($Run) {
  & (Join-Path $firefoxDir 'run-mach.ps1') -Release:$Release run
  exit $LASTEXITCODE
}
