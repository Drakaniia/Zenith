# Copies Zenith's Firefox overlay files and applies any patches into apps/desktop/engine.
#   powershell -NoProfile -ExecutionPolicy Bypass -File apps/desktop/firefox/sync-overlay.ps1
$ErrorActionPreference = 'Stop'

$firefoxDir = $PSScriptRoot
$desktopDir = Resolve-Path (Join-Path $firefoxDir '..')
$engineDir = Join-Path $desktopDir 'engine'
$overlayDir = Join-Path $firefoxDir 'overlay'
$patchesDir = Join-Path $firefoxDir 'patches'

if (-not (Test-Path -LiteralPath (Join-Path $engineDir 'mach'))) {
  throw "Firefox source not found at $engineDir. Run bootstrap.ps1 first."
}

# Seed browser/branding/zenith from Mozilla's unofficial branding template first so all required
# resource files exist, then layer Zenith's branding & UI overlay on top.
$unofficialBranding = Join-Path $engineDir 'browser\branding\unofficial'
$zenithBranding = Join-Path $engineDir 'browser\branding\zenith'
if ((Test-Path -LiteralPath $unofficialBranding) -and -not (Test-Path -LiteralPath $zenithBranding)) {
  Copy-Item -LiteralPath $unofficialBranding -Destination $zenithBranding -Recurse -Force
}

if (Test-Path -LiteralPath $overlayDir) {
  Get-ChildItem -LiteralPath $overlayDir -Recurse -File | ForEach-Object {
    $rel = $_.FullName.Substring($overlayDir.Length).TrimStart('\', '/')
    $dest = Join-Path $engineDir $rel
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dest) | Out-Null
    Copy-Item -LiteralPath $_.FullName -Destination $dest -Force
  }
}

if (Test-Path -LiteralPath $patchesDir) {
  $patches = Get-ChildItem -LiteralPath $patchesDir -Filter '*.patch' | Sort-Object Name
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    foreach ($p in $patches) {
      & git -C $engineDir apply --ignore-whitespace --reverse --check --quiet $p.FullName 2>$null
      if ($LASTEXITCODE -eq 0) {
        Write-Output "Patch already applied: $($p.Name)"
        continue
      }
      & git -C $engineDir apply --ignore-whitespace --check $p.FullName
      if ($LASTEXITCODE -ne 0) { throw "Patch failed check: $($p.Name)" }
      & git -C $engineDir apply --ignore-whitespace $p.FullName
      if ($LASTEXITCODE -ne 0) { throw "Patch failed: $($p.Name)" }
      Write-Output "Applied patch: $($p.Name)"
    }
  } finally {
    $ErrorActionPreference = $prevEap
  }
}

# Drop stale bytecode cache so updated overlay .sys.mjs/.js files take effect on next launch.
$startupCache = Join-Path $engineDir 'obj-zenith\tmp\profile-default\startupCache'
if (Test-Path -LiteralPath $startupCache) {
  Remove-Item -LiteralPath (Join-Path $startupCache 'scriptCache*.bin') -Force -ErrorAction SilentlyContinue
}

Write-Output "Overlay synced to $engineDir"
