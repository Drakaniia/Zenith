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
| Theme | Windows (follows the system), Light or Dark. | Windows |
| Accent colour | Tints the current space. Choose a preset, or open **Custom** to preview a colour and select **Apply** to keep it. | |
| Website appearance | The colour scheme websites are asked to use: Windows, Light or Dark. | Windows |
| Sidebar position | Left, Right, Top or Bottom. Top and bottom turn the sidebar into a horizontal tab strip. You can also right-click the sidebar to move it. | Left |
| Layout | **Single toolbar** puts the address bar in the sidebar. **Multiple toolbars** adds a toolbar above the page. **Collapsed** is an icon-only sidebar with a toolbar above the page. | Single toolbar |
| Clear button | Shows "Clear" between pinned and regular tabs. | On |
| Compact mode | Hides the sidebar and toolbar; they slide in from the window edges. See [Compact mode](../../guides/compact-mode/). | Off |
| Sidebar width | 163–500 px. You can also drag the sidebar edge, and double-click it to reset. Not shown for a tab strip. | 220 px |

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

## Downloads

| Setting | What it does | Default |
| --- | --- | --- |
| Save files to | The download folder. **Reset** goes back to your Windows Downloads folder. | Downloads |
| Show a download button on videos | Adds a floating download button when you point at a video. You can hide it on individual sites. | Off |
| Enable stream capture in new tabs | Monitors streaming APIs for videos without direct download links. Reopen the page in a new tab after changing this setting. | Off |
| Video downloader › Advanced › FFmpeg | Converts audio to M4A, MP3 or Opus and merges tracks that the native downloader cannot combine. | On |
| Video downloader › Advanced › yt-dlp | Checks supported video sites when native stream detection finds nothing. Turning it off does not disable native downloads. | On |
| Download torrents in Zenith | Magnet links you click and `.torrent` files you download start in the downloads list. Off: magnet links go to another app. | On |
| Ask which files to download | For torrents with several files. | On |
| Seed after downloading | Share a finished torrent until it uploaded half, once, twice or five times its size, or not at all. | Its size (ratio 1) |
| Download speed limit | KB/s for all torrents together; 0 is unlimited. | 0 |
| Upload speed limit | KB/s for all torrents together; 0 is unlimited. | 0 |

The Windows setup does not include these optional helpers. On the first normal launch, Zenith fetches enabled helpers on an unmetered connection unless a usable custom executable is selected. **Advanced** shows the download status and the executable in use. Turning a helper off keeps its custom path. **Use automatic path** clears that override; **Remove legacy copy** deletes only the old managed file. Native downloads work with both helpers off.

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
