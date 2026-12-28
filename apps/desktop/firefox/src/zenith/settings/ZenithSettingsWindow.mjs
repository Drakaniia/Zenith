/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 * Adapted from Zen Browser's src/zen/settings/ZenSettingsWindow.mjs (MPL-2.0). */

import "chrome://global/content/elements/moz-toggle.mjs";
import { ZenithSettingsAdvanced } from "./sections/ZenithSettingsAdvanced.mjs";
import { ZenithSettingsAppearance } from "./sections/ZenithSettingsAppearance.mjs";
import { ZenithSettingsFilter } from "./sections/ZenithSettingsFilter.mjs";
import { ZenithSettingsGeneral } from "./sections/ZenithSettingsGeneral.mjs";
import { ZenithSettingsMedia } from "./sections/ZenithSettingsMedia.mjs";
import { ZenithSettingsTorrents } from "./sections/ZenithSettingsTorrents.mjs";
import { ZenithSettingsMods } from "./sections/ZenithSettingsMods.mjs";
import { ZenithSettingsWorkspaces } from "./sections/ZenithSettingsWorkspaces.mjs";

const kDefaultPane = "general";

class ZenithSettingsPref {
  constructor(element) {
    this.element = element;
    this.name = element.dataset.pref;
    this.inverted = element.dataset.prefInverted === "true";
    this.type = Services.prefs.getPrefType(this.name);
  }

  get isToggle() {
    return this.element.localName === "moz-toggle";
  }

  get value() {
    switch (this.type) {
      case Services.prefs.PREF_BOOL:
        return Services.prefs.getBoolPref(this.name);
      case Services.prefs.PREF_INT:
        return Services.prefs.getIntPref(this.name);
      case Services.prefs.PREF_STRING:
        return Services.prefs.getStringPref(this.name);
    }
    return null;
  }

  set value(value) {
    switch (this.type) {
      case Services.prefs.PREF_BOOL:
        Services.prefs.setBoolPref(this.name, value === true || value === "true");
        break;
      case Services.prefs.PREF_INT:
        Services.prefs.setIntPref(this.name, parseInt(value, 10));
        break;
      case Services.prefs.PREF_STRING:
        Services.prefs.setStringPref(this.name, String(value));
        break;
    }
  }

  render() {
    const { element } = this;
    const locked = Services.prefs.prefIsLocked(this.name);
    if (this.type === Services.prefs.PREF_INVALID) {
      if (this.isToggle) {
        element.disabled = locked;
        element.pressed = false;
      }
      return;
    }
    element.disabled = locked;
    const raw = this.value;
    if (this.isToggle) {
      if (element.dataset.prefOn !== undefined) {
        element.pressed = String(raw) === element.dataset.prefOn;
      } else {
        element.pressed = this.inverted ? !raw : Boolean(raw);
      }
    } else if (element.localName === "input" && element.type === "checkbox") {
      element.checked = this.inverted ? !raw : Boolean(raw);
    } else {
      element.value = String(raw ?? "");
    }
  }

  commit() {
    const { element } = this;
    if (this.isToggle) {
      const pressed = Boolean(element.pressed);
      if (element.dataset.prefOn !== undefined) {
        this.value = pressed ? element.dataset.prefOn : (element.dataset.prefOff ?? "0");
      } else {
        const next = this.inverted ? !pressed : pressed;
        if (this.type === Services.prefs.PREF_INVALID) {
          Services.prefs.setBoolPref(this.name, next);
          this.type = Services.prefs.PREF_BOOL;
        } else {
          this.value = next;
        }
      }
      return;
    }
    if (element.localName === "input" && element.type === "checkbox") {
      this.value = this.inverted ? !element.checked : element.checked;
      return;
    }
    this.value = element.value;
  }
}

class ZenithSettingsWindow {
  #prefWatchers = new Map();
  #activePane = kDefaultPane;
  #title = null;

  constructor() {
    this.sections = {
      filter: new ZenithSettingsFilter(this),
      general: new ZenithSettingsGeneral(this),
      appearance: new ZenithSettingsAppearance(this),
      workspaces: new ZenithSettingsWorkspaces(this),
      mods: new ZenithSettingsMods(this),
      media: new ZenithSettingsMedia(this),
      torrents: new ZenithSettingsTorrents(),
      advanced: new ZenithSettingsAdvanced(this),
    };

    window.addEventListener("DOMContentLoaded", () => this.#init(), { once: true });
    window.addEventListener("unload", () => this.#cleanup(), { once: true });
  }

  get activePane() {
    return this.#activePane;
  }

  #init() {
    this.#title = document.getElementById("zenith-settings-title");
    this.#initSidebar();
    this.#initPrefs();
    this.#initToggleRows();
    this.#initDependencies();
    this.#initActions();

    for (const section of Object.values(this.sections)) {
      section.init?.();
    }

    window.addEventListener("keydown", e => {
      if (e.key === "Escape" && !this.sections.filter.clearIfActive()) {
        window.close();
      }
    });

    const requestedPane = window.arguments?.[0]
      ?.QueryInterface?.(Ci.nsISupportsString)?.data;
    this.showPane(requestedPane || kDefaultPane);
  }

  #cleanup() {
    for (const [pref, observer] of this.#prefWatchers.entries()) {
      try {
        Services.prefs.removeObserver(pref, observer);
      } catch {}
    }
    this.#prefWatchers.clear();
    for (const section of Object.values(this.sections)) {
      section.destroy?.();
    }
  }

