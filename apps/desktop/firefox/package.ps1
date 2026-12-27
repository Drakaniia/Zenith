# Packages Zenith Firefox Artifact Build + zenith-helper companion.
#   powershell -NoProfile -ExecutionPolicy Bypass -File apps/desktop/firefox/package.ps1
$ErrorActionPreference = 'Stop'

$firefoxDir = $PSScriptRoot
$repoRoot = Resolve-Path (Join-Path $firefoxDir '..\..\..')

& (Join-Path $firefoxDir 'build.ps1')
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

& (Join-Path $firefoxDir 'run-mach.ps1') package
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

& cargo build --release --manifest-path (Join-Path $repoRoot 'apps\companion\Cargo.toml')
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$distDir = Join-Path $repoRoot 'apps\desktop\engine\obj-zenith\dist'
$helperBin = Join-Path $repoRoot 'apps\companion\target\release\zenith-helper.exe'
Copy-Item -LiteralPath $helperBin -Destination (Join-Path $distDir 'zenith-helper.exe') -Force

$extSrc = Join-Path $repoRoot 'apps\companion\extension'
$xpiZip = Join-Path $distDir 'zenith-companion@zenith.browser.zip'
$xpiOut = Join-Path $distDir 'zenith-companion@zenith.browser.xpi'
Remove-Item -LiteralPath $xpiZip, $xpiOut -Force -ErrorAction SilentlyContinue
Compress-Archive -Path (Join-Path $extSrc '*') -DestinationPath $xpiZip -Force
Move-Item -LiteralPath $xpiZip -Destination $xpiOut -Force

Write-Output "Packaged Zenith Firefox + zenith-helper + companion XPI in $distDir"
Get-ChildItem -LiteralPath $distDir -File | Select-Object Name, @{N='MB';E={[math]::Round($_.Length/1MB,1)}}
