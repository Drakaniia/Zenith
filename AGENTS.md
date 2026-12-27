# Working in this repository

Zenith is a pnpm monorepo: the browser in `apps/desktop` (Firefox overlay in `firefox/`, Rust backend in `src-tauri/`), its website in `apps/docs` (Astro Starlight), shared assets in `packages/`. The full layout and rules are in `apps/docs/src/content/docs/contributing/project-structure.md`; read it before adding files.

## Where code goes

- Backend: one module folder per domain under `apps/desktop/src-tauri/src/`, with its commands in `<domain>/commands.rs` and registered in `app/handlers.rs`.
- Docs: user guides and references in `apps/docs/src/content/docs/`; contributor docs in its `contributing/`.