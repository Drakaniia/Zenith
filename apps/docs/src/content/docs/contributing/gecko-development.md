---
title: Windows Gecko development
description: Set up the Windows toolchain, run the source-built browser and distinguish native smoke tests from upstream-runtime fixtures.
---

The default Windows target compiles [Zen 1.25b](https://github.com/zen-browser/desktop/releases/tag/1.25b), revision `046d15f257de5cd1863173fe2b353692238efbe4` (Firefox 161.0). Zenith's Svelte controls run in the privileged browser window; Gecko owns web content, tabs, process isolation and session history.

## Windows toolchain

Use Windows x64, Node.js and the repository's pnpm version. Install the [Mozilla Windows build toolchain](https://firefox-source-docs.mozilla.org/setup/windows_build.html), including Rust for the MSVC target. For this source pin you also need:

- MozillaBuild in `C:\mozilla-build` (or set `MOZILLABUILD`), Python 3.11, Visual Studio C++ Build Tools, the Windows SDK and x86/x64 ATL.
- LLVM with `clang-cl` 19 or newer (check with `clang-cl --version`); `cbindgen` 0.29.4, NASM 2.16.03 and a Windows-native `mozmake.exe` (GNU Make 4.4.1 with Gecko's Windows configuration) on `PATH` or in `.gecko-work/host-tools/bin`.
- `uv` for the smoke test (Python 3.11, `marionette-driver==3.8.0`); NSIS 3 (`makensis.exe`) if packaging.

The first build needs space for the source archive (~1.1 GB), extracted tree, compiler outputs and tool caches. It prepares the pinned WASI SDK 26 sysroot and compiler libraries, the `windows` 0.62.2 crate, and the Windows SDK's x64 `dxcompiler.dll`. To check the cached native tool inputs without downloading them, run `py -3.11 apps/desktop/scripts/gecko/native_tools.py --offline`. For the Windows App SDK 2.5.1 redistributable (~504 MiB), the build uses a prepared `MOZ_WINDOWS_APP_SDK_DIR` or verifies and stages the archive under `.gecko-work`.

## Build and launch the compiled browser

From the repository root:

```powershell
pnpm install
pnpm app:build
pnpm app:dev
```

`app:build` stages the pinned source and Svelte bundle, then runs `mach build` in `.gecko-work/source`. It uses two parallel jobs by default; set `ZENITH_BUILD_JOBS` to a positive integer to change that. `app:dev` checks the source revision, object-directory configuration, x64 `zenith.exe` and `xul.dll`, and rejects a `libcef.dll` in the output. It launches `.gecko-work/obj-zenith-win64/dist/bin/zenith.exe`; it does not compile, start Vite or fall back to an upstream binary. Enter a full `https://` or `http://` address to try the Zenith controls. Close the browser before rebuilding.

## Test and package

- `pnpm gecko:smoke:source` starts the **compiled** browser against loopback pages with a disposable profile. It exercises address entry, Back/Forward, opening, switching and closing tabs, isolation from web content, and restoring tabs after restart.
- `pnpm gecko:bookmarks:source` runs the Places bookmark fixture against the compiled browser with a disposable profile. It tests fixture data, not a migration of your own bookmarks.
- `pnpm app:package` runs the source browsing smoke test, then the source Places bookmark test. Only if both pass does it stage the native package and write `.gecko-work/installers/ZenithGecko_<version>_x64-setup.exe`. It does not sign, publish or produce an updater feed. See [installing](../../getting-started/install/) and [tagged releases](../releasing/).

Neither a Svelte bundle nor a passing runtime fixture shows that the native browser compiles. A native smoke pass covers the tested browsing loop, not feature parity or upgrading an existing installation.

## Profiles and optional upstream fixtures

| Entry point | Profile | Purpose |
| --- | --- | --- |
| `pnpm app:dev` | `.gecko-work/source-shell-profile` | Persistent development profile for the compiled browser |
| `pnpm gecko:smoke:source` | Temporary profile under `.gecko-work` | Test without changing the development profile |
| Installed **Zenith Gecko** shortcut | `%LOCALAPPDATA%\ZenithGeckoProfile` | Dedicated per-user profile; not the CEF, Zen or Firefox profile |
| `pnpm gecko:dev` | `.gecko-work/shell-profile` | Optional UI fixture using the upstream runtime, **not** the source build |

For quick UI testing only, `pnpm gecko:dev` downloads and verifies the pinned `windows.mar`, then adds the Svelte controls to a copy under `.gecko-work/shell-runtime`. `pnpm gecko:smoke` tests that copy, **not** the executable used for packaging. Do not distribute the reassembled runtime. `pnpm gecko:source` stages sources and chrome without compiling them.

To exercise the separate bookmark fixture against the pristine upstream runtime:

```powershell
python apps/desktop/scripts/gecko/release.py runtime
uv run --no-project --python 3.11 --with marionette-driver==3.8.0 python -B apps/desktop/scripts/dev/gecko-bookmarks/run.py --test-disposable
```

The fixture exercises native Places imports, conflict and duplicate rejection, and persistence after restart. It does not migrate real users, secrets, cookies or workspace assignments.

## Rust Anything result

From `apps/desktop`, `rust-anything go -- node scripts/measure-palette-calc.mjs` profiles the palette's actual calculator on synthetic keystrokes. The resulting crate is `rust/parse-arithmetic-rs`. From that crate, run `rust-anything build .` and `rust-anything gate . --json`. The gate checks the arithmetic port, not the browser. Its Node loader is deliberately not enabled in the Svelte shell.
