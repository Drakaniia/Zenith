---
title: Settings
description: What each section of Zenith's Settings page controls, with the default values.
---

Open Settings with `Ctrl+,`, from the menu, or by typing "settings" in the command palette. The search box at the top filters the page as you type. Most settings save as soon as you change them.

Passwords, payment cards and the start page have their own settings, described in [Passwords and payment cards](../../guides/passwords/) and [Start page](../../guides/start-page/).

## General

| Setting | What it does | Default |
| --- | --- | --- |
| Restore tabs from last time | Reopens your tabs when Zenith starts. Pinned tabs and Essentials are always kept. | On |
| Open new tabs at the top | Otherwise new tabs go to the bottom of the list. | On |
| Home page | Opens in a window with no tabs, and when you press Enter in an empty new tab. Leave it empty for the Zenith start page. | Empty |
| Search engine | Used for searches from the address bar: Google, Bing, DuckDuckGo, Brave Search, Ecosia or Yandex. | Google |
| Search suggestions | Sends what you type in the address bar to your search engine to get suggestions. | Off |
| Show most visited sites on new tabs | Taken from your local history only. | On |
| Setup assistant | **Run setup again** reopens the [setup assistant](../../getting-started/first-run/). | |

## Appearance

| Setting | What it does | Default |
| --- | --- | --- |
| Sidebar visibility | Always show, or Hide when collapsed. | Always show |
| Sidebar position | Place the vertical tab sidebar on the Left or Right edge. | Left |
| Hover to expand collapsed sidebar | Automatically expand the icon sidebar on pointer hover. | On |
| Single toolbar layout | Place the address bar and navigation controls in the vertical sidebar. | On |
| Split view | View up to 4 tabs side by side (`Ctrl+Alt+H/V/G`, `Ctrl+Alt+U` to unsplit). | On |
| Tab groups | Group related tabs in the sidebar. | On |
| Enable Compact Mode | Auto-hide browser chrome and reveal smoothly on edge hover (`Ctrl+Alt+C`). See [Compact mode](../../guides/compact-mode/). | Off |
| Hide sidebar in Compact Mode | Hides the sidebar when Compact Mode is active. | On |
| Hide top toolbar in Compact Mode | Hides the top toolbar when Compact Mode is active. | On |
| Floating URL bar | Center the open address bar as a floating overlay (`Always float when open`, `Float when typing`, or `Disabled`). | Always float when open |
| Floating URL bar on New Tab | Open the centered address bar over the current page instead of `about:newtab`. | On |

## Privacy

| Setting | What it does | Default |
| --- | --- | --- |
| Block pop-ups | Blocks tabs and windows opened by sites, including after a click. Use Ctrl+click to open a link yourself. | On |
| Save browsing history | | On |
| Keep history for | 1 week, 1 month, 3 months, 1 year or Forever. | 3 months |

**Clear browsing data** removes any of: browsing history, cookies and site data (this signs you out), cached images and files, download history, and site permissions, for the last hour, 24 hours, 7 days, 4 weeks or all time. `Ctrl+Shift+Del` opens this section.

See [Privacy](../privacy/).

## Workspaces

