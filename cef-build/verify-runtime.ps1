# Check the entire codec runtime before mixing it with the pinned SDK's import library.
param([Parameter(Mandatory)][string]$RuntimeDir)
$ErrorActionPreference = 'Stop'
$pin = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'manifest.json') -Raw | ConvertFrom-Json
$meta = Get-Content -LiteralPath (Join-Path $RuntimeDir 'runtime-manifest.json') -Raw | ConvertFrom-Json
if ($meta.cefVersion -ne $pin.cef.version -or $meta.chromiumVersion -ne $pin.chromium.version -or
    $meta.codecsOnly -isnot [bool] -or !$meta.codecsOnly) {
  throw "Expected a -CodecsOnly runtime for CEF $($pin.cef.version)"
}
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
foreach ($name in (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'runtime-files.txt'))) {
  $entry = @($meta.files | Where-Object { $_.path -eq $name })
  if ($entry.Count -ne 1 -or $entry[0].sha256 -ne (Get-Sha256Hex (Join-Path $RuntimeDir $name))) {
    throw "Missing or mismatched codec runtime file: $name"
  }
}
