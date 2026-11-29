---
title: Privacy
description: What Zenith sends over the network on its own, where your data is stored, and how to clear it.
---

Zenith has no telemetry and no accounts. **Settings › About** says so too: "None. Zenith sends no usage data."

## When Zenith itself goes online

Apart from the pages you visit, Zenith only makes network requests for these:

- **Filter lists** for [ad and tracker blocking](../../guides/ad-blocking/), refreshed weekly from easylist.to (and from any other list you add or turn on).
- **Search suggestions**, if you turn them on in **Settings › General**. They are off by default. When on, what you type in the address bar is sent to your search engine.
- **Chrome Web Store installs**: when you install an extension from the store, Zenith downloads it from Google's update service.
- **Video helpers**: on the first normal launch, Zenith downloads and verifies enabled copies of FFmpeg and yt-dlp on an unmetered connection. It waits while offline, while network cost is unknown, or while **Data saver** is on. A working custom executable needs no automatic download. Turn either helper off under **Settings › Downloads › Video downloader › Advanced**.
- **Updates**: a minute after startup and then every six hours, Zenith checks GitHub Releases for a newer version. You can turn this off with **Settings › About › Update automatically**.

The new-tab page makes no network requests.

## The video downloader

The [video downloader](../../guides/downloads-and-video/) may fetch a playlist again to list its streams. Native downloads from a tab can use that site's cookies for matching requests. Media files, playlists and redirects may be hosted on different domains from the page.

Inspecting a pasted link contacts that URL. If Zenith cannot find a direct stream, yt-dlp may contact the video provider and its media hosts; Zenith does not pass it your browser cookies. FFmpeg processes downloaded media locally. Native file and stream downloads work without either helper.

## Where your data lives

Browsing data is stored on your PC in two folders:

- `%LOCALAPPDATA%\dev.zenith.browser`
- `%APPDATA%\dev.zenith.browser`

**Settings › About** shows the profile folder in use. Additional [profiles](../../guides/profiles/) keep their data in a `Profiles\<id>` folder inside each of these.

Saved passwords and payment cards are encrypted with your master password. See [Passwords and payment cards](../../guides/passwords/).

## Clearing data

**Settings › Privacy & blocking › Clear browsing data** (`Ctrl+Shift+Del`) removes browsing history, cookies and site data, cached files, download history or site permissions, for a time range you choose. In the same section you can stop saving history or limit how long it's kept.

For browsing that leaves nothing behind, use an [incognito window](../../guides/incognito/).
