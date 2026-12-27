/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

(() => {
  if (!window.gBrowser) return;

  const PREF_AUTO_UNLOAD_MIN = "zenith.tabs.autoUnloadMinutes";
  const CHECK_INTERVAL_MS = 60_000;
  const lastActiveAt = new WeakMap();

  function markActive(tab) {
    if (!tab) return;
    lastActiveAt.set(tab, Date.now());
    tab.removeAttribute("zenith-unloaded");
  }

  function canUnload(tab) {
    if (!tab || !tab.isOpen || tab.selected || tab.closing) return false;
    if (tab.hasAttribute("pending") || tab.hasAttribute("zenith-guard")) return false;
    if (tab.hasAttribute("soundplaying") || tab.hasAttribute("sharing")) return false;
    if (window.ZenithWorkspaces?.essential?.(tab)) return false;
    if (tab.splitview && tab.splitview === gBrowser.selectedTab?.splitview) return false;
    if (window.ZenithSplitView?.isTabInActiveSplit?.(tab)) return false;
    const spec = tab.linkedBrowser?.currentURI?.spec || "";
    if (!spec || spec.startsWith("about:blank") || spec.startsWith("about:newtab")) return false;
    return true;
  }

  function unloadTab(tab) {
    if (!canUnload(tab)) return false;
    try {
      gBrowser.discardBrowser(tab);
      tab.setAttribute("zenith-unloaded", "true");
      return true;
    } catch {
      return false;
    }
  }

  function unloadOtherTabs(keepTab = gBrowser.selectedTab) {
    let count = 0;
    for (const tab of Array.from(gBrowser.tabs)) {
      if (tab === keepTab) continue;
      if (unloadTab(tab)) count++;
    }
    return count;
  }

  function sweepInactiveTabs() {
    const minutes = Services.prefs.getIntPref(PREF_AUTO_UNLOAD_MIN, 0);
    if (!Number.isFinite(minutes) || minutes <= 0) return;
    const cutoff = Date.now() - minutes * 60_000;
    for (const tab of Array.from(gBrowser.tabs)) {
      if (tab.pinned) continue;
      const seen = lastActiveAt.get(tab) || 0;
      if (seen > 0 && seen < cutoff) {
        unloadTab(tab);
      }
    }
  }

  const now = Date.now();
  for (const tab of Array.from(gBrowser.tabs)) {
    lastActiveAt.set(tab, now);
    if (tab.hasAttribute("pending")) {
      tab.setAttribute("zenith-unloaded", "true");
    }
  }

  const strip = gBrowser.tabContainer;
  strip.addEventListener("TabSelect", e => markActive(e.target));
  strip.addEventListener("TabOpen", e => markActive(e.target));
  strip.addEventListener("TabBrowserDiscarded", e => {
    if (e.target?.isOpen && !e.target.selected) {
      e.target.setAttribute("zenith-unloaded", "true");
    }
  });

  // Add manual Unload Tab / Unload Other Tabs entries to #tabContextMenu
  const contextMenu = document.getElementById("tabContextMenu");
  if (contextMenu && !document.getElementById("zenith-unload-tab")) {
    const unloadOne = document.createXULElement("menuitem");
    unloadOne.id = "zenith-unload-tab";
    unloadOne.setAttribute("label", "Unload Tab");
    unloadOne.addEventListener("command", () => {
      const tab = TabContextMenu.contextTab || gBrowser.selectedTab;
      if (tab?.multiselected) {
        for (const t of gBrowser.selectedTabs) unloadTab(t);
      } else {
        unloadTab(tab);
      }
    });

    const unloadOthers = document.createXULElement("menuitem");
    unloadOthers.id = "zenith-unload-other-tabs";
    unloadOthers.setAttribute("label", "Unload Other Tabs");
    unloadOthers.addEventListener("command", () => {
      unloadOtherTabs(TabContextMenu.contextTab || gBrowser.selectedTab);
    });

    contextMenu.addEventListener("popupshowing", event => {
      if (event.target !== contextMenu) return;
      const tab = TabContextMenu.contextTab || gBrowser.selectedTab;
      unloadOne.disabled = !canUnload(tab);
      contextMenu.append(unloadOne, unloadOthers);
    });
  }

  const intervalId = setInterval(sweepInactiveTabs, CHECK_INTERVAL_MS);
  window.addEventListener("unload", () => clearInterval(intervalId), { once: true });

  window.ZenithTabUnloader = {
    canUnload,
    unloadTab,
    unloadOtherTabs,
    sweepInactiveTabs,
  };
})();
