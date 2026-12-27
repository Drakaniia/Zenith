# Zenith

A fast, Zen-inspired web browser for Windows built as a modular Firefox overlay (`apps/desktop/firefox`) with a native Rust media & torrent companion (`apps/companion`).

Documentation: https://drakaniia.github.io/Zenith/

## Highlights

- **Vertical tabs & Workspaces**: Per-workspace tab sets, custom icons/themes/grain, Essentials pinned across spaces, container routing, and OS-reauthenticated locked workspaces (`src/zenith/workspaces/`).
- **Zenith Settings**: Dedicated settings window (`Ctrl+,` or Settings menu) with live search filtering and modular panes for General, Appearance, Workspaces, Media, Privacy, and Advanced (`src/zenith/settings/`).
- **Glance & Split View**: Preview links (`Alt+G`) or split tabs side by side (`Ctrl+Alt+S`) (`src/zenith/common/`).
- **Built-in Video Downloader**: Detects direct, HLS, and DASH streams via Gecko network observers and downloads/merges through `zenith-helper` (`src/zenith/media/`, `apps/companion/`). DRM streams are never downloaded.
- **Privacy-first defaults**: Telemetry, sponsored new-tab tiles, Mozilla Account promos, and on-device AI/ML UI disabled out of the box (reversible in Settings or `about:config`).

## Repository Structure

```text
apps/
  desktop/
    firefox/              Firefox overlay & patches
      src/
        browser/          Branding overlay (browser/branding/zenith)
        zenith/           Feature-first modules (common, media, settings, workspaces)
      patches/            Ordered Firefox source patches (LF)
    src-tauri/            Legacy/shared Rust domain modules
  companion/              Native Rust companion helper (zenith-helper) + WebExtension
  docs/                   Astro Starlight documentation site
packages/
  brand/                  Shared brand assets
scripts/                  Release automation & tests
```

See [project-structure.md](apps/docs/src/content/docs/contributing/project-structure.md) and [CONTRIBUTING.md](CONTRIBUTING.md) for conventions.

## Build from Source

Prerequisites: Windows 11 x64, MozillaBuild (`C:\mozilla-build`), Node.js 22+ (`.nvmrc`), pnpm, and Rust stable (`rust-toolchain.toml`).

```powershell
pnpm install
pnpm firefox:bootstrap          # Clone Firefox release source and sync overlay
pnpm companion:build            # Build native zenith-helper.exe
pnpm firefox:build              # Firefox Artifact Build
pnpm firefox:run                # Launch Zenith
```

## Verification

```powershell
pnpm test
pnpm companion:test
pnpm test:rust
pnpm firefox:smoke
pnpm firefox:smoke:workspaces
pnpm firefox:smoke:settings
```

## License

[Mozilla Public License 2.0](LICENSE)
