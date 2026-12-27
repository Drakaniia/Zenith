/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 * Adapted from Zen Browser's src/zen/boosts/ZenBoostsEditor.mjs (MPL-2.0). */

(() => {
  if (!window.gBrowser) return;

  const XHTML_NS = "http://www.w3.org/1999/xhtml";
  const SVG_NS = "http://www.w3.org/2000/svg";

  const { ZenithBoostsService } = ChromeUtils.importESModule(
    "resource://zenith/mods/ZenithBoostsService.sys.mjs"
  );

  ZenithBoostsService.init().catch(err => console.error("[zenith] boosts init failed:", err));

  let button = null;
  let panel = null;
  let zapActive = false;
  let activeTabName = "style";

  function currentHost() {
    try {
      const uri = gBrowser.selectedBrowser?.currentURI;
      if (uri && (uri.schemeIs("http") || uri.schemeIs("https"))) {
        return uri.host.toLowerCase();
      }
    } catch {}
    return "";
  }

  function el(tag, className, text) {
    const node = document.createElementNS(XHTML_NS, tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  async function refreshButton() {
    if (!button) return;
    const host = currentHost();
    if (!host) {
      button.removeAttribute("zenith-boost-active");
      button.setAttribute("tooltiptext", "Per-Site Boosts (Ctrl+Alt+B)");
      return;
    }
    const boost = await ZenithBoostsService.getBoost(host);
    const active = Boolean(boost && boost.enabled);
    if (active) {
      button.setAttribute("zenith-boost-active", "true");
      button.setAttribute("tooltiptext", `Boost active on ${host} (Ctrl+Alt+B)`);
    } else {
      button.removeAttribute("zenith-boost-active");
      button.setAttribute("tooltiptext", `Boost ${host} (Ctrl+Alt+B)`);
    }
  }

  function ensureToolbarButton() {
    const target =
      document.getElementById("nav-bar-customization-target") ||
      document.getElementById("nav-bar");
    if (!target || document.getElementById("zenith-boosts-button")) return;

    const btn = document.createXULElement("toolbarbutton");
    btn.id = "zenith-boosts-button";
    btn.className = "toolbarbutton-1 chromeclass-toolbar-additional";
    btn.setAttribute("label", "Boosts");
    btn.setAttribute("tooltiptext", "Per-Site Boosts (Ctrl+Alt+B)");

    const wrap = el("span", "zenith-boosts-icon");
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("width", "15");
    svg.setAttribute("height", "15");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.4");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", "M9 1.5L3.5 9h4.5l-1 5.5L12.5 7H8l1-5.5z");
    svg.appendChild(path);
    wrap.appendChild(svg);
    btn.appendChild(wrap);

    btn.addEventListener("command", () => openPanel(btn));

    const anchor =
      document.getElementById("zenith-compact-toggle") ||
      document.getElementById("zenith-media-button") ||
      document.getElementById("downloads-button");
    if (anchor && anchor.parentElement === target) {
      target.insertBefore(btn, anchor);
    } else {
      target.appendChild(btn);
    }
    button = btn;
  }

  function ensurePanel() {
    if (panel) return panel;
    panel = document.createXULElement("panel");
    panel.id = "zenith-boosts-panel";
    panel.setAttribute("type", "arrow");
    panel.setAttribute("orient", "vertical");
    panel.addEventListener("popuphidden", event => {
      if (event.target === panel) {
        if (zapActive) {
          zapActive = false;
          ZenithBoostsService.setZapModeForBrowser(gBrowser.selectedBrowser, false);
        }
        panel.replaceChildren();
      }
    });
    document.getElementById("mainPopupSet")?.appendChild(panel);
    return panel;
  }

  async function renderPanel(host) {
    const p = ensurePanel();
    p.replaceChildren();

    const container = el("div", "zb-panel");
    const header = el("div", "zb-header");
    const titleWrap = el("div", "zb-title-wrap");
    titleWrap.append(el("span", "zb-title", "Site Boost"), el("span", "zb-host", host || "Open an http(s) site"));

    if (!host) {
      header.append(titleWrap);
      container.append(header, el("p", "", "Navigate to a website to customize CSS, JS, colors, fonts, or zap elements."));
      p.appendChild(container);
      return;
    }

    let boost = (await ZenithBoostsService.getBoost(host)) || {
      host,
      enabled: true,
      css: "",
      js: "",
      jsEnabled: false,
      fontFamily: "",
      fontSizePct: 100,
      colorFilter: { brightness: 100, contrast: 100, saturate: 100, hueRotate: 0, invert: false },
      zappedSelectors: [],
    };

    const enabledToggle = el("input");
    enabledToggle.type = "checkbox";
    enabledToggle.checked = boost.enabled;
    enabledToggle.title = "Enable boost on this site";
    enabledToggle.addEventListener("change", async () => {
      boost = await ZenithBoostsService.saveBoost(host, { enabled: enabledToggle.checked });
      refreshButton();
    });
    const toggleLabel = el("label", "zb-check");
    toggleLabel.append(enabledToggle, "Active");
    header.append(titleWrap, toggleLabel);

    const tabs = el("div", "zb-tabs");
    const sections = {};
    for (const [key, label] of [
      ["style", "Look & Zap"],
      ["css", "CSS"],
      ["js", "JS"],
    ]) {
      const tabBtn = el("button", "zb-tab", label);
      tabBtn.type = "button";
      tabBtn.dataset.tab = key;
      tabBtn.setAttribute("aria-selected", String(activeTabName === key));
      tabBtn.addEventListener("click", () => {
        activeTabName = key;
        for (const btn of tabs.children) {
          btn.setAttribute("aria-selected", String(btn.dataset.tab === key));
        }
        for (const [sKey, sEl] of Object.entries(sections)) {
          sEl.hidden = sKey !== key;
        }
      });
      tabs.appendChild(tabBtn);
    }

    // 1. Look & Zap section
    const styleSec = el("div", "zb-section");
    styleSec.hidden = activeTabName !== "style";
    sections.style = styleSec;

    const fontSelect = el("select", "zb-select");
    for (const [val, label] of [
      ["", "Default site font"],
      ['"Segoe UI Variable", system-ui, sans-serif', "System Sans"],
      ["Georgia, Cambria, serif", "Editorial Serif"],
      ['"Cascadia Code", Consolas, monospace', "Monospace"],
    ]) {
      const opt = el("option", "", label);
      opt.value = val;
      opt.selected = boost.fontFamily === val;
      fontSelect.appendChild(opt);
    }
    fontSelect.addEventListener("change", async () => {
      boost = await ZenithBoostsService.saveBoost(host, { enabled: true, fontFamily: fontSelect.value });
      refreshButton();
    });

    const mkSlider = (label, value, min, max, unit, onChange) => {
      const row = el("div", "zb-slider-row");
      const valSpan = el("span", "", `${value}${unit}`);
      const input = el("input");
      input.type = "range";
      input.min = String(min);
      input.max = String(max);
      input.value = String(value);
      input.addEventListener("input", () => {
        valSpan.textContent = `${input.value}${unit}`;
        onChange(Number(input.value));
      });
      row.append(el("span", "", label), input, valSpan);
      return row;
    };

    const saveFilter = async patch => {
      boost = await ZenithBoostsService.saveBoost(host, {
        enabled: true,
        colorFilter: { ...boost.colorFilter, ...patch },
      });
      refreshButton();
    };

    const invertCheck = el("input");
    invertCheck.type = "checkbox";
    invertCheck.checked = boost.colorFilter.invert;
    invertCheck.addEventListener("change", () => saveFilter({ invert: invertCheck.checked }));
    const invertRow = el("label", "zb-check");
    invertRow.append(invertCheck, "Smart Dark Invert");

    const zapRow = el("div", "zb-row");
    const zapBtn = el("button", "zb-btn" + (zapActive ? " zb-btn-active" : ""), zapActive ? "Stop Zapper (Esc)" : "Zap Page Elements");
    zapBtn.type = "button";
    zapBtn.addEventListener("click", () => {
      zapActive = !zapActive;
      ZenithBoostsService.setZapModeForBrowser(gBrowser.selectedBrowser, zapActive);
      if (zapActive) {
        p.hidePopup();
      }
    });
    const clearZapBtn = el(
      "button",
      "zb-btn",
      `Clear Zaps (${boost.zappedSelectors.length})`
    );
    clearZapBtn.type = "button";
    clearZapBtn.disabled = boost.zappedSelectors.length === 0;
    clearZapBtn.addEventListener("click", async () => {
      boost = await ZenithBoostsService.saveBoost(host, { zappedSelectors: [] });
      clearZapBtn.textContent = "Clear Zaps (0)";
      clearZapBtn.disabled = true;
    });
    zapRow.append(zapBtn, clearZapBtn);

    styleSec.append(
      fontSelect,
      mkSlider("Font size", boost.fontSizePct, 75, 160, "%", async v => {
        boost = await ZenithBoostsService.saveBoost(host, { enabled: true, fontSizePct: v });
      }),
      mkSlider("Brightness", boost.colorFilter.brightness, 50, 160, "%", v => saveFilter({ brightness: v })),
      mkSlider("Contrast", boost.colorFilter.contrast, 50, 160, "%", v => saveFilter({ contrast: v })),
      mkSlider("Saturation", boost.colorFilter.saturate, 0, 200, "%", v => saveFilter({ saturate: v })),
      mkSlider("Hue", boost.colorFilter.hueRotate, 0, 360, "°", v => saveFilter({ hueRotate: v })),
      invertRow,
      zapRow
    );

    // 2. Live CSS section
    const cssSec = el("div", "zb-section");
    cssSec.hidden = activeTabName !== "css";
    sections.css = cssSec;
    const cssArea = el("textarea", "zb-code");
    cssArea.placeholder = "/* Custom CSS injected live on this domain */\nbody { }";
    cssArea.value = boost.css || "";
    let cssTimer = null;
    cssArea.addEventListener("input", () => {
      clearTimeout(cssTimer);
      cssTimer = setTimeout(async () => {
        boost = await ZenithBoostsService.saveBoost(host, { enabled: true, css: cssArea.value });
        refreshButton();
      }, 220);
    });
    cssSec.append(cssArea);

    // 3. Opt-in Sandboxed JS section
    const jsSec = el("div", "zb-section");
    jsSec.hidden = activeTabName !== "js";
    sections.js = jsSec;

    const warn = el(
      "div",
      "zb-warning",
      "Custom JS runs in a page-level sandbox on this domain. Only enable scripts you wrote or trust."
    );
    const jsOptIn = el("input");
    jsOptIn.type = "checkbox";
    jsOptIn.checked = boost.jsEnabled;
    const jsOptLabel = el("label", "zb-check");
    jsOptLabel.append(jsOptIn, "Enable custom JS for this site");

    const jsArea = el("textarea", "zb-code");
    jsArea.placeholder = "// Custom JS (opt-in required above)";
    jsArea.value = boost.js || "";
    jsArea.disabled = !boost.jsEnabled;

    const jsRunBtn = el("button", "zb-btn zb-btn-primary", "Save & Run JS");
    jsRunBtn.type = "button";
    jsRunBtn.disabled = !boost.jsEnabled;

    jsOptIn.addEventListener("change", async () => {
      jsArea.disabled = !jsOptIn.checked;
      jsRunBtn.disabled = !jsOptIn.checked;
      boost = await ZenithBoostsService.saveBoost(host, {
        enabled: true,
        jsEnabled: jsOptIn.checked,
        js: jsArea.value,
      });
    });

    jsRunBtn.addEventListener("click", async () => {
      boost = await ZenithBoostsService.saveBoost(
        host,
        { enabled: true, jsEnabled: jsOptIn.checked, js: jsArea.value },
        { runJsNow: true }
      );
      refreshButton();
    });

    jsSec.append(warn, jsOptLabel, jsArea, jsRunBtn);

    // Footer
    const footer = el("div", "zb-footer");
    const resetBtn = el("button", "zb-btn", "Reset Site Boost");
    resetBtn.type = "button";
    resetBtn.addEventListener("click", async () => {
      await ZenithBoostsService.deleteBoost(host);
      refreshButton();
      p.hidePopup();
    });
    const doneBtn = el("button", "zb-btn zb-btn-primary", "Done");
    doneBtn.type = "button";
    doneBtn.addEventListener("click", () => p.hidePopup());
    footer.append(resetBtn, doneBtn);

    container.append(header, tabs, styleSec, cssSec, jsSec, footer);
    p.appendChild(container);
  }

  async function openPanel(anchor = button) {
    const p = ensurePanel();
    if (p.state === "open") {
      p.hidePopup();
      return;
    }
    await renderPanel(currentHost());
    p.openPopup(anchor || document.getElementById("urlbar"), "bottomright topright", 0, 4, false, false);
  }

  window.addEventListener(
    "keydown",
    event => {
      if (event.ctrlKey && event.altKey && !event.shiftKey && !event.metaKey) {
        if (event.key.toLowerCase() === "b") {
          event.preventDefault();
          openPanel(button);
        }
      }
    },
    true
  );

  const progressListener = {
    onLocationChange: () => {
      refreshButton();
    },
  };
  gBrowser.addProgressListener(progressListener);
  gBrowser.tabContainer.addEventListener("TabSelect", () => refreshButton());
  const unsubscribe = ZenithBoostsService.subscribe(() => refreshButton());
  window.addEventListener(
    "unload",
    () => {
      unsubscribe?.();
      try {
        gBrowser.removeProgressListener(progressListener);
      } catch {}
    },
    { once: true }
  );

  ensureToolbarButton();
  refreshButton();

  window.ZenithBoosts = {
    service: ZenithBoostsService,
    openPanel,
    refresh: refreshButton,
  };
})();
