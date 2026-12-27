# Contributing to Zenith

Read [project-structure.md](apps/docs/src/content/docs/contributing/project-structure.md) before adding or moving files.

## Repository Layout

- `apps/desktop/firefox/src/browser/` — Firefox branding overlay (`browser/branding/zenith/`).
- `apps/desktop/firefox/src/zenith/<feature>/` — Feature-first Zenith browser modules (`common`, `media`, `settings`, `workspaces`), each with `moz.build` and `jar.inc.mn`.
- `apps/desktop/firefox/patches/` — Ordered LF-only git patches applied to the Firefox source tree.
- `apps/companion/` — Rust native-messaging companion (`zenith-helper`) for HLS/DASH/ranged downloads and torrent streaming.
- `apps/desktop/src-tauri/` — Domain-grouped Rust backend modules (`<domain>/mod.rs`, `<domain>/commands.rs`).
- `apps/docs/` — Astro Starlight documentation website.

## Naming Conventions

- **Gecko JSMs & settings controllers**: PascalCase (`ZenithSettings.sys.mjs`, `ZenithWorkspaceService.sys.mjs`, `ZenithSettingsWindow.mjs`).
- **Chrome scripts, stylesheets, XHTML, feature folders**: kebab-case (`zenith-workspaces.js`, `zenith-settings-window.css`, `workspaces/`, `settings/`).
- **Rust modules & files**: snake_case (`apps/companion/src/media/`, `apps/desktop/src-tauri/src/`).
- **Size limits**: Keep Rust non-test files <= 600 lines, JS/CSS/XHTML <= 400 lines where practical, and directories <= 30 files.

## Local Development

```powershell
pnpm install
pnpm firefox:bootstrap          # Clone Firefox release source and sync src/ + patches
pnpm firefox:build              # Artifact build
pnpm firefox:run                # Launch Zenith

pnpm test                       # Workspace & release script tests
pnpm companion:test             # Companion Rust unit tests
pnpm test:rust                  # Desktop Rust unit tests
pnpm firefox:smoke              # H.264/AAC playback smoke test
pnpm firefox:smoke:workspaces   # Workspaces Marionette smoke test
pnpm firefox:smoke:settings     # Settings window Marionette smoke test
```
