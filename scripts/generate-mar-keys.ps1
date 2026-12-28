# Generates primary + secondary RSA-4096 MAR signing certs in an NSS DB for Zenith.
# Never commit the private NSS DB or password! Only commit the exported *.der public certs.
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/generate-mar-keys.ps1 [-CertutilPath <path>] [-OutDbZip <path>]
param(
  [string]$CertutilPath = '',
  [string]$OutDbZip = (Join-Path $env:TEMP 'zenith-mar-nssdb.zip'),
  [string]$Password = ''
)
$ErrorActionPreference = 'Stop'

if (-not $CertutilPath) {
  $cmd = Get-Command certutil.exe -ErrorAction SilentlyContinue
  $mozBuildCertutil = 'C:\mozilla-build\msys2\mingw64\bin\certutil.exe'
  if (Test-Path -LiteralPath $mozBuildCertutil) {
    $CertutilPath = $mozBuildCertutil
  } elseif ($cmd -and $cmd.Source -notlike '*System32*') {
    $CertutilPath = $cmd.Source
  } else {
    throw 'NSS certutil.exe not found (do not use Windows System32 certutil.exe). Pass -CertutilPath pointing to NSS certutil.'
  }
}

if (-not $Password) {
  $bytes = New-Object byte[] 24
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $Password = [Convert]::ToBase64String($bytes)
}

$repoRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
$derDir = Join-Path $repoRoot 'apps\desktop\firefox\src\toolkit\mozapps\update\updater'
$workDir = Join-Path $env:TEMP ('zenith-mar-keygen-' + [guid]::NewGuid().ToString('N'))
$dbDir = Join-Path $workDir 'nssdb'
$pwFile = Join-Path $workDir 'pw.txt'
New-Item -ItemType Directory -Force -Path $dbDir, $derDir | Out-Null

try {
  [System.IO.File]::WriteAllText($pwFile, $Password, [System.Text.UTF8Encoding]::new($false))
  $noiseFile = Join-Path $workDir 'noise.bin'
  $noise = New-Object byte[] 64
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($noise)
  [System.IO.File]::WriteAllBytes($noiseFile, $noise)

  & $CertutilPath -N -d "sql:$dbDir" -f $pwFile
  if ($LASTEXITCODE -ne 0) { throw "certutil -N failed ($LASTEXITCODE)" }

  foreach ($item in @(
    @{ Name = 'zenith-mar-primary'; Der = 'release_primary.der' },
    @{ Name = 'zenith-mar-secondary'; Der = 'release_secondary.der' }
  )) {
    & $CertutilPath -S -d "sql:$dbDir" -f $pwFile -z $noiseFile `
      -n $item.Name -s "CN=$($item.Name),O=Zenith" `
      -k rsa -g 4096 -Z SHA384 -x -t 'Cu,,' -m (Get-Random -Minimum 1000 -Maximum 99999999) -v 120
    if ($LASTEXITCODE -ne 0) { throw "certutil -S ($($item.Name)) failed ($LASTEXITCODE)" }

    $derOut = Join-Path $derDir $item.Der
    & $CertutilPath -L -d "sql:$dbDir" -n $item.Name -r -o $derOut
    if ($LASTEXITCODE -ne 0) { throw "certutil -L ($($item.Name)) failed ($LASTEXITCODE)" }
    Write-Output "Exported public cert: $derOut"
  }

  Remove-Item -LiteralPath $OutDbZip -Force -ErrorAction SilentlyContinue
  Compress-Archive -Path (Join-Path $dbDir '*') -DestinationPath $OutDbZip -Force
  $b64 = [Convert]::ToBase64String([System.IO.File]::ReadAllBytes($OutDbZip))
  $b64File = "$OutDbZip.b64"
  [System.IO.File]::WriteAllText($b64File, $b64, [System.Text.UTF8Encoding]::new($false))

  Write-Output ''
  Write-Output "Private NSS DB zip saved to: $OutDbZip"
  Write-Output "Base64 copy saved to:        $b64File"
  Write-Output 'Store these GitHub Actions secrets, then delete the local zip/b64 backups or move to a password manager:'
  Write-Output "  gh secret set MAR_SIGNING_KEY_DB_B64 < `"$b64File`""
  Write-Output '  gh secret set MAR_SIGNING_KEY_NAME --body "zenith-mar-primary"'
  Write-Output "  gh secret set MAR_SIGNING_PASSWORD --body `"$Password`""
  Write-Output 'Commit ONLY release_primary.der and release_secondary.der.'
} finally {
  Remove-Item -LiteralPath $workDir -Recurse -Force -ErrorAction SilentlyContinue
}
