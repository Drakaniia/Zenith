/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const IDLE_PREF = "zenith.workspaces.lock.idleMinutes";

export class ZenithSettingsWorkspaces {
  #win;

  constructor(settingsWindow) {
    this.#win = settingsWindow;
  }

  init() {
    const input = document.getElementById("zenith-settings-lock-idle");
    if (!input) return;
    this.#win.watchPrefs([IDLE_PREF], () => {
      input.value = String(Services.prefs.getIntPref(IDLE_PREF, 5));
    });
    input.addEventListener("change", () => {
      const raw = parseInt(input.value, 10);
      const clamped = Number.isFinite(raw) ? Math.max(0, Math.min(1440, raw)) : 5;
      input.value = String(clamped);
      Services.prefs.setIntPref(IDLE_PREF, clamped);
    });
  }
}
