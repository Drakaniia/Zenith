/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

(() => {
  const ws = window.ZenithWorkspaces;
  const strip = document.getElementById("vertical-tabs");
  const sidebar = strip.closest("sidebar-main");
  const root = document.documentElement;
  const colors = ["#7c90d8", "#ab83d6", "#dd7e9a", "#da7959", "#d4a446", "#57a87a", "#47a8b1", "#8592a3"];
  const { glyph, tint, iconPicker, themePicker } = window.ZenithDesign;
  const xul = tag => document.createXULElement(tag);
  function el(tag, className, text) {
    const node = document.createElementNS("http://www.w3.org/1999/xhtml", tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }
  function button(label, text, action, className = "") {
    const node = el("button", className, text);
    node.type = "button";
    node.title = label;
    node.setAttribute("aria-label", label);
    if (action) node.addEventListener("click", action);
    return node;
  }
  function control(label, input) {
    const wrapper = el("label", "zw-label", label);
    wrapper.append(input);
    return wrapper;
  }

  // Firefox renders these siblings in the tab strip slot of sidebar-main.
  const header = el("div", "zw-header");
  const footer = el("div", "zw-footer");
  footer.id = "zenith-spaces-bar";
  const rail = el("div", "zw-rail");
  rail.setAttribute("role", "group");
  rail.setAttribute("aria-label", "Workspaces");
  const add = button("New workspace", "+", () => editor(), "zw-plus");
  const library = button("Workspace library", "", showLibrary, "zw-library");
  add.replaceChildren(glyph("ui-plus.svg"));
  library.append(glyph("ui-library.svg"));
  const controls = { el, button, control };
  footer.append(library, rail, add);
  for (const node of [header, footer]) {
    node.slot = "tabstrip";
    node.addEventListener("contextmenu", event => {
      event.stopPropagation();
      event.preventDefault();
    });
  }
  strip.before(header);
  strip.after(footer);

  // Zen-style sidebar: drop Firefox's built-in tool/settings buttons (they live in
  // sidebar-main's shadow root, so outer CSS can't reach them).
  if (sidebar.shadowRoot) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(".buttons-wrapper, #sidebar-tools-and-extensions-splitter { display: none !important; }");
    sidebar.shadowRoot.adoptedStyleSheets = [...sidebar.shadowRoot.adoptedStyleSheets, sheet];
  } else {
    console.warn("[zenith] sidebar-main has no shadow root; tool buttons stay visible");
  }

  const panel = xul("panel");
  panel.id = "zenith-workspace-panel";
  panel.setAttribute("type", "arrow");
  panel.setAttribute("orient", "vertical");
  const body = el("div", "zw-body");
  panel.append(body);
  document.getElementById("mainPopupSet").append(panel);
  const close = () => panel.hidePopup();
  panel.addEventListener("popupshown", () => body.querySelector(".zw-search")?.focus());
  panel.addEventListener("popuphidden", event => {
    if (event.target === panel) {
      if (editorHost.hidden) tint(ws.active);
      body.replaceChildren();
    }
  });
  function open(anchor = header) {
    if (panel.state === "closed") {
      panel.openPopup(anchor, sidebar.closest("#sidebar-container")?.getBoundingClientRect().left >
        window.innerWidth / 2 ? "start_before" : "end_before");
    }
  }

  const editorHost = el("div", "zw-editor");
  editorHost.slot = "tabstrip";
  editorHost.hidden = true;
  strip.after(editorHost);
  function endEditor() {
    editorHost.hidden = true;
    editorHost.replaceChildren();
    sidebar.removeAttribute("zw-editing");
    tint(ws.active);
  }
  function editor(space, initialTabs = []) {
    if (space && ws.locked(space.id)) return;
    close();
    const editing = !!space;
    const color = space?.color || colors[ws.spaces.length % colors.length];
    const draft = { icon: "circle.svg", angle: 155, grain: 0, opacity: 40, ...space,
      color, stops: [...(space?.stops || [color])] };
    const form = el("form", "zw-form");
    const name = el("input", "zw-name");
    name.placeholder = "Workspace name";
    name.setAttribute("aria-label", name.placeholder);
    name.maxLength = 64;
    name.value = draft.name || "";
    const detail = (child, anchor) => {
      body.replaceChildren(child);
      open(anchor);
    };
    const icon = button("Choose icon", "", () => {
      detail(iconPicker(controls, draft, value => {
        draft.icon = value;
        icon.replaceChildren(glyph(value));
        close();
      }), icon);
    }, "zw-icon");
    icon.append(glyph(draft.icon));
    const identity = el("div", "zw-row");
    identity.append(icon, name);
    const swatches = el("div", "zw-colors");
    for (const hex of colors) {
      const item = button(hex, "", () => {
        draft.color = hex;
        draft.stops = [hex];
        tint(draft);
      });
      item.style.backgroundColor = hex;
      swatches.append(item);
    }
    const theme = button("Change theme", "Change theme", () => {
      detail(themePicker(controls, draft, close), theme);
    }, "zw-theme-link");
    theme.prepend(glyph("ui-edit-theme.svg"));
    const container = el("select", "zw-container");
    for (const item of [{ id: 0, name: "No container" }, ...ws.containers()]) {
      const option = el("option", "", item.name);
      option.value = String(item.id);
      option.selected = item.id === draft.containerId;
      container.append(option);
    }
    const actions = el("div", "zw-actions");
    const confirm = button(editing ? "Save changes" : "Create workspace",
      editing ? "Save changes" : "Create workspace", null, "zw-primary");
    confirm.type = "submit";
    const validate = () => { confirm.disabled = !name.value.trim(); };
    validate();
    name.addEventListener("input", validate);
    const cancel = () => { close(); endEditor(); };
    actions.append(confirm, button("Cancel", "Cancel", cancel));
    form.append(el("h2", "", editing ? "Edit workspace" : "New workspace"),
      el("p", "", "Give your workspace a name and an icon."), identity,
      control("Default container", container), theme, swatches, actions);
    form.addEventListener("submit", event => {
      event.preventDefault();
      if (!name.value.trim()) return;
      cancel();
      ws.edit({ ...draft, name: name.value, containerId: Number(container.value) }, initialTabs);
    });
    editorHost.hidden = false;
    sidebar.setAttribute("zw-editing", "true");
    editorHost.replaceChildren(form);
    tint(draft);
    name.focus();
    name.select();
  }

  function showLibrary() {
    const search = el("input", "zw-search");
    search.type = "search";
    search.placeholder = "Search workspaces and tabs";
    search.setAttribute("aria-label", search.placeholder);
    const list = el("div", "zw-library-list");
    function renderList() {
      list.replaceChildren();
      const term = search.value.trim().toLowerCase();
      const tabs = ws.tabs();
      for (const item of [null, ...ws.spaces]) {
        const locked = item && ws.locked(item.id);
        const label = item?.name || "Essentials";
        const rows = locked ? [] : tabs.filter(tab =>
          (item ? !ws.essential(tab) && ws.owner(tab) === item.id : ws.essential(tab)) &&
          (!tab.hidden || SessionStore.getCustomTabValue(tab, "hiddenBy") === "zenith-spaces") &&
          (label + " " + tab.label).toLowerCase().includes(term));
        if (!rows.length && (!item || !label.toLowerCase().includes(term))) continue;
        const group = button(label, label, () => { close(); if (item) ws.select(item.id); }, "zw-library-heading");
        group.prepend(glyph(locked ? "lock-closed.svg" : item?.icon || "ui-essential-add.svg"));
        list.append(group);
        for (const tab of rows) {
          const jump = button(tab.label, tab.label, () => {
            close();
            if (tab.isOpen) ws.select(ws.essential(tab) ? ws.active.id : ws.owner(tab), tab);
          });
          jump.prepend(glyph(tab.pinned ? "ui-pin.svg" : "ui-tab.svg"));
          list.append(jump);
        }
      }
      if (!list.children.length) list.append(el("p", "", "No matching tabs"));
    }
    search.oninput = renderList;
    renderList();
    body.replaceChildren(el("h2", "", "Library"), search, list);
    open(library);
  }

  function menu(space, anchor) {
    const title = el("div", "zw-row zw-title");
    const create = button("New workspace", "", () => editor());
    create.append(glyph("ui-plus.svg"));
    title.append(el("h2", "", "Workspaces"), create);
    const list = el("div", "zw-list");
    const action = (label, callback) => button(label, label, () => { close(); callback(); });
    for (const item of ws.spaces) {
      const choice = action(item.name, () => ws.select(item.id));
      choice.prepend(glyph(ws.locked(item.id) ? "lock-closed.svg" : item.icon));
      choice.className = "zw-choice";
      choice.style.setProperty("--item-accent", item.color);
      choice.setAttribute("aria-pressed", String(item.id === ws.active.id));
      list.append(choice);
    }
    const tools = el("div", "zw-tools");
    const index = ws.spaces.indexOf(space);
    const remove = action("Delete workspace…", () => {
      const target = ws.spaces.find(item => item.id !== space.id);
      if (target && Services.prompt.confirm(window, "Delete workspace",
        "Delete “" + space.name + "” and move its tabs to “" + target.name + "” in all windows?")) {
        ws.remove(space.id);
      }
    });
    remove.disabled = ws.spaces.length === 1;
    const earlier = action("Move left", () => ws.reorder(space.id, ws.spaces[index - 1].id));
    const later = action("Move right", () => ws.reorder(space.id, ws.spaces[index + 1].id));
    earlier.disabled = index === 0;
    later.disabled = index === ws.spaces.length - 1;
    const order = el("div", "zw-row");
    order.append(earlier, later);
    tools.append(el("span", "zw-label", space.name),
      button("Edit workspace", "Edit workspace…", () => editor(space)), order,
      action("Unload tabs", () => ws.unload(space.id)),
      action("Unload other workspaces", () => ws.unload(space.id, true)),
      action("Close unpinned tabs…", () => ws.closeRegular(space.id)), remove);
    if (space.id === ws.active.id) {
      const split = action("Toggle Split View", () => window.ZenithChrome.toggleSplitView());
      split.prepend(glyph("ui-split.svg"));
      tools.insertBefore(split, order.nextSibling);
    }
    if (ws.locked(space.id)) {
      tools.replaceChildren(action("Unlock workspace…", async () => {
        if (await ws.locks.unlock(window)) ws.select(space.id);
      }));
    } else if (ws.locks.supported) {
      const lock = action(space.locked ? "Remove workspace lock" : "Require device sign-in", () => {
        ws.edit({ id: space.id, locked: !space.locked });
      });
      lock.prepend(glyph("lock-closed.svg"));
      tools.insertBefore(lock, remove);
      if (space.locked) {
        tools.insertBefore(action("Lock now", () => ws.locks.lockAll()), remove);
        const idle = el("select", "zw-idle");
        for (const mins of [0, 1, 5, 10, 15, 30, 60]) {
          const option = el("option", "", mins ? mins + " min" : "Never");
          option.value = mins;
          option.selected = ws.locks.idleMinutes === mins;
          idle.append(option);
        }
        idle.onchange = () => { ws.locks.idleMinutes = Number(idle.value); };
        tools.insertBefore(control("Lock after inactivity", idle), remove);
      }
    }
    const route = el("input");
    route.type = "checkbox";
    route.checked = ws.routeContainers;
    route.addEventListener("change", () => { ws.routeContainers = route.checked; });
    const label = el("label", "zw-check");
    label.append(route, "Switch to matching workspace when opening a container tab");
    body.replaceChildren(title, list, tools, label);
    open(anchor);
  }

  let dragging;
  function attachDrop(node, id) {
    node.draggable = !!id;
    node.addEventListener("dragstart", event => {
      dragging = id;
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("application/x-zenith-space", id);
    });
    node.addEventListener("dragend", () => { dragging = null; });
    node.addEventListener("dragover", event => {
      if (dragging ? !id : !event.dataTransfer.types.includes(TAB_DROP_TYPE)) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "move";
      node.classList.add("zw-drop");
    });
    node.addEventListener("dragleave", () => node.classList.remove("zw-drop"));
    node.addEventListener("drop", event => {
      event.preventDefault();
      event.stopPropagation();
      node.classList.remove("zw-drop");
      const dt = event.dataTransfer;
      if (id && dragging && dt.getData("application/x-zenith-space") === dragging) {
        ws.reorder(dragging, id);
        dragging = null;
      } else if (dt.types.includes(TAB_DROP_TYPE)) {
        const tab = dt.mozGetDataAt(TAB_DROP_TYPE, 0);
        if (tab?.documentGlobal !== window || ws.essential(tab)) return;
        const tabs = tab.multiselected ? [...gBrowser.selectedTabs] : [tab];
        if (id) ws.move(tabs, id);
        else editor(null, tabs);
      }
    });
  }
  attachDrop(add);

  const screen = el("div", "zw-locked-screen");
  const status = el("h2");
  const unlock = button("Unlock workspace", "Unlock workspace", async () => {
    unlock.disabled = true;
    try {
      if (!await ws.locks.unlock(window)) status.textContent = "Workspace still locked";
    } finally { unlock.disabled = false; }
  }, "zw-primary");
  screen.append(glyph("lock-closed.svg"), status, unlock);
  document.getElementById("tabbrowser-tabbox").append(screen);
  function render(event) {
    const active = ws.active;
    const locked = ws.locked(active.id);
    if (locked || event?.detail.changed) endEditor();
    status.textContent = active.name + " is locked";
    tint(active);
    const indicator = button(active.name + " · Workspaces", "", () => menu(ws.active, header), "zw-indicator");
    indicator.append(el("span", "zw-name", active.name));
    const options = button("Workspace options", "", () => menu(active, header), "zw-more");
    options.append(glyph("ui-menu.svg"));
    const mark = button(active.collapsed ? "Expand pinned tabs" : "Collapse pinned tabs", "", () => {
      if (locked || !sidebar.hasAttribute("expanded") || !ws.tabs().some(t =>
        t.pinned && !ws.essential(t) && ws.owner(t) === active.id)) menu(active, header);
      else ws.edit({ id: active.id, collapsed: !active.collapsed });
    }, "zw-mark");
    mark.append(glyph(locked ? "lock-closed.svg" : active.icon), glyph("ui-chevron.svg"));
    mark.setAttribute("aria-expanded", String(!active.collapsed));
    header.oncontextmenu = () => menu(active, header);
    header.replaceChildren(mark, indicator, options);
    const focused = document.activeElement?.dataset?.workspace;
    rail.replaceChildren();
    for (const space of ws.spaces) {
      const node = button(space.name, "", () => ws.select(space.id), "zw-space");
      node.append(glyph(ws.locked(space.id) ? "lock-closed.svg" : space.icon));
      node.dataset.workspace = space.id;
      node.setAttribute("aria-pressed", String(space.id === active.id));
      node.style.setProperty("--item-accent", space.color);
      node.addEventListener("contextmenu", () => menu(space, node));
      attachDrop(node, space.id);
      rail.append(node);
      if (focused === space.id) node.focus({ preventScroll: true });
      if (space.id === active.id) requestAnimationFrame(() => node.scrollIntoView({ block: "nearest", inline: "nearest" }));
    }
  }

  const context = document.getElementById("tabContextMenu");
  const shared = xul("menuitem");
  shared.id = "zenith-toggle-essential";
  shared.addEventListener("command", () => ws.toggleEssential(TabContextMenu.contextTab));
  const move = xul("menu");
  move.id = "zenith-move-workspace";
  move.setAttribute("label", "Move to workspace");
  const popup = xul("menupopup");
  move.append(popup);
  context.addEventListener("popupshowing", event => {
    if (event.target !== context) return;
    const tab = TabContextMenu.contextTab || gBrowser.selectedTab;
    const tabs = tab.multiselected ? [...gBrowser.selectedTabs] : [tab];
    shared.setAttribute("label", ws.essential(tab) ? "Remove from Essentials" : "Add to Essentials");
    shared.hidden = !!tab.splitview || tabs.length > 1;
    move.hidden = tabs.every(ws.essential);
    popup.replaceChildren();
    for (const space of ws.spaces) {
      const item = xul("menuitem");
      item.setAttribute("label", space.icon.endsWith(".svg") ? space.name : space.icon + "  " + space.name);
      item.disabled = tabs.every(t => ws.owner(t) === space.id || ws.essential(t));
      item.addEventListener("command", () => ws.move(tabs, space.id));
      popup.append(item);
    }
    const create = xul("menuitem");
    create.setAttribute("label", "New workspace…");
    create.addEventListener("command", () => setTimeout(() => editor(null, tabs), 0));
    popup.append(xul("menuseparator"), create);
    // Firefox arranges its native menu lazily on first open.
    context.append(move, shared);
  });

  window.addEventListener("keydown", event => {
    if (event.key === "Escape" && panel.state !== "closed") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === "Escape" && !editorHost.hidden) {
      event.preventDefault();
      endEditor();
      return;
    }
    if (!event.altKey || event.metaKey || event.shiftKey || event.getModifierState("AltGraph")) return;
    const key = event.key.toLowerCase();
    const step = event.ctrlKey && ({ q: -1, arrowleft: -1, e: 1, arrowright: 1 })[key];
    const item = !event.ctrlKey && /^[1-9]$/.test(key) && ws.spaces[Number(key) - 1];
    if (!step && !item) return;
    event.preventDefault();
    event.stopPropagation();
    close();
    if (step) ws.step(step);
    else ws.select(item.id);
  }, true);

  window.ZenithSidebar = { sidebar, panel, strip, header, editor, showLibrary, editorHost };
  // Keep Firefox's Back and Forward behavior outside the sidebar.
  window.removeEventListener("AppCommand", HandleAppCommandEvent, true);
  window.addEventListener("AppCommand", event => {
    if (!sidebar.matches(":hover") || ws.spaces.length < 2 || panel.state !== "closed") return;
    if (event.command !== "Back" && event.command !== "Forward") return;
    event.preventDefault();
    event.stopImmediatePropagation();
    ws.step(event.command === "Back" ? -1 : 1);
  }, true);
  window.addEventListener("AppCommand", HandleAppCommandEvent, true);
  window.addEventListener("ZenithWorkspaceChange", render);
  render();
})();
