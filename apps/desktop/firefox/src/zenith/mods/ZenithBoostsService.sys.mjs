/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 * Adapted from Zen Browser's src/zen/boosts/ZenBoostsManager.sys.mjs (MPL-2.0)
 * as a pure JS/JSWindowActor service for Artifact Build compatibility. */

const DEFAULT_FILTER = Object.freeze({
  brightness: 100,
  contrast: 100,
  saturate: 100,
  hueRotate: 0,
  invert: false,
});

function normalizeHost(raw) {
  const host = String(raw || "").trim().toLowerCase();
  if (!host || host.includes("/") || host.includes(" ") || host.length > 253) {
    return "";
  }
  return host;
}

function clamp(n, min, max, fallback) {
  const num = Number(n);
  return Number.isFinite(num) ? Math.min(max, Math.max(min, num)) : fallback;
}

function normalizeBoost(host, data = {}) {
  const filter = data.colorFilter || {};
  return {
    host,
    enabled: data.enabled !== false,
    css: typeof data.css === "string" ? data.css : "",
    js: typeof data.js === "string" ? data.js : "",
    jsEnabled: data.jsEnabled === true,
    fontFamily: typeof data.fontFamily === "string" ? data.fontFamily.slice(0, 120) : "",
    fontSizePct: clamp(data.fontSizePct, 60, 200, 100),
    colorFilter: {
      brightness: clamp(filter.brightness, 30, 200, DEFAULT_FILTER.brightness),
      contrast: clamp(filter.contrast, 30, 200, DEFAULT_FILTER.contrast),
      saturate: clamp(filter.saturate, 0, 250, DEFAULT_FILTER.saturate),
      hueRotate: clamp(filter.hueRotate, 0, 360, DEFAULT_FILTER.hueRotate),
      invert: filter.invert === true,
    },
    zappedSelectors: Array.isArray(data.zappedSelectors)
      ? data.zappedSelectors.filter(s => typeof s === "string" && s.trim()).slice(0, 200)
      : [],
  };
}

class ZenithBoostsManager {
  #initialized = false;
  #boosts = null;
  #actors = new Set();
  #listeners = new Set();

  get dataFile() {
    return PathUtils.join(PathUtils.profileDir, "zenith-boosts.json");
  }

  async init() {
    if (this.#initialized) return;
    this.#initialized = true;
    await this.#load();

    try {
      ChromeUtils.registerWindowActor("ZenithBoosts", {
        parent: {
          esModuleURI: "resource://zenith/mods/ZenithBoostsParent.sys.mjs",
        },
        child: {
          esModuleURI: "resource://zenith/mods/ZenithBoostsChild.sys.mjs",
          events: {
            DOMContentLoaded: {},
          },
        },
        matches: ["http://*/*", "https://*/*"],
        allFrames: false,
      });
    } catch {
      // Already registered
    }
  }

  async #load() {
    if (this.#boosts) return this.#boosts;
    this.#boosts = new Map();
    try {
      if (await IOUtils.exists(this.dataFile)) {
        const raw = await IOUtils.readJSON(this.dataFile);
        if (raw && typeof raw === "object") {
          for (const [k, v] of Object.entries(raw)) {
            const host = normalizeHost(k);
            if (host) this.#boosts.set(host, normalizeBoost(host, v));
          }
        }
      }
    } catch (err) {
      console.error("[ZenithBoosts] failed loading boosts:", err);
    }
    return this.#boosts;
  }

  async #save() {
    const obj = {};
    for (const [host, boost] of (this.#boosts || new Map()).entries()) {
      obj[host] = boost;
    }
    await IOUtils.writeJSON(this.dataFile, obj);
  }

  registerActor(actor) {
    this.#actors.add(actor);
  }

  unregisterActor(actor) {
    this.#actors.delete(actor);
  }

  subscribe(callback) {
    this.#listeners.add(callback);
    return () => this.#listeners.delete(callback);
  }

  #notify(host) {
    for (const cb of this.#listeners) {
      try {
        cb(host);
      } catch {}
    }
  }

  async getBoost(rawHost) {
    await this.#load();
    const host = normalizeHost(rawHost);
    if (!host) return null;
    const found = this.#boosts.get(host);
    return found ? structuredClone(found) : null;
  }

  async getAllBoosts() {
    await this.#load();
    return Array.from(this.#boosts.values()).map(b => structuredClone(b));
  }

  async saveBoost(rawHost, partial, { runJsNow = false } = {}) {
    await this.#load();
    const host = normalizeHost(rawHost);
    if (!host) return null;
    const prev = this.#boosts.get(host) || normalizeBoost(host);
    const next = normalizeBoost(host, {
      ...prev,
      ...partial,
      colorFilter: {
        ...prev.colorFilter,
        ...(partial.colorFilter || {}),
      },
    });
    this.#boosts.set(host, next);
    await this.#save();
    this.#broadcastHost(host, next, runJsNow);
    this.#notify(host);
    return structuredClone(next);
  }

  async addZappedSelector(rawHost, selector) {
    const host = normalizeHost(rawHost);
    const clean = String(selector || "").trim();
    if (!host || !clean) return null;
    const current = (await this.getBoost(host)) || normalizeBoost(host);
    if (!current.zappedSelectors.includes(clean)) {
      current.zappedSelectors.push(clean);
    }
    return await this.saveBoost(host, { enabled: true, zappedSelectors: current.zappedSelectors });
  }

  async deleteBoost(rawHost) {
    await this.#load();
    const host = normalizeHost(rawHost);
    if (!host) return;
    this.#boosts.delete(host);
    await this.#save();
    this.#broadcastHost(host, null, false);
    this.#notify(host);
  }

  #broadcastHost(host, boost, runJsNow) {
    for (const actor of this.#actors) {
      try {
        const actorHost = normalizeHost(actor.browsingContext?.currentWindowGlobal?.documentURI?.host);
        if (actorHost === host) {
          actor.sendAsyncMessage("ZenithBoosts:Apply", { boost, runJsNow });
        }
      } catch {}
    }
  }

  setZapModeForBrowser(browser, enabled) {
    const actor = browser?.browsingContext?.currentWindowGlobal?.getActor?.("ZenithBoosts");
    if (!actor) return false;
    try {
      actor.sendAsyncMessage("ZenithBoosts:SetZapMode", { enabled: Boolean(enabled) });
      return true;
    } catch {
      return false;
    }
  }
}

export const ZenithBoostsService = new ZenithBoostsManager();
