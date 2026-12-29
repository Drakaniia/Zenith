/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The profile owns the ordered list. Firefox owns live tabs, their history,
// container identities and the per-window selection through SessionStore.
(() => {
  const PREF = "zenith.workspaces.list";
  const ROUTE = "zenith.workspaces.routeContainers";
  const SPACE = "zenith-workspace";
  const SHARED = "zenith-essential";
  const LAST = "zenith-last-selected";
  const SOURCE = "zenith-spaces";
  const store = SessionStore;
  const { locks } = ChromeUtils.importESModule("resource://zenith/workspaces/ZenithWorkspaceService.sys.mjs");
  const locked = id => locks.locked(find(id));
  let guard;
  const bounded = (n, min, max, fallback) =>
    Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  const read = (tab, key) => store.getCustomTabValue(tab, key);
  function write(tab, key, value) {
    if (read(tab, key) === value) return;
    if (value) store.setCustomTabValue(tab, key, value);
    else store.deleteCustomTabValue(tab, key);
  }

  function containers() {
    if (!Services.prefs.getBoolPref("privacy.userContext.enabled", false)) return [];
    return ContextualIdentityService.getPublicIdentities().map(({ userContextId }) => ({
      id: userContextId,
      name: ContextualIdentityService.getUserContextLabel(userContextId),
    }));
  }

  function normalize(data) {
    const hex = value => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
    const color = hex(data.color) ? data.color : "#7289da";
    return {
      id: data.id,
      name: String(data.name || "").trim().slice(0, 64) || "Workspace",
      icon: String(data.icon || "circle.svg").slice(0, 48),
      color,
      stops: [color, ...(Array.isArray(data.stops) ? data.stops.slice(1, 4).filter(hex) : [])],
      angle: bounded(data.angle, 0, 360, 155),
      opacity: bounded(data.opacity, 25, 80, 40),
      grain: bounded(data.grain, 0, 100, 0),
      style: data.style === "radial" ? "radial" : "linear",
      locked: data.locked === true,
      collapsed: data.collapsed === true,
      containerId: Number.isSafeInteger(data.containerId) ? data.containerId : 0,
    };
  }

  function readList() {
    try {
      const list = JSON.parse(Services.prefs.getStringPref(PREF, "[]"));
      if (Array.isArray(list) && list.length &&
          list.every(item => typeof item?.id === "string" && item.id) &&
          new Set(list.map(item => item.id)).size === list.length) {
        return list.map(normalize);
      }
    } catch (error) {
      console.error("[zenith] Invalid workspace list", error);
    }
    return [normalize({ id: "default", name: "Default", icon: "circle.svg" })];
  }

  const tabs = () => Array.from(gBrowser.tabs).filter(tab => tab.isOpen && tab !== guard);
  const save = list => Services.prefs.setStringPref(PREF, JSON.stringify(list));
  let spaces = readList();
  const find = id => spaces.find(space => space.id === id);
  const owner = tab => read(tab, SPACE);
  const essential = tab => tab.pinned && read(tab, SHARED) === "1";
  const ours = tab => read(tab, "hiddenBy") === SOURCE;
  const restored = find(store.getCustomWindowValue(window, SPACE));
  let active = restored || spaces[0];
  let switching = false;
  const last = new Map();

  function assign(tab, id) {
    if (owner(tab) !== id) {
      if (last.get(owner(tab)) === tab) last.delete(owner(tab));
      write(tab, LAST, "");
      write(tab, SPACE, id);
    }
    tab.setAttribute(SPACE, id);
    tab.toggleAttribute(SHARED, essential(tab));
    window.ZenithMirror?.changed(tab);
  }

  function remember(tab) {
    if (!tab?.isOpen || tab === guard || essential(tab) || owner(tab) !== active.id) return;
    const previous = last.get(active.id);
    if (previous === tab) return;
    if (previous?.isOpen) write(previous, LAST, "");
    write(tab, LAST, "1");
    last.set(active.id, tab);
  }

  function containerId() {
    const id = active.containerId;
    return id && containers().some(item => item.id === id) ? id : 0;
  }

  function reveal(tab) {
    // A tab hidden by an extension or Firefox stays hidden.
    if (tab.hidden && ours(tab)) gBrowser.showTab(tab);
  }

  function select(id, preferred = null) {
    const next = find(id);
    if (!next || switching) return;
    switching = true;
    try {
      const changed = active.id !== id;
      if (changed) {
        window.ZenithChrome.closeGlance();
        gBrowser.clearMultiSelectedTabs();
      }
      active = next;
      const protectedView = locked(id);
      document.documentElement.toggleAttribute("zenith-locked", protectedView);
      document.documentElement.toggleAttribute("zenith-pins-collapsed", active.collapsed);
      if (protectedView) {
        window.ZenithChrome.closeGlance();
        document.getElementById("zenith-workspace-panel")?.hidePopup();
        if (!guard?.isOpen) {
          guard = gBrowser.addTrustedTab("about:blank", { skipAnimation: true, userContextId: 0 });
          guard.setAttribute("zenith-guard", "true");
          write(guard, "zenith-guard", "1");
        }
        gBrowser.selectedTab = guard;
      }
      const all = tabs();
      const local = [];
      for (const tab of all) {
        if (essential(tab) || (!protectedView && owner(tab) === id)) {
          reveal(tab);
          if (!tab.hidden && !essential(tab)) local.push(tab);
        }
      }

      // Firefox will not hide the selected tab. Select in the destination first.
      let target = protectedView ? guard : preferred?.isOpen && preferred !== guard && !preferred.hidden &&
        (essential(preferred) || owner(preferred) === id) ? preferred : null;
      if (!target && local.includes(last.get(id))) target = last.get(id);
      target ||= local.find(tab => !tab.pinned) || local[0];
      target ||= gBrowser.addTrustedTab(window.BROWSER_NEW_TAB_URL, {
        userContextId: containerId(), skipAnimation: true, inBackground: true,
      });
      if (gBrowser.selectedTab !== target) gBrowser.selectedTab = target;
      remember(target);
      if (!protectedView && guard?.isOpen) {
        gBrowser.removeTab(guard, { animate: false, skipSessionStore: true });
        guard = null;
      }
      for (const tab of all) {
        if (!essential(tab) && (protectedView || owner(tab) !== id) && !tab.hidden) {
          gBrowser.hideTab(tab, SOURCE);
        }
      }
      store.setCustomWindowValue(window, SPACE, id);
      window.dispatchEvent(new CustomEvent("ZenithWorkspaceChange", { detail: { changed, protectedView } }));
    } finally {
      switching = false;
    }
  }

  function step(offset) {
    const index = spaces.findIndex(item => item.id === active.id);
    select(spaces[(index + offset + spaces.length) % spaces.length].id);
  }

  function edit(data, initialTabs = []) {
    const previous = find(data.id);
    if (previous && locked(previous.id)) return null;
    const space = normalize({ ...previous, ...data, id: previous?.id || crypto.randomUUID() });
    if (space.locked && !previous?.locked) {
      if (!locks.supported) return null;
      locks.enable(space.id);
    }
    save(previous ? spaces.map(item => item === previous ? space : item) : [...spaces, space]);
    if (!previous) {
      if (initialTabs.length) move(initialTabs, space.id, true);
      else select(space.id);
    }
    return space.id;
  }

  function reorder(id, destination) {
    const item = find(id);
    const index = spaces.findIndex(space => space.id === destination);
    if (!item || index < 0 || id === destination) return;
    const list = spaces.filter(space => space !== item);
    list.splice(index, 0, item);
    save(list);
  }

  function remove(id) {
    if (spaces.length > 1 && find(id) && !locked(id)) save(spaces.filter(space => space.id !== id));
  }

  function refresh() {
    spaces = readList();
    const fallback = spaces[0].id;
    // Deleting a workspace retains its live tabs in every window.
    for (const tab of tabs()) {
      if (!find(owner(tab))) assign(tab, fallback);
    }
    select(find(active.id)?.id || fallback, gBrowser.selectedTab);
  }

  function move(input, id, follow = false) {
    if (!find(id)) return;
    const moving = new Set();
    for (const tab of input) {
      if (!tab?.isOpen || tab === guard || locked(owner(tab)) || tab.documentGlobal !== window || essential(tab)) continue;
      for (const peer of tab.group?.tabs || tab.splitview?.tabs || [tab]) moving.add(peer);
    }
    if (!moving.size) {
      if (follow) select(id);
      return;
    }
    for (const tab of moving) assign(tab, id);
    const current = gBrowser.selectedTab;
    if (follow) select(id, moving.has(current) ? current : moving.values().next().value);
    else select(active.id, moving.has(current) ? null : current);
  }

  function toggleEssential(tab) {
    if (!tab?.isOpen || tab === guard || locked(owner(tab)) || locked(active.id)) return;
    if (essential(tab)) {
      // TabUnpinned clears the Essential flag and assigns the active workspace.
      gBrowser.unpinTab(tab);
      return;
    }
    if (!tab.pinned) gBrowser.pinTab(tab);
    if (!tab.pinned) return;
    write(tab, SHARED, "1");
    write(tab, LAST, "");
    if (last.get(owner(tab)) === tab) last.delete(owner(tab));
    assign(tab, active.id);
    remember(gBrowser.selectedTab);
  }

  function closeRegular(id) {
    if (locked(id)) return;
    const regular = tabs().filter(tab => owner(tab) === id && !tab.pinned);
    if (!regular.length || !Services.prompt.confirm(window, "Close unpinned tabs",
        "Close " + regular.length + " unpinned tabs in “" + find(id).name + "”?")) return;
    gBrowser.removeTabs(regular, { closeWindowWithLastTab: false });
  }

  function unload(id, others = false) {
    for (const tab of tabs()) {
      const included = others ? owner(tab) !== id : owner(tab) === id;
      const inView = tab.splitview && tab.splitview === gBrowser.selectedTab.splitview;
      if (included && !essential(tab) && !tab.selected && !inView &&
          !tab.hasAttribute("soundplaying") && !tab.hasAttribute("sharing")) {
        gBrowser.discardBrowser(tab);
      }
    }
  }

  function onOpen({ target: tab }) {
    const context = tab.userContextId;
    const route = !switching && !tab.group && !tab.splitview && context && Services.prefs.getBoolPref(ROUTE, false) &&
      context !== active.containerId && spaces.find(space => space.containerId === context);
    assign(tab, find(owner(tab))?.id || route?.id || active.id);
    if (owner(tab) !== active.id) {
      // Foreground opens select the tab after TabOpen. Background opens stay hidden.
      queueMicrotask(() => {
        if (tab.isOpen && !tab.selected && owner(tab) !== active.id && !essential(tab)) {
          gBrowser.hideTab(tab, SOURCE);
        }
      });
    }
  }

  function onSelect({ target: tab }) {
    if (switching || !tab.isOpen || tab === guard) return;
    if (!find(owner(tab))) assign(tab, active.id);
    if (locked(active.id) || (!essential(tab) && owner(tab) !== active.id)) select(owner(tab), tab);
    else remember(tab);
  }

  function onRestore({ target: tab }) {
    assign(tab, find(owner(tab))?.id || active.id);
    if (tab.selected) onSelect({ target: tab });
    else if (essential(tab) || (owner(tab) === active.id && !locked(active.id))) reveal(tab);
    else gBrowser.hideTab(tab, SOURCE);
  }

  // Import only containers with existing tabs from the former Spaces filter.
  // Never reopen or re-container a live tab.
  const first = !Services.prefs.prefHasUserValue(PREF);
  if (first) {
    for (const container of containers()) {
      if (tabs().some(tab => tab.userContextId === container.id)) {
        spaces.push(normalize({
          id: crypto.randomUUID(), name: container.name, containerId: container.id,
        }));
      }
    }
    save(spaces);
  }
  for (const tab of tabs()) {
    if (read(tab, "zenith-guard") && tab.linkedBrowser.currentURI.spec === "about:blank") {
      guard = tab;
      guard.setAttribute("zenith-guard", "true");
      continue;
    }
    const imported = first && spaces.find(space => space.containerId === tab.userContextId);
    if (!owner(tab) && tab.pinned) write(tab, SHARED, "1");
    assign(tab, find(owner(tab))?.id || imported?.id || active.id);
    if (read(tab, LAST)) last.set(owner(tab), tab);
  }

  window.ZenithWorkspaces = {
    locks, locked, tabs,
    refreshLock() {
      document.getElementById("zenith-workspace-panel")?.hidePopup();
      select(active.id, gBrowser.selectedTab);
    },
    syncTab(tab, id, shared) {
      write(tab, SHARED, shared ? "1" : "");
      assign(tab, find(id)?.id || active.id);
    },
    get spaces() { return spaces; },
    get active() { return active; },
    get containerId() { return containerId(); },
    get hasInactiveTabs() { return tabs().some(tab => tab.hidden && ours(tab)); },
    get routeContainers() { return Services.prefs.getBoolPref(ROUTE, false); },
    set routeContainers(value) { Services.prefs.setBoolPref(ROUTE, value); },
    find, owner, essential, containers, select, step, edit, remove, reorder,
    move, toggleEssential, closeRegular, unload,
  };
  locks.attach(window);
  const strip = gBrowser.tabContainer;
  strip.addEventListener("TabOpen", onOpen);
  strip.addEventListener("TabSelect", onSelect);
  strip.addEventListener("SSTabRestoring", onRestore);
  strip.addEventListener("TabUnpinned", ({ target: tab }) => {
    write(tab, SHARED, "");
    assign(tab, active.id);
    remember(tab.selected ? tab : gBrowser.selectedTab);
  });
  strip.addEventListener("TabClose", ({ target: tab }) => {
    if (tab === guard && !switching && locked(active.id)) {
      queueMicrotask(() => { if (!window.closed && locked(active.id)) select(active.id); });
    }
    if (last.get(owner(tab)) === tab) last.delete(owner(tab));
  });
  Services.prefs.addObserver(PREF, refresh);
  window.addEventListener("unload", () => Services.prefs.removeObserver(PREF, refresh), { once: true });
  const selected = gBrowser.selectedTab;
  // Firefox drops empty new tabs during shutdown and may select a tab from
  // another workspace in their place. The saved window choice takes priority.
  const initial = restored?.id || (!essential(selected) && owner(selected)) || active.id;
  select(initial, selected);
})();
