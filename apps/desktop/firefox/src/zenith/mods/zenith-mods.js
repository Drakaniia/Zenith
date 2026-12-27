/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

(() => {
  const { ZenithModsService } = ChromeUtils.importESModule(
    "resource://zenith/mods/ZenithModsService.sys.mjs"
  );

  ZenithModsService.init()
    .then(() => ZenithModsService.projectPrefsToWindow(window))
    .catch(err => console.error("[zenith] mods init failed:", err));

  window.ZenithMods = ZenithModsService;
  window.gZenMods = ZenithModsService;
})();
