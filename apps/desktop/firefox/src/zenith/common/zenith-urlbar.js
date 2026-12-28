/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 * Adapted from Zen Browser's src/zen/urlbar/ZenUrlbarController.mjs (MPL-2.0). */

(() => {
  const XHTML_NS = "http://www.w3.org/1999/xhtml";
  const SVG_NS = "http://www.w3.org/2000/svg";
  const PREF_FLOATING = "zenith.urlbar.floating";
  const PREF_ACRYLIC = "zenith.urlbar.acrylic";

  const urlbar = document.getElementById("urlbar");
  if (!urlbar) return;

  const FLOATING_MIN_HEIGHT = 333;
  const FLOATING_MAX_WIDTH = 750;

  let scrim = document.getElementById("zenith-urlbar-scrim");
  if (!scrim) {
    scrim = document.createElementNS(XHTML_NS, "div");
    scrim.id = "zenith-urlbar-scrim";
    scrim.setAttribute("aria-hidden", "true");
    scrim.addEventListener("mousedown", event => {
      event.preventDefault();
      try {
        window.gURLBar?.view?.close();
        window.gURLBar?.blur();
      } catch {}
      syncState();
    });
    document.getElementById("main-window")?.appendChild(scrim);
  }

  function getMode() {
    return Services.prefs.getStringPref(PREF_FLOATING, "always");
  }

  function shouldFloat() {
    const mode = getMode();
    if (mode === "off") return false;
    if (!urlbar.hasAttribute("open")) return false;
    if (mode === "on-type") {
      return (
        urlbar.hasAttribute("usertyping") ||
        Boolean(window.gURLBar?.valueIsTyped)
      );
    }
    return true;
  }

  // Matches Zen Browser's ZenUIManager.updateTabsToolbar geometry: centered on
  // the window horizontally (via CSS left: 50%; translate: -50% 0) and centered
  // vertically against at least FLOATING_MIN_HEIGHT so the input stays stable.
  function updateGeometry() {
    const width = Math.round(Math.min(window.innerWidth / 1.5, FLOATING_MAX_WIDTH));
    const rect = urlbar.getBoundingClientRect();
    const height = Math.max(FLOATING_MIN_HEIGHT, rect.height || 0);
    const top = Math.max(16, Math.round(window.innerHeight / 2 - height / 2));
    urlbar.style.setProperty("--zen-urlbar-width", `${width}px`);
    urlbar.style.setProperty("--zen-urlbar-top", `${top}px`);
  }

  function syncState() {
    const floating = shouldFloat();
    if (floating) {
      urlbar.setAttribute("zenith-floating", "true");
      urlbar.setAttribute("zen-floating-urlbar", "true");
      updateGeometry();
      scrim.setAttribute("active", "true");
      if (urlbar.hasAttribute("open") && !urlbar.matches(":popover-open")) {
        window.gURLBar?.updatePopover?.();
      }
      requestAnimationFrame(() => {
        if (shouldFloat()) updateGeometry();
      });
    } else {
      urlbar.removeAttribute("zenith-floating");
      urlbar.removeAttribute("zen-floating-urlbar");
      scrim.removeAttribute("active");
      if (urlbar.hasAttribute("open") && urlbar.matches(":popover-open")) {
        window.gURLBar?.updatePopover?.();
      }
    }

    // Mirror acrylic preference for Zen Mods
    try {
      const acrylic = Services.prefs.getBoolPref(PREF_ACRYLIC, true);
      if (Services.prefs.getBoolPref("zen.theme.acrylic-urlbar", true) !== acrylic) {
        Services.prefs.setBoolPref("zen.theme.acrylic-urlbar", acrylic);
      }
    } catch {}
  }

  function copyCurrentUrl() {
    const spec = window.gBrowser?.selectedBrowser?.currentURI?.spec;
    if (!spec) return false;
    try {
      const clipboard = Cc["@mozilla.org/widget/clipboardhelper;1"].getService(
        Ci.nsIClipboardHelper
      );
      clipboard.copyString(spec);
      const btn = document.getElementById("zenith-copy-url-btn");
      if (btn) {
        btn.setAttribute("copied", "true");
        btn.setAttribute("title", "Copied URL");
        setTimeout(() => {
          btn.removeAttribute("copied");
          btn.setAttribute("title", "Copy current URL");
        }, 1200);
      }
      return true;
    } catch {
      return false;
    }
  }

  function ensureCopyButton() {
    const box = document.getElementById("page-action-buttons");
    if (!box || document.getElementById("zenith-copy-url-btn")) return;

    const btn = document.createElementNS(XHTML_NS, "button");
    btn.id = "zenith-copy-url-btn";
    btn.type = "button";
    btn.title = "Copy current URL";
    btn.setAttribute("aria-label", "Copy current URL");
    btn.style.appearance = "none";
    btn.style.border = "none";
    btn.style.background = "transparent";
    btn.style.padding = "0";

    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("width", "14");
    svg.setAttribute("height", "14");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.4");
    const r1 = document.createElementNS(SVG_NS, "rect");
    r1.setAttribute("x", "5.5");
    r1.setAttribute("y", "5.5");
    r1.setAttribute("width", "8");
    r1.setAttribute("height", "8");
    r1.setAttribute("rx", "1.5");
    const p1 = document.createElementNS(SVG_NS, "path");
    p1.setAttribute("d", "M3.5 10.5H3A1.5 1.5 0 0 1 1.5 9V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5");
    svg.append(r1, p1);
    btn.appendChild(svg);

    btn.addEventListener("click", event => {
      event.stopPropagation();
      copyCurrentUrl();
    });
    box.prepend(btn);
  }

  const attrObserver = new MutationObserver(syncState);
  attrObserver.observe(urlbar, {
    attributes: true,
    attributeFilter: ["open", "breakout-extend", "usertyping", "focused"],
  });

  window.addEventListener("resize", () => {
    if (urlbar.hasAttribute("zenith-floating")) updateGeometry();
  });

  const prefObserver = { observe: () => syncState() };
  Services.prefs.addObserver(PREF_FLOATING, prefObserver);
  Services.prefs.addObserver(PREF_ACRYLIC, prefObserver);
  window.addEventListener(
    "unload",
    () => {
      attrObserver.disconnect();
      try {
        Services.prefs.removeObserver(PREF_FLOATING, prefObserver);
        Services.prefs.removeObserver(PREF_ACRYLIC, prefObserver);
      } catch {}
    },
    { once: true }
  );

  ensureCopyButton();
  syncState();

  window.ZenithUrlbar = {
    refresh: syncState,
    copyCurrentUrl,
  };
})();
