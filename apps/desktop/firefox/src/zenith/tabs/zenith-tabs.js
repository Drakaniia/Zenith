/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 * Adapted from Zen Browser's src/zen/tabs/ZenPinnedTabManager.mjs (MPL-2.0). */

(() => {
  const pinnedContainer = document.getElementById("pinned-tabs-container");
  if (!pinnedContainer || !window.gBrowser) return;

  function isDragTab(event) {
    return event.dataTransfer?.types?.includes(window.TAB_DROP_TYPE);
  }

  // Allow dragging a regular tab while holding Shift (or onto an existing Essential tile)
  // to promote it into global Essentials.
  pinnedContainer.addEventListener("dragover", event => {
    if (!isDragTab(event)) return;
    const overEssential = event.target?.closest?.(".tabbrowser-tab[zenith-essential]");
    if (!overEssential && !event.shiftKey) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    pinnedContainer.setAttribute("zenith-essential-drop", "true");
  });

  pinnedContainer.addEventListener("dragleave", event => {
    if (!pinnedContainer.contains(event.relatedTarget)) {
      pinnedContainer.removeAttribute("zenith-essential-drop");
    }
  });

  pinnedContainer.addEventListener("drop", event => {
    const dropping = pinnedContainer.hasAttribute("zenith-essential-drop");
    pinnedContainer.removeAttribute("zenith-essential-drop");
    if (!dropping || !isDragTab(event)) return;

    const tab = event.dataTransfer.mozGetDataAt(window.TAB_DROP_TYPE, 0);
    if (!tab || tab.documentGlobal !== window) return;
    if (window.ZenithWorkspaces && !window.ZenithWorkspaces.essential(tab)) {
      event.preventDefault();
      event.stopPropagation();
      window.ZenithWorkspaces.toggleEssential(tab);
    }
  });

  window.ZenithTabs = {
    get essentials() {
      return Array.from(gBrowser.tabs).filter(t => window.ZenithWorkspaces?.essential(t));
    },
    get workspacePinned() {
      const ws = window.ZenithWorkspaces;
      if (!ws) return [];
      return Array.from(gBrowser.tabs).filter(
        t => t.pinned && !ws.essential(t) && ws.owner(t) === ws.active.id
      );
    },
  };
})();