  watchPrefs(names, callback) {
    const observer = {
      observe: () => callback(),
    };
    for (const name of names) {
      let list = this.#prefWatchers.get(name);
      if (!list) {
        list = new Set();
        const dispatcher = {
          observe: () => {
            for (const fn of list) fn();
          },
        };
        list._dispatcher = dispatcher;
        this.#prefWatchers.set(name, list);
        Services.prefs.addObserver(name, dispatcher);
      }
      list.add(callback);
    }
    callback();
    return observer;
  }

  #initSidebar() {
    const categories = document.getElementById("zenith-settings-categories");
    categories?.addEventListener("click", event => {
      const btn = event.target.closest("button[data-pane]");
      if (!btn) return;
      this.sections.filter.clearIfActive();
      this.showPane(btn.dataset.pane);
    });
  }

  showPane(pane) {
    const target = document.getElementById(`zenith-settings-pane-${pane}`);
    const nextPane = target ? pane : kDefaultPane;
    this.#activePane = nextPane;

    for (const section of document.querySelectorAll(".zenith-settings-pane")) {
      section.hidden = section.dataset.pane !== nextPane;
    }
    let heading = nextPane;
    for (const btn of document.querySelectorAll("button.zenith-settings-category[data-pane]")) {
      const active = btn.dataset.pane === nextPane;
      btn.setAttribute("aria-selected", String(active));
      btn.classList.toggle("is-active", active);
      if (active) {
        heading = btn.dataset.title || btn.textContent.trim();
      }
    }
    if (this.#title) {
      this.#title.textContent = heading;
    }
    const panesEl = document.getElementById("zenith-settings-panes");
    if (panesEl) panesEl.scrollTop = 0;
  }

  #initPrefs() {
    for (const element of document.querySelectorAll("[data-pref]")) {
      const pref = new ZenithSettingsPref(element);
      this.watchPrefs([pref.name], () => pref.render());
      const eventName = pref.isToggle ? "toggle" : "change";
      element.addEventListener(eventName, () => pref.commit());
    }
  }

  #initToggleRows() {
    const root = document.getElementById("zenith-settings-root");
    if (!root) return;
    for (const row of root.querySelectorAll(".zenith-settings-toggle-row")) {
      const label = row.querySelector(".zenith-settings-row-title") || row.querySelector(".zenith-settings-row-text");
      const toggle = row.querySelector("moz-toggle");
      if (toggle && label) {
        toggle.ariaLabel = label.textContent.trim();
      }
    }
    root.addEventListener("click", event => {
      const text = event.target.closest(".zenith-settings-toggle-row > .zenith-settings-row-text");
      const toggle = text?.parentElement.querySelector("moz-toggle");
      if (toggle) {
        (toggle.buttonEl || toggle).click();
      }
    });
  }

  #initDependencies() {
    for (const row of document.querySelectorAll("[data-depends-on]")) {
      this.watchPrefs([row.dataset.dependsOn], () => {
        const enabled = Services.prefs.getBoolPref(row.dataset.dependsOn, false);
        row.inert = !enabled;
        row.classList.toggle("is-disabled", !enabled);
      });
    }
  }

  #initActions() {
    const preferencePanes = {
      "open-more-settings": "paneGeneral",
      "open-privacy-settings": "panePrivacy",
      "open-search-settings": "paneSearch",
      "open-passwords-settings": "panePrivacy",
      "open-accessibility-settings": "paneGeneral",
    };
    const actions = {
      "open-about-config": () => {
        const win = Services.wm.getMostRecentWindow("navigator:browser");
        win?.openTrustedLinkIn("about:config", "tab");
        win?.focus();
        window.close();
      },
    };
    for (const [action, pane] of Object.entries(preferencePanes)) {
      actions[action] = () => {
        window.openPreferences(pane);
        window.close();
      };
    }
    for (const section of Object.values(this.sections)) {
      if (section.actions) {
        Object.assign(actions, section.actions);
      }
    }
    document.addEventListener("click", event => {
      const target = event.target.closest("[data-action]");
      actions[target?.dataset.action]?.(target);
    });
  }
}

window.gZenithSettingsWindow = new ZenithSettingsWindow();
