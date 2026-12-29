---
title: Architecture
description: How Zenith is structured — the Firefox overlay, feature modules, native companion, and build/update flow.
---

Zenith is a Windows desktop browser built as a modular overlay on Mozilla Firefox (`apps/desktop/firefox/`) paired with a native-messaging Rust companion (`apps/companion/`).

```text
Zenith Desktop (Firefox + Overlay)
├─ Browser UI & Gecko services (apps/desktop/firefox/src/zenith/)
│  ├─ Chrome scripts & stylesheets (chrome://zenith/)
│  ├─ Gecko JSMs & JSWindowActors (resource://zenith/)
│  └─ Minimal LF patches into upstream Firefox (apps/desktop/firefox/patches/)
└─ Native companion (apps/companion/, zenith-helper.exe)
   └─ Native-messaging host for media downloads (HLS/DASH/MP4) & torrent streaming
```

## Source map

The directory layout and naming conventions are described in [Project structure](../project-structure/).

| Area | Files |
| --- | --- |
| Branding & overlay registration | `apps/desktop/firefox/src/browser/branding/zenith/` (`pref/firefox-branding.js`, `content/jar.mn`) |
| Core browser shell, URL bar, single toolbar & compact mode | `apps/desktop/firefox/src/zenith/common/` (`zenith-browser.js`, `zenith-urlbar.js`, `zenith-single-toolbar.js`, `zenith-compact-mode.js`, `zenith.css`) |
| Tabs, folders, split view, Glance & tab unloader | `apps/desktop/firefox/src/zenith/tabs/` (`zenith-tabs.js`, `zenith-folders.js`, `zenith-split-view.js`, `zenith-glance.js`, `zenith-tab-unloader.js`, `ZenithGlanceParent.sys.mjs`, `ZenithGlanceChild.sys.mjs`) |
| Workspaces, design & sync | `apps/desktop/firefox/src/zenith/workspaces/` (`ZenithWorkspaceService.sys.mjs`, `zenith-workspaces.js`, `zenith-workspace-ui.js`, `zenith-workspace-design.js`, `zenith-workspace-motion.js`, `zenith-workspace-sync.js`) |
| Theme tokens & chrome styling | `apps/desktop/firefox/src/zenith/theme/` (`zenith-tokens.css`, `zenith-chrome.css`, `zenith-theme-engine.js`) |
| Settings window & panes | `apps/desktop/firefox/src/zenith/settings/` (`ZenithSettings.sys.mjs`, `ZenithSettingsWindow.mjs`, `panes/`, `sections/`) |
| Mods & boosts | `apps/desktop/firefox/src/zenith/mods/` (`ZenithModsService.sys.mjs`, `ZenithBoostsService.sys.mjs`, `ZenithModsMarketplace*.sys.mjs`, `zenith-mods.js`, `zenith-boosts.js`) |
| Downloads & torrent UI | `apps/desktop/firefox/src/zenith/downloads/` (`ZenithTorrents.sys.mjs`, `ZenithTorrentParent.sys.mjs`, `ZenithTorrentChild.sys.mjs`, `zenith-downloads.js`, `zenith-torrents.js`, `zenith-downloads.css`) |
| Media detection & download UI | `apps/desktop/firefox/src/zenith/media/` (`ZenithMediaService.sys.mjs`, `ZenithMediaParent.sys.mjs`, `ZenithMediaChild.sys.mjs`, `zenith-media-header.js`, `zenith-media.css`) |
| In-app updates & first-run welcome | `apps/desktop/firefox/src/zenith/updates/` (`ZenithUpdateService.sys.mjs`, `zenith-updates.js`), `apps/desktop/firefox/src/zenith/welcome/` (`zenith-welcome.js`) |
| Native media & torrent companion | `apps/companion/src/` (`main.rs`, `media/` with `engine/`, `jobs/`, `dash/`, `mp4/`, `ytdlp/`, and `torrents/`) |

## Firefox overlay model

Each feature under `apps/desktop/firefox/src/zenith/<feature>/` is self-contained with its own `moz.build` and `jar.inc.mn`, included by `apps/desktop/firefox/src/browser/branding/zenith/content/jar.mn`.

- **Browser chrome**: XUL/XHTML overlays, CSS, and window scripts loaded in `browser.xhtml` and `ZenithSettingsWindow`.
- **Gecko services (`*.sys.mjs`)**: singleton services and `JSWindowActorParent` / `JSWindowActorChild` pairs (`ZenithMedia*`, `ZenithGlance*`, `ZenithBoosts*`, `ZenithModsMarketplace*`) that bridge content processes and browser chrome without injecting untrusted code into page contexts.
- **Upstream patches (`apps/desktop/firefox/patches/`)**: minimal, ordered LF-only patches that hook Zenith modules into Firefox's build and UI entry points.

## Native companion (`zenith-helper`)

Heavyweight network and media work runs out-of-process in `apps/companion/` (`zenith-helper.exe`), launched on demand via Firefox native messaging:

- **Media (`apps/companion/src/media/`)**: handles direct/ranged HTTP downloads, HLS and DASH manifest parsing, segment fetching, MP4 merging, and persistent download jobs (`jobs/`).
- **Torrents (`apps/companion/src/torrents/`)**: runs a dedicated torrent worker engine (`engine.rs`, `metadata.rs`, `verified.rs`) for magnet/torrent downloads and local HTTP streaming (`stream.rs`).

## Updates

Release CI builds and publishes signed installers and release metadata (`latest.json` / `preview.json`) to GitHub Releases. `ZenithUpdateService.sys.mjs` checks the configured feed and surfaces available updates in the UI. See [Releasing and updates](../releasing/).
