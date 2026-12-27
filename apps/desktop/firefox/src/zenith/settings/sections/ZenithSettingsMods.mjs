/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { ZenithModsService } = ChromeUtils.importESModule(
  "resource://zenith/mods/ZenithModsService.sys.mjs"
);

const XHTML_NS = "http://www.w3.org/1999/xhtml";

export class ZenithSettingsMods {
  #win;
  #unsubscribe = null;
  #listEl = null;
  #statusEl = null;
  #inputEl = null;

  constructor(settingsWindow) {
    this.#win = settingsWindow;
    this.actions = {
      "install-mod-store": () => this.#installFromInput(),
      "import-local-mod": () => this.#importLocalFolder(),
      "check-mod-updates": () => this.#checkUpdates(),
      "open-zen-store": () => {
        const win = Services.wm.getMostRecentWindow("navigator:browser");
        win?.openTrustedLinkIn("https://zen-browser.app/mods/", "tab");
        win?.focus();
      },
    };
  }

  init() {
    this.#listEl = document.getElementById("zenith-mods-list");
    this.#statusEl = document.getElementById("zenith-mods-status");
    this.#inputEl = document.getElementById("zenith-mods-install-input");
    if (!this.#listEl) return;

    this.#inputEl?.addEventListener("keydown", ev => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        this.#installFromInput();
      }
    });

    ZenithModsService.init()
      .then(() => this.#render())
      .catch(err => this.#setStatus(`Mods init error: ${err.message}`));

    this.#unsubscribe = ZenithModsService.subscribe(() => {
      this.#render().catch(() => {});
    });
  }

  destroy() {
    this.#unsubscribe?.();
    this.#unsubscribe = null;
  }

  #setStatus(text) {
    if (this.#statusEl) this.#statusEl.textContent = text;
  }

  async #installFromInput() {
    const val = this.#inputEl?.value?.trim();
    if (!val) return;
    this.#setStatus(`Installing ${val}…`);
    try {
      const mod = await ZenithModsService.installFromStore(val);
      if (this.#inputEl) this.#inputEl.value = "";
      this.#setStatus(`Installed "${mod.name}" (${mod.version || "latest"}).`);
    } catch (err) {
      this.#setStatus(`Install failed: ${err.message}`);
    }
  }

  async #importLocalFolder() {
    try {
      const fp = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
      fp.init(window.browsingContext, "Select Zen Mod Folder (contains chrome.css)", Ci.nsIFilePicker.modeGetFolder);
      const res = await new Promise(resolve => fp.open(resolve));
      if (res !== Ci.nsIFilePicker.returnOK || !fp.file) return;
      this.#setStatus(`Importing ${fp.file.leafName}…`);
      const mod = await ZenithModsService.installFromLocalDir(fp.file.path);
      this.#setStatus(`Imported local mod "${mod.name}".`);
    } catch (err) {
      this.#setStatus(`Import failed: ${err.message}`);
    }
  }

  async #checkUpdates() {
    this.#setStatus("Checking Zen Mods for updates…");
    try {
      const updated = await ZenithModsService.checkForUpdates();
      this.#setStatus(
        updated.length
          ? `Updated ${updated.length} mod(s): ${updated.map(m => m.name).join(", ")}.`
          : "All installed Zen Mods are up to date."
      );
    } catch (err) {
      this.#setStatus(`Update check failed: ${err.message}`);
    }
  }

  async #render() {
    if (!this.#listEl) return;
    const mods = Object.values(await ZenithModsService.getMods());
    this.#listEl.replaceChildren();

    if (!mods.length) {
      const row = document.createElementNS(XHTML_NS, "div");
      row.className = "zenith-settings-row";
      const note = document.createElementNS(XHTML_NS, "p");
      note.className = "zenith-settings-note";
      note.textContent = "No Zen Mods installed yet.";
      row.appendChild(note);
      this.#listEl.appendChild(row);
      return;
    }

    for (const mod of mods) {
      const wrapper = document.createElementNS(XHTML_NS, "div");
      wrapper.className = "zenith-mod-entry";

      const row = document.createElementNS(XHTML_NS, "div");
      row.className = "zenith-settings-row";

      const text = document.createElementNS(XHTML_NS, "div");
      text.className = "zenith-settings-row-text";

      const title = document.createElementNS(XHTML_NS, "span");
      title.className = "zenith-settings-row-title";
      title.textContent = `${mod.name || mod.id} ${mod.version ? `v${mod.version}` : ""}`.trim();

      const desc = document.createElementNS(XHTML_NS, "span");
      desc.className = "zenith-settings-row-desc";
      desc.textContent = [mod.author ? `by ${mod.author}` : "", mod.description || ""]
        .filter(Boolean)
        .join(" · ");

      text.append(title, desc);

      const controls = document.createElementNS(XHTML_NS, "div");
      controls.className = "zenith-settings-inline-actions";

      const toggle = document.createElementNS(XHTML_NS, "moz-toggle");
      toggle.pressed = mod.enabled !== false;
      toggle.ariaLabel = `Enable ${mod.name || mod.id}`;
      toggle.addEventListener("toggle", () => {
        ZenithModsService.setModEnabled(mod.id, toggle.pressed).catch(err =>
          this.#setStatus(`Toggle failed: ${err.message}`)
        );
      });

      const removeBtn = document.createElementNS(XHTML_NS, "button");
      removeBtn.type = "button";
      removeBtn.className = "zenith-settings-button";
      removeBtn.textContent = "Remove";
      removeBtn.addEventListener("click", () => {
        ZenithModsService.removeMod(mod.id)
          .then(() => this.#setStatus(`Removed "${mod.name || mod.id}".`))
          .catch(err => this.#setStatus(`Remove failed: ${err.message}`));
      });

      controls.append(toggle, removeBtn);
      row.append(text, controls);
      wrapper.appendChild(row);

      // Render dynamic preferences.json controls bound to Services.prefs
      const prefs = await ZenithModsService.getModPreferences(mod);
      if (prefs.length) {
        const prefBox = document.createElementNS(XHTML_NS, "div");
        prefBox.className = "zenith-mod-prefs";

        for (const pref of prefs) {
          const prefRow = document.createElementNS(XHTML_NS, "div");
          prefRow.className = "zenith-settings-row zenith-mod-pref-row";

          const labelEl = document.createElementNS(XHTML_NS, "span");
          labelEl.className = "zenith-settings-row-desc";
          labelEl.textContent = pref.label || pref.property;

          let control;
          if (pref.type === "checkbox") {
            control = document.createElementNS(XHTML_NS, "input");
            control.type = "checkbox";
            control.checked = Services.prefs.getBoolPref(pref.property, Boolean(pref.defaultValue));
            control.addEventListener("change", () => {
              Services.prefs.setBoolPref(pref.property, control.checked);
              ZenithModsService.projectPrefsToAllWindows();
            });
          } else if (pref.type === "dropdown") {
            control = document.createElementNS(XHTML_NS, "select");
            control.className = "zenith-settings-select";
            const current = Services.prefs.getStringPref(pref.property, String(pref.defaultValue ?? ""));
            for (const opt of pref.options || []) {
              const option = document.createElementNS(XHTML_NS, "option");
              option.value = String(opt.value ?? "");
              option.textContent = opt.label || String(opt.value ?? "");
              option.selected = option.value === current;
              control.appendChild(option);
            }
            control.addEventListener("change", () => {
              Services.prefs.setStringPref(pref.property, control.value);
              ZenithModsService.projectPrefsToAllWindows();
            });
          } else {
            control = document.createElementNS(XHTML_NS, "input");
            control.type = "text";
            control.className = "zenith-settings-text-input";
            control.value = Services.prefs.getStringPref(pref.property, String(pref.defaultValue ?? ""));
            control.placeholder = pref.placeholder || "";
            control.addEventListener("change", () => {
              Services.prefs.setStringPref(pref.property, control.value);
              ZenithModsService.projectPrefsToAllWindows();
            });
          }

          prefRow.append(labelEl, control);
          prefBox.appendChild(prefRow);
        }

        wrapper.appendChild(prefBox);
      }

      this.#listEl.appendChild(wrapper);
    }
  }
}
