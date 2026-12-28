---
title: Project structure
description: Where code lives in the Zenith repository, the rules that keep it organized, and how to add a feature.
---

Zenith is a pnpm monorepo. Each app and package is its own workspace; the root holds workspace scripts, shared toolchain configs (`.editorconfig`, `.gitattributes`, `.nvmrc`, `eslint.config.mjs`, `tsconfig.json`, `rust-toolchain.toml`), governance docs, CI, and the release script.

```
apps/
  desktop/              the browser
    firefox/            Firefox overlay, branding and patches
      src/
        browser/        Firefox branding overlay (browser/branding/zenith/)
        zenith/         Feature-first Zenith modules (common, media, settings, workspaces)
      patches/          Ordered LF git patches applied to the Firefox source tree
  companion/            native Rust companion helper (zenith-helper) + WebExtension
  docs/                 this website (Astro Starlight)
packages/
  brand/                the logo, shared by the app and the website
docs/                   design records: RESTRUCTURE.md, spec/, todo.md
scripts/                release.mjs (version bump + tag)
```

Run everything from the repository root: `pnpm firefox:bootstrap`, `pnpm firefox:build`, `pnpm firefox:run`, `pnpm test`, `pnpm companion:test`, `pnpm docs:dev`.

## The Firefox overlay: `apps/desktop/firefox/src/`

Modeled on Zen Browser's feature-first `src/` layout:

- `src/browser/branding/zenith/` — Firefox branding icons, locales, `pref/firefox-branding.js`, and `content/jar.mn` (which registers `chrome://zenith/` and `resource://zenith/` and `#include`s each feature's `jar.inc.mn`).
- `src/zenith/<feature>/` — One directory per browser feature (`common`, `media`, `settings`, `workspaces`), each with its own `moz.build` and `jar.inc.mn`.
  - **Naming**: PascalCase for Gecko JSMs and settings controllers (`ZenithSettings.sys.mjs`, `ZenithWorkspaceService.sys.mjs`, `ZenithSettingsWindow.mjs`); kebab-case for chrome JS, CSS, XHTML, and feature directories (`zenith-workspaces.js`, `zenith-settings-window.css`).
- `patches/` — Minimal, ordered LF-only patches hooking `src/zenith/` into Firefox (`browser-shared.css`, `browser.xhtml`, `Tabbrowser.sys.mjs`, `utilityOverlay.js`).

## The companion helper: `apps/companion/src/`

Native-messaging Rust helper (`zenith-helper`) split by domain (`media/` with `engine/`, `jobs/`, `ytdlp/`, `dash/`, `mp4/`, and `torrents/`). Keep non-test files at or below 600 lines.

## Structure guidelines

Keep these invariants when adding or refactoring code:

- a file has more than **600 lines** (for Rust, not counting the test module): split it along real seams;
- a folder holds at most **30 files**.

## Adding a feature

1. Add a feature directory under `apps/desktop/firefox/src/zenith/<feature>/` with `moz.build` and `jar.inc.mn`, and include it from `apps/desktop/firefox/src/browser/branding/zenith/content/jar.mn`.
2. Document it: a guide in `apps/docs/src/content/docs/guides/`, and the shortcut and settings references if they changed.
