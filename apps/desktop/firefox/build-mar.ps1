# Builds, signs, and verifies a complete Windows MAR archive from a full Zenith release build.
# Fails closed if public certs, NSS signing DB, or signmar verification are missing/invalid.
#   powershell -NoProfile -ExecutionPolicy Bypass -File apps/desktop/firefox/build-mar.ps1 -Version 0.9.0 -NssDbDir <dir> -CertName zenith-mar-primary [-NssPassword <pw>] [-Channel zenith-release]
param(
  [Parameter(Mandatory = $true)][string]$Version,
  [Parameter(Mandatory = $true)][string]$NssDbDir,
  [Parameter(Mandatory = $true)][string]$CertName,
  [string]$NssPassword = '',
  [string]$Channel = 'zenith-release',
  [string]$OutPath = ''
)
$ErrorActionPreference = 'Stop'

$firefoxDir = $PSScriptRoot
$engineDir = (Resolve-Path (Join-Path $firefoxDir '..\engine')).Path
$distDir = Join-Path $engineDir 'obj-zenith\dist'
$stageDir = Join-Path $distDir 'firefox'
$appIni = Join-Path $stageDir 'application.ini'
$distBin = Join-Path $distDir 'bin'
$marHostExe = Join-Path $distDir 'host\bin\mar.exe'
$signmarExe = Join-Path $distBin 'signmar.exe'
$primaryDer = Join-Path $firefoxDir 'src\toolkit\mozapps\update\updater\release_primary.der'
$secondaryDer = Join-Path $firefoxDir 'src\toolkit\mozapps\update\updater\release_secondary.der'

foreach ($required in @($stageDir, $appIni, $marHostExe, $signmarExe, $primaryDer, $NssDbDir)) {
  if (-not (Test-Path -LiteralPath $required)) {
    throw "Required MAR build input missing: $required"
  }
}

$iniText = Get-Content -LiteralPath $appIni -Raw
if ($iniText -notmatch '(?m)^Version=(.+)$') {
  throw "App Version not found in $appIni"
}
$appVersion = $Matches[1].Trim()

if (-not $OutPath) {
  $OutPath = Join-Path $distDir "zenith-$Version.en-US.win64.complete.mar"
}
$unsignedMar = "$OutPath.unsigned"
Remove-Item -LiteralPath $OutPath, $unsignedMar -Force -ErrorAction SilentlyContinue

# Ensure precomplete exists (required by make_full_update.sh).
$precomplete = Join-Path $stageDir 'precomplete'
if (-not (Test-Path -LiteralPath $precomplete)) {
  New-Item -ItemType File -Path $precomplete -Force | Out-Null
}

function To-Posix([string]$winPath) {
  return [regex]::Replace(($winPath -replace '\\', '/'), '^([A-Za-z]):', { param($m) '/' + $m.Groups[1].Value.ToLower() })
}

$mozBuild = 'C:\mozilla-build'
$bash = Join-Path $mozBuild 'msys2\usr\bin\bash.exe'
if (-not (Test-Path -LiteralPath $bash)) {
  throw "MozillaBuild bash not found at $bash"
}

$env:PATH = "$mozBuild\bin;$mozBuild\msys2\mingw64\bin;$mozBuild\msys2\usr\bin;$distBin;$env:PATH"
$marPosix = To-Posix $marHostExe
$outPosix = To-Posix $unsignedMar
$stagePosix = To-Posix $stageDir
$enginePosix = To-Posix $engineDir

Write-Output "Creating unsigned complete MAR for Zenith $Version (Gecko $appVersion, channel $Channel)..."
& $bash -lc "cd '$enginePosix' && MAR='$marPosix' MOZ_PRODUCT_VERSION='$appVersion' MAR_CHANNEL_ID='$Channel' ./tools/update-packaging/make_full_update.sh '$outPosix' '$stagePosix' firefox"
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $unsignedMar)) {
  throw "make_full_update.sh failed ($LASTEXITCODE)"
}

Write-Output "Signing MAR with cert '$CertName'..."
$nssArg = "sql:$NssDbDir"
if ($NssPassword) {
  "$NssPassword`n" | & $signmarExe -d $nssArg -n $CertName -s $unsignedMar $OutPath
} else {
  & $signmarExe -d $nssArg -n $CertName -s $unsignedMar $OutPath
}
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $OutPath)) {
  throw "signmar signing failed ($LASTEXITCODE)"
}
Remove-Item -LiteralPath $unsignedMar -Force -ErrorAction SilentlyContinue

Write-Output "Verifying MAR signature against committed DER cert(s)..."
$verifyArgs = @('-D0', $primaryDer)
if (Test-Path -LiteralPath $secondaryDer) {
  $verifyArgs += @('-D1', $secondaryDer)
}
$verifyArgs += @('-v', $OutPath)
& $signmarExe @verifyArgs
if ($LASTEXITCODE -ne 0) {
  Remove-Item -LiteralPath $OutPath -Force -ErrorAction SilentlyContinue
  throw "MAR signature verification failed ($LASTEXITCODE)"
}

Write-Output "Signed and verified MAR: $OutPath"
