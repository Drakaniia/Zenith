# Packages Zenith Firefox (artifact or full -Release) with bundled zenith-helper and pinned media tools.
#   powershell -NoProfile -ExecutionPolicy Bypass -File apps/desktop/firefox/package.ps1 [-Release]
param(
  [switch]$Release
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem

$firefoxDir = $PSScriptRoot
$repoRoot = Resolve-Path (Join-Path $firefoxDir '..\..\..')

& node (Join-Path $repoRoot 'apps/companion/prepare-engine.mjs')
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& cargo build --release --manifest-path (Join-Path $repoRoot 'apps\companion\Cargo.toml')
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

& (Join-Path $firefoxDir 'build.ps1') -Release:$Release
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$distDir = Join-Path $repoRoot 'apps\desktop\engine\obj-zenith\dist'
$distBin = Join-Path $distDir 'bin'
$stagedHelper = Join-Path $distBin 'zenith-helper.exe'
if (-not (Test-Path -LiteralPath $stagedHelper -PathType Leaf)) {
  throw "Missing staged helper at $stagedHelper"
}

& (Join-Path $repoRoot 'apps\desktop\scripts\media-tools\stage.ps1') -StageRoot $distBin

if ($Release) {
  & (Join-Path $firefoxDir 'run-mach.ps1') -Release package
} else {
  & (Join-Path $firefoxDir 'run-mach.ps1') package
}
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

if (-not $Release) {
  # Also patch any generated installer executables (setup.exe, setup-stub.exe, dist/install/sea/*.exe).
  $seaDir = Join-Path $distDir 'install\sea'
  & (Join-Path $firefoxDir 'patch-icons.ps1') -SeaDir $seaDir
}

# Never ship a loose zenith-helper.exe alongside the package; it is bundled inside the archive.
Remove-Item -LiteralPath (Join-Path $distDir 'zenith-helper.exe') -Force -ErrorAction SilentlyContinue

$pkgNameFile = Join-Path $distDir 'package_name.txt'
$pkgZip = if (Test-Path -LiteralPath $pkgNameFile -PathType Leaf) {
  Get-Item -LiteralPath (Join-Path $distDir (Get-Content -LiteralPath $pkgNameFile -Raw).Trim()) -ErrorAction SilentlyContinue
} else {
  Get-ChildItem -LiteralPath $distDir -File -Filter '*.zip' |
    Where-Object { $_.Name -notlike 'zenith-companion@*' -and $_.Name -notlike '*.xpt_artifacts.zip' } |
    Sort-Object LastWriteTimeUtc -Descending |
    Select-Object -First 1
}
if (-not $pkgZip) { throw "Packaged Firefox archive not found in $distDir" }

$requiredSuffixes = @(
  '/zenith-helper.exe',
  '/media-tools/yt-dlp.exe',
  '/media-tools/ffmpeg.exe',
  '/media-tools/notices/yt-dlp-LICENSE.txt',
  '/media-tools/notices/ffmpeg-LICENSE.txt'
)
$archive = [IO.Compression.ZipFile]::OpenRead($pkgZip.FullName)
try {
  $entries = @($archive.Entries | ForEach-Object { $_.FullName -replace '\\', '/' })
} finally {
  $archive.Dispose()
}
foreach ($suffix in $requiredSuffixes) {
  if (-not ($entries | Where-Object { $_.EndsWith($suffix, [StringComparison]::OrdinalIgnoreCase) } | Select-Object -First 1)) {
    throw "Packaged archive $($pkgZip.Name) is missing *$suffix"
  }
}

$extSrc = Join-Path $repoRoot 'apps\companion\extension'
$xpiZip = Join-Path $distDir 'zenith-companion@zenith.browser.zip'
$xpiOut = Join-Path $distDir 'zenith-companion@zenith.browser.xpi'
Remove-Item -LiteralPath $xpiZip, $xpiOut -Force -ErrorAction SilentlyContinue
Compress-Archive -Path (Join-Path $extSrc '*') -DestinationPath $xpiZip -Force
Move-Item -LiteralPath $xpiZip -Destination $xpiOut -Force

Write-Output "Packaged Zenith Firefox (with bundled zenith-helper + media-tools) + companion XPI in $distDir"
Get-ChildItem -LiteralPath $distDir -File | Select-Object Name, @{N='MB';E={[math]::Round($_.Length/1MB,1)}}
