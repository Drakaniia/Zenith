---
title: Extensions
description: Install Firefox add-ons from addons.mozilla.org or from files, and manage them in Zenith.
---

Zenith runs Firefox WebExtensions on its Gecko engine, so standard Firefox add-ons (such as uBlock Origin and Dark Reader) work as expected.

## Install an extension

Open the **Add-ons and themes** page (`about:addons`) with `Ctrl+Shift+A`, from the app menu, or with **Manage extensions** in the extensions menu. From there you can:

- **Firefox Add-ons (AMO)**: browse [addons.mozilla.org](https://addons.mozilla.org/) and click **Add to Firefox** to install an extension directly.
- **Install Add-on From File…**: choose a packaged `.xpi` file from your computer via the gear menu on `about:addons`.
- **Temporary add-on**: load an unpacked `manifest.json` for extension development via `about:debugging`.

Installing isn't available in an [incognito window](../incognito/) unless you explicitly allow an installed extension to run in private windows.

## Use extensions

The **Extensions** button (puzzle piece) in the toolbar lists your extensions. Click one to open its popup, or its options page if it has no popup. Pin an extension to show its icon next to the button.

Pages an extension opens on its own, such as a welcome page, open as normal tabs.

## Manage extensions

On `about:addons` you can enable, disable, remove, or configure permissions for each extension, and open its **Options** if it has them.

Zenith checks Mozilla's add-on service for updates to installed extensions automatically, or you can check manually from the gear menu on `about:addons`.

## Known limitations

- Extensions that manage tabs (tab managers, session savers) may not reflect Zenith's custom workspaces or split-view layout.
- If an extension misbehaves, open `about:debugging` and inspect its background console.
