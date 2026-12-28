/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const HIDDEN_HOSTS_PREF = "zenith.media.hiddenHosts";
const DOWNLOAD_DIR_PREF = "zenith.media.downloadDir";

export class ZenithSettingsMedia {
  #win;

  constructor(settingsWindow) {
    this.#win = settingsWindow;
  }

  init() {
    this.#renderHelperStatus();
    this.#initMediaToolsControls();
    this.#initDownloadDirControls();
    this.#win.watchPrefs([DOWNLOAD_DIR_PREF], () => this.#renderDownloadDir());
    this.#win.watchPrefs([HIDDEN_HOSTS_PREF], () => this.#renderHiddenHosts());
    const svc = this.#getService();
    if (svc?.registerWindowListener) {
      const unsub = svc.registerWindowListener(() => {
        this.#renderHelperStatus();
        this.#renderMediaTools();
      });
      window.addEventListener("unload", () => unsub(), { once: true });
    }
  }

  #initMediaToolsControls() {
    const btn = document.getElementById("zenith-settings-media-tools-install");
    btn?.addEventListener("click", () => {
      this.#getService()?.installMediaTools?.();
    });
    this.#renderMediaTools();
  }

  #renderMediaTools() {
    const label = document.getElementById("zenith-settings-media-tools-status");
    const btn = document.getElementById("zenith-settings-media-tools-install");
    if (!label || !btn) return;
    const svc = this.#getService();
    if (!svc) {
      label.textContent = "Unavailable";
      btn.disabled = true;
      return;
    }
    const status = svc.getHelperStatus();
    const install = svc.getToolsInstallState?.() || { active: false, message: "", error: "" };
    if (install.active) {
      label.textContent = install.message || "Downloading media tools...";
      btn.disabled = true;
      btn.textContent = "Downloading…";
    } else if (status.yt_dlp && status.ffmpeg) {
      label.textContent = "Ready (yt-dlp and FFmpeg installed).";
      btn.disabled = false;
      btn.textContent = "Verify / Reinstall";
    } else {
      const missing = [!status.yt_dlp && "yt-dlp", !status.ffmpeg && "FFmpeg"].filter(Boolean).join(" and ");
      label.textContent = install.error
        ? `Error: ${install.error}`
        : `Not installed (${missing}). Click Download to fetch pinned SHA256-verified binaries.`;
      btn.disabled = false;
      btn.textContent = "Download";
    }
  }

  #getService() {
    try {
      const { ZenithMediaService } = ChromeUtils.importESModule(
        "resource://zenith/media/ZenithMediaService.sys.mjs"
      );
      return ZenithMediaService;
    } catch {
      return null;
    }
  }

  #renderHelperStatus() {
    const el = document.getElementById("zenith-settings-media-helper");
    if (!el) return;
    const svc = this.#getService();
    if (!svc) {
      el.textContent = "Unavailable";
      return;
    }
    const status = svc.getHelperStatus();
    if (status.connected) {
      el.textContent = `Connected (yt-dlp: ${status.yt_dlp ? "yes" : "no"}, ffmpeg: ${status.ffmpeg ? "yes" : "no"})`;
    } else {
      el.textContent = status.error || "Not connected (runs on demand)";
    }
  }

  #initDownloadDirControls() {
    const chooseBtn = document.getElementById("zenith-settings-media-choose-dir");
    const resetBtn = document.getElementById("zenith-settings-media-reset-dir");
    chooseBtn?.addEventListener("click", async () => {
      try {
        const fp = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
        fp.init(window.browsingContext, "Choose Video Download Folder", Ci.nsIFilePicker.modeGetFolder);
        const rv = await new Promise(resolve => fp.open(resolve));
        if (rv === Ci.nsIFilePicker.returnOK && fp.file?.path) {
          Services.prefs.setStringPref(DOWNLOAD_DIR_PREF, fp.file.path);
        }
      } catch {}
    });
    resetBtn?.addEventListener("click", () => {
      Services.prefs.setStringPref(DOWNLOAD_DIR_PREF, "");
    });
  }

  #renderDownloadDir() {
    const label = document.getElementById("zenith-settings-media-download-dir");
    const resetBtn = document.getElementById("zenith-settings-media-reset-dir");
    if (!label) return;
    let configured = "";
    try {
      configured = Services.prefs.getStringPref(DOWNLOAD_DIR_PREF, "").trim();
    } catch {}
    if (configured) {
      label.textContent = configured;
      if (resetBtn) resetBtn.hidden = false;
    } else {
      const fallback = this.#getService()?.getHelperStatus()?.download_dir || "System Downloads folder";
      label.textContent = `${fallback} (Default)`;
      if (resetBtn) resetBtn.hidden = true;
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
