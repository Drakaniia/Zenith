/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const HIDDEN_HOSTS_PREF = "zenith.media.hiddenHosts";

export class ZenithSettingsMedia {
  #win;

  constructor(settingsWindow) {
    this.#win = settingsWindow;
  }

  init() {
    this.#renderHelperStatus();
    this.#win.watchPrefs([HIDDEN_HOSTS_PREF], () => this.#renderHiddenHosts());
  }

  #renderHelperStatus() {
    const el = document.getElementById("zenith-settings-media-helper");
    if (!el) return;
    try {
      const { ZenithMediaService } = ChromeUtils.importESModule(
        "resource://zenith/media/ZenithMediaService.sys.mjs"
      );
      const status = ZenithMediaService.getHelperStatus();
      if (status.connected) {
        el.textContent = `Connected (yt-dlp: ${status.yt_dlp ? "yes" : "no"}, ffmpeg: ${status.ffmpeg ? "yes" : "no"})`;
      } else {
        el.textContent = status.error || "Not connected (runs on demand)";
      }
    } catch {
      el.textContent = "Unavailable";
    }
  }

  #renderHiddenHosts() {
    const container = document.getElementById("zenith-settings-media-hidden-hosts");
    if (!container) return;
    container.textContent = "";
    let hosts = [];
    try {
      const parsed = JSON.parse(Services.prefs.getStringPref(HIDDEN_HOSTS_PREF, "[]"));
      if (Array.isArray(parsed)) hosts = parsed;
    } catch {}

    if (!hosts.length) {
      const note = document.createElement("span");
      note.className = "zenith-settings-note";
      note.textContent = "No sites hidden.";
      container.appendChild(note);
      return;
    }

    for (const host of hosts) {
      const pill = document.createElement("span");
      pill.className = "zenith-settings-pill";
      const label = document.createElement("span");
      label.textContent = host;
      const remove = document.createElement("button");
      remove.className = "zenith-settings-button";
      remove.textContent = "Show";
      remove.addEventListener("click", () => {
        const next = hosts.filter(h => h !== host);
        Services.prefs.setStringPref(HIDDEN_HOSTS_PREF, JSON.stringify(next));
      });
      pill.append(label, remove);
      container.appendChild(pill);
    }
  }
}
