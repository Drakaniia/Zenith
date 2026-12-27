# Reproducible Windows x64 custom CEF + Chromium build driver (Section 15.1).
# Applies Zenith's auditable patch set (proprietary codecs, Widevine hook,
# OnAudioStateChanged, and native extension tabs/windows/badge delegate),
# builds `libcef.dll` + `bootstrap.exe`, prunes locales, and verifies the 400 MB budget.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File cef-build/build-cef.ps1 [-CheckOnly]
param(
  [string]$WorkDir,
  [string]$OutDir,
  [switch]$CodecsOnly,
  [switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'

$root = Resolve-Path $PSScriptRoot
$manifest = Get-Content (Join-Path $root 'manifest.json') -Raw | ConvertFrom-Json
$argsGn = Get-Content (Join-Path $root 'args.gn') -Raw
$patches = @($manifest.patches)
if (!$WorkDir) {
  $WorkDir = if ($CodecsOnly) { 'C:\cef-codecs' } else { 'C:\cef-build' }
}
if ($CodecsOnly) {
  # Keep the upstream C API and sandbox bootstrap compatible with the pinned Rust SDK.
  $patches = @()
  $argsGn = 'is_official_build=true symbol_level=0 chrome_pgo_phase=0 proprietary_codecs=true ffmpeg_branding=Chrome'
}
if (!$OutDir) {
  $variant = if ($CodecsOnly) { 'codecs' } else { 'custom' }
  $OutDir = "$env:LOCALAPPDATA\zenith-cef\156.0.31-$variant"
}
$OutDir = [IO.Path]::GetFullPath($OutDir)
# CEF splits GN_DEFINES on whitespace. Each assignment must be one token.
$gnLines = ($argsGn -split "`r?`n") | Where-Object { $_.Trim() -and -not $_.TrimStart().StartsWith('#') }
$env:GN_DEFINES = (($gnLines -replace '\s*=\s*', '=') -join ' ')

Write-Output "Zenith Custom CEF Build Pipeline"
Write-Output "  CEF:      $($manifest.cef.version)"
Write-Output "  Chromium: $($manifest.chromium.version)"
Write-Output "  Patches:  $($patches.Count)"
Write-Output "  GN_DEFINES: $env:GN_DEFINES"
Write-Output "  Output: $OutDir"

# Verify every patch listed in manifest.json exists on disk.
foreach ($p in $patches) {
  $fp = Join-Path $root $p.file
  if (-not (Test-Path $fp)) { throw "Missing patch declared in manifest.json: $fp" }
}

$drive = Split-Path -Qualifier ([IO.Path]::GetFullPath($WorkDir))
$freeGb = [math]::Round((Get-PSDrive ($drive.TrimEnd(':'))).Free / 1GB, 1)
$hasDepot = [bool](Get-Command gclient -ErrorAction SilentlyContinue)
$hasNinja = [bool](Get-Command ninja -ErrorAction SilentlyContinue)

Write-Output "  Disk:     $freeGb GB free on $drive (minimum $($manifest.toolchain.minFreeDiskGb) GB)"
Write-Output "  depot_tools (gclient): $hasDepot"
Write-Output "  ninja:    $hasNinja"

if ($CheckOnly) {
  Write-Output "Configuration checked. No CEF runtime was built or tested."
  exit 0
}

if ($freeGb -lt $manifest.toolchain.minFreeDiskGb) {
  throw "Insufficient free disk space on $drive ($freeGb GB < $($manifest.toolchain.minFreeDiskGb) GB)."
}
# automate-git provisions its own pinned depot_tools in the work directory.

New-Item -ItemType Directory -Force -Path $WorkDir | Out-Null
function Get-Sha256Hex([string]$Path) {
  $resolved = (Resolve-Path -LiteralPath $Path -ErrorAction Stop).ProviderPath
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $stream = [System.IO.File]::OpenRead($resolved)
  try {
    return ([System.BitConverter]::ToString($sha.ComputeHash($stream)) -replace '-', '').ToLowerInvariant()
  } finally {
    $stream.Dispose()
    $sha.Dispose()
  }
}

$automate = Join-Path $WorkDir "automate-git-$($manifest.cef.commit).py"
if (-not (Test-Path $automate)) {
  Invoke-WebRequest -UseBasicParsing -Uri "https://raw.githubusercontent.com/chromiumembedded/cef/$($manifest.cef.commit)/tools/automate/automate-git.py" -OutFile $automate
}
if ((Get-Sha256Hex $automate) -ne '94d3ddd1e0d35482132f45dc101a593c9371b6eb2d8ff4af6cfe2734d2e48c6a') {
  throw "Unexpected CEF build driver for $($manifest.cef.commit)"
}

$env:CEF_USE_GN = '1'
$env:GN_OUT_CONFIGS = 'Release_GN_x64'
$env:DEPOT_TOOLS_WIN_TOOLCHAIN = '0'

Write-Output "1/4 Syncing Chromium $($manifest.chromium.version) & CEF branch $($manifest.cef.branch)..."
python $automate `
  --download-dir="$WorkDir" `
  --branch="$($manifest.cef.branch)" `
  --checkout="$($manifest.cef.commit)" `
  --x64-build `
  --no-build `
  --no-distrib
if ($LASTEXITCODE) { throw "CEF sync failed ($LASTEXITCODE)" }

$cefSrc = Join-Path $WorkDir 'chromium\src\cef'
$chrSrc = Join-Path $WorkDir 'chromium\src'

Write-Output "2/4 Verifying and applying Zenith patch set..."
foreach ($p in $patches) {
  $repoDir = if ($p.repo -eq 'cef') { $cefSrc } else { $chrSrc }
  $patchFile = Join-Path $root $p.file
  Push-Location $repoDir
  try {
    & git apply --check $patchFile
    if ($LASTEXITCODE -ne 0) { throw "Patch check failed for $($p.file) in $repoDir" }
    & git apply $patchFile
    if ($LASTEXITCODE) { throw "Patch failed for $($p.file)" }
    Write-Output "  applied $($p.file)"
  } finally {
    Pop-Location
  }
}

Write-Output "3/4 Building Release x64 CEF + minimal binary distribution..."
python $automate `
  --download-dir="$WorkDir" `
  --branch="$($manifest.cef.branch)" `
  --x64-build `
  --no-update `
  --force-build `
  --force-distrib `
  --minimal-distrib-only `
  --no-distrib-symbols `
  --no-distrib-archive `
  --no-debug-build
if ($LASTEXITCODE) { throw "CEF build failed ($LASTEXITCODE)" }
if ($CodecsOnly) {
  $generated = Get-Content -LiteralPath (Join-Path $chrSrc 'out\Release_GN_x64\args.gn') -Raw
  if ($generated -notmatch '(?m)^proprietary_codecs\s*=\s*true\s*$' -or
      $generated -notmatch '(?m)^ffmpeg_branding\s*=\s*"Chrome"\s*$') {
    throw 'CEF did not generate the requested codec configuration.'
  }
}

Write-Output "4/4 Staging pruned runtime & generating SHA-256 runtime manifest..."
$distDir = Get-Item -LiteralPath (Join-Path $cefSrc "binary_distrib\cef_binary_$($manifest.cef.version)_windows64_minimal")

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $OutDir 'locales') | Out-Null
$files = foreach ($name in (Get-Content (Join-Path $root 'runtime-files.txt'))) {
  $src = Join-Path $distDir.FullName "Release\$name"
  if (!(Test-Path -LiteralPath $src)) { $src = Join-Path $distDir.FullName "Resources\$name" }
  Copy-Item -LiteralPath $src -Destination (Join-Path $OutDir $name) -Force -PassThru
}
$totalMb = [math]::Round((($files | Measure-Object Length -Sum).Sum) / 1MB, 2)
$hashes = $files | ForEach-Object {
  [ordered]@{
    path = $_.FullName.Substring($OutDir.Length).TrimStart('\')
    bytes = $_.Length
    sha256 = Get-Sha256Hex $_.FullName
  }
}
$runtimeManifest = [ordered]@{
  cefVersion = $manifest.cef.version
  chromiumVersion = $manifest.chromium.version
  codecsOnly = [bool]$CodecsOnly
  unpackedMb = $totalMb
  files = $hashes
}
$runtimeManifest | ConvertTo-Json -Depth 4 | Set-Content (Join-Path $OutDir 'runtime-manifest.json') -Encoding UTF8

Write-Output "Custom CEF staged at $OutDir ($totalMb MB unpacked; budget <= $($manifest.budgets.unpackedRuntimeMaxMb) MB)"
if ($totalMb -gt $manifest.budgets.unpackedRuntimeMaxMb) {
  throw "Unpacked CEF runtime ($totalMb MB) exceeds budget ($($manifest.budgets.unpackedRuntimeMaxMb) MB)"
}
