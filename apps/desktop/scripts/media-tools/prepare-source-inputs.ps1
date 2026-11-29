# Collect the exact upstream CORE sources for maintainer review. This is NOT a complete
# corresponding-source distribution, and this script deliberately cannot publish one.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$dest = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory)
if (Test-Path -LiteralPath $dest) { throw "Choose a new directory for the source inputs: $dest" }
$work = "$dest.$([guid]::NewGuid()).tmp"
$repo = Join-Path $work 'ffmpeg-git'
$ff = '74e4393595cf2b5857f0da925c4e0dd74ea306e5'
$yt = '2026.11.23'
$ytSource = '8f757547e94c723415fd82bb5da857d8e1b24be2e34218890dfaac134907723e'
try {
  [IO.Directory]::CreateDirectory($work) | Out-Null
  $pins = Join-Path $PSScriptRoot 'windows-x64.json'
  $entries = (Get-Content -LiteralPath $pins -Raw | ConvertFrom-Json).artifacts
  $ytBinary = ($entries | Where-Object installAs -eq 'yt-dlp.exe').sha256
  $ffBinary = ($entries.members | Where-Object installAs -eq 'ffmpeg.exe').sha256
  if ($ytBinary -ne '622ed48023cac1daa52a3bf3a6ac38f03514de214b5f0fa069389fd0f6d17e5c' -or
      $ffBinary -ne 'ed8f66cb877087a96f5bbb40a2944f0e764f2ad8870d5cb647360d912e62bc07') {
    throw 'Helper binaries changed; re-audit the source inputs.'
  }
  & gh release download $yt --repo yt-dlp/yt-dlp --pattern yt-dlp.tar.gz --dir $work
  if ($LASTEXITCODE -ne 0) { throw 'yt-dlp source fetch failed' }
  if ((Get-FileHash (Join-Path $work 'yt-dlp.tar.gz')).Hash -ne $ytSource) { throw 'yt-dlp source digest mismatch' }
  & git init --quiet $repo
  if ($LASTEXITCODE -ne 0) { throw 'git init failed' }
  & git -C $repo fetch --quiet --depth=1 --no-tags https://github.com/FFmpeg/FFmpeg.git $ff
  if ($LASTEXITCODE -ne 0 -or (git -C $repo rev-parse FETCH_HEAD) -ne $ff) { throw 'Wrong FFmpeg revision' }
  & git -C $repo archive --format=tar.gz "--output=$(Join-Path $work 'FFmpeg-core.tar.gz')" $ff
  if ($LASTEXITCODE -ne 0) { throw 'FFmpeg source export failed' }
  Remove-Item -LiteralPath $repo -Recurse -Force
  Copy-Item -LiteralPath $pins -Destination $work
  [IO.File]::WriteAllText((Join-Path $work 'INCOMPLETE.txt'), @"
NOT FOR PUBLICATION AS COMPLETE CORRESPONDING SOURCE.
FFmpeg core: $ff (verified Git object).
yt-dlp release tarball: $yt (SHA-256 $ytSource).
Missing: the exact static FFmpeg dependencies, any patches, and the build scripts for Gyan's essentials build; the Windows yt-dlp executable's bundled dependency sources and build inventory still need reconciliation. See the Zenith release guide. Do not upload or rename these inputs as the release source ZIP.
"@)
  [IO.Directory]::Move($work, $dest)
  Write-Output "Verified core source inputs only: $dest"
} finally {
  if ([IO.Directory]::Exists($work)) { Remove-Item -LiteralPath $work -Recurse -Force }
}
