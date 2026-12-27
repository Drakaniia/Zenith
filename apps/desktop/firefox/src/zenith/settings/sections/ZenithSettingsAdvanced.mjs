/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export class ZenithSettingsAdvanced {
  init() {
    const el = document.getElementById("zenith-settings-build-info");
    if (!el) return;
    el.textContent = `Zenith on Firefox ${Services.appinfo.version} (${Services.appinfo.OS})`;
  }
}
