/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 * Adapted from Zen Browser's src/zen/compact-mode/ZenCompactMode.mjs (MPL-2.0)
 * using pure DOM/CSS edge hover triggers for Artifact Build compatibility. */

(() => {
  const XHTML_NS = "http://www.w3.org/1999/xhtml";
  const SVG_NS = "http://www.w3.org/2000/svg";

  const PREF_COMPACT = "zenith.compact.enabled";
  const PREF_HIDE_SIDEBAR = "zenith.compact.hideSidebar";
  const PREF_HIDE_TOOLBAR = "zenith.compact.hideToolbar";
  const PREF_SHOW_ON_HOVER = "zenith.compact.showOnHover";
  const PREF_HOVER_EXPAND = "zenith.sidebar.hoverExpand";
  const PREF_PINNED_WIDTH = "zenith.sidebar.pinnedWidth";
  const PREF_SIDEBAR_START = "sidebar.position_start";
  const PREF_SINGLE_TOOLBAR = "zenith.layout.singleToolbar";
  const PREF_ROUNDED = "zenith.theme.roundedWebview";
  const PREF_FRAME_GAP = "zenith.theme.frameGap";
  const PREF_CONTENT_RADIUS = "zenith.theme.contentRadius";

  const WATCHED_PREFS = [
    PREF_COMPACT,
    PREF_HIDE_SIDEBAR,
    PREF_HIDE_TOOLBAR,
    PREF_SHOW_ON_HOVER,
    PREF_HOVER_EXPAND,
    PREF_PINNED_WIDTH,
    PREF_SIDEBAR_START,
    PREF_SINGLE_TOOLBAR,
    PREF_ROUNDED,
    PREF_FRAME_GAP,
    PREF_CONTENT_RADIUS,
  ];

  const HIDE_DELAY_MS = 260;

  const root = document.documentElement;
  const sidebarContainer = document.getElementById("sidebar-container");
  const sidebarMain = sidebarContainer?.querySelector("sidebar-main");
  const toolbox = document.getElementById("navigator-toolbox");

  let sidebarHideTimer = null;
  let toolbarHideTimer = null;
  let hoverExpandTimer = null;
  let sidebarOpenPopups = 0;
  let toolbarOpenPopups = 0;
  let wasExpandedBeforeHover = false;
  let expandedObserver = null;
  let widthObserver = null;
  let compactButton = null;

  function setBoolAttr(el, name, enabled) {
    if (!el) return;
    if (enabled) el.setAttribute(name, "true");
    else el.removeAttribute(name);
  }

  function createEdgeTrigger(id) {
    let el = document.getElementById(id);
    if (el) return el;
    el = document.createElementNS(XHTML_NS, "div");
    el.id = id;
    el.className = "zenith-compact-edge";
    el.setAttribute("aria-hidden", "true");
    document.getElementById("main-window")?.appendChild(el);
    return el;
  }

  const sidebarEdge = createEdgeTrigger("zenith-compact-sidebar-edge");
  const toolbarEdge = createEdgeTrigger("zenith-compact-toolbar-edge");

  function setHoverState(target, hovered) {
    if (!target) return;
    setBoolAttr(target, "zenith-has-hover", hovered);
    setBoolAttr(target, "zen-has-hover", hovered);
  }

  function showSidebar() {
    clearTimeout(sidebarHideTimer);
    setHoverState(sidebarContainer, true);
  }

  function scheduleSidebarHide() {
    clearTimeout(sidebarHideTimer);
    sidebarHideTimer = setTimeout(() => {
      const urlbar = document.getElementById("urlbar");
      if (
        sidebarOpenPopups > 0 ||
        sidebarContainer?.matches(":hover") ||
        sidebarEdge.matches(":hover") ||
        sidebarMain?.hasAttribute("zw-editing") ||
        (urlbar && sidebarContainer?.contains(urlbar) && (urlbar.hasAttribute("open") || urlbar.hasAttribute("focused")))
      ) {
        return;
      }
      setHoverState(sidebarContainer, false);
    }, HIDE_DELAY_MS);
  }

  function showToolbar() {
    clearTimeout(toolbarHideTimer);
    setHoverState(toolbox, true);
  }

  function scheduleToolbarHide() {
    clearTimeout(toolbarHideTimer);
    toolbarHideTimer = setTimeout(() => {
      const urlbar = document.getElementById("urlbar");
      if (
        toolbarOpenPopups > 0 ||
        toolbox?.matches(":hover") ||
        toolbarEdge.matches(":hover") ||
        urlbar?.hasAttribute("open") ||
        urlbar?.hasAttribute("focused")
      ) {
        return;
      }
      setHoverState(toolbox, false);
    }, HIDE_DELAY_MS);
  }

  function syncPrefs() {
    const compact = Services.prefs.getBoolPref(PREF_COMPACT, true);
    const hideSidebar = Services.prefs.getBoolPref(PREF_HIDE_SIDEBAR, true);
    const hideToolbar = Services.prefs.getBoolPref(PREF_HIDE_TOOLBAR, true);
    const showOnHover = Services.prefs.getBoolPref(PREF_SHOW_ON_HOVER, true);
    const hoverExpand = Services.prefs.getBoolPref(PREF_HOVER_EXPAND, false);
    const rightSide = !Services.prefs.getBoolPref(PREF_SIDEBAR_START, true);
    const singleToolbar = Services.prefs.getBoolPref(PREF_SINGLE_TOOLBAR, true);
    const rounded = Services.prefs.getBoolPref(PREF_ROUNDED, true);
    const pinnedWidth = Math.max(160, Math.min(460, Services.prefs.getIntPref(PREF_PINNED_WIDTH, 240)));
    const frameGap = Math.max(0, Math.min(20, Services.prefs.getIntPref(PREF_FRAME_GAP, 7)));
    const contentRadius = Math.max(0, Math.min(24, Services.prefs.getIntPref(PREF_CONTENT_RADIUS, 10)));

    setBoolAttr(root, "zenith-compact-mode", compact);
    setBoolAttr(root, "zen-compact-mode", compact);
    setBoolAttr(root, "zenith-compact-hide-sidebar", hideSidebar);
    setBoolAttr(root, "zenith-compact-hide-toolbar", hideToolbar);
    setBoolAttr(root, "zenith-compact-hover", showOnHover);
    setBoolAttr(root, "zenith-hover-expand", hoverExpand);
    setBoolAttr(root, "zenith-right-side", rightSide);
    setBoolAttr(root, "zen-right-side", rightSide);
    setBoolAttr(root, "zenith-single-toolbar", singleToolbar);
    setBoolAttr(root, "zen-single-toolbar", singleToolbar);
    setBoolAttr(root, "zenith-no-padding", !rounded);
    setBoolAttr(root, "zen-no-padding", !rounded);

    // Keep Zen Mod mirror prefs in sync
    try {
      if (Services.prefs.getBoolPref("zen.view.compact.hide-tabbar", true) !== hideSidebar) {
        Services.prefs.setBoolPref("zen.view.compact.hide-tabbar", hideSidebar);
      }
      if (Services.prefs.getBoolPref("zen.view.compact.hide-toolbar", true) !== hideToolbar) {
        Services.prefs.setBoolPref("zen.view.compact.hide-toolbar", hideToolbar);
      }
    } catch {}

    root.style.setProperty("--zenith-sidebar-expanded-width", `${pinnedWidth}px`);
    root.style.setProperty("--sidebar-expanded-launcher-width", `${pinnedWidth}px`);
    root.style.setProperty("--zenith-frame-gap", `${frameGap}px`);
    root.style.setProperty("--zenith-content-radius", `${contentRadius}px`);

    if (!compact) {
      setHoverState(sidebarContainer, false);
      setHoverState(toolbox, false);
    }

    if (compactButton) {
      compactButton.setAttribute("checked", String(compact));
      compactButton.setAttribute("aria-pressed", String(compact));
      compactButton.setAttribute(
        "tooltiptext",
        compact ? "Exit Compact Mode (Ctrl+Alt+C)" : "Enter Compact Mode (Ctrl+Alt+C)"
      );
    }

    window.dispatchEvent(new CustomEvent("ZenithCompactModeChange", { detail: { compact } }));
  }

  function syncExpandedState() {
    if (!sidebarMain) return;
    // Firefox's SidebarState controls width on #sidebar-container and clears it
    // on collapse; never leave an inline width pinned on <sidebar-main>.
    if (sidebarMain.style.width) {
      sidebarMain.style.removeProperty("width");
    }
    const expanded = sidebarMain.hasAttribute("expanded");
    setBoolAttr(root, "zenith-sidebar-expanded", expanded);
    setBoolAttr(root, "zen-sidebar-expanded", expanded);
  }

  function setupHoverExpand() {
    if (!sidebarContainer || !sidebarMain) return;
    expandedObserver = new MutationObserver(() => syncExpandedState());
    expandedObserver.observe(sidebarMain, {
      attributes: true,
      attributeFilter: ["expanded"],
    });

    sidebarContainer.addEventListener("mouseenter", () => {
      if (
        Services.prefs.getBoolPref(PREF_COMPACT, true) ||
        !Services.prefs.getBoolPref(PREF_HOVER_EXPAND, false)
      ) {
        return;
      }
      clearTimeout(hoverExpandTimer);
      wasExpandedBeforeHover = sidebarMain.hasAttribute("expanded");
      if (!wasExpandedBeforeHover) {
        setBoolAttr(sidebarContainer, "zenith-hover-expanded", true);
        sidebarMain.setAttribute("expanded", "");
        window.gBrowser?.tabContainer?.setAttribute("expanded", "");
      }
    });

    sidebarContainer.addEventListener("mouseleave", () => {
      if (!sidebarContainer.hasAttribute("zenith-hover-expanded")) return;
      clearTimeout(hoverExpandTimer);
      hoverExpandTimer = setTimeout(() => {
        if (
          sidebarOpenPopups > 0 ||
          sidebarContainer.matches(":hover") ||
          sidebarMain.hasAttribute("zw-editing")
        ) {
          return;
        }
        setBoolAttr(sidebarContainer, "zenith-hover-expanded", false);
        if (!wasExpandedBeforeHover && !window.SidebarController?._state?.launcherExpanded) {
          sidebarMain.removeAttribute("expanded");
          window.gBrowser?.tabContainer?.removeAttribute("expanded");
        }
      }, 220);
    });

    if (typeof ResizeObserver !== "undefined") {
      widthObserver = new ResizeObserver(() => {
        if (
          !sidebarMain.hasAttribute("expanded") ||
          !sidebarMain.hasAttribute("customWidth") ||
          sidebarContainer.hasAttribute("zenith-hover-expanded") ||
          Services.prefs.getBoolPref(PREF_COMPACT, true)
        ) {
          return;
        }
        const width = Math.round(sidebarContainer.getBoundingClientRect().width);
        if (width >= 160 && width <= 460) {
          const prev = Services.prefs.getIntPref(PREF_PINNED_WIDTH, 240);
          if (Math.abs(width - prev) >= 4) {
            Services.prefs.setIntPref(PREF_PINNED_WIDTH, width);
          }
        }
      });
      widthObserver.observe(sidebarContainer);
    }
  }

  function setupCompactHoverHandlers() {
    sidebarEdge.addEventListener("mouseenter", showSidebar);
    sidebarEdge.addEventListener("mouseleave", scheduleSidebarHide);
    sidebarContainer?.addEventListener("mouseenter", showSidebar);
    sidebarContainer?.addEventListener("mouseleave", scheduleSidebarHide);

    toolbarEdge.addEventListener("mouseenter", showToolbar);
    toolbarEdge.addEventListener("mouseleave", scheduleToolbarHide);
    toolbox?.addEventListener("mouseenter", showToolbar);
    toolbox?.addEventListener("mouseleave", scheduleToolbarHide);

    // Keep sidebar/toolbar visible while menus or workspace panels are open
    const popupset = document.getElementById("mainPopupSet");
    const SIDEBAR_POPUPS = new Set(["zenith-workspace-panel", "tabContextMenu", "zenFolderActions"]);
    const TOOLBAR_POPUPS = new Set([
      "appMenu-popup",
      "downloadsPanel",
      "zenith-media-panel",
      "unified-extensions-panel",
    ]);
    popupset?.addEventListener("popupshowing", event => {
      const id = event.target?.id || "";
      const isToolbarPopupInSidebar =
        TOOLBAR_POPUPS.has(id) && Services.prefs.getBoolPref(PREF_SINGLE_TOOLBAR, true);
      if (SIDEBAR_POPUPS.has(id) || isToolbarPopupInSidebar) {
        sidebarOpenPopups++;
        setBoolAttr(sidebarContainer, "has-popup-menu", true);
      } else if (TOOLBAR_POPUPS.has(id)) {
        toolbarOpenPopups++;
        setBoolAttr(toolbox, "has-popup-menu", true);
      }
    });

    popupset?.addEventListener("popuphidden", event => {
      const id = event.target?.id || "";
      const isToolbarPopupInSidebar =
        TOOLBAR_POPUPS.has(id) && Services.prefs.getBoolPref(PREF_SINGLE_TOOLBAR, true);
      if (SIDEBAR_POPUPS.has(id) || isToolbarPopupInSidebar) {
        sidebarOpenPopups = Math.max(0, sidebarOpenPopups - 1);
        if (sidebarOpenPopups === 0) {
          setBoolAttr(sidebarContainer, "has-popup-menu", false);
          scheduleSidebarHide();
        }
      } else if (TOOLBAR_POPUPS.has(id)) {
        toolbarOpenPopups = Math.max(0, toolbarOpenPopups - 1);
        if (toolbarOpenPopups === 0) {
          setBoolAttr(toolbox, "has-popup-menu", false);
          scheduleToolbarHide();
        }
      }
    });
  }

  function ensureToolbarButton() {
    const target =
      document.getElementById("nav-bar-customization-target") ||
      document.getElementById("nav-bar");
    if (!target || document.getElementById("zenith-compact-toggle")) return;

    const btn = document.createXULElement("toolbarbutton");
    btn.id = "zenith-compact-toggle";
    btn.className = "toolbarbutton-1 chromeclass-toolbar-additional";
    btn.setAttribute("label", "Compact Mode");
    btn.setAttribute("tooltiptext", "Toggle Compact Mode (Ctrl+Alt+C)");

    const wrap = document.createElementNS(XHTML_NS, "span");
    wrap.className = "zenith-compact-icon";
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
    divider.setAttribute("x1", "5.5");
    divider.setAttribute("y1", "2.5");
    divider.setAttribute("x2", "5.5");
    divider.setAttribute("y2", "13.5");
    svg.append(rect, divider);
    wrap.appendChild(svg);
    btn.appendChild(wrap);

    btn.addEventListener("command", () => toggle());

    const anchor =
      document.getElementById("zenith-media-button") ||
      document.getElementById("downloads-button");
    if (anchor && anchor.parentElement === target) {
      target.insertBefore(btn, anchor);
    } else {
      target.appendChild(btn);
    }
    compactButton = btn;
    window.ZenithSingleToolbar?.sync?.();
  }

  function isEnabled() {
    return Services.prefs.getBoolPref(PREF_COMPACT, true);
  }

  function setEnabled(value) {
    Services.prefs.setBoolPref(PREF_COMPACT, Boolean(value));
  }

  function toggle() {
    setEnabled(!isEnabled());
  }

  function toggleSidebarSide() {
    const start = Services.prefs.getBoolPref(PREF_SIDEBAR_START, true);
    Services.prefs.setBoolPref(PREF_SIDEBAR_START, !start);
  }

  function onKeyDown(event) {
    if (event.ctrlKey && event.altKey && !event.shiftKey && !event.metaKey) {
      if (event.key.toLowerCase() === "c") {
        event.preventDefault();
        toggle();
      }
    }
  }

  const prefObserver = { observe: () => syncPrefs() };
  for (const pref of WATCHED_PREFS) {
    Services.prefs.addObserver(pref, prefObserver);
  }
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener(
    "unload",
    () => {
      clearTimeout(sidebarHideTimer);
      clearTimeout(toolbarHideTimer);
      clearTimeout(hoverExpandTimer);
      expandedObserver?.disconnect();
      widthObserver?.disconnect();
      for (const pref of WATCHED_PREFS) {
        try {
          Services.prefs.removeObserver(pref, prefObserver);
        } catch {}
      }
    },
    { once: true }
  );

  ensureToolbarButton();
  setupCompactHoverHandlers();
  setupHoverExpand();
  syncExpandedState();
  syncPrefs();

  window.ZenithCompactMode = {
    isEnabled,
    enable: () => setEnabled(true),
    disable: () => setEnabled(false),
    toggle,
    toggleSidebarSide,
    showSidebar,
    showToolbar,
    refresh: syncPrefs,
  };
})();
