/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { ZenithUpdateService } = ChromeUtils.importESModule(
  "resource://zenith/updates/ZenithUpdateService.sys.mjs"
);

export class ZenithSettingsAdvanced {
  #unsubscribe = null;
  #latestState = null;

  actions = {
    "zenith-update-action": () => {
      if (this.#latestState?.status === "ready") {
        ZenithUpdateService.restartToUpdate();
      } else {
        ZenithUpdateService.checkForUpdates({ manual: true });
      }
    },
  };

  init() {
    const buildEl = document.getElementById("zenith-settings-build-info");
    if (buildEl) {
      buildEl.textContent = `Zenith ${ZenithUpdateService.currentVersion} on Firefox ${Services.appinfo.version} (${Services.appinfo.OS})`;
    }
    this.#unsubscribe = ZenithUpdateService.subscribe(state =>
      this.#renderUpdateState(state)
    );
  }

  destroy() {
    this.#unsubscribe?.();
    this.#unsubscribe = null;
  }

  #renderUpdateState(state) {
    this.#latestState = state;
    const statusEl = document.getElementById("zenith-settings-update-status");
    const btnEl = document.getElementById("zenith-settings-update-btn");
    if (!statusEl || !btnEl) {
      return;
    }

    const version = state.currentVersion;
    switch (state.status) {
      case "checking":
        statusEl.textContent = `Checking for updates (current: ${version})…`;
        btnEl.textContent = "Checking…";
        btnEl.disabled = true;
        break;
      case "downloading":
        statusEl.textContent = `Downloading Zenith ${state.latestVersion} (${state.progress}%)…`;
        btnEl.textContent = "Downloading…";
        btnEl.disabled = true;
        break;
      case "ready":
        statusEl.textContent = `Zenith ${state.latestVersion} is ready. Restart to finish updating.`;
        btnEl.textContent = "Restart to update";
        btnEl.disabled = false;
        break;
      case "up-to-date":
        statusEl.textContent = `Zenith ${version} is up to date.`;
        btnEl.textContent = "Check for updates";
        btnEl.disabled = false;
        break;
      case "error":
        statusEl.textContent = state.error
          ? `Update check failed: ${state.error}`
          : "Update check failed.";
        btnEl.textContent = "Check for updates";
        btnEl.disabled = false;
        break;
      case "disabled":
        statusEl.textContent = `Automatic updates are only enabled on Windows (current: ${version}).`;
        btnEl.textContent = "Check for updates";
        btnEl.disabled = true;
        break;
      default:
        statusEl.textContent = `Current version: ${version}`;
        btnEl.textContent = "Check for updates";
        btnEl.disabled = false;
        break;
    }
  }
}
