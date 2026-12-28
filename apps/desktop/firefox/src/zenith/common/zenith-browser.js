/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

(() => {
  // SessionStore can paint a restored tab before delayed startup finishes.
  // Cover the content and tab titles until the workspace owner is known.
  if (Services.prefs.getStringPref("zenith.workspaces.list", "").includes('"locked":true')) {
    document.documentElement.setAttribute("zenith-checking-lock", "true");
  }
  let glanceBackdrop = null;
  let glanceBrowser = null;
  let glanceUrlLabel = null;
  let glanceCurrentUrl = "";
  let glanceContainerId = 0;

  function toggleSplitView() {
    if (window.ZenithSplitView) {
      window.ZenithSplitView.toggle();
      return;
    }
    if (!window.gBrowser?.addTabSplitView) return;
    const current = gBrowser.selectedTab;
    if (!current || current.pinned) return;

    if (current.splitview) {
      current.splitview.unsplitTabs?.();
      return;
    }

    const visible = Array.from(gBrowser.visibleTabs || gBrowser.tabs).filter(
      t => !t.hidden && !t.pinned && !t.splitview && t !== current
    );
    const peer =
      visible[0] ||
      gBrowser.addTrustedTab("about:newtab", {
        userContextId: window.ZenithWorkspaces?.containerId,
        inBackground: true,
      });
    gBrowser.addTabSplitView([current, peer]);
  }

  function closeGlance() {
    if (window.ZenithGlance) {
      window.ZenithGlance.close();
      return;
    }
    if (!glanceBackdrop) return;
    glanceBackdrop.hidden = true;
    if (glanceBrowser) {
      try {
        glanceBrowser.remove();
      } catch {}
      glanceBrowser = null;
    }
    glanceCurrentUrl = "";
  }

  function openGlance(url) {
    if (window.ZenithGlance) {
      window.ZenithGlance.open(url);
      return;
    }
    if (!url || !/^https?:\/\//i.test(url)) return;
    ensureGlanceDom();
    glanceCurrentUrl = url;
    glanceContainerId = gBrowser.selectedTab.userContextId;
    glanceUrlLabel.textContent = url;

    if (glanceBrowser) {
      try {
        glanceBrowser.remove();
      } catch {}
    }

    const host = glanceBackdrop.querySelector("#zenith-glance-body");
    const browser = document.createXULElement("browser");
    browser.setAttribute("type", "content");
    if (glanceContainerId) browser.setAttribute("usercontextid", glanceContainerId);
    browser.setAttribute("remote", "true");
    browser.setAttribute("maychangeremoteness", "true");
    browser.setAttribute("disableglobalhistory", "true");
    browser.setAttribute("flex", "1");
    browser.classList.add("zenith-glance-browser");
    host.appendChild(browser);
    glanceBrowser = browser;
    glanceBackdrop.hidden = false;

    try {
      const uri = Services.io.newURI(url);
      browser.loadURI(uri, {
        triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
      });
    } catch (err) {
      console.error("[zenith] glance load failed:", err);
      closeGlance();
    }
  }

  function ensureGlanceDom() {
    if (glanceBackdrop) return;
    const backdrop = document.createElementNS("http://www.w3.org/1999/xhtml", "div");
    backdrop.id = "zenith-glance-backdrop";
    backdrop.hidden = true;
    backdrop.addEventListener("click", e => {
      if (e.target === backdrop) closeGlance();
    });

    const card = document.createElementNS("http://www.w3.org/1999/xhtml", "div");
    card.id = "zenith-glance-card";

    const header = document.createElementNS("http://www.w3.org/1999/xhtml", "div");
    header.id = "zenith-glance-header";

    const urlLabel = document.createElementNS("http://www.w3.org/1999/xhtml", "span");
    urlLabel.id = "zenith-glance-url";
    glanceUrlLabel = urlLabel;

    const actions = document.createElementNS("http://www.w3.org/1999/xhtml", "div");
    actions.id = "zenith-glance-actions";

    const expandBtn = document.createElementNS("http://www.w3.org/1999/xhtml", "button");
    expandBtn.textContent = "Expand to Tab";
    expandBtn.className = "zenith-glance-btn";
    expandBtn.addEventListener("click", () => {
      const url = glanceCurrentUrl;
      closeGlance();
      if (url && window.gBrowser) {
        gBrowser.selectedTab = gBrowser.addTrustedTab(url, {
          userContextId: glanceContainerId,
          inBackground: false,
        });
      }
    });

    const closeBtn = document.createElementNS("http://www.w3.org/1999/xhtml", "button");
    closeBtn.textContent = "Close";
    closeBtn.className = "zenith-glance-btn";
    closeBtn.addEventListener("click", closeGlance);

    actions.append(expandBtn, closeBtn);
    header.append(urlLabel, actions);

    const body = document.createElementNS("http://www.w3.org/1999/xhtml", "div");
    body.id = "zenith-glance-body";

    card.append(header, body);
    backdrop.appendChild(card);
    document.getElementById("main-window")?.appendChild(backdrop);
    glanceBackdrop = backdrop;
  }

  function onKeyDown(e) {
    if (e.key === "Escape" && glanceBackdrop && !glanceBackdrop.hidden) {
      e.preventDefault();
      closeGlance();
      return;
    }

    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      if (e.key.toLowerCase() === "g") {
        const url = gBrowser?.selectedBrowser?.currentURI?.spec;
        if (url && /^https?:\/\//i.test(url)) {
          e.preventDefault();
          openGlance(url);
        }
        return;
      }
    }

    if (e.ctrlKey && e.altKey && !e.shiftKey && e.key.toLowerCase() === "s") {
      e.preventDefault();
      toggleSplitView();
      return;
    }

    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key === ",") {
      e.preventDefault();
      openSettings();
    }
  }

  const SEARCH_DEFAULTS_PREF = "zenith.search.defaultsVersion";
  const SEARCH_DEFAULTS_VERSION = 1;
  const REMOVED_SEARCH_ENGINES = ["Bing", "DuckDuckGo", "Perplexity"];
  const ADDED_SEARCH_ENGINES = [
    {
      name: "Brave",
      url: "https://search.brave.com/search?q={searchTerms}",
      suggestUrl: "https://search.brave.com/api/suggest?q={searchTerms}",
      alias: "@brave",
    },
    {
      name: "Yandex",
      url: "https://yandex.com/search/?text={searchTerms}",
      suggestUrl: "https://suggest.yandex.com/suggest-ff.cgi?part={searchTerms}",
      alias: "@yandex",
    },
  ];

  async function applySearchDefaults() {
    if (Services.prefs.getIntPref(SEARCH_DEFAULTS_PREF, 0) >= SEARCH_DEFAULTS_VERSION) return;
    const { SearchService } = ChromeUtils.importESModule(
      "moz-src:///toolkit/components/search/SearchService.sys.mjs"
    );
    await SearchService.init();
    for (const name of REMOVED_SEARCH_ENGINES) {
      const engine = SearchService.getEngineByName(name);
      if (engine) {
        await SearchService.removeEngine(engine, SearchService.CHANGE_REASON.USER);
      }
    }
    for (const spec of ADDED_SEARCH_ENGINES) {
      if (!SearchService.getEngineByName(spec.name)) {
        await SearchService.addUserEngine(spec);
      }
    }
    Services.prefs.setIntPref(SEARCH_DEFAULTS_PREF, SEARCH_DEFAULTS_VERSION);
  }

  function openSettings(pane) {
    try {
      const { ZenithSettings } = ChromeUtils.importESModule(
        "resource://zenith/settings/ZenithSettings.sys.mjs"
      );
      ZenithSettings.open(pane);
    } catch (err) {
      console.error("[zenith] settings open failed:", err);
    }
  }

  function init() {
    if (!window.gBrowser) return;
    window.addEventListener("keydown", onKeyDown, true);
    window.ZenithChrome = { toggleSplitView, openGlance, closeGlance, openSettings };

    try {
      Services.scriptloader.loadSubScript("chrome://zenith/content/theme/zenith-theme-engine.js", window);
    } catch (err) {
      console.error("[zenith] theme engine init failed:", err);
    }
    try {
      Services.scriptloader.loadSubScript("chrome://zenith/content/common/zenith-compact-mode.js", window);
    } catch (err) {
      console.error("[zenith] compact mode init failed:", err);
    }
    try {
      Services.scriptloader.loadSubScript("chrome://zenith/content/common/zenith-urlbar.js", window);
    } catch (err) {
      console.error("[zenith] urlbar init failed:", err);
    }
    try {
      for (const file of ["zenith-folders", "zenith-tabs", "zenith-split-view", "zenith-glance", "zenith-tab-unloader"]) {
        Services.scriptloader.loadSubScript("chrome://zenith/content/tabs/" + file + ".js", window);
      }
    } catch (err) {
      console.error("[zenith] tabs init failed:", err);
    }
    try {
      Services.scriptloader.loadSubScript("chrome://zenith/content/mods/zenith-mods.js", window);
      Services.scriptloader.loadSubScript("chrome://zenith/content/mods/zenith-boosts.js", window);
    } catch (err) {
      console.error("[zenith] mods/boosts init failed:", err);
    }
    try {
      if (window.toolbar.visible && !PrivateBrowsingUtils.isWindowPrivate(window)) {
        for (const file of ["zenith-workspaces", "zenith-workspace-assets", "zenith-workspace-design",
          "zenith-workspace-ui", "zenith-workspace-motion", "zenith-workspace-sync"]) {
          Services.scriptloader.loadSubScript("chrome://zenith/content/workspaces/" + file + ".js", window);
        }
      }
    } catch (err) {
      console.error("[zenith] workspace init failed:", err);
    }
    try {
      Services.scriptloader.loadSubScript("chrome://zenith/content/media/zenith-media-header.js", window);
      window.ZenithInitMediaHeader?.();
    } catch (err) {
      console.error("[zenith] media header init failed:", err);
    }
    try {
      Services.scriptloader.loadSubScript("chrome://zenith/content/updates/zenith-updates.js", window);
      window.ZenithInitUpdates?.();
    } catch (err) {
      console.error("[zenith] updates init failed:", err);
    }
    window.ZenithSearchDefaultsReady = applySearchDefaults().catch(err => {
      console.error("[zenith] search defaults failed:", err);
    });
    try {
      Services.scriptloader.loadSubScript("chrome://zenith/content/welcome/zenith-welcome-copy.js", window);
      Services.scriptloader.loadSubScript("chrome://zenith/content/welcome/zenith-welcome.js", window);
      window.ZenithWelcome?.maybeStartFirstRun?.();
    } catch (err) {
      console.error("[zenith] welcome init failed:", err);
    }
  }

  window.addEventListener("load", async () => {
    await window.delayedStartupPromise;
    await SessionStore.promiseAllWindowsRestored;
    if (!window.closed) {
      init();
      document.documentElement.removeAttribute("zenith-checking-lock");
    }
  }, { once: true });
})();
