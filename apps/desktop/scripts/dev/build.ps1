# Builds the frontend and the CEF sandboxed debug (or release) bundle (zenith.dll + bootstrap.exe
# renamed to zenith.exe + colocated CEF runtime DLLs + pruned en-US.pak locale).
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/dev/build.ps1 [-Release] [-Offline]
# -Offline uses the local Cargo cache. Neither build profile downloads media tools.
param(
  [switch]$Release,
  [switch]$Offline,
  [string]$CefDir = $(if ($env:CEF_PATH) { $env:CEF_PATH } else { "$env:LOCALAPPDATA\zenith-cef\156.0.31" })
)
$ErrorActionPreference = 'Continue'
$root = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$profileName = if ($Release) { 'release' } else { 'debug' }
$dir = Join-Path $root "src-tauri\target\$profileName"

if (-not (Test-Path (Join-Path $CefDir 'libcef.dll'))) {
  throw "CEF runtime not found at $CefDir. Run: export-cef-dir --force `"$CefDir`""
}

# cef-dll-sys needs the exported SDK (headers, CMake files, archive.json).
# Only replace the sandbox bootstrap and runtime payload, as one verified set.
$cefBuild = Join-Path $root '..\..\cef-build'
$runtimeDir = $CefDir
$runtimeFiles = Get-Content -LiteralPath (Join-Path $cefBuild 'runtime-files.txt') -ErrorAction Stop
if ($env:ZENITH_CEF_RUNTIME) {
  $runtimeDir = (Resolve-Path -LiteralPath $env:ZENITH_CEF_RUNTIME -ErrorAction Stop).Path
  & (Join-Path $cefBuild 'verify-runtime.ps1') -RuntimeDir $runtimeDir
  $env:ZENITH_CEF_CODECS = '1'
  Write-Output "CEF with H.264/AAC: $runtimeDir"
} else {
  Remove-Item Env:ZENITH_CEF_CODECS -ErrorAction SilentlyContinue
  Write-Output "Stock CEF without H.264/AAC: $runtimeDir"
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

$extraPaths = @("$env:USERPROFILE\.cargo\bin", $CefDir)
if (-not (Get-Command cmake -ErrorAction SilentlyContinue)) {
  $vsCmake = @(
    "C:\Program Files (x86)\Microsoft Visual Studio\18\BuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin",
    "C:\Program Files\Microsoft Visual Studio\18\Community\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin",
    "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin",
    "C:\Program Files\Microsoft Visual Studio\2022\Community\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin"
  ) | Where-Object { Test-Path (Join-Path $_ "cmake.exe") } | Select-Object -First 1
  if ($vsCmake) { $extraPaths += $vsCmake }
}
$env:PATH = (($extraPaths -join ";") + ";" + $env:PATH)
$env:CEF_PATH = $CefDir

$candidates = @()
$candidates += Get-ChildItem -Path $dir -Filter 'zenith.exe' -ErrorAction SilentlyContinue
$candidates += Get-ChildItem -Path $dir -Filter 'zenith.dll' -ErrorAction SilentlyContinue
$candidates += Get-ChildItem -Path (Join-Path $dir 'deps') -Filter 'zenith*.dll' -ErrorAction SilentlyContinue
foreach ($f in $candidates) {
  try {
    [IO.File]::Open($f.FullName, 'Open', 'ReadWrite', 'None').Dispose()
  } catch {
    $new = "$($f.Name).inuse-$(Get-Date -Format yyyyMMddHHmmss)"
    Rename-Item -Path $f.FullName -NewName $new
    Write-Output "renamed locked $($f.Name) -> $new"
  }
}
Get-ChildItem -Path $dir, (Join-Path $dir 'deps') -Filter '*.inuse-*' -ErrorAction SilentlyContinue |
  ForEach-Object { Remove-Item $_.FullName -ErrorAction SilentlyContinue }

Push-Location $root
try {
  & pnpm build 2>&1 | Select-String -Pattern 'built in|error' | ForEach-Object { $_.Line }
  if ($LASTEXITCODE -ne 0) { throw 'frontend build failed' }

  Push-Location (Join-Path $root 'src-tauri')
  $cargoArgs = @('build', '--lib', '--message-format', 'short')
  if ($Offline -or (-not $env:CI)) { $cargoArgs += '--offline' }
  if ($Release) { $cargoArgs += '--release' }
  & cargo @cargoArgs 2>&1 | Select-String -Pattern 'error|warning|Finished' | ForEach-Object { $_.Line }
  $code = $LASTEXITCODE
  Pop-Location
  if ($code -ne 0) { throw "cargo build failed ($code)" }

  # Stage CEF Windows sandbox host (`bootstrap.exe` -> `zenith.exe`) + colocated runtime DLLs.
  $bootstrapSrc = Join-Path $runtimeDir 'bootstrap.exe'
  $exeDst = Join-Path $dir 'zenith.exe'
  Copy-Item -LiteralPath $bootstrapSrc -Destination $exeDst -Force -ErrorAction Stop
  $iconSrc = Join-Path $root 'src-tauri\icons\icon.ico'
  & (Join-Path $PSScriptRoot 'set-exe-icon.ps1') -ExePath $exeDst -IconPath $iconSrc
  if ($LASTEXITCODE -ne 0) { throw "failed to embed icon into $exeDst" }

  $manifest = @'
<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1">
    <application>
      <supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}"/>
      <maxversiontested Id="10.0.18362.0"/>
    </application>
  </compatibility>
  <application xmlns="urn:schemas-microsoft-com:asm.v3">
    <windowsSettings>
      <dpiAwareness xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">PerMonitorV2</dpiAwareness>
    </windowsSettings>
  </application>
  <dependency>
    <dependentAssembly>
      <assemblyIdentity type="Win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*"/>
    </dependentAssembly>
  </dependency>
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3">
    <security>
      <requestedPrivileges>
        <requestedExecutionLevel level="asInvoker" />
      </requestedPrivileges>
    </security>
  </trustInfo>
</assembly>
'@
  Set-Content -Path (Join-Path $dir 'zenith.exe.manifest') -Value $manifest -Encoding UTF8

  $runtimeFiles = $runtimeFiles | Where-Object { $_ -ne 'bootstrap.exe' }
  New-Item -ItemType Directory -Force -Path (Join-Path $dir 'locales') | Out-Null
  foreach ($rf in $runtimeFiles) {
    $src = Join-Path $runtimeDir $rf
    $dst = Join-Path $dir $rf
    if (!(Test-Path $dst) -or (Get-Sha256Hex $dst) -ne (Get-Sha256Hex $src)) {
      Copy-Item -LiteralPath $src -Destination $dst -Force -ErrorAction Stop
    }
  }

  # Stage built Svelte UI assets under `ui/` for packaged `zenith://app/` serving.
  $distSrc = Join-Path $root 'dist'
  $uiDst = Join-Path $dir 'ui'
  if (Test-Path $uiDst) { Remove-Item -Recurse -Force $uiDst }
  Copy-Item -Path $distSrc -Destination $uiDst -Recurse -Force

  # Remove the previous build's generated bundle. An old helper here would hide
  # first-launch behavior in development and must never enter the startup manifest.
  $oldToolStage = Join-Path $dir 'media-tools'
  if (Test-Path -LiteralPath $oldToolStage) { Remove-Item -LiteralPath $oldToolStage -Recurse -Force -ErrorAction Stop }

  if ($Release) {
    $pkg = Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
    $manifestFiles = [ordered]@{}
    $toHash = @('zenith.exe', 'zenith.dll', 'zenith.exe.manifest', 'ui/index.html') + ($runtimeFiles -replace '\\', '/')
    foreach ($rel in $toHash) {
      $full = Join-Path $dir ($rel -replace '/', '\')
      if (Test-Path $full) {
        $manifestFiles[$rel] = Get-Sha256Hex $full
      }
    }

    $rtManifest = [ordered]@{
      version = $pkg.version
      cefVersion = '156.0.31+ge603d97+chromium-156.0.8078.100'
      files = $manifestFiles
    }
    [System.IO.File]::WriteAllText(
      (Join-Path $dir 'runtime-manifest.json'),
      ($rtManifest | ConvertTo-Json -Depth 4),
      [System.Text.UTF8Encoding]::new($false)
    )
  }
  Write-Output "staged CEF sandbox bundle at $exeDst"
} finally {
  Pop-Location
}
