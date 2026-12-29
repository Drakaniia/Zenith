---
title: Spaces and tabs
description: Vertical tabs, Essentials, pinned tabs, folders, spaces and tab sleeping in Zenith.
sidebar:
  order: 1
---

Zenith keeps your tabs in a vertical sidebar. From top to bottom it shows **Essentials**, the current space's **pinned tabs**, and then its regular tabs.

Hover over a toolbar icon, or press `Tab` to focus it, to see its Zenith tooltip. Right-click a tab for actions on that tab, or open the **⋯** app menu for window actions. These menus use Windows controls: navigate with the arrow keys, choose with `Enter`, or dismiss with `Esc`. Menus and tooltips inside websites are unchanged.

## Tabs

- **New tab**: `Ctrl+T`, or the **New Tab** row in the sidebar. New tabs go to the top of the list unless you turn off **Settings › General › Open new tabs at the top**.
- **Close**: `Ctrl+W`, the × on the tab, or middle-click it. `Ctrl+Shift+T` reopens the last closed tab.
- **Switch**: click, `Ctrl+Tab` / `Ctrl+Shift+Tab`, or `Ctrl+1` to `Ctrl+8` for the first eight tabs and `Ctrl+9` for the last.
- **Reorder**: drag a tab up or down.
- **Rename**: right-click a tab and choose **Rename tab**.

Tabs show their favicon and an audio indicator. Right-click a tab for more: **Duplicate**, **Copy link**, **Open in incognito window**, **Move to folder**, **Move to space**, **Put to sleep**, **Close other tabs** and **Close tabs below**.

The **Clear** button between pinned and regular tabs closes the space's regular tabs. You can hide it in **Settings › Appearance › Clear button**.

Click the magnifying glass beside **New Tab** or press `Ctrl+Shift+F` to search open and recently closed tabs across this window's spaces. Type a page title, address, tab nickname or space name. Use the arrow keys and `Enter` to switch to a tab or reopen it. To search only open tabs, type `%` followed by a space in the address bar.

If you already had a profile with **Search tabs** unassigned, you can set the shortcut under **Settings › Keyboard shortcuts**.

You can also open **⋯ › Recently closed** to choose from the last 25 closed tabs. Zenith reopens the tab in its original space if that space still exists. Otherwise it uses the current space.

Click the lock beside a web address for **Page info**. Choose **Site permissions** to check the current site's access to your camera, microphone, location and other features. Choose **Reset to default** under a permission to remove its exception. Save any work before choosing **Reload to apply changes**.

Right-click selected text to search with your default engine in Glance or a new tab. For selections up to 5,000 characters, **Translate selection with Google** sends the selected text to Google Translate in a new tab. **Translate page with Google** in Page info sends the page address instead.

Type arithmetic such as `(2+3)*4` or `2^10` in the address bar to see the answer just below the first result; select it with the arrow keys and press `Enter`, or click it, to copy it.