Click the workspace name in the sidebar to manage [workspaces](../../guides/spaces-and-tabs/#spaces).

| Setting | What it does | Default |
| --- | --- | --- |
| Default container | Sets the login container for new tabs in this workspace. Explicit container choices take priority. | No container |
| Change theme | Adjust colours, gradient direction, opacity and grain for one workspace. | One colour |
| Require device sign-in | Hides protected workspace tabs until operating system authentication succeeds. | Off |
| Lock after inactivity | Sets the idle timeout for all protected workspaces. Selecting Never keeps manual, sleep and screen locking available. | 5 minutes |
| Switch to matching workspace when opening a container tab | Routes a new container tab to the first matching workspace if the current workspace uses a different container. | Off |
| Open previous windows and tabs | Restores each window's tabs and active workspace at startup. Find this option in General under Startup. | On |

## Tabs & memory

| Setting | What it does | Default |
| --- | --- | --- |
| Put background tabs to sleep after | Never, 1, 2, 5, 10, 15 or 30 minutes, or 1 hour. Sleeping tabs reload when you open them. Zenith skips tabs with detected edits, camera or microphone use, audio, downloads, loading pages and split views. | 5 minutes |
| Suspend background tabs after a minute | Pauses page scripts without unloading the page. | Off |
| Sleep tabs when switching spaces | | Off |
| Unload tabs when Windows is low on memory | | Off |

Unloading a tab discards anything you typed into it that the page hasn't saved. **Memory in use** shows the private memory of all Zenith processes and how much of the system's memory is in use.

## Bookmarks

| Setting | What it does | Default |
| --- | --- | --- |
| Bookmarks toolbar | Always, On a new tab, or Never. With the single toolbar layout, a hidden toolbar still appears while the pointer is at the top edge of the window. | On a new tab |
| Show Other Bookmarks | At the end of the toolbar, when something is in it. | On |
| Bookmarks sidebar | Opens or closes the bookmarks sidebar. | Closed |

Under **Manage** you can open the bookmarks library, import from another browser or an HTML file, export to HTML, and back up or restore everything. See [Bookmarks](../../guides/bookmarks/).

## Media & Torrents

Under **Settings › Media** and **Settings › Torrents**, you can configure the video downloader, on-demand media tools, and built-in torrent client:

| Setting | What it does | Default |
| --- | --- | --- |
| Show download button above videos | Display a docked pill above playing videos that opens the unified downloader panel. | Off |
| Default download folder | Folder for downloaded media. **Reset** returns to your Windows Downloads folder. | Downloads |
| Max simultaneous downloads | Number of videos downloaded at the same time before queuing (1–5). | 2 |
| Preferred video quality | Default format pre-selected on detected video cards (`Best available`, `2160p`, `1440p`, `1080p`, `720p`, `480p`, or `Audio only`). | Best available |
| Preferred container format | Favor `MP4` or `WEBM` when multiple containers exist at the same resolution. | Auto |
| Auto-select subtitles when available | Automatically include the default subtitle track for video downloads. | Off |
| Downloader panel theme | `Match browser (Auto)`, `Light`, or `Dark`. | Auto |
| Enable DRM-controlled playback (Widevine) | Allows DRM-protected playback in supported sites. | On |
| Media tools (yt-dlp & FFmpeg) | Shows install status and lets you download/update optional media helpers on demand into `LocalAppData\Zenith\media-tools`. | On demand |
| Download torrents in Zenith | Magnet links you click and `.torrent` files you download start in `about:downloads`. Off: magnet links go to another app. | On |
| Ask which files to download | Prompts to choose files for multi-file torrents. | On |
| Seed after downloading | Share a finished torrent until it reaches the configured ratio, or turn seeding off. | Ratio 1 |
| Download / Upload speed limit | KB/s for all torrents together; `0` is unlimited. | 0 |

See [Downloads and video](../../guides/downloads-and-video/).

## Notes

| Setting | What it does | Default |
| --- | --- | --- |
| Notes shortcut | Shows the shortcut that opens your notes (`Ctrl+Alt+N`). **Change** jumps to Keyboard shortcuts. | |
| Use the shortcut in every app | Brings Zenith to the front with your notes even while another app is in front. While Zenith runs, other apps don't receive that key combination. If another app already owns it, Zenith tells you and the shortcut only works inside Zenith. | On |

## Keyboard shortcuts

Every action and its keys, with a recorder and conflict detection. See [Keyboard shortcuts](../keyboard-shortcuts/).

## Default browser

**Make default** opens the Windows Default apps page, where you confirm the choice (Windows doesn't let apps change it silently). Once Zenith is the default, links from other apps open as new tabs. **Unregister** removes Zenith from the Default apps list.

## About

Shows the Zenith version, the Firefox/Gecko engine version and your profile folder.

| Setting | What it does | Default |
| --- | --- | --- |
| Check for updates / Restart to update | Checks now, or installs a downloaded update and restarts with your tabs restored. | |
| Update automatically | Downloads new versions in the background and installs them silently when you close Zenith. | On |
