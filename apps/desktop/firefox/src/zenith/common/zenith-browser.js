/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

(() => {
  // Hide chrome and content until early layout and SessionStore restore settle,
  // matching Zen Browser's zen-before-loaded gate with a failsafe timeout.
  const root = document.documentElement;
  root.setAttribute("zenith-before-loaded", "true");
  const clearBeforeLoaded = () => {
    clearTimeout(beforeLoadedTimer);
    root.removeAttribute("zenith-before-loaded");
  };
  const beforeLoadedTimer = setTimeout(clearBeforeLoaded, 2000);
  window.addEventListener("unload", () => clearTimeout(beforeLoadedTimer), { once: true });

  // SessionStore can paint a restored tab before delayed startup finishes.
  // Cover the content and tab titles until the workspace owner is known.
  if (Services.prefs.getStringPref("zenith.workspaces.list", "").includes('"locked":true')) {
    root.setAttribute("zenith-checking-lock", "true");
  }
  let earlyLayoutLoaded = false;
  let themeEngineLoaded = false;
  let newtabSheetLoaded = false;
  const NEWTAB_SHEET_URI = "chrome://zenith/content/common/zenith-newtab.css";
  const NEWTAB_URIS = new Set(["about:newtab", "about:home"]);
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

    if (e.ctrlKey && e.altKey && !e.shiftKey && !e.metaKey && !e.getModifierState?.("AltGraph")) {
      const key = e.key.toLowerCase();
      if (key === "h" || key === "v" || key === "g") {
        e.preventDefault();
        const layout = key === "h" ? "horizontal" : key === "v" ? "vertical" : "grid";
        const sv = window.ZenithSplitView;
        if (sv?.activeGroup) {
          sv.setLayout(sv.activeGroup, layout);
        } else {
          toggleSplitView();
          if (sv?.activeGroup) sv.setLayout(sv.activeGroup, layout);
        }
        return;
      }
      if (key === "u") {
        e.preventDefault();
        const sv = window.ZenithSplitView;
        if (sv?.activeGroup) sv.unsplitGroup(sv.activeGroup);
        else if (gBrowser?.selectedTab?.splitview) gBrowser.selectedTab.splitview.unsplitTabs?.();
        return;
      }
    }

    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key === ",") {
      e.preventDefault();
      openSettings();
    }
  }

  const searchIconSvg = body =>
    "data:image/svg+xml," +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 24 24">${body}</svg>`
    );

  const SEARCH_DEFAULTS_PREF = "zenith.search.defaultsVersion";
  const SEARCH_DEFAULTS_VERSION = 2;
  const REMOVED_SEARCH_ENGINES = ["Bing", "DuckDuckGo", "Perplexity"];
  const ADDED_SEARCH_ENGINES = [
    {
      name: "Brave",
      url: "https://search.brave.com/search?q={searchTerms}",
      suggestUrl: "https://search.brave.com/api/suggest?q={searchTerms}",
      alias: "@brave",
      icon: searchIconSvg(
        '<rect x="1" y="1" width="22" height="22" rx="5" fill="#fff"/>' +
          '<g transform="translate(12 12) scale(0.76) translate(-12 -12)">' +
          '<path fill="#FB542B" d="M15.68 0l2.096 2.38s1.84-.512 2.709.358c.868.87 1.584 1.638 1.584 1.638l-.562 1.381.715 2.047s-2.104 7.98-2.35 8.955c-.486 1.919-.818 2.66-2.198 3.633-1.38.972-3.884 2.66-4.293 2.916-.409.256-.92.692-1.38.692-.46 0-.97-.436-1.38-.692a185.796 185.796 0 01-4.293-2.916c-1.38-.973-1.712-1.714-2.197-3.633-.247-.975-2.351-8.955-2.351-8.955l.715-2.047-.562-1.381s.716-.768 1.585-1.638c.868-.87 2.708-.358 2.708-.358L8.321 0h7.36zm-3.679 14.936c-.14 0-1.038.317-1.758.69-.72.373-1.242.637-1.409.742-.167.104-.065.301.087.409.152.107 2.194 1.69 2.393 1.866.198.175.489.464.687.464.198 0 .49-.29.688-.464.198-.175 2.24-1.759 2.392-1.866.152-.108.254-.305.087-.41-.167-.104-.689-.368-1.41-.741-.72-.373-1.617-.69-1.757-.69zm0-11.278s-.409.001-1.022.206-1.278.46-1.584.46c-.307 0-2.581-.434-2.581-.434S4.119 7.152 4.119 7.849c0 .697.339.881.68 1.243l2.02 2.149c.192.203.59.511.356 1.066-.235.555-.58 1.26-.196 1.977.384.716 1.042 1.194 1.464 1.115.421-.08 1.412-.598 1.776-.834.364-.237 1.518-1.19 1.518-1.554 0-.365-1.193-1.02-1.413-1.168-.22-.15-1.226-.725-1.247-.95-.02-.227-.012-.293.284-.851.297-.559.831-1.304.742-1.8-.089-.495-.95-.753-1.565-.986-.615-.232-1.799-.671-1.947-.74-.148-.068-.11-.133.339-.175.448-.043 1.719-.212 2.292-.052.573.16 1.552.403 1.632.532.079.13.149.134.067.579-.081.445-.5 2.581-.541 2.96-.04.38-.12.63.288.724.409.094 1.097.256 1.333.256s.924-.162 1.333-.256c.408-.093.329-.344.288-.723-.04-.38-.46-2.516-.541-2.961-.082-.445-.012-.45.067-.579.08-.129 1.059-.372 1.632-.532.573-.16 1.845.009 2.292.052.449.042.487.107.339.175-.148.069-1.332.508-1.947.74-.615.233-1.476.49-1.565.986-.09.496.445 1.241.742 1.8.297.558.304.624.284.85-.02.226-1.026.802-1.247.95-.22.15-1.413.804-1.413 1.169 0 .364 1.154 1.317 1.518 1.554.364.236 1.355.755 1.776.834.422.079 1.08-.4 1.464-1.115.384-.716.039-1.422-.195-1.977-.235-.555.163-.863.355-1.066l2.02-2.149c.341-.362.68-.546.68-1.243 0-.697-2.695-3.96-2.695-3.96s-2.274.436-2.58.436c-.307 0-.972-.256-1.585-.461-.613-.205-1.022-.206-1.022-.206z"/></g>'
      ),
    },
    {
      name: "Yandex",
      url: "https://yandex.com/search/?text={searchTerms}",
      suggestUrl: "https://suggest.yandex.com/suggest-ff.cgi?part={searchTerms}",
      alias: "@yandex",
      icon: searchIconSvg(
        '<circle cx="12" cy="12" r="12" fill="#FC3F1D"/>' +
          '<path fill="#fff" d="M13.5 18.6h-3v-5.3L6.2 5.7h3.3l2.5 5 2.5-5h3.3l-4.3 7.6z"/>'
      ),
    },
  ];

  async function applySearchDefaults() {
    if (Services.prefs.getIntPref(SEARCH_DEFAULTS_PREF, 0) >= SEARCH_DEFAULTS_VERSION) return;
    const { PlacesUtils } = ChromeUtils.importESModule(
      "resource://gre/modules/PlacesUtils.sys.mjs"
    );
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
    for (const { icon, ...formInfo } of ADDED_SEARCH_ENGINES) {
      let engine = SearchService.getEngineByName(formInfo.name);
      if (!engine) {
        engine = await SearchService.addUserEngine(formInfo);
        // Wait for UserSearchEngine's constructor updateFavicon() query to settle
        // so it cannot clear our bundled icon when Places has no favicon.
        await PlacesUtils.favicons
          .getFaviconForPage(Services.io.newURI(new URL(formInfo.url).origin))
          .catch(() => null);
        await Promise.resolve();
      }
      if (icon && engine.changeIcon && !(await engine.getIconURL())) {
        await engine.changeIcon(icon);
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

  function registerNewtabSheet() {
    if (newtabSheetLoaded) return;
    try {
      const sss = Cc["@mozilla.org/content/style-sheet-service;1"].getService(
        Ci.nsIStyleSheetService
      );
      const uri = Services.io.newURI(NEWTAB_SHEET_URI);
      if (!sss.sheetRegistered(uri, sss.USER_SHEET)) {
        sss.loadAndRegisterSheet(uri, sss.USER_SHEET);
      }
      newtabSheetLoaded = true;
    } catch (err) {
      console.error("[zenith] newtab sheet init failed:", err);
    }
  }

  function syncNewtabTransparency(browser = window.gBrowser?.selectedBrowser) {
    if (!browser) return;
    const isNewtab = NEWTAB_URIS.has(browser.currentURI?.spec);
    if (isNewtab) {
      browser.setAttribute("transparent", "true");
      browser.setAttribute("zenith-newtab-transparent", "true");
    } else if (browser.hasAttribute("zenith-newtab-transparent")) {
      browser.removeAttribute("zenith-newtab-transparent");
      browser.removeAttribute("transparent");
    }
  }

  function initEarlyLayout() {
    registerNewtabSheet();
    if (!themeEngineLoaded) {
      try {
        Services.scriptloader.loadSubScript("chrome://zenith/content/theme/zenith-theme-engine.js", window);
        themeEngineLoaded = true;
      } catch (err) {
        console.error("[zenith] theme engine init failed:", err);
      }
    }
    if (earlyLayoutLoaded) return;
    const sidebarContainer = document.getElementById("sidebar-container");
    if (
      !sidebarContainer?.querySelector("sidebar-main") ||
      !document.getElementById("vertical-tabs") ||
      !document.getElementById("nav-bar") ||
      !document.getElementById("navigator-toolbox")
    ) {
      return;
    }
    try {
      Services.scriptloader.loadSubScript("chrome://zenith/content/common/zenith-compact-mode.js", window);
    } catch (err) {
      console.error("[zenith] compact mode init failed:", err);
    }
    try {
      Services.scriptloader.loadSubScript("chrome://zenith/content/common/zenith-single-toolbar.js", window);
    } catch (err) {
      console.error("[zenith] single toolbar init failed:", err);
    }
    earlyLayoutLoaded = true;
  }

  function init() {
    if (!window.gBrowser) return;
    window.addEventListener("keydown", onKeyDown, true);
    window.ZenithChrome = { toggleSplitView, openGlance, closeGlance, openSettings };

    const newtabProgressListener = {
      onLocationChange(browser) {
        syncNewtabTransparency(browser);
      },
    };
    const onTabSelectNewtab = () => syncNewtabTransparency();
    gBrowser.tabContainer.addEventListener("TabSelect", onTabSelectNewtab);
    gBrowser.addTabsProgressListener(newtabProgressListener);
    window.addEventListener(
      "unload",
      () => {
        gBrowser.tabContainer.removeEventListener("TabSelect", onTabSelectNewtab);
        gBrowser.removeTabsProgressListener(newtabProgressListener);
      },
      { once: true }
    );
    syncNewtabTransparency();

    if (!earlyLayoutLoaded || !themeEngineLoaded) {
      initEarlyLayout();
    } else {
      window.ZenithCompactMode?.refresh?.();
      window.ZenithSingleToolbar?.refresh?.();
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
      ChromeUtils.importESModule("resource://zenith/downloads/ZenithTorrents.sys.mjs").initTorrents(window);
    } catch (err) {
      console.error("[zenith] torrent initialization failed", err);
    }
    try {
      Services.scriptloader.loadSubScript("chrome://zenith/content/media/zenith-media-header.js", window);
      window.ZenithInitMediaHeader?.();
    } catch (err) {
      console.error("[zenith] media header init failed:", err);
    }
    window.ZenithSingleToolbar?.sync?.();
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

  initEarlyLayout();
  if (!earlyLayoutLoaded) {
    window.addEventListener("DOMContentLoaded", initEarlyLayout, { once: true });
  }

  window.addEventListener("load", async () => {
    try {
      await window.delayedStartupPromise;
      await SessionStore.promiseAllWindowsRestored;
      if (!window.closed) {
        init();
        root.removeAttribute("zenith-checking-lock");
      }
    } finally {
      clearBeforeLoaded();
    }
  }, { once: true });
})();
