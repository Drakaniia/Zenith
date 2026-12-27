/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 * Adapted from Zen Browser's src/zen/settings/sections/ZenSettingsFilter.mjs (MPL-2.0). */

export class ZenithSettingsFilter {
  #win;
  #input = null;

  constructor(settingsWindow) {
    this.#win = settingsWindow;
  }

  init() {
    this.#input = document.getElementById("zenith-settings-filter");
    this.#input?.addEventListener("input", () => this.#apply());
  }

  clearIfActive() {
    if (!this.#input?.value) return false;
    this.#input.value = "";
    this.#apply();
    return true;
  }

  #apply() {
    const query = (this.#input?.value || "").trim().toLowerCase();
    const emptyEl = document.getElementById("zenith-settings-filter-empty");
    const moreEl = document.getElementById("zenith-settings-filter-more");
    const titleEl = document.getElementById("zenith-settings-title");

    if (!query) {
      for (const el of document.querySelectorAll(".zenith-settings-group, .zenith-settings-row")) {
        el.hidden = false;
      }
      if (emptyEl) emptyEl.hidden = true;
      if (moreEl) moreEl.hidden = true;
      this.#win.showPane(this.#win.activePane);
      return;
    }

    let matches = 0;
    for (const pane of document.querySelectorAll(".zenith-settings-pane")) {
      let paneHasMatch = false;
      for (const group of pane.querySelectorAll(".zenith-settings-group")) {
        let groupHasMatch = false;
        for (const row of group.querySelectorAll(".zenith-settings-row")) {
          const text = row.textContent.toLowerCase();
          const matched = text.includes(query);
          row.hidden = !matched;
          if (matched) {
            groupHasMatch = true;
            matches++;
          }
        }
        group.hidden = !groupHasMatch;
        if (groupHasMatch) paneHasMatch = true;
      }
      pane.hidden = !paneHasMatch;
    }

    if (titleEl) titleEl.textContent = "Search Results";
    if (emptyEl) emptyEl.hidden = matches > 0;
    if (moreEl) moreEl.hidden = matches > 0;
  }
}
