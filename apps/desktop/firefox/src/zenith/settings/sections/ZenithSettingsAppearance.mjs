/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const COLOR_SCHEME_PREF = "layout.css.prefers-color-scheme.content-override";

export class ZenithSettingsAppearance {
  #win;

  constructor(settingsWindow) {
    this.#win = settingsWindow;
  }

  init() {
    const select = document.getElementById("zenith-settings-color-scheme");
    if (!select) return;
    this.#win.watchPrefs([COLOR_SCHEME_PREF], () => {
      const current = Services.prefs.getIntPref(COLOR_SCHEME_PREF, 2);
      select.value = String([0, 1, 2].includes(current) ? current : 2);
    });
    select.addEventListener("change", () => {
      Services.prefs.setIntPref(COLOR_SCHEME_PREF, parseInt(select.value, 10));
    });
  }
}
