# Stages pinned Windows x64 media tools (yt-dlp, FFmpeg, and license notices) into <StageRoot>\media-tools.
# Called by apps/desktop/firefox/package.ps1 during release packaging, or manually for offline inspection.
# For disconnected builds, copy the populated cache to the host, then pass -Offline [-CacheDir ...].
# Pin updates: compare SHA2-256SUMS (yt-dlp) / the publisher's SHA256 (FFmpeg) before updating
# windows-x64.json. Refresh licenses, source links and the release's source mirror together.
[CmdletBinding()]
param(
  [Parameter(Mandatory)] [string]$StageRoot,
  [string]$CacheDir = $(if ($env:ZENITH_MEDIA_TOOLS_CACHE) { $env:ZENITH_MEDIA_TOOLS_CACHE } else { Join-Path $env:LOCALAPPDATA 'zenith-media-tools\cache' }),
  [switch]$Offline
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.IO.Compression.FileSystem

function Test-Digest([string]$Path, [string]$Digest) {
  (Test-Path -LiteralPath $Path -PathType Leaf) -and (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -eq $Digest
}

function Get-Artifact($Artifact) {
  $path = Join-Path $CacheDir $Artifact.sha256
  if (Test-Digest $path $Artifact.sha256) { return $path }
  if ($Offline) { throw "Missing or corrupt cached artifact for $($Artifact.url) at $path. Populate the cache without -Offline first." }
  Write-Host "Fetching $($Artifact.url)"
  $partial = "$path.$([guid]::NewGuid()).part"
  $maxAttempts = 4
  try {
    for ($attempt = 1; $attempt -le $maxAttempts; $attempt++) {
      try {
        Invoke-WebRequest -UseBasicParsing -Uri $Artifact.url -OutFile $partial
        break
      } catch {
        if ([IO.File]::Exists($partial)) { [IO.File]::Delete($partial) }
        if ($attempt -eq $maxAttempts) { throw }
        $delaySec = [math]::Pow(2, $attempt)
        Write-Warning "Download attempt $attempt/$maxAttempts failed for $($Artifact.url); retrying in ${delaySec}s..."
        Start-Sleep -Seconds $delaySec
      }
    }
    if (-not (Test-Digest $partial $Artifact.sha256)) { throw "SHA256 mismatch for $($Artifact.url); refusing to stage it." }
    # A concurrent debug/release stage can have populated the same cache entry meanwhile.
    try { Move-Item -LiteralPath $partial -Destination $path -Force }
    catch { if (-not (Test-Digest $path $Artifact.sha256)) { throw } }
    return $path
  } finally {
    if ([IO.File]::Exists($partial)) { [IO.File]::Delete($partial) }
  }
}

$spec = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'windows-x64.json') -Raw | ConvertFrom-Json
$CacheDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($CacheDir)
$StageRoot = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($StageRoot)
[IO.Directory]::CreateDirectory($CacheDir) | Out-Null
$target = Join-Path $StageRoot 'media-tools'
$work = "$target.$([guid]::NewGuid()).tmp"
$old = "$work.old"
try {
  [IO.Directory]::CreateDirectory((Join-Path $work 'notices')) | Out-Null
  foreach ($artifact in $spec.artifacts) {
    $cached = Get-Artifact $artifact
    if ($artifact.members) {
      # Extract only named members, never all files from an archive. Destinations come from the lockfile.
      $archive = [IO.Compression.ZipFile]::OpenRead($cached)
      try {
        foreach ($member in $artifact.members) {
          $dst = Join-Path $work $member.installAs
          $entry = $archive.GetEntry($member.name)
          if (-not $entry) { throw "Missing pinned ZIP member: $($member.name)" }
          [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $dst)
          if (-not (Test-Digest $dst $member.sha256)) { throw "SHA256 mismatch for $($member.name)" }
        }
      } finally { $archive.Dispose() }
    } else {
      $dst = Join-Path $work $artifact.installAs
      [IO.File]::Copy($cached, $dst)
      if (-not (Test-Digest $dst $artifact.sha256)) { throw "SHA256 mismatch for staged $($artifact.installAs)" }
    }
  }
  foreach ($notice in $spec.notices.PSObject.Properties) {
    [IO.File]::WriteAllLines((Join-Path $work "notices/$($notice.Name)"), [string[]]$notice.Value, [Text.UTF8Encoding]::new($false))
  }
  # Never merge an earlier stage into the release (even a stale DLL here is unsafe).
  # Keep the last working directory until every new artifact and notice is ready.
  if ([IO.Directory]::Exists($target)) { [IO.Directory]::Move($target, $old) }
  try { [IO.Directory]::Move($work, $target) }
  catch {
    if ([IO.Directory]::Exists($old) -and -not [IO.Directory]::Exists($target)) { [IO.Directory]::Move($old, $target) }
    throw
  }
  if ([IO.Directory]::Exists($old)) { Remove-Item -LiteralPath $old -Recurse -Force }
  Write-Host "Staged pinned Windows x64 media tools at $target"
} finally {
  if ([IO.Directory]::Exists($work)) { Remove-Item -LiteralPath $work -Recurse -Force }
}
