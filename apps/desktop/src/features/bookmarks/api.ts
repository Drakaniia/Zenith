// Backend calls for the bookmark tree, its files and imports from other browsers.
import { invoke } from "@tauri-apps/api/core";
import type { BookmarkBackup, BookmarkNode, BookmarkPatch, ImportedTab, ImportResult, ImportSource, NewBookmarkNode } from "./types";

export const bookmarksApi = {
  /** Every node of the bookmark tree: the three roots first, then by parent and position. */
  bookmarksList: () => invoke<BookmarkNode[]>("bookmarks_list"),
  /** Adds nodes (folders may carry children) under `parent` at `index` (null: at the end);
   *  returns the ids of the new top-level nodes. */
  bookmarksAdd: (parent: number, index: number | null, nodes: NewBookmarkNode[]) =>
    invoke<number[]>("bookmarks_add", { parent, index, nodes }),
  bookmarkUpdate: (id: number, patch: BookmarkPatch) =>
    invoke<void>("bookmark_update", { id, patch }),
  /** `index` counts the destination's children after the node has left its old place. */
  bookmarkMove: (id: number, parent: number, index: number) =>
    invoke<void>("bookmark_move", { id, parent, index }),
  bookmarksReorder: (parent: number, order: number[]) =>
    invoke<void>("bookmarks_reorder", { parent, order }),
  bookmarksRemove: (ids: number[]) => invoke<void>("bookmarks_remove", { ids }),
  bookmarksRemoveUrl: (url: string) =>
    invoke<void>("bookmarks_remove_url", { url }),
  /** Netscape HTML (Firefox and Chrome read it); null when the dialog is cancelled. */
  bookmarksExport: () => invoke<string | null>("bookmarks_export"),
  /** JSON backup of the whole tree; null when the dialog is cancelled. */
  bookmarksBackup: () => invoke<string | null>("bookmarks_backup"),
  /** Replaces every bookmark with a backup file's; null when the dialog is cancelled. */
  bookmarksRestore: () => invoke<number | null>("bookmarks_restore"),
  bookmarkBackups: () => invoke<BookmarkBackup[]>("bookmark_backups"),
  bookmarksRestoreBackup: (name: string) =>
    invoke<number>("bookmarks_restore_backup", { name }),
  /** Writes today's automatic backup (once a day). */
  bookmarksAutoBackup: () => invoke<void>("bookmarks_auto_backup"),
  bookmarksImport: () => invoke<number>("bookmarks_import"),
  /** A site's `/favicon.ico` as a data URL (fetched by the backend; the page CSP allows no remote images). */
  faviconFetch: (url: string) => invoke<string | null>("favicon_fetch", { url }),
  /** Other browsers' profiles on this PC with bookmarks or history to import. */
  importSources: () => invoke<ImportSource[]>("import_sources"),
  importRun: (
    source: string,
    bookmarks: boolean,
    history: boolean,
    historyDays: number,
  ) =>
    invoke<ImportResult>("import_run", {
      source,
      bookmarks,
      history,
      historyDays,
    }),
  /** Adds the profile's saved addresses to Passwords; returns how many were new. */
  importAddresses: (source: string) => invoke<number>("import_addresses", { source }),
  /** A source's start-page tiles, in its order (added to the Tableau by the UI). */
  importTiles: (source: string) => invoke<{ url: string; title: string }[]>("import_tiles", { source }),
  /** The last session's open tabs of a source (at most 100). */
  importTabs: (source: string) => invoke<ImportedTab[]>("import_tabs", { source }),
};

declare module "../../platform/ipc" {
  interface BackendEvents {
    /** Another window changed the bookmarks. */
    "bookmarks-changed": { origin: string };
  }
}
