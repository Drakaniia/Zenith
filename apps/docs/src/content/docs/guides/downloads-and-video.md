---
title: Downloads and video
description: Manage downloads, download torrents and magnet links, and save videos and audio that pages play, including HLS and DASH streams.
---

## Playing video on a page

Zenith leaves the site's player and controls in place. The floating download button and stream capture are off by default, including when you upgrade from a version that combined them.

If Play opens a video file or the player stays blank, check that **Settings › Privacy › Data saver** is off. Data saver stops video and audio requests. If the site offers several formats, try WebM. Builds with stock CEF cannot decode H.264 video or AAC audio, which are common in MP4 files. The download helpers do not change playback support.

## Downloads

Files download to your Windows **Downloads** folder. Choose a different folder in **Settings › Downloads › Save files to**.

The downloads button in the toolbar shows active and recent downloads. `Ctrl+Shift+Y` opens the full **Downloads** page, which is also in the app menu. Download history can be cleared in **Settings › Privacy › Clear browsing data**.

For ten minutes after a file finishes downloading, the downloads button shows that file's type (a red sheet for a PDF, blue for a Word document, an archive for a ZIP, and so on) with its extension. Drag the button onto a page, such as a Google Classroom assignment or a Messenger chat, to attach the file as if you had picked it from your Downloads folder. Clicking the button still opens the downloads list.

A tab that is downloading never goes to sleep. Incognito windows don't record downloads.

## Torrents and magnet links

Zenith downloads torrents itself; you don't need a separate torrent app.

### Start a torrent

- Click a magnet link on a page.
- Download a `.torrent` file from a page. It starts as soon as the file is saved.
- On the **Downloads** page, click **Add torrent** and paste a magnet link, or choose **Open .torrent file…**.
- Drop `.torrent` files or magnet links onto the **Downloads** page.
- Open magnet links and `.torrent` files from other apps. Choose Zenith for **magnet** and **.torrent** in Windows **Settings › Apps › Default apps** (the installer registers Zenith for both).

Torrents appear in the regular downloads list. A magnet link first gets the torrent's file list from other peers, which can take a moment.

### Choose files

When a torrent has several files, Zenith asks which ones to download before it starts. Click **Choose files** in the list (or **Choose** in the notification), tick the files you want, and click **Download**. Click the **Files** button on a downloading torrent to change the choice later. Turn **Settings › Downloads › Ask which files to download** off to download every file straight away.

### Watch while it downloads

Video and audio files can play before the torrent finishes. Open **Files** and click the play button next to a file: it opens in a new tab, and Zenith fetches the parts the player needs first. Each file downloads roughly from start to end, so it plays smoothly from the beginning.

### Progress, pausing and seeding

A torrent's row shows its download speed, the number of peers and the time left. Pause and resume it like any download. Paused and unfinished torrents continue when you restart Zenith, and data already on disk is checked rather than downloaded again.

When a torrent finishes, it keeps **seeding** (sharing with others) until it has uploaded as much as its size, then stops on its own. The row shows the upload speed and the ratio reached. Click **Stop seeding** to stop sooner; the files stay. **Settings › Downloads › Seed after downloading** sets how much to share, or turns seeding off.

**Cancel** on a torrent that is still downloading deletes what it downloaded so far.

### Torrent settings

In **Settings › Downloads › Torrents** you can turn torrent support off (magnet links then open in another app, as before), and set download and upload speed limits for all torrents together.

Zenith finds peers through trackers, the DHT network, peer exchange and local discovery, and opens its listening port on your router (UPnP) so others can connect. Other peers see your IP address, as with any torrent app. Only download what you have the right to share.

## The video downloader

Zenith can save videos and audio that pages play (progressive files, HLS and DASH streams) as well as links you paste directly into **Downloads**.

### Start a download

- Click the download button in the address pill, choose the video download item in the page menu, or right-click a video.
- If you enabled the floating **Download** button, point at a video and click the button to choose quality and audio.
- On the **Downloads** page (or in the downloads popover), click **Download video** and paste a direct stream link or a video page URL.

The **Download video on this page** action has no default shortcut; you can set one in **Settings › Keyboard shortcuts**.

### Choose what to save

The picker lists what the page has played (or what a pasted link resolves to). For streams you can pick the **quality**, the **audio language**, and the output format (**Video**, **Audio · M4A**, **Audio · MP3**, or **Audio · Opus**). Live HLS streams are recorded from close to the live edge until you stop the recording or the stream ends; the recording is kept either way.

Media downloads appear in the regular downloads list. Finished files are named after the page title and quality. A failed native download waits in the list so you can retry it.

### FFmpeg and yt-dlp

Zenith can save direct files, HLS and DASH streams and merge compatible MP4 tracks without either helper. To keep the Windows setup small, the helpers aren't part of the installer. On the first normal launch, Zenith automatically downloads and verifies the enabled helpers on an unmetered connection. There’s no second installer to run.

- **[FFmpeg](https://ffmpeg.org/)**: adds MP3/Opus/M4A audio extraction from videos, `.ts` to `.mp4` conversion, and merging of audio and video tracks Zenith can't merge itself (such as WebM).
- **[yt-dlp](https://github.com/yt-dlp/yt-dlp)** checks supported video sites when a pasted URL has no direct stream. In the on-page picker, **Check page URL** tries this fallback if the list is empty; **More formats** checks for alternatives when streams are already listed.

### Settings

Under **Settings › Downloads › Video downloader**, you can enable two options independently.

- **Show a download button on videos** adds the floating button to open pages. **Hide on …** in the picker hides it for one site.
- **Enable stream capture in new tabs** lets Zenith monitor Media Source Extensions (MSE) for streams without a direct download link. Recording starts when you choose **Capture**. If a player behaves differently, turn this off and reopen the page in a new tab.

Expand **Advanced** to see each helper’s download status and which executable is in use. **Choose executable…** selects an existing copy instead. Turning a helper off keeps your saved path; **Use automatic path** clears the override. **Remove legacy copy** only removes the separately managed copy from an older version.

If a helper is waiting, connect to an unmetered network and check that **Data saver** is off. If a transfer fails, Zenith retries the helper download automatically; you can also choose a working executable in **Advanced**. In the meantime, original files and available audio-only qualities can still be saved. Once the helper is ready, select the audio format you want or inspect the page URL again. Zenith doesn't queue a conversion or page lookup while its helper is missing.

## Limitations

- DRM-protected video (Netflix, Disney+ and similar, or anything using encrypted streams) is never downloaded.
- Site support varies. For example, some YouTube videos or formats require a JavaScript runtime to solve playback challenges. That runtime is not included with Zenith’s two media helpers.
- Live DASH streams can't be recorded.
- Video downloads don't survive a restart of Zenith. Torrents do.
- Torrents saved into a folder that already holds files with the same names continue from those files.
- Torrents started in an incognito window are kept out of the download history, but they continue after a restart like any torrent until you remove them.

Checking a page URL or downloading a stream can contact the video provider and its media hosts. See [Privacy](../../reference/privacy/).
