/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const IDLE_PREF = "zenith.workspaces.lock.idleMinutes";
const AUTO_UNLOAD_PREF = "zenith.tabs.autoUnloadMinutes";

export class ZenithSettingsWorkspaces {
  #win;

  constructor(settingsWindow) {
    this.#win = settingsWindow;
  }

  init() {
    this.#bindNumberInput("zenith-settings-lock-idle", IDLE_PREF, 5);
    this.#bindNumberInput("zenith-settings-auto-unload", AUTO_UNLOAD_PREF, 0);
  }

  #bindNumberInput(id, pref, fallback) {
    const input = document.getElementById(id);
    if (!input) return;
    this.#win.watchPrefs([pref], () => {
      input.value = String(Services.prefs.getIntPref(pref, fallback));
    });
    input.addEventListener("change", () => {
      const raw = parseInt(input.value, 10);
      const clamped = Number.isFinite(raw) ? Math.max(0, Math.min(1440, raw)) : fallback;
      input.value = String(clamped);
      Services.prefs.setIntPref(pref, clamped);
    });
  }
}
