/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

(() => {
  const HTML_NS = "http://www.w3.org/1999/xhtml";
  const SVG_NS = "http://www.w3.org/2000/svg";

  const { Downloads } = ChromeUtils.importESModule(
    "resource://gre/modules/Downloads.sys.mjs"
  );
  const { DownloadsCommon } = ChromeUtils.importESModule(
    "moz-src:///browser/components/downloads/DownloadsCommon.sys.mjs"
  );
  const { FileUtils } = ChromeUtils.importESModule(
    "resource://gre/modules/FileUtils.sys.mjs"
  );

  const FILTERS = [
    { id: "all", label: "All" },
    { id: "active", label: "Active" },
    { id: "completed", label: "Completed" },
    { id: "failed", label: "Failed" },
    { id: "torrents", label: "Torrents" },
    { id: "seeding", label: "Seeding" },
  ];

  const ACTIVE_STATES = new Set([
    DownloadsCommon.DOWNLOAD_NOTSTARTED,
    DownloadsCommon.DOWNLOAD_DOWNLOADING,
    DownloadsCommon.DOWNLOAD_PAUSED,
    5, // Queued
    7, // Scanning
  ]);

  const FAILED_STATES = new Set([
    DownloadsCommon.DOWNLOAD_FAILED,
    DownloadsCommon.DOWNLOAD_CANCELED,
    DownloadsCommon.DOWNLOAD_BLOCKED_PARENTAL,
    DownloadsCommon.DOWNLOAD_DIRTY,
    DownloadsCommon.DOWNLOAD_BLOCKED_POLICY,
    DownloadsCommon.DOWNLOAD_BLOCKED_CONTENT_ANALYSIS,
  ]);

  function h(tag, attrs = {}, ...children) {
    const node = document.createElementNS(HTML_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "className") {
        node.className = v;
      } else if (v !== undefined && v !== null && v !== false) {
        node.setAttribute(k, v === true ? "" : String(v));
      }
    }
    for (const child of children) {
      if (child != null) {
        node.append(child);
      }
    }
    return node;
  }

  function svg(paths, className = "") {
    const node = document.createElementNS(SVG_NS, "svg");
    node.setAttribute("viewBox", "0 0 24 24");
    node.setAttribute("fill", "none");
    node.setAttribute("stroke", "currentColor");
    node.setAttribute("stroke-width", "1.9");
    node.setAttribute("stroke-linecap", "round");
    node.setAttribute("stroke-linejoin", "round");
    node.setAttribute("aria-hidden", "true");
    if (className) {
      node.setAttribute("class", className);
    }
    for (const d of paths) {
      const p = document.createElementNS(SVG_NS, "path");
      p.setAttribute("d", d);
      node.append(p);
    }
    return node;
  }

  function matchesFilter(element, filterId) {
    if (filterId === "all") {
      return true;
    }
    const download = element._shell?.download;
    if (!download) {
      return false;
    }
    const state = DownloadsCommon.stateOfDownload(download);
    if (filterId === "active") {
      return ACTIVE_STATES.has(state);
    }
    if (filterId === "completed") {
      return state === DownloadsCommon.DOWNLOAD_FINISHED;
    }
    if (filterId === "failed") {
      return FAILED_STATES.has(state);
    }
    return false;
  }

  function init() {
    const root = document.getElementById("contentAreaDownloadsView");
    const listBox = document.getElementById("downloadsListBox");
    if (!root || !listBox || document.getElementById("zenith-downloads-chrome")) {
      return;
    }

    let activeFilter = "all";
    let filterTimer = null;

    const isPrivate = PrivateBrowsingUtils.isContentWindowPrivate(window);

    const countEl = h("p", { className: "zenith-dl-subtitle", id: "zenith-downloads-count" }, "Loading…");

    const openFolderBtn = h(
      "button",
      {
        type: "button",
        className: "zenith-dl-btn",
        id: "zenith-downloads-open-folder",
        title: "Open downloads folder",
      },
      svg(["M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"]),
      "Open folder"
    );

    const clearBtn = h(
      "button",
      {
        type: "button",
        className: "zenith-dl-btn",
        id: "zenith-downloads-clear",
        disabled: true,
        title: "Clear finished downloads from the list",
      },
      svg(["M3 6h18", "M8 6V4h8v2", "M6 6l1 14h10l1-14"]),
      "Clear downloads"
    );

    const searchInput = h("input", {
      type: "search",
      id: "zenith-downloads-search",
      placeholder: "Search downloads…",
      autocomplete: "off",
      spellcheck: "false",
      "aria-label": "Search downloads",
    });

    const searchClearBtn = h(
      "button",
      {
        type: "button",
        id: "zenith-downloads-search-clear",
        hidden: true,
        title: "Clear search",
        "aria-label": "Clear search",
      },
      svg(["M18 6 6 18", "M6 6l12 12"])
    );

    const filterGroup = h("div", {
      className: "zenith-dl-filters",
      role: "group",
      "aria-label": "Filter downloads by status",
    });

    const chipButtons = new Map();
    for (const f of FILTERS) {
      const btn = h(
        "button",
        {
          type: "button",
          className: "zenith-dl-chip",
          "data-filter": f.id,
          "aria-pressed": f.id === activeFilter ? "true" : "false",
        },
        f.label
      );
      btn.addEventListener("click", () => {
        if (activeFilter === f.id) {
          return;
        }
        activeFilter = f.id;
        for (const [id, chip] of chipButtons) {
          chip.setAttribute("aria-pressed", id === activeFilter ? "true" : "false");
        }
        applyFilters();
      });
      chipButtons.set(f.id, btn);
      filterGroup.append(btn);
    }

    const titleRow = h(
      "div",
      { className: "zenith-dl-title-row" },
      h("h1", { className: "zenith-dl-title" }, "Downloads"),
      isPrivate ? h("span", { className: "zenith-dl-badge" }, "Private") : null
    );

    const chrome = h(
      "header",
      { id: "zenith-downloads-chrome" },
      h(
        "div",
        { className: "zenith-dl-header" },
        h(
          "div",
          { className: "zenith-dl-title-group" },
          h(
            "div",
            { className: "zenith-dl-icon-badge" },
            svg(["M12 4v11", "M7 10l5 5 5-5", "M5 19h14"])
          ),
          h("div", { className: "zenith-dl-heading-stack" }, titleRow, countEl)
        ),
        h("div", { className: "zenith-dl-actions" }, openFolderBtn, clearBtn)
      ),
      h(
        "div",
        { className: "zenith-dl-toolbar" },
        h(
          "div",
          { className: "zenith-dl-search-wrap" },
          svg(["M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z", "M20 20l-4-4"], "zenith-dl-search-icon"),
          searchInput,
          searchClearBtn
        ),
        filterGroup
      )
    );

    const noMatch = h(
      "div",
      { id: "zenith-downloads-no-match", hidden: true },
      h("p", { className: "zenith-dl-empty-title" }, "No matching downloads"),
      h("p", { className: "zenith-dl-empty-hint" }, "Try a different search term or status filter.")
    );

    // Insert before #downloadsListBox and after #downloadsListEmptyDescription
    // so Firefox's native parentNode/sibling invariants remain untouched.
    root.insertBefore(chrome, listBox);
    Services.scriptloader.loadSubScript("chrome://zenith/content/downloads/zenith-torrents.js", window);
    const torrents = window.zenithTorrentView({ root, listBox, h, isPrivate, scheduleFilter });
    root.append(noMatch);

    function applyFilters() {
      const view = listBox._placesView;
      const query = searchInput.value.trim();
      searchClearBtn.hidden = !searchInput.value.length;

      if (view) {
        // Keep DownloadsPlacesView's searchTerm in sync so cmd_selectAll skips hidden rows.
        view._searchTerm = query;
      }

      let { total, visible } = torrents.filter(activeFilter, query);
      for (const item of listBox.childNodes) {
        if (!item._shell) {
          continue;
        }
        total += 1;
        const matchQuery = item._shell.matchesSearchTerm(query);
        const matchStatus = matchesFilter(item, activeFilter);
        const show = matchQuery && matchStatus;
        item.hidden = !show;
        if (show) {
          visible += 1;
        } else if (item.selected) {
          listBox.removeItemFromSelection(item);
        }
      }

      if (total === 0) {
        countEl.textContent = "No downloads yet";
      } else if (visible === total && !query && activeFilter === "all") {
        countEl.textContent = `${total} ${total === 1 ? "item" : "items"}`;
      } else {
        countEl.textContent = `${visible} of ${total} shown`;
      }

      const showNoMatch = total > 0 && visible === 0;
      noMatch.hidden = !showNoMatch;
      root.classList.toggle("zenith-has-no-matches", showNoMatch);

      if (view) {
        view._ensureVisibleElementsAreActive?.(false);
        clearBtn.disabled = !torrents.canClear() && !view.canClearDownloads(listBox);
      } else {
        clearBtn.disabled = true;
      }
    }

    function scheduleFilter() {
      if (filterTimer) {
        return;
      }
      filterTimer = window.setTimeout(() => {
        filterTimer = null;
        applyFilters();
      }, 40);
    }

    openFolderBtn.addEventListener("click", async () => {
      try {
        const dirPath = await Downloads.getPreferredDownloadsDirectory();
        if (dirPath) {
          DownloadsCommon.showDirectory(new FileUtils.File(dirPath));
        }
      } catch (err) {
        console.error("[zenith] failed to open downloads folder:", err);
      }
    });

    clearBtn.addEventListener("click", () => {
      if (!torrents.clear()) return;
      listBox._placesView?.downloadsCmd_clearDownloads();
      scheduleFilter();
    });

    searchInput.addEventListener("input", () => {
      applyFilters();
    });

    searchInput.addEventListener("keydown", event => {
      if (event.key === "Escape" && searchInput.value) {
        event.preventDefault();
        event.stopPropagation();
        searchInput.value = "";
        applyFilters();
        listBox.focus({ focusVisible: false });
      }
    });

    searchClearBtn.addEventListener("click", () => {
      searchInput.value = "";
      applyFilters();
      searchInput.focus();
    });

    window.addEventListener("keydown", event => {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "f"
      ) {
        event.preventDefault();
        searchInput.focus();
        searchInput.select();
      } else if (
        event.key === "/" &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        document.activeElement !== searchInput
      ) {
        event.preventDefault();
        searchInput.focus();
      }
    });

    listBox.addEventListener("InitialDownloadsLoaded", applyFilters, { once: true });

    const observer = new window.MutationObserver(scheduleFilter);
    observer.observe(listBox, {
      childList: true,
      attributes: true,
      attributeFilter: ["state"],
      subtree: true,
    });

    window.addEventListener(
      "unload",
      () => {
        observer.disconnect();
        if (filterTimer) {
          window.clearTimeout(filterTimer);
        }
      },
      { once: true }
    );

    const downloadCommands = document.getElementById("downloadCommands");
    if (downloadCommands) {
      downloadCommands.addEventListener("commandupdate", () => {
        if (listBox._placesView) {
          clearBtn.disabled = !torrents.canClear() && !listBox._placesView.canClearDownloads(listBox);
        }
      });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
