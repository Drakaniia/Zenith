---
title: Releasing and updates
description: How installed copies update themselves, how to cut a release, and the one-time signing setup.
---

## How updates reach users

Installed copies of Zenith update themselves:

1. A minute after startup, then every six hours, Zenith reads `latest.json` from the latest GitHub Release (`https://github.com/Drakaniia/Zenith/releases/latest/download/latest.json`). If **Settings › About › Preview updates** is enabled, it also checks `preview.json` from the rolling `preview` release and picks the newest version.
2. If the release is newer, its installer streams to disk and its minisign signature is verified against Zenith's pinned public key in `apps/desktop/src-tauri/src/updates/mod.rs`. A file that doesn't match is never installed.
3. A **Restart to update** button appears in the sidebar footer. Settings › About also shows the update.
4. The update installs silently when Zenith closes, or right away from **Restart to update**. The NSIS installer runs per-user in quiet mode, replaces the CEF runtime atomically, and on next boot Zenith verifies `runtime-manifest.json` and retains the previous verified installer in `%LOCALAPPDATA%\dev.zenith.browser\update-rollback\` for rollback.

Users can turn automatic updates off or opt in to pre-release preview builds in **Settings › About**. Pre-release tags (such as `v0.2.0-preview.1`) are published as GitHub pre-releases and update the rolling `preview` release's `preview.json` without affecting stable users.

## Cutting a release

```powershell
pnpm release patch          # or minor, major, or an explicit version: pnpm release 0.2.0-preview.1
git push origin HEAD
git push origin v0.2.0      # the tag starts the release build
```

`pnpm release` refuses to run with uncommitted changes. It bumps the version in `apps/desktop/package.json`, `apps/desktop/src-tauri/Cargo.toml`, and `apps/desktop/src-tauri/Cargo.lock`, then commits and tags. `--push` pushes both for you; `--dry-run` only shows what would change.

The tag starts `.github/workflows/release.yml` on GitHub Actions (Windows):

1. Checks that the tag matches the version in all three files.
2. Checks that the corresponding-source archive for the pinned media tools is available (see below).
3. Exports the pinned CEF runtime and builds the browser bundle and `runtime-manifest.json`. The NSIS installer excludes both helpers, must fit in 150 MiB compressed, and must install no more than 400 MiB of browser files. First-launch downloads are not required by startup integrity checks.
4. Signs the installer with minisign and attaches it, the source archive, `.sig`, `runtime-manifest.json`, and `latest.json` (or `preview.json`) to the release.

A separate CI workflow runs frontend checks and tests, builds the frontend, and runs Rust tests on pushes to `main` and pull requests.

A failed build can be re-run from the Actions tab (**Release › Run workflow** with the tag).

## Background media tools

Neither the web setup stub nor the full Windows installer carries FFmpeg or yt-dlp. The browser fetches enabled helpers from the upstream publishers after normal launch on an unmetered connection, verifies the pinned digests, and stores the tools outside the installation directory. A browser update does not have to redownload unchanged pinned helpers. Native media downloads do not depend on these files.

Update the URLs, SHA-256 digests and notices in `apps/desktop/scripts/media-tools/windows-x64.json` together. For offline inspection of the exact upstream binaries, use `scripts/media-tools/stage.ps1 -StageRoot <scratch-directory>`. It is not part of a normal build.

From the desktop workspace, `scripts/media-tools/prepare-source-inputs.ps1 -OutputDirectory <new-folder>` collects the exact FFmpeg core Git revision and verifies yt-dlp’s release source tarball. These are **inputs, not a publishable combined source archive**. For the pinned Gyan 9.1 static build, ask the publisher at [Gyan’s builds page](https://www.gyan.dev/ffmpeg/builds/#discussion) for the corresponding source of the essentials x64 binary, including linked libraries, applied patches and build scripts. Check the standalone yt-dlp dependency inventory against the sources before publishing.

**Before distributing a new pair of binaries**, obtain and review their complete matching corresponding source. For the static FFmpeg build this includes its linked libraries, patches, and build scripts. For the yt-dlp standalone executable include its bundled dependencies and build scripts. The upstream FFmpeg tarball or a set of website links alone is not the complete source distribution.

Upload the reviewed ZIP to a GitHub **prerelease** named `media-tool-sources` (not the latest stable release). The asset name is `media-tools-source-<yt-dlp hash prefix>-<ffmpeg hash prefix>.zip`, using the first 16 lowercase hex characters of each **executable’s** SHA-256 from the pin file, not the FFmpeg ZIP hash. The workflow fetches that exact asset and publishes it beside each installer. If it is missing, both stable and preview publication stop. Local builds and tests do not need the source archive.

## One-time setup

The update signing key is a minisign key pair:

- Private key and password are stored as `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` GitHub repository secrets. Keep both secret and back them up: if lost, installed copies can never auto-update again.
- The corresponding base64-encoded public key is pinned in `apps/desktop/src-tauri/src/updates/mod.rs` (`PUBKEY_B64`).

Add both to the repository as secrets once:

```powershell
Get-Content -Raw $env:USERPROFILE\.tauri\zenith-updater.key | gh secret set TAURI_SIGNING_PRIVATE_KEY --repo Drakaniia/Zenith
Get-Content -Raw $env:USERPROFILE\.tauri\zenith-updater.password | gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD --repo Drakaniia/Zenith
```

The key needs a password: with an empty one, Tauri waits for a password prompt and the build hangs.

## Code signing (not set up yet)

The installer is not Authenticode-signed, so a manually downloaded installer gets a SmartScreen warning ("Windows protected your PC" › More info › Run anyway). Automatic updates are unaffected: they're verified with the updater key, not Authenticode.

To sign later, add a certificate as secrets and set `bundle.windows.certificateThumbprint` (with the certificate imported in the workflow), or use `bundle.windows.signCommand` with Azure Trusted Signing.

## Testing an update locally

A debug build reads `ZENITH_UPDATE_ENDPOINT` instead of the GitHub feed, so a local `latest.json` can be served. Debug builds allow plain-HTTP feeds. Test instances (`ZENITH_PROFILE_DIR`) don't check for updates unless that variable is set.
