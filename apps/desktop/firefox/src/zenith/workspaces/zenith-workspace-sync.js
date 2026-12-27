/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// One real browser per tab. Other windows hold blank stand-ins tagged with
// the same session ID. Transfer the docshell on selection instead of loading
// the URL twice (which could replay forms or start a second media player).
(() => {
  const { windows } = ChromeUtils.importESModule("resource://zenith/workspaces/ZenithWorkspaceService.sys.mjs");
  const ws = window.ZenithWorkspaces;
  const ID = "zenith-mirror-id";
  const STUB = "zenith-standin";
  const read = (tab, key) => SessionStore.getCustomTabValue(tab, key);
  const write = (tab, key, value) => SessionStore.setCustomTabValue(tab, key, value);
  const stub = tab => !!read(tab, STUB);
  const peers = () => [...windows].filter(win => win !== window && !win.closed && win.ZenithMirror?.ready);
  const find = key => ws.tabs().find(tab => read(tab, ID) === key);
  function identity(tab) {
    let key = read(tab, ID);
    if (!key) {
      key = crypto.randomUUID();
      write(tab, ID, key);
    }
    return key;
  }
  let busy = false;
  let closing = false;
  function local(callback) {
    const previous = busy;
    busy = true;
    try { return callback(); } finally { busy = previous; }
  }

  function updateLabel(tab, source) {
    if (!stub(tab) || stub(source)) return;
    const label = source.label;
    if (label && tab.label !== label) tab.setAttribute("label", label);
    if (source.image && source.image !== tab.image) gBrowser.setIcon(tab, source.image);
  }

  function receive(source, key, position = false) {
    if (closing || !source.isOpen) return;
    const origin = source.documentGlobal.ZenithWorkspaces;
    return local(() => {
      let tab = find(key);
      if (!tab) {
        tab = gBrowser.addTrustedTab("about:blank", {
          userContextId: source.userContextId, preferredRemoteType: source.linkedBrowser.remoteType,
          skipAnimation: true, inBackground: true, tabIndex: source.index, pinned: source.pinned,
        });
        write(tab, ID, key);
        write(tab, STUB, "1");
      }
      if (tab.pinned !== source.pinned) {
        if (source.pinned) gBrowser.pinTab(tab);
        else gBrowser.unpinTab(tab);
      }
      ws.syncTab(tab, origin.owner(source), origin.essential(source));
      updateLabel(tab, source);
      if (position && !tab.group && !tab.splitview && !source.group && !source.splitview &&
          tab.index !== source.index) gBrowser.moveTabTo(tab, { tabIndex: source.index });
      const visible = ws.essential(tab) || (ws.owner(tab) === ws.active.id && !ws.locked(ws.active.id));
      if (visible && read(tab, "hiddenBy") === "zenith-spaces") gBrowser.showTab(tab);
      if (!visible && !tab.hidden) {
        if (tab.selected) ws.select(ws.active.id);
        else gBrowser.hideTab(tab, "zenith-spaces");
      }
      return tab;
    });
  }

  const pending = new Set();
  function changed(tab) {
    if (busy || closing || pending.has(tab)) return;
    pending.add(tab);
    queueMicrotask(() => {
      pending.delete(tab);
      if (closing || !tab.isOpen || tab.hasAttribute("zenith-guard")) return;
      const key = identity(tab);
      for (const win of peers()) win.ZenithMirror.receive(tab, key, true);
    });
  }

  function drop(key) {
    const tab = find(key);
    if (!tab) return;
    local(() => gBrowser.removeTab(tab, {
      animate: false, closeWindowWithLastTab: false, skipSessionStore: true,
    }));
  }

  function clearPreview() {
    document.getElementById("zenith-mirror-preview")?.remove();
  }

  function preview(tab) {
    clearPreview();
    if (!tab.selected || ws.locked(ws.active.id)) return;
    const canvas = document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
    canvas.id = "zenith-mirror-preview";
    canvas.setAttribute("aria-label", "Tab active in another window");
    const browser = tab.linkedBrowser;
    const actor = browser.browsingContext?.currentWindowGlobal;
    if (!actor) return;
    actor.drawSnapshot(null, Math.min(1, 1600 / Math.max(1, browser.clientWidth)), "white")
      .then(bitmap => {
        if (canvas.isConnected && tab.selected && stub(tab) && !ws.locked(ws.active.id)) {
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
          canvas.getContext("2d").drawImage(bitmap, 0, 0);
        }
        bitmap.close();
      }).catch(() => canvas.remove());
    document.getElementById("tabbrowser-tabbox").append(canvas);
  }

  function take(tab, source, exiting = false) {
    if (!tab?.isOpen || !stub(tab) || !source?.isOpen || stub(source) ||
        tab.userContextId !== source.userContextId || read(tab, ID) !== read(source, ID)) return;
    const other = source.documentGlobal;
    if (!exiting && ws.locked(ws.owner(tab)) && !ws.essential(tab)) return;
    const origin = other.gBrowser;
    local(() => other.ZenithMirror.local(() => {
      const to = tab.linkedBrowser;
      const from = source.linkedBrowser;
      if (!source.linkedPanel || source.hasAttribute("pending")) {
        // Pending tabs have no running page. Move their saved session entry.
        const state = SessionStore.getTabState(source);
        const blank = SessionStore.getTabState(tab);
        SessionStore.setTabState(tab, state);
        SessionStore.setTabState(source, blank);
      } else {
        gBrowser.insertBrowser(tab);
        if (to.remoteType !== from.remoteType) {
          gBrowser.updateBrowserRemoteness(to, { remoteType: from.remoteType });
        }
        if (!exiting) other.ZenithMirror.preview(source);
        gBrowser.swapBrowsers(tab, source);
        write(source, STUB, "1");
        SessionStore.deleteCustomTabValue(tab, STUB);
      }
      if (tab.selected) {
        clearPreview();
        gBrowser.updateCurrentBrowser(true);
      }
      gBrowser.setTabTitle(tab);
      updateLabel(source, tab);
      if (source.selected && !exiting) origin.updateCurrentBrowser(true);
    }));
  }

  function activate() {
    if (closing || busy || ws.locked(ws.active.id)) return;
    const current = gBrowser.selectedTab;
    if (!current || !stub(current)) clearPreview();
    for (const tab of current?.splitview?.tabs || [current]) {
      if (!tab || !stub(tab)) continue;
      const source = peers().map(win => win.ZenithMirror.find(read(tab, ID)))
        .find(t => t && !stub(t));
      if (source) take(tab, source);
    }
  }

  function matchStructure(source) {
    if (closing || source.closed) return;
    const originals = new Map(source.ZenithWorkspaces.tabs().map(t => [read(t, ID), t]));
    local(() => {
      for (const split of [...gBrowser.splitViews]) {
        const pair = split.tabs.map(t => originals.get(read(t, ID)));
        if (pair.length === 2 && pair.every(Boolean) &&
            (!pair[0].splitview || pair[0].splitview !== pair[1].splitview)) {
          split.unsplitTabs();
        }
      }
      for (const tab of ws.tabs()) {
        const original = originals.get(read(tab, ID));
        if (original && !original.group && tab.group) {
          if (tab.splitview) gBrowser.ungroupSplitView(tab.splitview);
          else gBrowser.ungroupTab(tab);
        }
      }
      for (const item of source.gBrowser.tabGroups || []) {
        const tabs = item.tabs.map(t => find(read(t, ID))).filter(Boolean);
        if (!tabs.length || tabs.length !== item.tabs.length) continue;
        const group = tabs[0].group || gBrowser.addTabGroup(tabs, { label: item.label, color: item.color });
        const missing = tabs.filter(tab => tab.group !== group);
        if (missing.length) group.addTabs(missing);
        group.label = item.label;
        group.color = item.color;
        group.collapsed = item.collapsed;
      }
      const seen = new Set();
      for (const tab of source.ZenithWorkspaces.tabs()) {
        const split = tab.splitview;
        if (!split || seen.has(split)) continue;
        seen.add(split);
        const pair = split.tabs.map(t => find(read(t, ID)));
        if (pair.length === 2 && pair.every(t => t && !t.splitview)) gBrowser.addTabSplitView(pair);
      }
    });
  }

  window.ZenithMirror = {
    get ready() { return !closing; },
    local, find, changed, receive, drop, take, activate, preview, matchStructure,
  };

  const initial = ws.tabs();
  const opener = peers()[0];
  const fresh = opener && initial.length === 1 && !read(initial[0], ID) &&
    ["about:blank", "about:newtab", "about:home", "chrome://browser/content/blanktab.html"]
      .includes(initial[0].linkedBrowser.currentURI.spec);
  for (const tab of initial) identity(tab);
  if (opener) {
    const source = opener.ZenithWorkspaces;
    for (const tab of source.tabs()) {
      const key = identity(tab);
      const existing = find(key);
      if (existing && !stub(existing) && !stub(tab)) write(existing, ID, crypto.randomUUID());
      receive(tab, key);
    }
    matchStructure(opener);
    if (fresh) {
      const selected = find(read(opener.gBrowser.selectedTab, ID));
      local(() => {
        ws.select(source.active.id, selected);
        gBrowser.removeTab(initial[0], { animate: false, skipSessionStore: true });
      });
    }
    for (const tab of initial) if (tab.isOpen) changed(tab);
  }

  const strip = gBrowser.tabContainer;
  let layoutTimer;
  function scheduleLayout() {
    if (busy || closing) return;
    clearTimeout(layoutTimer);
    layoutTimer = setTimeout(() => {
      if (!closing) for (const win of peers()) win.ZenithMirror.matchStructure(window);
    }, 40);
  }
  for (const event of ["TabGrouped", "TabUngrouped", "TabGroupUpdate", "TabGroupCollapse",
    "TabGroupExpand", "TabGroupRemoved", "SplitViewCreated", "SplitViewRemoved", "SplitViewTabChange"]) {
    strip.addEventListener(event, scheduleLayout);
  }
  for (const type of ["TabPinned", "TabUnpinned", "TabMove", "TabOpen"]) {
    strip.addEventListener(type, event => {
      const tab = event.target;
      if (!tab.linkedBrowser || busy) return;
      if (type === "TabOpen" && !event.detail?.adoptedTab) {
        // Firefox duplicates custom session data when duplicating a tab.
        write(tab, ID, crypto.randomUUID());
        SessionStore.deleteCustomTabValue(tab, STUB);
      }
      changed(tab);
    });
  }
  strip.addEventListener("TabAttrModified", event => {
    const tab = event.target;
    if (!busy && !stub(tab) && event.detail.changed.some(name => ["label", "image"].includes(name))) {
      changed(tab);
    }
  });
  strip.addEventListener("SSTabRestoring", ({ target: tab }) => {
    if (busy) return;
    if (ws.tabs().some(t => t !== tab && read(t, ID) === read(tab, ID))) {
      write(tab, ID, crypto.randomUUID());
      SessionStore.deleteCustomTabValue(tab, STUB);
    }
    changed(tab);
  });
  strip.addEventListener("TabClose", event => {
    if (busy || closing || event.detail?.adoptedBy || event.target.hasAttribute("zenith-guard")) return;
    const key = read(event.target, ID);
    if (key) for (const win of peers()) win.ZenithMirror.drop(key);
  });
  strip.addEventListener("TabSelect", () => {
    if (!busy) queueMicrotask(activate);
  });
  window.addEventListener("activate", () => queueMicrotask(activate));
  window.addEventListener("ZenithWorkspaceChange", event => {
    if (event.detail.protectedView || event.detail.changed) clearPreview();
    if (!busy && document.hasFocus()) queueMicrotask(activate);
  });
  window.addEventListener("SSWindowClosing", () => {
    closing = true;
    const next = peers()[0]?.ZenithMirror;
    if (!next || Services.startup.shuttingDown) return;
    for (const tab of ws.tabs()) {
      if (!stub(tab)) next.take(next.find(read(tab, ID)), tab, true);
    }
  }, { once: true });
  if (fresh) queueMicrotask(activate);
})();
