/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 * Adapted from Zen Browser's src/zen/folders/ZenFolder.mjs and ZenFolders.mjs (MPL-2.0). */

(() => {
  const XHTML_NS = "http://www.w3.org/1999/xhtml";
  const BaseTabGroup = customElements.get("tab-group");
  if (!BaseTabGroup || !window.gBrowser) return;

  const FOLDER_SVG_MARKUP = `
    <svg width="24" height="24" viewBox="0 0 27 27" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path class="back" d="M8 5.625H11.9473C12.4866 5.625 13.0105 5.80861 13.4316 6.14551L14.2881 6.83105C14.9308 7.34508 15.7298 7.625 16.5527 7.625H20C21.3117 7.625 22.375 8.68832 22.375 10V20C22.375 21.3117 21.3117 22.375 20 22.375H8C6.68832 22.375 5.625 21.3117 5.625 20V8C5.625 6.68832 6.68832 5.625 8 5.625Z" style="fill: var(--zen-folder-behind-bgcolor); stroke: var(--zen-folder-stroke); stroke-width: 1.4px;"/>
      <rect class="front" x="5.625" y="9.625" width="16.75" height="12.75" rx="2.5" style="fill: var(--zen-folder-front-bgcolor); stroke: var(--zen-folder-stroke); stroke-width: 1.4px;"/>
      <g class="dots" style="fill: var(--zen-folder-stroke);">
        <circle cx="10" cy="16" r="1.25"/>
        <circle cx="14" cy="16" r="1.25"/>
        <circle cx="18" cy="16" r="1.25"/>
      </g>
    </svg>`;

  const folderTemplate = new DOMParser().parseFromString(
    FOLDER_SVG_MARKUP,
    "image/svg+xml"
  ).documentElement;

  class ZenithFolder extends BaseTabGroup {
    #zenithInitialized = false;
    #countBadge = null;

    get isZenFolder() {
      return true;
    }

    connectedCallback() {
      super.connectedCallback();
      this.#ensureFolderChrome();
      this.syncZenithState();
    }

    #ensureFolderChrome() {
      const highlight =
        this.querySelector(".tab-group-label-hover-highlight") ||
        this.querySelector(".tab-group-label-container");
      if (!highlight) return;

      if (!highlight.querySelector(".zen-folder-icon")) {
        const iconWrap = document.createElementNS(XHTML_NS, "span");
        iconWrap.className = "zen-folder-icon";
        iconWrap.setAttribute("aria-hidden", "true");
        iconWrap.appendChild(folderTemplate.cloneNode(true));
        highlight.prepend(iconWrap);
      }

      if (!highlight.querySelector(".zen-folder-count")) {
        const badge = document.createElementNS(XHTML_NS, "span");
        badge.className = "zen-folder-count";
        highlight.appendChild(badge);
        this.#countBadge = badge;
      } else {
        this.#countBadge = highlight.querySelector(".zen-folder-count");
      }

      if (!this.#zenithInitialized) {
        this.#zenithInitialized = true;
        this.addEventListener("TabGrouped", () => this.syncZenithState());
        this.addEventListener("TabUngrouped", () => this.syncZenithState());
        this.addEventListener("TabGroupCollapse", () => this.syncZenithState());
        this.addEventListener("TabGroupExpand", () => this.syncZenithState());
      }
    }

    syncZenithState() {
      const allTabs = this.tabs || [];
      const visibleCount = allTabs.filter(t => !t.closing).length;
      if (this.#countBadge) {
        this.#countBadge.textContent = visibleCount > 0 ? String(visibleCount) : "";
        this.#countBadge.hidden = visibleCount === 0;
      }
      const hasActive = allTabs.some(t => t.selected);
      this.toggleAttribute("zenith-has-active", hasActive);
      this.toggleAttribute("has-active", hasActive);
    }

    unloadTabs() {
      for (const tab of this.tabs || []) {
        if (
          !tab.selected &&
          !tab.hasAttribute("soundplaying") &&
          !tab.hasAttribute("sharing") &&
          !(window.ZenithSplitView?.isTabInActiveSplit?.(tab))
        ) {
          try {
            gBrowser.discardBrowser(tab);
          } catch {}
        }
      }
    }
  }

  if (!customElements.get("zen-folder")) {
    customElements.define("zen-folder", ZenithFolder);
  }

  // Upgrade any pre-existing <tab-group> restored before this script ran.
  function syncAllFolders() {
    for (const group of gBrowser.tabGroups || []) {
      if (typeof group.syncZenithState === "function") {
        group.syncZenithState();
      }
    }
  }

  function createFolder(tabs, options = {}) {
    const targets = (tabs?.length ? tabs : [gBrowser.selectedTab]).filter(
      t => t && t.isOpen && !t.pinned
    );
    if (!targets.length) return null;
    const label = options.label ?? "New Folder";
    const group = gBrowser.addTabGroup(targets, {
      label,
      color: options.color || null,
      insertBefore: options.insertBefore || targets[0],
    });
    if (group && typeof group.syncZenithState === "function") {
      group.syncZenithState();
    }
    return group;
  }

  // Wire "New Tab Folder" and "Unload Folder Tabs" into #tabContextMenu
  const contextMenu = document.getElementById("tabContextMenu");
  if (contextMenu && !document.getElementById("zenith-new-folder")) {
    const newFolderItem = document.createXULElement("menuitem");
    newFolderItem.id = "zenith-new-folder";
    newFolderItem.setAttribute("label", "Add to New Tab Folder");
    newFolderItem.addEventListener("command", () => {
      const tab = TabContextMenu.contextTab || gBrowser.selectedTab;
      const selected = tab?.multiselected ? [...gBrowser.selectedTabs] : [tab];
      const folder = createFolder(selected, { label: "Folder" });
      if (folder && gBrowser.tabGroupMenu?.openEditModal) {
        setTimeout(() => {
          try {
            gBrowser.tabGroupMenu.openEditModal(folder);
          } catch {}
        }, 40);
      }
    });

    const unloadFolderItem = document.createXULElement("menuitem");
    unloadFolderItem.id = "zenith-unload-folder";
    unloadFolderItem.setAttribute("label", "Unload Tabs in Folder");
    unloadFolderItem.addEventListener("command", () => {
      const tab = TabContextMenu.contextTab || gBrowser.selectedTab;
      const folder = tab?.group;
      if (folder?.unloadTabs) {
        folder.unloadTabs();
      } else if (folder?.tabs) {
        for (const t of folder.tabs) {
          if (!t.selected) {
            try {
              gBrowser.discardBrowser(t);
            } catch {}
          }
        }
      }
    });

    contextMenu.addEventListener("popupshowing", event => {
      if (event.target !== contextMenu) return;
      const tab = TabContextMenu.contextTab || gBrowser.selectedTab;
      newFolderItem.hidden = !tab || tab.pinned;
      unloadFolderItem.hidden = !tab?.group;
      contextMenu.append(newFolderItem, unloadFolderItem);
    });
  }

  const strip = gBrowser.tabContainer;
  for (const ev of ["TabSelect", "TabGrouped", "TabUngrouped", "TabClose", "TabGroupCollapse", "TabGroupExpand"]) {
    strip.addEventListener(ev, syncAllFolders);
  }
  syncAllFolders();

  window.ZenithFolders = {
    createFolder,
    syncAll: syncAllFolders,
    isFolder: el => Boolean(el?.isZenFolder || el?.tagName === "zen-folder"),
  };
})();
