---
title: Building from source
description: Build, launch and test the Windows Gecko browser, package an installer, or work on the legacy CEF host.
---

## Windows Gecko build

Start in the repository root on Windows 11 x64. Install Node.js, pnpm and the [Gecko toolchain](../gecko-development/#windows-toolchain) before the first build. The smoke test needs `uv`; packaging also needs NSIS 3 (`makensis.exe`).

```powershell
pnpm install
pnpm app:build    # build the Svelte controls and compile the pinned Gecko source
pnpm app:dev      # validate and run the compiled browser; no hot reload
```

The launcher expects `.gecko-work/obj-zenith-win64/dist/bin/zenith.exe` and uses the persistent `.gecko-work/source-shell-profile`. If the build is missing or fails validation, fix the build rather than pointing the launcher at another browser. Close the development browser before rebuilding.

## Test the native browser and package it

After compilation, close the development browser and run `pnpm app:package`. It runs two tests in order against the compiled browser, each with a disposable profile:

1. `pnpm gecko:smoke:source` checks navigation, Back/Forward, tab operations, content isolation and session restore on loopback pages.
2. `pnpm gecko:bookmarks:source` imports fixture bookmarks into Gecko’s Places database and checks rejection of duplicates and conflicts, plus persistence after restart. It does not read your bookmarks.

If either test fails, packaging stops; rerun that command separately to diagnose it. Only after both pass does packaging stage the Gecko payload and write `.gecko-work/installers/ZenithGecko_<version>_x64-setup.exe`. It does not publish a release. See [installing](../../getting-started/install/) for the packaged profile, or [releasing](../releasing/) for tags.

## Workspace checks

These checks are separate from testing a native Gecko executable:

```powershell
pnpm check                            # Svelte and TypeScript
pnpm test                             # UI and root script unit tests
pnpm check:structure                  # repository structure and import rules
pnpm --filter @zenith/desktop build   # Svelte bundle for Gecko, not a native build
pnpm test:rust                        # Rust backend unit tests (legacy host)
```

## Legacy CEF host

For the older host, use Rust 1.90+ with the MSVC toolchain and export the pinned CEF runtime (`export-cef-dir --force "$env:LOCALAPPDATA\zenith-cef\156.0.31"` or set `CEF_PATH` to the exported directory). Packaging requires NSIS. From the repository root:

```powershell
powershell -ExecutionPolicy Bypass -File apps/desktop/scripts/dev/build.ps1  # build the debug host
pnpm legacy:cef:dev      # start that debug host with an isolated test profile
pnpm legacy:cef:build    # package a release in apps/desktop/src-tauri/target/release/bundle/nsis
```

The legacy end-to-end suite uses DevTools and its own test profile, not the native Gecko build or its smoke test. To run it:

```powershell
cd apps/desktop
powershell -ExecutionPolicy Bypass -File scripts/dev/build.ps1
powershell -ExecutionPolicy Bypass -File scripts/dev/run.ps1 -Fresh -SkipSetup
node scripts/dev/e2e.mjs
```

`-Fresh` resets the **test** profile; `-SkipSetup` skips the setup assistant. Pass `--only name,name` to `e2e.mjs` to select scenarios. Use `run.ps1 -Stop` to stop that test instance.

## This website

From the repository root, `pnpm docs:dev` starts a local preview and `pnpm docs:build` builds the static site in `apps/docs/dist`. Pages are in `apps/docs/src/content/docs`; the sidebar is generated from those folders.
