---
title: Install Zenith
description: Choose the Windows x64 Gecko installer and keep its profile separate from older CEF installations.
sidebar:
  order: 1
---

## Choose the Windows installer

On Windows 11 x64, open the [GitHub Releases list](https://github.com/Drakaniia/Zenith/releases) and check the assets for the version you want. The native Gecko installer is named **`ZenithGecko_<version>_x64-setup.exe`**. Older tags may offer only the CEF installer (`Zenith_<version>_x64-setup.exe`); it is a different browser host. If the tag has no Gecko asset, use the [local build instructions](../../contributing/building/) rather than substituting a CEF installer.

1. Run the Gecko installer for your Windows account. If you [built it locally](../../contributing/building/#test-the-native-browser-and-package-it), `pnpm app:package` writes it under `.gecko-work/installers/` only after the compiled browser passes the browsing smoke test and the disposable Places bookmark test.
2. Open **Zenith Gecko** from the Start menu. Its launcher uses `%LOCALAPPDATA%\ZenithGeckoProfile`, not a Firefox, Zen or legacy Zenith profile. Bookmarks, sign-ins, passwords and extensions from the older host are not automatically migrated.

## Replace or remove a Gecko build

There is no automatic upgrade through the CEF update feed. To replace a Gecko build, close the browser and uninstall **Zenith Gecko** from **Settings › Apps › Installed apps** before running another Gecko installer. The uninstaller leaves the dedicated Gecko profile in place; this is not a tested profile upgrade between versions. A packaged installation and a source checkout also use different profiles: `pnpm app:dev` uses `.gecko-work/source-shell-profile`.

## Already using legacy Zenith (CEF)?

Keep that installation and its data separate. The [first-run assistant](../first-run/), default-browser controls and **Settings › About** updater described for the older host do not establish equivalent behavior in Gecko. The [release guide](../../contributing/releasing/) explains why a Gecko installer is not an update payload for CEF.
