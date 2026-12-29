/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

(() => {
  const XHTML_NS = "http://www.w3.org/1999/xhtml";
  const SVG_NS = "http://www.w3.org/2000/svg";

  const PREF_SINGLE_TOOLBAR = "zenith.layout.singleToolbar";
  const PREF_MIRROR_SINGLE = "zen.view.use-single-toolbar";
  const PREF_COMPACT = "zenith.compact.enabled";
  const PREF_SIDEBAR_REVAMP = "sidebar.revamp";
  const PREF_VERTICAL_TABS = "sidebar.verticalTabs";

  function enforceVerticalTabs() {
    try {
      if (!Services.prefs.getBoolPref(PREF_SIDEBAR_REVAMP, true)) {
        Services.prefs.setBoolPref(PREF_SIDEBAR_REVAMP, true);
      }
      if (!Services.prefs.getBoolPref(PREF_VERTICAL_TABS, true)) {
        Services.prefs.setBoolPref(PREF_VERTICAL_TABS, true);
      }
    } catch {}
    for (const id of [
      "sidebar-context-menu-enable-vertical-tabs",
      "toolbar-context-toggle-vertical-tabs",
    ]) {
      const item = document.getElementById(id);
      if (item) item.hidden = true;
    }
  }

  const root = document.documentElement;
  const sidebarContainer = document.getElementById("sidebar-container");
  const sidebarMain = sidebarContainer?.querySelector("sidebar-main");
  const strip = document.getElementById("vertical-tabs");
  const mainWindow = document.getElementById("main-window");
  const navBar = document.getElementById("nav-bar");
  const toolbox = document.getElementById("navigator-toolbox");

  if (!sidebarMain || !strip || !navBar || !toolbox) return;

  /** @type {Map<Element, Comment>} */
  const anchors = new Map();
  let sidebarHidden = false;
  let toolbarShown = false;
  let applied = false;
  let mutationTimer = null;
  let navObserver = null;

  function setBoolAttr(el, name, enabled) {
    if (!el) return;
    if (enabled) el.setAttribute(name, "true");
    else el.removeAttribute(name);
  }

  function makeEl(tag, id, className) {
    const el = document.createElementNS(XHTML_NS, tag);
    if (id) el.id = id;
    if (className) el.className = className;
    return el;
  }

  function hideBuiltInSidebarButtons() {
    if (sidebarMain._zenithButtonsHidden || !sidebarMain.shadowRoot) return;
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(
        ".buttons-wrapper, #sidebar-tools-and-extensions-splitter { display: none !important; }"
      );
      sidebarMain.shadowRoot.adoptedStyleSheets = [
        ...sidebarMain.shadowRoot.adoptedStyleSheets,
        sheet,
      ];
      sidebarMain._zenithButtonsHidden = true;
    } catch {}
  }

  function createSidebarToggleButton() {
    let btn = document.getElementById("zenith-sidebar-toggle-btn");
    if (btn) return btn;
    btn = document.createXULElement("toolbarbutton");
    btn.id = "zenith-sidebar-toggle-btn";
    btn.className = "toolbarbutton-1 chromeclass-toolbar-additional";
    btn.setAttribute("label", "Toggle Sidebar");
    btn.setAttribute("tooltiptext", "Toggle Sidebar (Ctrl+Alt+S)");

    const wrap = makeEl("span", "", "zenith-st-icon");
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("width", "15");
    svg.setAttribute("height", "15");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.4");
    const rect = document.createElementNS(SVG_NS, "rect");
    rect.setAttribute("x", "2");
    rect.setAttribute("y", "2.5");
    rect.setAttribute("width", "12");
    rect.setAttribute("height", "11");
    rect.setAttribute("rx", "2");
    const divider = document.createElementNS(SVG_NS, "line");
    divider.setAttribute("x1", "6");
    divider.setAttribute("y1", "2.5");
    divider.setAttribute("x2", "6");
    divider.setAttribute("y2", "13.5");
    svg.append(rect, divider);
    wrap.appendChild(svg);
    btn.appendChild(wrap);
    btn.addEventListener("command", () => toggleSidebar());
    return btn;
  }

  // Create persistent single-toolbar XUL <toolbar mode="icons"> hosts so Firefox
  // keeps #popoverAllowed=true on #urlbar and icon-only toolbarbutton styling.
  function makeToolbar(id) {
    const tb = document.createXULElement("toolbar");
    tb.id = id;
    tb.className = "browser-toolbar zenith-sidebar-toolbar";
    tb.setAttribute("mode", "icons");
    tb.setAttribute("slot", "tabstrip");
    return tb;
  }

  const navRow = makeToolbar("zenith-sidebar-nav");
  const navLeft = makeEl("div", "zenith-sidebar-nav-left", "zenith-sidebar-nav-group");
  const navRight = makeEl("div", "zenith-sidebar-nav-right", "zenith-sidebar-nav-group");
  const sidebarToggleBtn = createSidebarToggleButton();
  navRight.appendChild(sidebarToggleBtn);
  navRow.append(navLeft, navRight);

  const urlbarHost = makeToolbar("zenith-sidebar-urlbar");

  const toolsRow = makeToolbar("zenith-sidebar-tools");

  const topbarStrip = makeEl("div", "zenith-topbar-strip");
  topbarStrip.setAttribute("aria-hidden", "false");

  function syncSidebarWidthVar() {
    if (!sidebarContainer) return;
    const w = Math.round(sidebarContainer.getBoundingClientRect().width || 0);
    if (w > 0) {
      root.style.setProperty("--zenith-sidebar-actual-width", `${w}px`);
    }
  }
  const sidebarResizeObserver =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => syncSidebarWidthVar())
      : null;
  if (sidebarResizeObserver && sidebarContainer) {
    sidebarResizeObserver.observe(sidebarContainer);
  }

  const headerNode = sidebarMain.querySelector(".zw-header");
  const footerNode = sidebarMain.querySelector(".zw-footer");
  sidebarMain.insertBefore(navRow, headerNode || strip);
  sidebarMain.insertBefore(urlbarHost, headerNode || strip);
  sidebarMain.insertBefore(toolsRow, footerNode || null);
  (mainWindow || document.body).appendChild(topbarStrip);

  const MOVE_PLAN = [
    { selector: "#back-button", target: navLeft },
    { selector: "#forward-button", target: navLeft },
    { selector: "#stop-reload-button", target: navLeft },
    { selector: "#unified-extensions-button", target: navRight, before: sidebarToggleBtn },
    { selector: "#PanelUI-button", target: navRight, before: sidebarToggleBtn },
    { selector: "#urlbar-container", target: urlbarHost },
    { selector: "#downloads-button", target: toolsRow },
    { selector: "#zenith-media-button", target: toolsRow },
    { selector: "#zenith-boosts-button", target: toolsRow },
    { selector: "#zenith-compact-toggle", target: toolsRow },
    { selector: "#nav-bar > .titlebar-buttonbox-container", target: topbarStrip },
  ];

  function moveIn(entry) {
    const el = document.querySelector(entry.selector);
    if (!el || el.parentElement === entry.target) return;
    if (!anchors.has(el) && el.parentElement) {
      const marker = document.createComment(`zenith-slot:${el.id || el.className}`);
      el.parentElement.insertBefore(marker, el);
      anchors.set(el, marker);
    }
    if (entry.before && entry.before.parentElement === entry.target) {
      entry.target.insertBefore(el, entry.before);
    } else {
      entry.target.appendChild(el);
    }
  }

  function restoreAll() {
    for (const [el, marker] of anchors.entries()) {
      if (marker.parentElement) {
        marker.parentElement.insertBefore(el, marker);
        marker.remove();
      }
    }
    anchors.clear();
  }

  function ensureSidebarExpanded() {
    if (!sidebarContainer || !sidebarMain) return;
    sidebarContainer.hidden = false;
    sidebarMain.setAttribute("expanded", "");
    window.gBrowser?.tabContainer?.setAttribute("expanded", "");
    try {
      if (window.SidebarController?._state) {
        window.SidebarController._state.userLauncherVisible = true;
        window.SidebarController._state.launcherExpanded = true;
      }
    } catch {}
    window.ZenithCompactMode?.refresh?.();
  }

  function isEnabled() {
    return Services.prefs.getBoolPref(PREF_SINGLE_TOOLBAR, true);
  }

  function syncLateButtons() {
    if (!applied) return;
    for (const entry of MOVE_PLAN) {
      moveIn(entry);
    }
  }

  function startNavObserver() {
    if (navObserver) return;
    const target = document.getElementById("nav-bar-customization-target") || navBar;
    navObserver = new MutationObserver(() => {
      if (!applied) return;
      clearTimeout(mutationTimer);
      mutationTimer = setTimeout(syncLateButtons, 50);
    });
    navObserver.observe(target, { childList: true });
  }

  function stopNavObserver() {
    navObserver?.disconnect();
    navObserver = null;
    clearTimeout(mutationTimer);
  }

  function applyState() {
    enforceVerticalTabs();
    const enabled = isEnabled();
    setBoolAttr(root, "zenith-single-toolbar", enabled);
    setBoolAttr(root, "zen-single-toolbar", enabled);

    try {
      if (Services.prefs.getBoolPref(PREF_MIRROR_SINGLE, true) !== enabled) {
        Services.prefs.setBoolPref(PREF_MIRROR_SINGLE, enabled);
      }
    } catch {}

    if (enabled) {
      hideBuiltInSidebarButtons();
      ensureSidebarExpanded();
      for (const entry of MOVE_PLAN) {
        moveIn(entry);
      }
      applied = true;
      startNavObserver();
      startExpandedGuard();
      bindDownloadsIntercept();
      bindExtensionsIntercept();
      wrapSidebarController();
      setBoolAttr(root, "zenith-sidebar-hidden", sidebarHidden);
      setBoolAttr(root, "zenith-toolbar-shown", toolbarShown);
    } else {
      applied = false;
      stopNavObserver();
      stopExpandedGuard();
      sidebarHidden = false;
      toolbarShown = false;
      setBoolAttr(root, "zenith-sidebar-hidden", false);
      setBoolAttr(root, "zenith-toolbar-shown", false);
      restoreAll();
    }

    sidebarToggleBtn.setAttribute("aria-pressed", String(sidebarHidden));
    window.ZenithUrlbar?.refresh?.();
    window.ZenithCompactMode?.refresh?.();
  }

  let expandedGuard = null;
  function startExpandedGuard() {
    if (expandedGuard || !sidebarMain) return;
    expandedGuard = new MutationObserver(() => {
      if (!applied) return;
      if (!sidebarMain.hasAttribute("expanded") || sidebarContainer?.hidden) {
        ensureSidebarExpanded();
      }
    });
    expandedGuard.observe(sidebarMain, {
      attributes: true,
      attributeFilter: ["expanded"],
    });
    if (sidebarContainer) {
      expandedGuard.observe(sidebarContainer, {
        attributes: true,
        attributeFilter: ["hidden"],
      });
    }
  }

  function stopExpandedGuard() {
    expandedGuard?.disconnect();
    expandedGuard = null;
  }

  let downloadsBound = false;
  function bindDownloadsIntercept() {
    if (downloadsBound) return;
    const dlBtn = document.getElementById("downloads-button");
    if (!dlBtn) return;
    const openDownloadsPage = event => {
      if (!applied || event.button > 1) return;
      if (event.type === "mousedown" && event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      window.BrowserCommands?.downloadsUI?.();
    };
    dlBtn.addEventListener("mousedown", openDownloadsPage, true);
    dlBtn.addEventListener("command", openDownloadsPage, true);
    downloadsBound = true;
  }

  let extensionsBound = false;
  function bindExtensionsIntercept() {
    if (extensionsBound) return;
    const extBtn = document.getElementById("unified-extensions-button");
    if (!extBtn) return;
    // navigator-toolbox.js only delegates mousedown/keypress inside #navigator-toolbox
    // and #widget-overflow, so re-bind them while the button lives in the sidebar.
    const onExtensionsEvent = event => {
      if (!applied || !extBtn.closest("#sidebar-container")) return;
      window.gUnifiedExtensions?.togglePanel?.(event);
    };
    extBtn.addEventListener("mousedown", onExtensionsEvent);
    extBtn.addEventListener("keypress", onExtensionsEvent, { capture: true });
    extensionsBound = true;
  }

  function wrapSidebarController() {
    const sc = window.SidebarController;
    if (!sc || typeof sc.handleToolbarButtonClick !== "function" || sc.handleToolbarButtonClick.__zenithWrapped) {
      return;
    }
    const orig = sc.handleToolbarButtonClick.bind(sc);
    const wrapped = function (...args) {
      if (isEnabled()) {
        toggleSidebar();
        return Promise.resolve();
      }
      return orig(...args);
    };
    wrapped.__zenithWrapped = true;
    sc.handleToolbarButtonClick = wrapped;
  }

  function toggleSidebar() {
    if (!isEnabled()) {
      window.SidebarController?.handleToolbarButtonClick?.();
      return;
    }
    if (Services.prefs.getBoolPref(PREF_COMPACT, true)) {
      const showing = sidebarContainer?.hasAttribute("zenith-user-show");
      setBoolAttr(sidebarContainer, "zenith-user-show", !showing);
      return;
    }
    sidebarHidden = !sidebarHidden;
    setBoolAttr(root, "zenith-sidebar-hidden", sidebarHidden);
    if (!sidebarHidden) {
      ensureSidebarExpanded();
      setBoolAttr(sidebarContainer, "zenith-has-hover", false);
    }
    sidebarToggleBtn.setAttribute("aria-pressed", String(sidebarHidden));
    window.ZenithCompactMode?.refresh?.();
  }

  function toggleToolbar() {
    if (!isEnabled()) {
      if (Services.prefs.getBoolPref(PREF_COMPACT, true)) {
        const showing = toolbox.hasAttribute("zenith-user-show");
        setBoolAttr(toolbox, "zenith-user-show", !showing);
      }
      return;
    }
    toolbarShown = !toolbarShown;
    setBoolAttr(root, "zenith-toolbar-shown", toolbarShown);
    setBoolAttr(toolbox, "zenith-user-show", toolbarShown);
  }

  function onKeyDown(event) {
    if (
      !event.ctrlKey ||
      !event.altKey ||
      event.shiftKey ||
      event.metaKey ||
      event.getModifierState?.("AltGraph")
    ) {
      return;
    }
    const key = event.key.toLowerCase();
    if (key === "s") {
      event.preventDefault();
      event.stopPropagation();
      toggleSidebar();
    } else if (key === "t") {
      event.preventDefault();
      event.stopPropagation();
      toggleToolbar();
    }
  }

  const prefObserver = { observe: () => applyState() };
  const verticalTabsObserver = { observe: () => enforceVerticalTabs() };
  Services.prefs.addObserver(PREF_SINGLE_TOOLBAR, prefObserver);
  Services.prefs.addObserver(PREF_VERTICAL_TABS, verticalTabsObserver);
  Services.prefs.addObserver(PREF_SIDEBAR_REVAMP, verticalTabsObserver);
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener(
    "unload",
    () => {
      stopNavObserver();
      stopExpandedGuard();
      sidebarResizeObserver?.disconnect();
      window.removeEventListener("keydown", onKeyDown, true);
      try {
        Services.prefs.removeObserver(PREF_SINGLE_TOOLBAR, prefObserver);
        Services.prefs.removeObserver(PREF_VERTICAL_TABS, verticalTabsObserver);
        Services.prefs.removeObserver(PREF_SIDEBAR_REVAMP, verticalTabsObserver);
      } catch {}
    },
    { once: true }
  );

  applyState();

  window.ZenithSingleToolbar = {
    isEnabled,
    isSidebarHidden: () => sidebarHidden,
    toggleSidebar,
    toggleToolbar,
    sync: syncLateButtons,
    refresh: applyState,
  };
})();
