/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 * Adapted from Zen Browser's src/zen/split-view/ZenViewSplitter.mjs (MPL-2.0). */

(() => {
  if (!window.gBrowser) return;

  const XHTML_NS = "http://www.w3.org/1999/xhtml";
  const MAX_PANES = 4;
  const MIN_PANE_PCT = 15;
  const PREF_DEFAULT_LAYOUT = "zenith.splitView.defaultLayout";
  const PREF_DRAG_SPLIT = "zenith.splitView.enableDragToSplit";

  const tabbox = document.getElementById("tabbrowser-tabbox");
  const tabpanels = document.getElementById("tabbrowser-tabpanels");
  if (!tabbox || !tabpanels) return;

  /**
   * @typedef {{
   *   id: string,
   *   tabs: MozTabbrowserTab[],
   *   layout: "vertical" | "horizontal" | "grid",
   *   colSplits: number[],
   *   rowSplits: number[]
   * }} SplitGroup
   */

  /** @type {SplitGroup[]} */
  const groups = [];
  /** @type {SplitGroup | null} */
  let activeGroup = null;
  let overlay = null;
  let toolbar = null;
  let dropPreview = null;
  let activeDropSide = null;
  let suppressTabSelect = false;

  const panelFocusListeners = new WeakMap();

  function defaultSplits(count) {
    const splits = [];
    for (let i = 1; i < count; i++) {
      splits.push((i * 100) / count);
    }
    return splits;
  }

  function getGroupForTab(tab) {
    return groups.find(g => g.tabs.includes(tab)) || null;
  }

  function isTabInActiveSplit(tab) {
    return Boolean(activeGroup && activeGroup.tabs.includes(tab));
  }

  function ensureChrome() {
    if (overlay) return;
    tabbox.style.position = tabbox.style.position || "relative";

    overlay = document.createElementNS(XHTML_NS, "div");
    overlay.id = "zenith-split-overlay";
    overlay.hidden = true;
    tabpanels.appendChild(overlay);

    toolbar = document.createElementNS(XHTML_NS, "div");
    toolbar.id = "zenith-split-toolbar";
    toolbar.hidden = true;
    toolbar.setAttribute("role", "toolbar");
    toolbar.setAttribute("aria-label", "Split View controls");

    const mkBtn = (label, title, action, extraClass = "") => {
      const btn = document.createElementNS(XHTML_NS, "button");
      btn.type = "button";
      btn.className = "zenith-split-btn" + (extraClass ? " " + extraClass : "");
      btn.textContent = label;
      btn.title = title;
      btn.dataset.splitAction = action;
      btn.addEventListener("click", event => {
        event.stopPropagation();
        handleToolbarAction(action);
      });
      return btn;
    };

    toolbar.append(
      mkBtn("Cols", "Vertical columns layout", "layout-vertical"),
      mkBtn("Rows", "Horizontal rows layout", "layout-horizontal"),
      mkBtn("Grid", "Grid layout (2-4 panes)", "layout-grid"),
      mkBtn("Swap", "Rotate/swap panes", "swap"),
      mkBtn("+ Pane", "Add pane (up to 4)", "add-pane"),
      mkBtn("Reset", "Reset equal sizes", "reset-sizes"),
      mkBtn("Unsplit", "Close Split View (Ctrl+Alt+U)", "unsplit", "zenith-split-danger")
    );
    tabbox.appendChild(toolbar);

    dropPreview = document.createElementNS(XHTML_NS, "div");
    dropPreview.id = "zenith-split-drop-preview";
    dropPreview.hidden = true;
    tabbox.appendChild(dropPreview);
  }

  function handleToolbarAction(action) {
    if (!activeGroup) return;
    switch (action) {
      case "layout-vertical":
        setLayout(activeGroup, "vertical");
        break;
      case "layout-horizontal":
        setLayout(activeGroup, "horizontal");
        break;
      case "layout-grid":
        setLayout(activeGroup, "grid");
        break;
      case "swap":
        if (activeGroup.tabs.length >= 2) {
          activeGroup.tabs.push(activeGroup.tabs.shift());
          renderActiveGroup();
        }
        break;
      case "add-pane": {
        if (activeGroup.tabs.length >= MAX_PANES) return;
        const visible = Array.from(gBrowser.visibleTabs || gBrowser.tabs).filter(
          t =>
            t.isOpen &&
            !t.hidden &&
            !t.pinned &&
            !t.splitview &&
            !getGroupForTab(t)
        );
        const nextTab =
          visible[0] ||
          gBrowser.addTrustedTab("about:newtab", {
            userContextId: window.ZenithWorkspaces?.containerId || 0,
            inBackground: true,
          });
        addTabToGroup(activeGroup, nextTab);
        break;
      }
      case "reset-sizes":
        resetSplits(activeGroup);
        renderActiveGroup();
        break;
      case "unsplit":
        unsplitGroup(activeGroup);
        break;
    }
  }

  function resetSplits(group) {
    const n = group.tabs.length;
    if (group.layout === "grid") {
      group.colSplits = [50];
      group.rowSplits = n >= 3 ? [50] : [];
    } else if (group.layout === "horizontal") {
      group.colSplits = [];
      group.rowSplits = defaultSplits(n);
    } else {
      group.colSplits = defaultSplits(n);
      group.rowSplits = [];
    }
  }

  function setLayout(group, layout) {
    if (!["vertical", "horizontal", "grid"].includes(layout)) return;
    group.layout = layout;
    resetSplits(group);
    renderActiveGroup();
  }

  function clearAllPanelStyles() {
    tabpanels.removeAttribute("zenith-split-view");
    tabpanels.removeAttribute("zen-split-view");
    tabpanels.removeAttribute("zenith-split-resizing");
    tabbox.removeAttribute("zenith-split-view");
    tabbox.removeAttribute("zen-split-view");

    for (const panel of tabpanels.querySelectorAll(".browserSidebarContainer[zenith-split]")) {
      panel.removeAttribute("zenith-split");
      panel.removeAttribute("zen-split");
      panel.removeAttribute("zenith-split-active");
      panel.style.removeProperty("top");
      panel.style.removeProperty("right");
      panel.style.removeProperty("bottom");
      panel.style.removeProperty("left");
    }

    if (overlay) {
      overlay.replaceChildren();
      overlay.hidden = true;
    }
    if (toolbar) {
      toolbar.hidden = true;
    }
  }

  function ensurePanelFocusListener(panel, tab) {
    if (!panel || panelFocusListeners.has(panel)) return;
    const onActivate = () => {
      if (!activeGroup || !activeGroup.tabs.includes(tab)) return;
      if (gBrowser.selectedTab !== tab) {
        suppressTabSelect = true;
        try {
          gBrowser.selectedTab = tab;
        } finally {
          suppressTabSelect = false;
        }
        updateActiveOutline();
      }
    };
    panel.addEventListener("mousedown", onActivate, true);
    panelFocusListeners.set(panel, onActivate);
  }

  function updateActiveOutline() {
    if (!activeGroup) return;
    const selected = gBrowser.selectedTab;
    for (const tab of activeGroup.tabs) {
      const panel = document.getElementById(tab.linkedPanel);
      if (!panel) continue;
      const isActive = tab === selected;
      panel.toggleAttribute("zenith-split-active", isActive);
      panel.classList.toggle("deck-selected", isActive);
    }
  }

  function computePaneRects(group) {
    const n = group.tabs.length;
    const rects = [];
    if (group.layout === "horizontal") {
      const stops = [0, ...group.rowSplits, 100];
      for (let i = 0; i < n; i++) {
        rects.push({ top: stops[i], bottom: 100 - stops[i + 1], left: 0, right: 0 });
      }
    } else if (group.layout === "grid" && n >= 3) {
      const cx = group.colSplits[0] ?? 50;
      const ry = group.rowSplits[0] ?? 50;
      if (n === 3) {
        // Left full-height pane + right top/bottom split
        rects.push({ top: 0, bottom: 0, left: 0, right: 100 - cx });
        rects.push({ top: 0, bottom: 100 - ry, left: cx, right: 0 });
        rects.push({ top: ry, bottom: 0, left: cx, right: 0 });
      } else {
        // 2x2 grid
        rects.push({ top: 0, bottom: 100 - ry, left: 0, right: 100 - cx });
        rects.push({ top: 0, bottom: 100 - ry, left: cx, right: 0 });
        rects.push({ top: ry, bottom: 0, left: 0, right: 100 - cx });
        rects.push({ top: ry, bottom: 0, left: cx, right: 0 });
      }
    } else {
      // Vertical columns (default, also used for 2-pane grid)
      const stops = [0, ...group.colSplits, 100];
      for (let i = 0; i < n; i++) {
        rects.push({ top: 0, bottom: 0, left: stops[i], right: 100 - stops[i + 1] });
      }
    }
    return rects;
  }

  function applyRects(group) {
    const rects = computePaneRects(group);
    const gapHalf = "calc(var(--zenith-split-gap) / 2)";

    group.tabs.forEach((tab, idx) => {
      const panel = document.getElementById(tab.linkedPanel);
      const rect = rects[idx];
      if (!panel || !rect) return;
      panel.style.top = rect.top > 0 ? `calc(${rect.top}% + ${gapHalf})` : "0px";
      panel.style.bottom = rect.bottom > 0 ? `calc(${rect.bottom}% + ${gapHalf})` : "0px";
      panel.style.left = rect.left > 0 ? `calc(${rect.left}% + ${gapHalf})` : "0px";
      panel.style.right = rect.right > 0 ? `calc(${rect.right}% + ${gapHalf})` : "0px";
    });
  }

  function buildSplitters(group) {
    overlay.replaceChildren();
    const n = group.tabs.length;

    const addSplitter = (orient, index, boundsStyle) => {
      const handle = document.createElementNS(XHTML_NS, "div");
      handle.className = "zenith-split-splitter";
      handle.dataset.orient = orient;
      Object.assign(handle.style, boundsStyle);

      handle.addEventListener("dblclick", () => {
        resetSplits(group);
        renderActiveGroup();
      });

      handle.addEventListener("pointerdown", event => {
        if (event.button !== 0) return;
        event.preventDefault();
        handle.setPointerCapture(event.pointerId);
        handle.setAttribute("dragging", "true");
        tabpanels.setAttribute("zenith-split-resizing", "true");

        const onMove = moveEvent => {
          const box = tabpanels.getBoundingClientRect();
          if (box.width <= 0 || box.height <= 0) return;
          if (orient === "vertical") {
            const pct = ((moveEvent.clientX - box.left) / box.width) * 100;
            const prev = index > 0 ? group.colSplits[index - 1] : 0;
            const next = index + 1 < group.colSplits.length ? group.colSplits[index + 1] : 100;
            const clamped = Math.max(prev + MIN_PANE_PCT, Math.min(next - MIN_PANE_PCT, pct));
            group.colSplits[index] = clamped;
            handle.style.left = `${clamped}%`;
          } else {
            const pct = ((moveEvent.clientY - box.top) / box.height) * 100;
            const prev = index > 0 ? group.rowSplits[index - 1] : 0;
            const next = index + 1 < group.rowSplits.length ? group.rowSplits[index + 1] : 100;
            const clamped = Math.max(prev + MIN_PANE_PCT, Math.min(next - MIN_PANE_PCT, pct));
            group.rowSplits[index] = clamped;
            handle.style.top = `${clamped}%`;
          }
          applyRects(group);
          if (group.layout === "grid" && n === 3 && orient === "vertical") {
            const hHandle = overlay.querySelector('.zenith-split-splitter[data-orient="horizontal"]');
            if (hHandle) hHandle.style.left = `${group.colSplits[0]}%`;
          }
        };

        const onUp = () => {
          handle.removeAttribute("dragging");
          tabpanels.removeAttribute("zenith-split-resizing");
          handle.removeEventListener("pointermove", onMove);
          handle.removeEventListener("pointerup", onUp);
          handle.removeEventListener("pointercancel", onUp);
        };

        handle.addEventListener("pointermove", onMove);
        handle.addEventListener("pointerup", onUp);
        handle.addEventListener("pointercancel", onUp);
      });

      overlay.appendChild(handle);
    };

    if (group.layout === "horizontal") {
      group.rowSplits.forEach((pct, i) => {
        addSplitter("horizontal", i, { top: `${pct}%`, left: "0%", right: "0%" });
      });
    } else if (group.layout === "grid" && n >= 3) {
      const cx = group.colSplits[0] ?? 50;
      const ry = group.rowSplits[0] ?? 50;
      addSplitter("vertical", 0, { left: `${cx}%`, top: "0%", bottom: "0%" });
      addSplitter("horizontal", 0, {
        top: `${ry}%`,
        left: n === 3 ? `${cx}%` : "0%",
        right: "0%",
      });
    } else {
      group.colSplits.forEach((pct, i) => {
        addSplitter("vertical", i, { left: `${pct}%`, top: "0%", bottom: "0%" });
      });
    }
  }

  function renderActiveGroup() {
    ensureChrome();
    clearAllPanelStyles();

    if (!activeGroup || activeGroup.tabs.length < 2) {
      return;
    }

    tabpanels.setAttribute("zenith-split-view", "true");
    tabpanels.setAttribute("zen-split-view", "true");
    tabbox.setAttribute("zenith-split-view", "true");
    tabbox.setAttribute("zen-split-view", "true");

    for (const tab of activeGroup.tabs) {
      try {
        gBrowser.insertBrowser(tab);
      } catch {}
      if (tab.linkedBrowser) {
        tab.linkedBrowser.docShellIsActive = true;
      }
      tab.setAttribute("zenith-split-pane", activeGroup.id);
      const panel = document.getElementById(tab.linkedPanel);
      if (panel) {
        panel.setAttribute("zenith-split", "true");
        panel.setAttribute("zen-split", "true");
        ensurePanelFocusListener(panel, tab);
      }
    }

    applyRects(activeGroup);
    buildSplitters(activeGroup);
    overlay.hidden = false;
    toolbar.hidden = false;

    for (const btn of toolbar.querySelectorAll(".zenith-split-btn")) {
      const action = btn.dataset.splitAction;
      if (action.startsWith("layout-")) {
        btn.setAttribute("aria-pressed", String(action === `layout-${activeGroup.layout}`));
      }
      if (action === "add-pane") {
        btn.disabled = activeGroup.tabs.length >= MAX_PANES;
      }
    }

    updateActiveOutline();
  }

  function createSplit(tabs, layout = null) {
    const clean = [];
    for (const tab of tabs) {
      if (!tab || !tab.isOpen || tab.pinned || tab.splitview) continue;
      if (clean.includes(tab)) continue;
      const existing = getGroupForTab(tab);
      if (existing) unsplitGroup(existing);
      clean.push(tab);
      if (clean.length >= MAX_PANES) break;
    }
    if (clean.length < 2) return null;

    const chosenLayout =
      layout ||
      (clean.length >= 3 ? "grid" : Services.prefs.getStringPref(PREF_DEFAULT_LAYOUT, "vertical"));
    const group = {
      id: crypto.randomUUID(),
      tabs: clean,
      layout: chosenLayout,
      colSplits: [],
      rowSplits: [],
    };
    resetSplits(group);
    groups.push(group);
    activeGroup = group;
    if (!clean.includes(gBrowser.selectedTab)) {
      gBrowser.selectedTab = clean[0];
    }
    renderActiveGroup();
    return group;
  }

  function addTabToGroup(group, tab, position = "end") {
    if (!group || !tab || !tab.isOpen || tab.pinned || tab.splitview) return false;
    if (group.tabs.includes(tab) || group.tabs.length >= MAX_PANES) return false;
    const oldGroup = getGroupForTab(tab);
    if (oldGroup) unsplitGroup(oldGroup);
    if (position === "start") group.tabs.unshift(tab);
    else group.tabs.push(tab);
    if (group.tabs.length >= 3 && group.layout === "vertical") {
      group.layout = "grid";
    }
    resetSplits(group);
    if (activeGroup === group) renderActiveGroup();
    return true;
  }

  function unsplitGroup(group) {
    if (!group) return;
    const idx = groups.indexOf(group);
    if (idx >= 0) groups.splice(idx, 1);
    for (const tab of group.tabs) {
      tab.removeAttribute("zenith-split-pane");
      if (tab.linkedBrowser && !tab.selected) {
        try {
          tab.linkedBrowser.docShellIsActive = false;
        } catch {}
      }
    }
    if (activeGroup === group) {
      activeGroup = null;
      clearAllPanelStyles();
      const selected = gBrowser.selectedTab;
      if (selected?.linkedPanel) {
        document.getElementById(selected.linkedPanel)?.classList.add("deck-selected");
      }
    }
  }

  function toggleSplitView() {
    const current = gBrowser.selectedTab;
    if (!current || current.pinned) return;

    // If participating in Firefox's native split view, let it unsplit cleanly.
    if (current.splitview) {
      current.splitview.unsplitTabs?.();
      return;
    }

    const existing = getGroupForTab(current);
    if (existing) {
      unsplitGroup(existing);
      return;
    }

    const selectedMulti = (gBrowser.selectedTabs || []).filter(
      t => t.isOpen && !t.pinned && !t.hidden && !t.splitview
    );
    if (selectedMulti.length >= 2) {
      createSplit(selectedMulti.slice(0, MAX_PANES));
      return;
    }

    const visible = Array.from(gBrowser.visibleTabs || gBrowser.tabs).filter(
      t => t.isOpen && !t.hidden && !t.pinned && !t.splitview && !getGroupForTab(t) && t !== current
    );
    const peer =
      visible[0] ||
      gBrowser.addTrustedTab("about:newtab", {
        userContextId: window.ZenithWorkspaces?.containerId || 0,
        inBackground: true,
      });
    createSplit([current, peer]);
  }

  // Drag-a-tab onto webview edge to split
  function hideDropPreview() {
    if (dropPreview) dropPreview.hidden = true;
    activeDropSide = null;
  }

  function detectDropSide(event) {
    const rect = tabbox.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const relX = (event.clientX - rect.left) / rect.width;
    const relY = (event.clientY - rect.top) / rect.height;
    if (relX < 0 || relX > 1 || relY < 0 || relY > 1) return null;
    if (relX <= 0.25) return "left";
    if (relX >= 0.75) return "right";
    if (relY <= 0.22) return "top";
    if (relY >= 0.78) return "bottom";
    return null;
  }

  function updateDropPreview(side) {
    ensureChrome();
    activeDropSide = side;
    if (!side) {
      dropPreview.hidden = true;
      return;
    }
    const insetMap = {
      left: "8px 52% 8px 8px",
      right: "8px 8px 8px 52%",
      top: "8px 8px 52% 8px",
      bottom: "52% 8px 8px 8px",
    };
    dropPreview.style.inset = insetMap[side];
    dropPreview.hidden = false;
  }

  tabbox.addEventListener(
    "dragover",
    event => {
      if (!Services.prefs.getBoolPref(PREF_DRAG_SPLIT, true)) return;
      if (!event.dataTransfer?.types?.includes(window.TAB_DROP_TYPE)) return;
      const side = detectDropSide(event);
      if (!side) {
        hideDropPreview();
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      updateDropPreview(side);
    },
    true
  );

  tabbox.addEventListener(
    "dragleave",
    event => {
      if (!tabbox.contains(event.relatedTarget)) hideDropPreview();
    },
    true
  );

  tabbox.addEventListener(
    "drop",
    event => {
      const side = activeDropSide;
      hideDropPreview();
      if (!side || !event.dataTransfer?.types?.includes(window.TAB_DROP_TYPE)) return;
      const draggedTab = event.dataTransfer.mozGetDataAt(window.TAB_DROP_TYPE, 0);
      const current = gBrowser.selectedTab;
      if (!draggedTab || draggedTab === current || draggedTab.pinned || current?.pinned) return;

      event.preventDefault();
      event.stopPropagation();

      const layout = side === "top" || side === "bottom" ? "horizontal" : "vertical";
      const currentGroup = getGroupForTab(current);
      if (currentGroup && currentGroup.tabs.length < MAX_PANES) {
        addTabToGroup(currentGroup, draggedTab, side === "left" || side === "top" ? "start" : "end");
      } else {
        const pair =
          side === "left" || side === "top" ? [draggedTab, current] : [current, draggedTab];
        createSplit(pair, layout);
      }
    },
    true
  );

  // Sync on tab selection, tab close, and workspace switches
  const strip = gBrowser.tabContainer;
  strip.addEventListener("TabSelect", ({ target: tab }) => {
    if (suppressTabSelect) return;
    const group = getGroupForTab(tab);
    if (group) {
      if (activeGroup !== group) {
        activeGroup = group;
        renderActiveGroup();
      } else {
        updateActiveOutline();
      }
    } else if (activeGroup) {
      activeGroup = null;
      clearAllPanelStyles();
    }
  });

  strip.addEventListener("TabClose", ({ target: tab }) => {
    const group = getGroupForTab(tab);
    if (!group) return;
    tab.removeAttribute("zenith-split-pane");
    group.tabs = group.tabs.filter(t => t !== tab);
    if (group.tabs.length < 2) {
      unsplitGroup(group);
    } else {
      resetSplits(group);
      if (activeGroup === group) renderActiveGroup();
    }
  });

  window.addEventListener("ZenithWorkspaceChange", event => {
    if (event.detail?.changed || event.detail?.protectedView) {
      if (activeGroup) {
        activeGroup = null;
        clearAllPanelStyles();
      }
    }
  });

  // Tab context menu integration
  const contextMenu = document.getElementById("tabContextMenu");
  if (contextMenu && !document.getElementById("zenith-split-tab")) {
    const splitItem = document.createXULElement("menuitem");
    splitItem.id = "zenith-split-tab";
    splitItem.addEventListener("command", () => {
      const tab = TabContextMenu.contextTab || gBrowser.selectedTab;
      if (!tab || tab.pinned) return;
      const existing = getGroupForTab(tab);
      if (existing) {
        unsplitGroup(existing);
        return;
      }
      const multi = (gBrowser.selectedTabs || []).filter(t => t.isOpen && !t.pinned);
      if (multi.length >= 2) {
        createSplit(multi.slice(0, MAX_PANES));
        return;
      }
      const current = gBrowser.selectedTab;
      if (activeGroup && activeGroup.tabs.length < MAX_PANES && !activeGroup.tabs.includes(tab)) {
        addTabToGroup(activeGroup, tab);
      } else if (tab !== current && !current.pinned) {
        createSplit([current, tab]);
      } else {
        toggleSplitView();
      }
    });

    contextMenu.addEventListener("popupshowing", event => {
      if (event.target !== contextMenu) return;
      const tab = TabContextMenu.contextTab || gBrowser.selectedTab;
      splitItem.hidden = !tab || tab.pinned;
      const existing = tab ? getGroupForTab(tab) : null;
      if (existing) {
        splitItem.setAttribute("label", "Unsplit Tab");
      } else if (activeGroup && activeGroup.tabs.length < MAX_PANES && !activeGroup.tabs.includes(tab)) {
        splitItem.setAttribute("label", "Add Tab to Split View");
      } else {
        splitItem.setAttribute("label", "Split View with Tab");
      }
      contextMenu.append(splitItem);
    });
  }

  window.ZenithSplitView = {
    get activeGroup() {
      return activeGroup;
    },
    get groups() {
      return groups;
    },
    isTabInActiveSplit,
    createSplit,
    addTabToGroup,
    setLayout,
    unsplitGroup,
    toggle: toggleSplitView,
  };
})();
