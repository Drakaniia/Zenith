# Registers zenith-helper as a Firefox Native Messaging host for the current user.
#   powershell -NoProfile -ExecutionPolicy Bypass -File apps/companion/install-host.ps1
param(
  [string]$BinaryPath = (Join-Path $PSScriptRoot 'target\release\zenith-helper.exe')
)
$ErrorActionPreference = 'Stop'

$bin = (Resolve-Path -LiteralPath $BinaryPath -ErrorAction Stop).Path
$manifestDir = Join-Path $env:LOCALAPPDATA 'Zenith\native-messaging'
New-Item -ItemType Directory -Force -Path $manifestDir | Out-Null
$manifestPath = Join-Path $manifestDir 'zenith.helper.json'

$manifest = [ordered]@{
  name = 'zenith.helper'
  description = 'Zenith companion for video downloads and torrents'
  path = $bin
  type = 'stdio'
  allowed_extensions = @('zenith-companion@zenith.browser')
}
$manifest | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath $manifestPath -Encoding UTF8

$regKey = 'HKCU:\Software\Mozilla\NativeMessagingHosts\zenith.helper'
New-Item -Path $regKey -Force | Out-Null
Set-ItemProperty -Path $regKey -Name '(Default)' -Value $manifestPath
Write-Output "Registered native messaging host: $manifestPath -> $bin"
