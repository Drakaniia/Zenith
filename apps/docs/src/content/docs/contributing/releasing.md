---
title: Releasing and updates
description: Publish a tagged Windows Gecko installer without redirecting installed CEF browsers to a different engine.
---

## Local installer versus published release

From the repository root on a [configured Windows build machine](../gecko-development/#windows-toolchain):

```powershell
pnpm app:build       # compile Gecko from the pinned source
pnpm app:package     # test browsing, then Places bookmarks; package only if both pass
```

Packaging runs `pnpm gecko:smoke:source` and `pnpm gecko:bookmarks:source` against the compiled browser with disposable profiles. The expected output is `.gecko-work/installers/ZenithGecko_<version>_x64-setup.exe`. Local packaging neither signs nor publishes it. Neither test verifies installation, upgrading or compatibility with CEF profiles.

## Cut a Gecko release tag

Start with a clean working tree. Use the release helper to keep the version in `apps/desktop/package.json`, `apps/desktop/src-tauri/Cargo.toml` and `Cargo.lock` in sync. For example:

```powershell
pnpm release patch --dry-run    # show the proposed version without changing files
pnpm release patch --push       # bump, commit, tag, and push the commit and tag
```

You can also supply `minor`, `major` or an explicit version. Omit `--push` to review the commit and tag before pushing them. A version tag (`vX.Y.Z`, optionally with a prerelease suffix) selects the workflow in `.github/workflows/release.yml` **at that tag**. Older tags can still describe CEF builds.

The Gecko release workflow needs a clean, provisioned Windows x64 `gecko-builder` runner. It checks the tag against the app version, compiles the native browser and uses the same browsing and Places tests before packaging. It is configured to publish the versioned **`ZenithGecko_<version>_x64-setup.exe`** and its detached **`.sig`** on the tag's GitHub Release. Inspect the run and the assets on that specific tag; creating the tag alone does not prove that a binary was built or signed.

The detached signature uses the configured minisign updater key, not a Windows Authenticode certificate. The GitHub signing secrets are `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`; do not put them in the checkout. Do not describe a download as Windows code-signed or SmartScreen-verified on the strength of a `.sig` file.

## Why not publish `latest.json`?

Installed **CEF** versions check `releases/latest/download/latest.json` and, for opted-in users, the rolling `preview` release's `preview.json`. Those manifests name an installer that the legacy updater can verify and run on exit. A native Gecko installer uses a different install directory and profile: **never put it in a CEF feed**.

The Gecko tag workflow does not publish either manifest, replace the rolling `preview` release, or mark a Gecko tag as GitHub's latest release. This keeps a release asset for manual installation distinct from an automatic update for existing CEF users. The source build disables Gecko's upstream updater and maintenance service. For manual replacement of a packaged Gecko build, see [Install Zenith](../../getting-started/install/).
