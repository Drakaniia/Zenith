---
title: Building from source
description: Build Zenith, run the checks and unit tests, and drive the end-to-end suite against an isolated test instance.
---

Zenith is a pnpm monorepo. The browser lives in `apps/desktop` (Firefox overlay in `firefox`, Rust in `src-tauri`), this website in `apps/docs`, and shared brand assets in `packages/brand`.

## Prerequisites

- Windows 11 x64
- MozillaBuild (for Firefox artifact builds)
- Rust 1.90 or newer with the MSVC toolchain
- Node.js 22 or newer and pnpm

## Build

Run these from the repository root:

```powershell
pnpm install
pnpm firefox:bootstrap   # clone Firefox source and sync Zenith overlay
pnpm firefox:build       # sync overlay and run Firefox artifact build
pnpm firefox:run         # launch Zenith
pnpm firefox:package     # package release build
```

## Checks and unit tests

Also from the repository root:

```powershell
pnpm test            # workspace and release-script tests
pnpm test:rust       # Rust unit tests
pnpm firefox:smoke   # headless H.264/AAC MP4 playback check
pnpm firefox:smoke:workspaces  # test the sidebar and restart with a temporary profile
```

The Rust tests cover URL validation, storage, shortcuts, extensions and the video downloader (HLS and DASH parsing, MP4 merging, downloads against a local server).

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
