# Zenith

Zenith is a Windows 11 x64 browser. The default Windows build compiles Gecko from pinned Zen Browser sources and loads Zenith's Svelte browsing controls in the browser window. The older Chromium Embedded Framework (CEF) host is available separately.

## Build and run on Windows

Install the [Windows Gecko build prerequisites](apps/docs/src/content/docs/contributing/gecko-development.md) first. In PowerShell, from the repository root:

```powershell
pnpm install
pnpm app:build    # compile the browser from source; does not make an installer
pnpm app:dev      # check and launch the compiled zenith.exe; does not rebuild it
```

`app:dev` uses `.gecko-work/source-shell-profile`, not an installed Zenith, Zen or Firefox profile. If the native build is missing or fails validation, the launcher stops rather than substituting CEF or a downloaded runtime.

## Test and package

Run `pnpm app:package` to make the per-user NSIS installer. Before staging any files, it runs two tests against the compiled browser, each with a disposable profile:

1. `pnpm gecko:smoke:source` checks browsing on loopback pages and restores tabs after a restart.
2. `pnpm gecko:bookmarks:source` checks bookmark imports in Gecko’s Places database using fixture data, not your bookmarks.

If either test fails, packaging stops. You can run either command separately to investigate.

The expected local installer is `.gecko-work/installers/ZenithGecko_<version>_x64-setup.exe`. For a published build, look for that asset on a [specific GitHub release](https://github.com/Drakaniia/Zenith/releases); older tags may contain only CEF. The Gecko installer uses a separate profile and is not an in-place upgrade or an automatic update for CEF. See [installing](apps/docs/src/content/docs/getting-started/install.md) and [releasing](apps/docs/src/content/docs/contributing/releasing.md).

The [build and test guide](apps/docs/src/content/docs/contributing/building.md) covers workspace checks and troubleshooting links. To preview the [documentation](https://drakaniia.github.io/Zenith/) locally, run `pnpm docs:dev`; to build it, run `pnpm docs:build`.

## Legacy CEF host

To work on the older host, use `pnpm legacy:cef:dev` or `pnpm legacy:cef:build` with the [CEF prerequisites](apps/docs/src/content/docs/contributing/building.md#legacy-cef-host). The feature list, measurements and shortcuts below describe that host; they are not a feature or performance comparison with Gecko.

- **Vertical tabs** with favicons, audio indicators, drag to reorder, middle-click to close, sleeping and crashed states.
- **Essentials and pinned tabs**: an icon grid shared across spaces, plus per-space pinned tabs that remember their original page.
- **Spaces**: separate tab sets with their own name, emoji and accent colour.
- **Command palette address bar** (Ctrl+L, Ctrl+T; Ctrl+K searches the web, Ctrl+Alt+P opens the command palette): URL or search (Google or Yandex), open tabs, bookmarks, history, optional search suggestions, and `>` commands. It floats over the live page.
- **Compact mode** (Ctrl+Alt+C): the page fills the window, and the sidebar and toolbar float in from the edges.
- **Bookmarks** as in Zen: a toolbar (also at the top edge in the single-toolbar layout), a sidebar, the Library, an Edit bookmark panel with per-workspace bookmarks, tags and keywords, import from other browsers and HTML files, and daily JSON backups. See [Zen Browser UI in Zenith](apps/docs/src/content/docs/contributing/zen-ui.md).
- **Split view**: two to four tabs side by side, stacked or in a grid, created from the toolbar, a tab menu, by dragging a tab onto the page, or with Ctrl+Alt+V (side by side), Ctrl+Alt+H (stacked) or Ctrl+Alt+G (grid).
- **Glance**: Alt+click a link to preview it in a floating card, then open it as a tab, in split view, or close it.
- **Tab sleeping**: background tabs are suspended, then unloaded after a timeout and woken at their scroll position. Tabs playing audio, downloading or in split view are exempt.
- **Ad and tracker blocking** built in (EasyList, EasyPrivacy, custom lists), with a per-site toggle and a blocked-request counter.
- **Video downloader** built in: saves the videos and audio that pages play, whether plain files or HLS and DASH streams, with a choice of quality and audio language and recording of live HLS streams. Start it from the button over a video, the download button in the address pill, the page menu or by right-clicking a video. Separate audio and video tracks are merged into one .mp4. DRM-protected video is never downloaded.
- **Extensions** from the Chrome Web Store, `.crx` files or unpacked folders, with action badges, native messaging consent controls, a toolbar menu, pinned icons and update checks (see [extension support](apps/docs/src/content/docs/contributing/extensions.md)).
- **Password manager and wallet**: passwords and payment cards in an encrypted vault on your PC, unlocked with a master password (with a recovery key). Zenith offers to save logins and cards, fills them in on sign-in and checkout forms, and imports and exports passwords as CSV. See [passwords and payment cards](apps/docs/src/content/docs/guides/passwords.md).
- **Profiles**: separate sets of settings, tabs, history, bookmarks, passwords, cookies and extensions, which can run side by side ([profiles](apps/docs/src/content/docs/guides/profiles.md)).
- **Incognito windows** (Ctrl+Shift+P): no history, downloads or session are saved, and cookies and site data stay in memory until the last incognito tab closes.
- **Notes** (Ctrl+Alt+N): a simple notes editor, with a shortcut that can bring Zenith forward from any app.
- History, bookmarks (HTML import and export), a downloads manager, session restore, permission prompts, find in page, zoom per site, printing, developer tools.
- **Customisable keyboard shortcuts** that work while a page has focus, with conflict detection.
- **Default browser** registration: links from other apps open as new tabs in the running window.
- Light, dark or follow-Windows theme.

### CEF measurements

|                                                                   | Measured (CEF 156 release)             | Budget   |
| ----------------------------------------------------------------- | -------------------------------------- | -------- |
| Unpacked app + CEF runtime (`en-US.pak`)                          | 369.2 MB                               | ≤ 400 MB |
| Warm startup to visible UI                                        | 489–579 ms                             | < 1 s    |
| App overhead, 1 tab (Rust/CEF browser host + trusted UI renderer) | ~83 MB                                 | ≤ 120 MB |
| Everything, 1 tab (including GPU and renderers)                   | 319.8 MB (Edge, fresh profile: 453.9 MB) | < Chrome/Edge/Firefox/Zen |
| Requests reaching the network on 6 news sites, blocking on        | −75 %                                  |          |

Details and method: [measurements](apps/docs/src/content/docs/contributing/measurements.md) and [CEF Phase 4 report](apps/docs/src/content/docs/contributing/cef-phase-4.md).

### CEF keyboard shortcuts (defaults)

| Keys                                 | Action                                           |
| ------------------------------------ | ------------------------------------------------ |
| Ctrl+T / Ctrl+W / Ctrl+Shift+T       | New tab / close tab / reopen closed tab          |
| Ctrl+L, Alt+D, F6                    | Address bar                                      |
| Ctrl+K, Ctrl+J                       | Search the web                                   |
| Ctrl+Alt+P                           | Command palette                                  |
| Ctrl+Tab, Ctrl+1…8, Ctrl+9           | Switch tabs                                      |
| Ctrl+N / Ctrl+Shift+P                | New window / new incognito window                |
| Ctrl+Alt+C / Ctrl+Alt+S              | Compact mode / floating sidebar in compact mode  |
| Ctrl+Alt+V / Ctrl+Alt+H / Ctrl+Alt+G | Split view side by side / stacked / grid         |
| Ctrl+Alt+E, Ctrl+Alt+Q               | Next / previous space (also Ctrl+Alt+Right/Left) |
| Ctrl+D, Ctrl+Shift+D                 | Bookmark this page                               |
| Ctrl+B / Ctrl+Shift+B / Ctrl+Shift+O | Bookmarks sidebar / bookmarks toolbar / library  |
| Ctrl+H / Ctrl+Shift+H                | History sidebar / all history                    |
| Ctrl+Shift+Y                         | Downloads                                        |
| Ctrl+F, F3                           | Find in page                                     |
| Ctrl+Plus / Ctrl+Minus / Ctrl+0      | Zoom in / out / reset                            |
| Alt+click a link                     | Glance                                           |

All of them can be changed in **Settings › Keyboard shortcuts**. The full list is in the [keyboard shortcuts reference](apps/docs/src/content/docs/reference/keyboard-shortcuts.md).

### CEF privacy and storage

No telemetry and no accounts. Zenith itself only goes online to refresh filter lists (weekly, easylist.to), for search suggestions if you turn them on (off by default), to download an extension when you install one from the Chrome Web Store, and to check for updates (Zenith's own on GitHub Releases, Web Store extensions' on Google's update service; both can be turned off). The new-tab page makes no network requests. The video downloader contacts the site you are on, and only that site: it downloads the media you choose, sending the site's cookies for that address as the page would. If WebView2 cannot hand over a streaming playlist the page has just loaded, it fetches that same playlist again to list the stream. Browsing data lives in `%LOCALAPPDATA%\dev.zenith.browser` and `%APPDATA%\dev.zenith.browser`, and can be cleared in **Settings › Privacy**.

### CEF architecture

See [architecture](apps/docs/src/content/docs/contributing/architecture.md): a bundled, Windows-sandboxed CEF Chromium process tree, trusted Svelte UI on `zenith://app/` with an authenticated bridge isolated from untrusted pages, native child page surfaces, Rust-owned SQLite/JSON storage, and async ad/cosmetic blocking + local Safe Browsing on CEF's IO thread.

### CEF limitations

- Windows 11 x64 only.
- Extension compatibility is documented per CEF version in [CEF Phase 4 report](apps/docs/src/content/docs/contributing/cef-phase-4.md); full native `chrome.tabs.*` delegation requires building the custom CEF runtime in `cef-build/`.
- The video downloader saves what a page streams over plain HTTP: files, HLS and DASH. DRM-protected video (Encrypted Media Extensions, encrypted HLS, DASH ContentProtection) is refused by design. Sites that use their own streaming protocols (YouTube, for example) can't be saved. Live DASH can't be recorded. Without FFmpeg, MPEG-TS streams stay .ts, and WebM audio and video that need merging are saved as two files. Download jobs don't survive a restart of the browser.
- No sync between PCs. Form autofill covers logins and payment cards only; names, addresses and phone numbers can't be saved yet.
