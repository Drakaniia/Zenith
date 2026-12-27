---
title: Building from source
description: Build Zenith, run the checks and unit tests, and drive the end-to-end suite against an isolated test instance.
---

Zenith is a pnpm monorepo. The browser lives in `apps/desktop` (Svelte UI in `src`, Rust in `src-tauri`), this website in `apps/docs`, and shared brand assets in `packages/brand`.

## Prerequisites

- Windows 11 x64
- Rust 1.90 or newer with the MSVC toolchain
- Node.js 22 or newer and pnpm
- Pinned CEF runtime directory (`export-cef-dir --force "$env:LOCALAPPDATA\zenith-cef\156.0.31"`, or set `CEF_PATH`)
- NSIS (`makensis`) if building the installer with `pnpm app:build`

## Build

Run these from the repository root:

```powershell
pnpm install
powershell -ExecutionPolicy Bypass -File apps/desktop/scripts/dev/build.ps1
pnpm app:dev      # launch the debug build
pnpm app:build    # release build + NSIS installer
```

The installer from `pnpm app:build` lands in `apps\desktop\src-tauri\target\release\bundle\nsis`, named `Zenith_<version>_x64-setup.exe`. It installs per user, without administrator rights.

## H.264 and AAC playback

The stock CEF runtime lacks H.264 and AAC. A site may fall back to a direct file link or report that no playable stream is available. Installing the FFmpeg download helper does not change the browser's decoders.

For inline MP4 playback, build the pinned CEF revision on a Windows build machine with the Chromium C++ toolchain, Python, Git, 32 GB RAM and at least 180 GB free on the work drive. Use a dedicated work directory. The driver provisions depot_tools. The `-CodecsOnly` variant uses the upstream CEF API and sandbox bootstrap. It does not apply the experimental Zenith patches or install a Widevine CDM.

```powershell
powershell -ExecutionPolicy Bypass -File cef-build/build-cef.ps1 -CodecsOnly -CheckOnly
powershell -ExecutionPolicy Bypass -File cef-build/build-cef.ps1 -CodecsOnly -WorkDir C:\cef-codecs
```

Keep `CEF_PATH` pointing at the exported SDK for headers and linking. Set `ZENITH_CEF_RUNTIME` to the generated runtime folder on the machine building Zenith. The desktop build checks the version and file hashes before staging the runtime. Omitting the variable selects stock CEF.

```powershell
$env:ZENITH_CEF_RUNTIME = "$env:LOCALAPPDATA\zenith-cef\156.0.31-codecs"
powershell -ExecutionPolicy Bypass -File apps/desktop/scripts/dev/build.ps1
powershell -ExecutionPolicy Bypass -File apps/desktop/scripts/dev/run.ps1 -SkipSetup
node apps/desktop/scripts/dev/e2e.mjs --only inline-webm,inline-mp4 --skip-restart
powershell -ExecutionPolicy Bypass -File apps/desktop/scripts/dev/run.ps1 -Stop
```

Both tests click Play on a local page with a cross-site player script and a direct file link. They require the original page to stay open and playback to advance. The MP4 test also checks audio decoding. Running it explicitly requires H.264 and AAC even on a stock build.

After both pass, `pnpm app:build` uses the same environment variable for the installer. For GitHub releases, use an approved runtime ZIP with `runtime-manifest.json` and the runtime files at its root. Set repository variables `ZENITH_CEF_RUNTIME_URL` (HTTPS) and `ZENITH_CEF_RUNTIME_SHA256` (the ZIP digest). If both are unset, releases use stock CEF. Check redistribution rights before publishing a codec-enabled runtime.

## Checks and unit tests

Also from the repository root:

```powershell
pnpm check        # svelte-check / TypeScript
pnpm test         # UI unit tests (URL handling, fuzzy search, shortcut rules, ...) and release-script tests
pnpm test:rust    # Rust unit tests
```

The Rust tests cover URL validation, storage, shortcuts, extensions and the video downloader (HLS and DASH parsing, MP4 merging, downloads against a local server).

## End-to-end tests

The e2e suite drives the real app over the DevTools protocol, against an isolated test instance with its own profile folder and remote-debugging port. It never touches your own Zenith windows. Run the scripts from `apps/desktop`:

```powershell
cd apps/desktop
powershell -ExecutionPolicy Bypass -File scripts/dev/build.ps1
powershell -ExecutionPolicy Bypass -File scripts/dev/run.ps1 -Fresh -SkipSetup
node scripts/dev/e2e.mjs
```

- `build.ps1` builds the frontend and the debug binary. Pass `-Release` for a release build. If a `zenith.exe` is running, it is renamed out of the way so the linker can replace it.
- `run.ps1` starts the test instance on port 9444 with a profile in `%TEMP%\zenith-test-profile`. `-Fresh` starts from an empty profile, which opens the setup assistant; `-SkipSetup` marks setup as done. `-Stop` stops the instance it started.
- `e2e.mjs` accepts `--only name,name` to run selected scenarios and `--skip-restart` to skip the session-restore restarts.

The scenarios cover navigation, IPC isolation, webview placement, floating UI over pages, inline playback, history, bookmarks, Glance, split view, drag-to-pin, Essentials across spaces, zoom, tab sleeping with scroll restore, find, permissions, popups, crash recovery, downloads, the video downloader, extensions (including Chrome Web Store installs), compact mode, spaces, the shortcut editor, search suggestions, and session restore after a normal exit and after a forced kill.

## This website

```powershell
pnpm docs:dev     # local preview with hot reload
pnpm docs:build   # static build in apps/docs/dist
```

Pages are Markdown files under `apps/docs/src/content/docs`. The sidebar is generated from the folders, so a new file shows up in its section automatically.

## Next steps

- [Architecture](../architecture/) explains how the pieces fit together.
- [Releasing and updates](../releasing/) covers cutting a release.
- [Measurements](../measurements/) lists size, startup and memory numbers and how to re-run them.
