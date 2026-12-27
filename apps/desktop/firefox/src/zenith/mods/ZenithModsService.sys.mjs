/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 * Adapted from Zen Browser's src/zen/mods/ZenMods.mjs (MPL-2.0) using
 * nsIStyleSheetService (USER_SHEET / AGENT_SHEET) for Artifact Build compatibility. */

const PREF_DISABLE_ALL = "zenith.mods.disableAll";
const PREF_ZEN_DISABLE_ALL = "zen.themes.disable-all";
const PREF_UPDATED_OBSERVER = "zen.mods.updated-value-observer";

const SAFE_ID_RE = /^[A-Za-z0-9._-]{1,96}$/;
const DOT_RE = /\./g;
const WHITESPACE_RE = /\s/g;
const NON_NAME_RE = /[^A-Za-z0-9_-]+/g;

function getStyleSheetService() {
  return Cc["@mozilla.org/content/style-sheet-service;1"].getService(
    Ci.nsIStyleSheetService
  );
}

function getCurrentOS() {
  switch (Services.appinfo.OS) {
    case "WINNT":
      return "windows";
    case "Darwin":
      return "macos";
    default:
      return "linux";
  }
}

function validateModId(modId) {
  const id = String(modId || "").trim();
  if (!SAFE_ID_RE.test(id) || id === "." || id === "..") {
    throw new Error(`Invalid Zen Mod ID: ${modId}`);
  }
  return id;
}

function assertHttpsUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Invalid mod URL: ${url}`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`Refusing non-HTTPS mod asset URL: ${url}`);
  }
  return parsed.href;
}

function compareVersions(v1, v2) {
  const a = String(v1 || "0.0.0").split(".").map(Number);
  const b = String(v2 || "0.0.0").split(".").map(Number);
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const x = Number.isFinite(a[i]) ? a[i] : 0;
    const y = Number.isFinite(b[i]) ? b[i] : 0;
    if (x < y) return -1;
    if (x > y) return 1;
  }
  return 0;
}

class ZenithModsManager {
  #initialized = false;
  #registeredSheets = new Map();
  #listeners = new Set();
  #prefObserver = null;

  get modsRootPath() {
    return PathUtils.join(PathUtils.profileDir, "chrome", "zen-themes");
  }

  get modsDataFile() {
    return PathUtils.join(PathUtils.profileDir, "zen-themes.json");
  }

  get userSheetPath() {
    return PathUtils.join(PathUtils.profileDir, "chrome", "zen-themes.css");
  }

  get agentSheetPath() {
    return PathUtils.join(PathUtils.profileDir, "chrome", "zen-themes-agent.css");
  }

  getModFolder(modId) {
    return PathUtils.join(this.modsRootPath, validateModId(modId));
  }

  sanitizeModName(name) {
    return `theme-${String(name || "mod")
      .replaceAll(WHITESPACE_RE, "-")
      .replaceAll(NON_NAME_RE, "")}`;
  }

  isDisabledAll() {
    return (
      Services.appinfo.inSafeMode ||
      Services.prefs.getBoolPref(PREF_DISABLE_ALL, false) ||
      Services.prefs.getBoolPref(PREF_ZEN_DISABLE_ALL, false)
    );
  }

  setDisabledAll(disabled) {
    const value = Boolean(disabled);
    Services.prefs.setBoolPref(PREF_DISABLE_ALL, value);
    Services.prefs.setBoolPref(PREF_ZEN_DISABLE_ALL, value);
  }

  subscribe(callback) {
    this.#listeners.add(callback);
    return () => this.#listeners.delete(callback);
  }

  #notify() {
    for (const cb of this.#listeners) {
      try {
        cb();
      } catch (err) {
        console.error("[ZenithMods] listener error:", err);
      }
    }
  }

  async init() {
    if (this.#initialized) return;
    this.#initialized = true;

    this.#registerMarketplaceActor();

    this.#prefObserver = {
      observe: () => {
        this.rebuild().catch(err => console.error("[ZenithMods] rebuild failed:", err));
      },
    };
    Services.prefs.addObserver(PREF_DISABLE_ALL, this.#prefObserver);
    Services.prefs.addObserver(PREF_ZEN_DISABLE_ALL, this.#prefObserver);
    Services.prefs.addObserver(PREF_UPDATED_OBSERVER, this.#prefObserver);

    await this.rebuild();
  }

  #registerMarketplaceActor() {
    try {
      ChromeUtils.registerWindowActor("ZenithModsMarketplace", {
        parent: {
          esModuleURI: "resource://zenith/mods/ZenithModsMarketplaceParent.sys.mjs",
        },
        child: {
          esModuleURI: "resource://zenith/mods/ZenithModsMarketplaceChild.sys.mjs",
          events: {
            DOMContentLoaded: {},
          },
        },
        matches: ["https://zen-browser.app/*"],
      });
    } catch {
      // Already registered
    }
  }

  async getMods() {
    if (!(await IOUtils.exists(this.modsDataFile))) {
      return {};
    }
    try {
      const data = await IOUtils.readJSON(this.modsDataFile);
      if (data && typeof data === "object" && !Array.isArray(data)) {
        return data;
      }
    } catch (err) {
      console.error("[ZenithMods] failed reading zen-themes.json:", err);
    }
    return {};
  }

  async saveMods(mods) {
    await IOUtils.makeDirectory(this.modsRootPath, { ignoreExisting: true });
    await IOUtils.writeJSON(this.modsDataFile, mods);
  }

  async isModInstalled(modId) {
    try {
      const id = validateModId(modId);
      const mods = await this.getMods();
      return Boolean(mods[id]);
    } catch {
      return false;
    }
  }

  async getModPreferences(mod) {
    if (!mod?.id) return [];
    const prefPath = PathUtils.join(this.getModFolder(mod.id), "preferences.json");
    if (!(await IOUtils.exists(prefPath))) {
      return [];
    }
    try {
      const raw = await IOUtils.readJSON(prefPath);
      if (!Array.isArray(raw)) return [];
      const os = getCurrentOS();
      return raw.filter(item => {
        if (!item || typeof item.property !== "string" || !item.property) return false;
        const disabledOn = Array.isArray(item.disabledOn) ? item.disabledOn : [];
        return !disabledOn.includes(os);
      });
    } catch (err) {
      console.error(`[ZenithMods] failed reading preferences.json for ${mod.id}:`, err);
      return [];
    }
  }

  #applyDefaultPrefs(preferences) {
    for (const pref of preferences) {
      if (pref.defaultValue === undefined) continue;
      if (Services.prefs.getPrefType(pref.property) !== Services.prefs.PREF_INVALID) {
        continue;
      }
      if (pref.type === "checkbox") {
        Services.prefs.setBoolPref(pref.property, Boolean(pref.defaultValue));
      } else if (
        typeof pref.defaultValue === "string" ||
        typeof pref.defaultValue === "number" ||
        typeof pref.defaultValue === "boolean"
      ) {
        Services.prefs.setStringPref(pref.property, String(pref.defaultValue));
      }
    }
  }

  async projectPrefsToWindow(win) {
    if (!win || win.closed || !win.document?.documentElement) return;
    const mods = await this.getMods();
    const disabledAll = this.isDisabledAll();
    const doc = win.document;
    const root = doc.documentElement;

    for (const mod of Object.values(mods)) {
      if (!mod?.id) continue;
      const enabled = !disabledAll && mod.enabled !== false;
      const sanitizedName = this.sanitizeModName(mod.name || mod.id);
      const preferences = await this.getModPreferences(mod);

      if (!enabled) {
        doc.getElementById(sanitizedName)?.remove();
        for (const pref of preferences) {
          if (pref.type !== "checkbox") {
            root.style.removeProperty(`--${pref.property.replaceAll(DOT_RE, "-")}`);
          }
        }
        continue;
      }

      this.#applyDefaultPrefs(preferences);
      for (const pref of preferences) {
        const sanitizedProp = pref.property.replaceAll(DOT_RE, "-");
        if (pref.type === "dropdown") {
          const val = Services.prefs.getStringPref(pref.property, String(pref.defaultValue ?? ""));
          if (val !== "") {
            let holder = doc.getElementById(sanitizedName);
            if (!holder && doc.body) {
              holder = doc.createElementNS("http://www.w3.org/1999/xhtml", "div");
              holder.id = sanitizedName;
              holder.style.display = "none";
              doc.body.appendChild(holder);
            }
            holder?.setAttribute(sanitizedProp, val);
          }
        } else if (pref.type === "string") {
          const val = Services.prefs.getStringPref(pref.property, String(pref.defaultValue ?? ""));
          if (val === "") {
            root.style.removeProperty(`--${sanitizedProp}`);
          } else {
            root.style.setProperty(`--${sanitizedProp}`, val);
          }
        }
      }
    }
  }

  async projectPrefsToAllWindows() {
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      await this.projectPrefsToWindow(win);
    }
  }

  #unregisterSheet(sheetType) {
    const sss = getStyleSheetService();
    const prevUri = this.#registeredSheets.get(sheetType);
    if (prevUri) {
      try {
        if (sss.sheetRegistered(prevUri, sheetType)) {
          sss.unregisterSheet(prevUri, sheetType);
        }
      } catch {}
      this.#registeredSheets.delete(sheetType);
    }
  }

  async #writeAndRegisterSheet(filePath, cssContent, sheetType) {
    this.#unregisterSheet(sheetType);
    await IOUtils.makeDirectory(PathUtils.parent(filePath), { ignoreExisting: true });
    await IOUtils.writeUTF8(filePath, cssContent);

    if (!cssContent.trim()) return;

    const sss = getStyleSheetService();
    const dataUri = Services.io.newURI(
      "data:text/css;charset=utf-8," + encodeURIComponent(cssContent)
    );
    sss.loadAndRegisterSheet(dataUri, sheetType);
    this.#registeredSheets.set(sheetType, dataUri);
  }

  async rebuild() {
    const sss = getStyleSheetService();
    const mods = await this.getMods();
    const disabledAll = this.isDisabledAll();

    let userCss = "";
    let agentCss = "";

    if (!disabledAll) {
      for (const mod of Object.values(mods)) {
        if (!mod?.id || mod.enabled === false) continue;
        const cssPath = PathUtils.join(this.getModFolder(mod.id), "chrome.css");
        if (!(await IOUtils.exists(cssPath))) continue;
        try {
          const chunk = await IOUtils.readUTF8(cssPath);
          const header = `\n/* Zen Mod: ${mod.name || mod.id} (${mod.id}) */\n`;
          if (mod.sheetType === "agent") {
            agentCss += header + chunk + "\n";
          } else {
            userCss += header + chunk + "\n";
          }
        } catch (err) {
          console.error(`[ZenithMods] failed reading chrome.css for ${mod.id}:`, err);
        }
      }
    }

    await this.#writeAndRegisterSheet(this.userSheetPath, userCss, sss.USER_SHEET);
    await this.#writeAndRegisterSheet(this.agentSheetPath, agentCss, sss.AGENT_SHEET);
    await this.projectPrefsToAllWindows();
    this.#notify();
  }

  async requestModMetadata(modIdOrUrl) {
    const raw = String(modIdOrUrl || "").trim();
    let url;
    if (/^https:\/\//i.test(raw)) {
      url = assertHttpsUrl(raw);
    } else {
      const id = validateModId(raw);
      url = `https://zen-browser.github.io/theme-store/themes/${id}/theme.json`;
    }

    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Failed to fetch mod metadata (HTTP ${res.status})`);
    }
    const meta = await res.json();
    if (!meta || typeof meta !== "object") {
      throw new Error("Invalid theme.json payload");
    }
    if (!meta.id) {
      meta.id = raw.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 64) || `mod-${Date.now()}`;
    }
    validateModId(meta.id);
    return meta;
  }

  async #downloadHttpsText(url) {
    const safeUrl = assertHttpsUrl(url);
    const res = await fetch(safeUrl);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching ${safeUrl}`);
    }
    return await res.text();
  }

  async installFromStore(modIdOrUrl) {
    const meta = await this.requestModMetadata(modIdOrUrl);
    const folder = this.getModFolder(meta.id);
    await IOUtils.makeDirectory(folder, { ignoreExisting: true });

    if (meta.style) {
      const css = await this.#downloadHttpsText(meta.style);
      await IOUtils.writeUTF8(PathUtils.join(folder, "chrome.css"), css);
    }
    if (meta.preferences) {
      const prefsText = await this.#downloadHttpsText(meta.preferences);
      await IOUtils.writeUTF8(PathUtils.join(folder, "preferences.json"), prefsText);
    }
    if (meta.readme) {
      try {
        const readmeText = await this.#downloadHttpsText(meta.readme);
        await IOUtils.writeUTF8(PathUtils.join(folder, "readme.md"), readmeText);
      } catch {}
    }
    await IOUtils.writeJSON(PathUtils.join(folder, "theme.json"), meta);

    const mods = await this.getMods();
    mods[meta.id] = { ...meta, enabled: true };
    await this.saveMods(mods);
    await this.rebuild();
    return mods[meta.id];
  }

  async installFromLocalDir(dirPath) {
    const themeJsonPath = PathUtils.join(dirPath, "theme.json");
    const cssSrcPath = PathUtils.join(dirPath, "chrome.css");
    if (!(await IOUtils.exists(cssSrcPath))) {
      throw new Error("Selected folder must contain chrome.css");
    }

    let meta = {};
    if (await IOUtils.exists(themeJsonPath)) {
      meta = await IOUtils.readJSON(themeJsonPath);
    }
    const baseName = PathUtils.filename(dirPath) || `local-mod-${Date.now()}`;
    const id = validateModId(
      String(meta.id || baseName).replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 80)
    );
    meta = {
      id,
      name: String(meta.name || baseName),
      description: String(meta.description || "Local Zen Mod"),
      author: String(meta.author || "Local"),
      version: String(meta.version || "1.0.0"),
      sheetType: meta.sheetType === "agent" ? "agent" : "user",
      enabled: true,
      local: true,
      ...meta,
      id,
    };

    const dest = this.getModFolder(id);
    await IOUtils.makeDirectory(dest, { ignoreExisting: true });
    await IOUtils.copy(cssSrcPath, PathUtils.join(dest, "chrome.css"));

    const prefsSrcPath = PathUtils.join(dirPath, "preferences.json");
    if (await IOUtils.exists(prefsSrcPath)) {
      await IOUtils.copy(prefsSrcPath, PathUtils.join(dest, "preferences.json"));
      meta.preferences = "preferences.json";
    }
    await IOUtils.writeJSON(PathUtils.join(dest, "theme.json"), meta);

    const mods = await this.getMods();
    mods[id] = meta;
    await this.saveMods(mods);
    await this.rebuild();
    return meta;
  }

  async setModEnabled(modId, enabled) {
    const id = validateModId(modId);
    const mods = await this.getMods();
    if (!mods[id]) return;
    mods[id].enabled = Boolean(enabled);
    await this.saveMods(mods);
    await this.rebuild();
  }

  async removeMod(modId) {
    const id = validateModId(modId);
    const mods = await this.getMods();
    delete mods[id];
    await IOUtils.remove(this.getModFolder(id), { recursive: true, ignoreAbsent: true });
    await this.saveMods(mods);
    await this.rebuild();
  }

  async checkForUpdates() {
    const mods = await this.getMods();
    const updated = [];
    for (const current of Object.values(mods)) {
      if (!current?.id || current.local) continue;
      try {
        const latest = await this.requestModMetadata(current.id);
        if (compareVersions(current.version, latest.version) < 0) {
          const wasEnabled = current.enabled !== false;
          await this.installFromStore(current.id);
          if (!wasEnabled) {
            await this.setModEnabled(current.id, false);
          }
          updated.push(latest);
        }
      } catch (err) {
        console.warn(`[ZenithMods] update check failed for ${current.id}:`, err);
      }
    }
    return updated;
  }

  triggerUpdate() {
    Services.prefs.setBoolPref(
      PREF_UPDATED_OBSERVER,
      !Services.prefs.getBoolPref(PREF_UPDATED_OBSERVER, false)
    );
  }
}

export const ZenithModsService = new ZenithModsManager();
