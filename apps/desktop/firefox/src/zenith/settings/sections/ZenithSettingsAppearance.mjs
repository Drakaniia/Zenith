/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const COLOR_SCHEME_PREF = "layout.css.prefers-color-scheme.content-override";
const SIDEBAR_START_PREF = "sidebar.position_start";
const MICA_PREF = "zenith.theme.mica";
const NATIVE_MICA_PREF = "widget.windows.mica";

export class ZenithSettingsAppearance {
  #win;

  constructor(settingsWindow) {
    this.#win = settingsWindow;
  }

  init() {
    const select = document.getElementById("zenith-settings-color-scheme");
    if (select) {
      this.#win.watchPrefs([COLOR_SCHEME_PREF], () => {
        const current = Services.prefs.getIntPref(COLOR_SCHEME_PREF, 2);
        select.value = String([0, 1, 2].includes(current) ? current : 2);
      });
      select.addEventListener("change", () => {
        Services.prefs.setIntPref(COLOR_SCHEME_PREF, parseInt(select.value, 10));
      });
    }

    const sideSelect = document.getElementById("zenith-settings-sidebar-side");
    if (sideSelect) {
      this.#win.watchPrefs([SIDEBAR_START_PREF], () => {
        sideSelect.value = Services.prefs.getBoolPref(SIDEBAR_START_PREF, true) ? "left" : "right";
      });
      sideSelect.addEventListener("change", () => {
        Services.prefs.setBoolPref(SIDEBAR_START_PREF, sideSelect.value !== "right");
      });
    }

    this.#win.watchPrefs([MICA_PREF], () => {
      const enabled = Services.prefs.getBoolPref(MICA_PREF, true);
      if (Services.prefs.getBoolPref(NATIVE_MICA_PREF, true) !== enabled) {
        Services.prefs.setBoolPref(NATIVE_MICA_PREF, enabled);
      }
    });
  }
}
