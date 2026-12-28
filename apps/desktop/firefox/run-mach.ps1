# Runs a ./mach command inside MozillaBuild against apps/desktop/engine.
#   powershell -NoProfile -ExecutionPolicy Bypass -File apps/desktop/firefox/run-mach.ps1 [-Release] build
param(
  [switch]$Release,
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$MachArgs
)
$ErrorActionPreference = 'Stop'

$mozBuild = 'C:\mozilla-build'
$bash = Join-Path $mozBuild 'msys2\usr\bin\bash.exe'
if (-not (Test-Path -LiteralPath $bash)) {
  throw "MozillaBuild not found at $mozBuild. Install MozillaBuild first."
}

$desktopDir = Resolve-Path (Join-Path $PSScriptRoot '..')
$engineDir = Join-Path $desktopDir 'engine'
if (-not (Test-Path -LiteralPath (Join-Path $engineDir 'mach'))) {
  throw "Firefox source not found at $engineDir. Run bootstrap.ps1 first."
}

$mozconfigFile = if ($Release) { 'mozconfig.release' } else { 'mozconfig' }
$mozconfig = (Resolve-Path (Join-Path $PSScriptRoot $mozconfigFile)).Path
$env:MOZILLABUILD = $mozBuild
$env:MOZCONFIG = $mozconfig
$env:MSYSTEM = 'MINGW64'
$env:CHERE_INVOKING = '1'
$env:PATH = "$mozBuild\python3;$mozBuild\python3\Scripts;$mozBuild\bin;$mozBuild\msys2\mingw64\bin;$mozBuild\msys2\usr\bin;$env:PATH"

$escapedArgs = ($MachArgs | ForEach-Object { "'" + ($_ -replace "'", "'\''") + "'" }) -join ' '
$enginePosix = [regex]::Replace(($engineDir -replace '\\', '/'), '^([A-Za-z]):', { param($m) '/' + $m.Groups[1].Value.ToLower() })

& $bash -lc "cd '$enginePosix' && ./mach $escapedArgs"
exit $LASTEXITCODE
