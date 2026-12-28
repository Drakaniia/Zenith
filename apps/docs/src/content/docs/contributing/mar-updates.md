---
title: Native MAR Updater Setup
description: Generate MAR signing keys, configure GitHub Actions secrets, and migrate off the PowerShell installer wrapper.
---

Zenith release builds use Firefox's native `updater.exe`, signed `.mar` archives, and the Mozilla Maintenance Service for UAC-free updates on Windows. Local development stays fast on artifact builds (`apps/desktop/firefox/mozconfig`); release CI uses `apps/desktop/firefox/mozconfig.release` (`-Release`).

## 1. Generate and commit MAR public certs

Run once on a trusted machine with NSS `certutil.exe` (not Windows `System32\certutil.exe`):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/generate-mar-keys.ps1 -CertutilPath "C:\path\to\nss\certutil.exe"
```

This creates:
- Public certs (commit both to git):
  - `apps/desktop/firefox/src/toolkit/mozapps/update/updater/release_primary.der`
  - `apps/desktop/firefox/src/toolkit/mozapps/update/updater/release_secondary.der`
- Private NSS DB zip and `.b64` file in `%TEMP%` (**never commit these**).

## 2. Configure GitHub Actions secrets

Store the secrets printed by the script (then back up the zip/password in a password manager and delete the local temp files):

```powershell
gh secret set MAR_SIGNING_KEY_DB_B64 < "$env:TEMP\zenith-mar-nssdb.zip.b64"
gh secret set MAR_SIGNING_KEY_NAME --body "zenith-mar-primary"
gh secret set MAR_SIGNING_PASSWORD --body "<generated-password>"
```

## 3. How releases and GitHub Pages work

1. `windows-release-build.yml` builds full C++ Firefox (`bootstrap.ps1 -Release` and `package.ps1 -Release`) with `MAR_CHANNEL_ID=zenith-release`.
2. For stable tags (no `-` suffix), it runs `apps/desktop/firefox/build-mar.ps1` to package, sign, and verify the `.mar` against the committed `.der` certs (fails closed if signing or verification fails).
3. `scripts/mar-update.mjs` writes `update.xml` with `displayVersion` (Zenith semver), `appVersion` (Gecko version from `application.ini`), `buildID`, SHA-512 hash, and size.
4. `release.yml` publishes all artifacts to GitHub Releases and triggers `docs.yml`, which embeds the latest `update.xml` at `https://drakaniia.github.io/Zenith/updates/win64/update.xml`.

## 4. Rollout & rollback

- Existing `v0.8.x` installs do not ship `updater.exe`; they stay on the fixed PowerShell installer wrapper inside `ZenithUpdateService.sys.mjs` for one bridge release to land on a MAR-enabled build.
- Once on a MAR build, `Services.appinfo.updateURL` is baked into `application.ini` via `0008-zenith-update-url.patch`, so `ZenithUpdateService` delegates automatically to Firefox's native updater and `Services.startup.quit(eAttemptQuit | eRestart)`.
- After users have upgraded past the bridge release, remove the PowerShell installer fallback in a follow-up cleanup PR.
