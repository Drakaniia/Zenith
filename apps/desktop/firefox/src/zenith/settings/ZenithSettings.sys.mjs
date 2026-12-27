// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.
// Adapted from Zen Browser's src/zen/settings/ZenSettings.sys.mjs (MPL-2.0).

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
});

const SETTINGS_WINDOW_URL =
  "chrome://zenith/content/settings/zenith-settings-window.xhtml";
const SETTINGS_WINDOW_TYPE = "Zenith:Settings";

class ZenithSettingsService {
  get windowURL() {
    return SETTINGS_WINDOW_URL;
  }

  get windowType() {
    return SETTINGS_WINDOW_TYPE;
  }

  /** @returns {Window|null} The settings window, if one is open. */
  get window() {
    for (const win of Services.wm.getEnumerator(SETTINGS_WINDOW_TYPE)) {
      if (!win.closed) {
        return win;
      }
    }
    return null;
  }

  /**
   * Routes generic openPreferences() calls to Zenith Settings while letting
   * specific Firefox panes or URL query params open about:preferences.
   *
   * @param {string} [paneID]
   * @param {object} [extraArgs]
   * @returns {boolean}
   */
  handleOpenPreferences(paneID, extraArgs) {
    if (paneID || extraArgs?.urlParams) {
      return false;
    }
    this.open();
    return true;
  }

  /**
   * Opens the Zenith settings window, or focuses and navigates the existing one.
   *
   * @param {string} [pane]
   * @returns {Window}
   */
  open(pane) {
    const existing = this.window;
    if (existing) {
      if (pane) {
        existing.gZenithSettingsWindow?.showPane(pane);
      }
      existing.focus();
      return existing;
    }

    const features = "chrome,centerscreen,dialog,resizable=no";
    const args = Cc["@mozilla.org/array;1"].createInstance(Ci.nsIMutableArray);
    if (pane) {
      const paneArg = Cc["@mozilla.org/supports-string;1"].createInstance(
        Ci.nsISupportsString
      );
      paneArg.data = pane;
      args.appendElement(paneArg);
    }
    return Services.ww.openWindow(
      lazy.BrowserWindowTracker.getTopWindow(),
      SETTINGS_WINDOW_URL,
      "_blank",
      features,
      args
    );
  }
}

export const ZenithSettings = new ZenithSettingsService();
