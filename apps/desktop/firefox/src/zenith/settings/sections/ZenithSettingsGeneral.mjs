/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export class ZenithSettingsGeneral {
  #win;

  constructor(settingsWindow) {
    this.#win = settingsWindow;
    this.actions = {
      "replay-welcome": () => {
        const win = Services.wm.getMostRecentWindow("navigator:browser");
        win?.ZenithWelcome?.start({ replay: true });
        win?.focus();
        window.close();
      },
    };
  }

  init() {
    const dirEl = document.getElementById("zenith-settings-download-dir");
    if (!dirEl) return;
    this.#win.watchPrefs(["browser.download.dir", "browser.download.folderList"], () => {
      const custom = Services.prefs.getStringPref("browser.download.dir", "");
      dirEl.textContent = custom ? `Default folder: ${custom}` : "Default folder: System Downloads";
    });
  }
}
