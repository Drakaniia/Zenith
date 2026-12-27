# Working in this repository

Zenith is a pnpm monorepo: the browser in `apps/desktop` (Firefox overlay in `firefox/src/`, Rust backend in `src-tauri/`), native companion in `apps/companion`, website in `apps/docs` (Astro Starlight), and shared assets in `packages/`. Read [project-structure.md](apps/docs/src/content/docs/contributing/project-structure.md) before adding files.

## Where code goes

- Firefox overlay: feature-first modules under `apps/desktop/firefox/src/zenith/<feature>/` (`common`, `media`, `settings`, `workspaces`) with `moz.build` and `jar.inc.mn`; branding under `apps/desktop/firefox/src/browser/branding/zenith/`; ordered LF patches in `apps/desktop/firefox/patches/`.
  - Naming: PascalCase for Gecko JSMs and settings controllers (`ZenithSettings.sys.mjs`, `ZenithWorkspaceService.sys.mjs`, `ZenithSettingsWindow.mjs`); kebab-case for chrome JS, CSS, XHTML, and feature folders (`zenith-workspaces.js`, `zenith-settings-window.css`).
- Companion: Rust helper modules under `apps/companion/src/` (`media/`, `torrents/`), keeping non-test files <= 600 lines.
- Desktop Rust backend: one module folder per domain under `apps/desktop/src-tauri/src/`, with commands in `<domain>/commands.rs` registered in `app/handlers.rs`.
- Docs: user guides and references in `apps/docs/src/content/docs/`; contributor docs in its `contributing/`.