Type a conversion such as `100 usd to eur` or `50 eur usd` to see the converted amount the same way, with rates from [Frankfurter](https://frankfurter.dev); pick it to copy it.

Type `weather` and a city, such as `weather London` or `Paris weather`, to see its current temperature and conditions from [Open-Meteo](https://open-meteo.com); pick it to search the weather. Conversions and weather only appear while search suggestions are on, since what you type is sent to these services.

To read a page in your language, choose **Translate page** in the command palette or in the site information panel. The page opens in Google Translate in a new tab.

## Essentials and pinned tabs

Right-click a tab and choose **Add to Essentials** to keep it in the icon grid across every workspace in this window. **Remove from Essentials** keeps it open as a regular tab in the current workspace. Hover over the tab and click **×** to close it.

Use **Pin Tab** to keep a tab above the regular tabs in its workspace. Switching workspaces hides local pins along with regular tabs.

Zenith restores the previous session by default. You can change this in **Settings › General › Startup**.

## Folders

Use the tab context menu to group related tabs. Moving a member of a group or split view to another workspace moves the whole group or split view.

## Spaces

Workspaces separate your tabs by project. Normal windows in a profile share the tab list, pins, Essentials and workspace order. Each window can show a different workspace. Private windows stay separate.

1. Click **+** at the bottom of the vertical sidebar. Enter a name and click the icon beside it to search for a symbol or emoji. Choose a colour and press **Create workspace**.
2. Switch with the icons at the bottom, the workspace name at the top, or [keyboard shortcuts](../../reference/keyboard-shortcuts/#spaces). You can also swipe horizontally or hold `Ctrl` and scroll over the sidebar.
3. Drag a tab onto a workspace icon or right-click the tab and choose **Move to workspace**. Drop it on **+** to start a new workspace with that tab. Selecting a tab in another workspace brings that workspace into view.
4. Drag workspace icons to reorder them. Right-click an icon to edit the workspace, change its position, unload background tabs or close unpinned tabs. Press `Esc` to cancel a colour preview.

**Delete workspace** moves its tabs to the first remaining workspace in each window. You cannot delete the last workspace.

### Find tabs across windows

Click **Workspace library** at the bottom left of the sidebar to search by workspace or tab title. Swipe past the first workspace to open the library, or past the last to create a workspace.

When you select the same tab in two windows, the focused window takes over its live page. The other window shows a dimmed preview when available. Closing a mirrored tab closes it in the other windows too.

### Customise a theme

Right-click a workspace icon, choose **Edit workspace** and select **Change theme**. Pick a preset or drag the dots on the colour wheel. Use **+** to add up to four colours. Choose a harmony or set individual hex values, then adjust brightness, angle, opacity and texture. Choose **Done** and **Save changes**. **Cancel** restores the previous theme.

### Lock a workspace

On supported systems, right-click the workspace icon and choose **Require device sign-in**. Choose **Lock now** or let Zenith lock after five minutes of inactivity. Screen lock and sleep also lock protected workspaces. Click **Unlock workspace** to authenticate with your operating system. Successful verification unlocks all protected workspaces in the profile until the next lock.

The lock hides workspace tabs in Zenith. It does not encrypt session files or isolate history, cookies, extensions or shared Essentials. Use a separate operating system account when sharing a computer with someone you do not trust.

### Separate logins with containers

Workspaces share cookies by default. Choose a **Default container** in the workspace editor to open new tabs with a separate login. Existing tabs keep their container when you move them or change the default.

To route container tabs automatically, click the workspace name and enable **Switch to matching workspace when opening a container tab**. A foreground tab switches workspaces. A background tab opens in its destination without switching.

## Sleeping tabs

To save memory, Zenith puts background tabs to rest in two stages:

1. If **Suspend background tabs** is enabled, Zenith pauses scripts after a minute in the background. The page stays loaded.
2. After 5 minutes (change this in **Settings › Tabs & memory**), the tab **sleeps**: the page is unloaded. Click it and it reloads at the same scroll position.

Zenith keeps tabs awake while they load, play audio, download files, use the camera or microphone, or appear on screen, in split view or in Glance. When Zenith detects an edit in a form or editable text, the tab stays awake until the page reloads or opens a new document. This also applies when switching spaces.

If you enable **Unload tabs when Windows is low on memory**, Zenith can put the least recently used eligible tabs to sleep early. You can also choose **Put to sleep** from an eligible tab's right-click menu.

:::caution
Save your work before unloading a tab. Zenith may miss edits in custom editors. Explicitly unloading a pinned tab can discard unsaved work.
:::

## Sidebar layout

Right-click an empty part of the sidebar to move it to the **Left**, **Right**, **Top** or **Bottom** of the window. Top and bottom turn it into a horizontal tab strip. Drag the sidebar's edge to resize it (double-click the edge to reset), and press `Alt+B` to expand or collapse it. More options are in **Settings › Appearance**.
