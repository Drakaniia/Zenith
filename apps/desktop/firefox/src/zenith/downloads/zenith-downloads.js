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

  const SORTS = [
    { id: "newest", label: "Newest" },
    { id: "oldest", label: "Oldest" },
    { id: "name", label: "Name (A–Z)" },
    { id: "size", label: "Size (largest)" },
    { id: "state", label: "Status" },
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

  function downloadState(element) {
    const download = element._shell?.download;
    return download ? DownloadsCommon.stateOfDownload(download) : null;
  }

  function matchesFilter(state, filterId) {
    if (filterId === "all") {
      return true;
    }
    if (state == null) {
      return false;
    }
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

  function getTimestamp(element) {
    const t = element._shell?.download?.startTime;
    return t instanceof Date ? t.getTime() : Number(t) || 0;
  }

  function getSize(element) {
    const dl = element._shell?.download;
    if (!dl) {
      return 0;
    }
    return Math.max(0, Number(dl.totalBytes > 0 ? dl.totalBytes : dl.currentBytes) || 0);
  }

  function getName(element) {
    const path = element._shell?.download?.target?.path || "";
    const base = path ? path.split(/[\\/]/).pop() : "";
    return (base || element.getAttribute("displayName") || "").toLowerCase();
  }

  function getStateRank(state) {
    if (state === DownloadsCommon.DOWNLOAD_DOWNLOADING || state === 5 || state === 7) {
      return 0;
    }
    if (state === DownloadsCommon.DOWNLOAD_PAUSED) {
      return 1;
    }
    if (FAILED_STATES.has(state)) {
      return 2;
    }
    if (state === DownloadsCommon.DOWNLOAD_NOTSTARTED) {
      return 3;
    }
    return 4;
  }

  function getDateGroup(timestamp, now) {
    if (!timestamp) {
      return "Older";
    }
    const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const dayMs = 86400000;
    if (timestamp >= dayStart) {
      return "Today";
    }
    if (timestamp >= dayStart - dayMs) {
      return "Yesterday";
    }
    if (timestamp >= dayStart - dayMs * 6) {
      return "This week";
    }
    return "Older";
  }

  function formatBytesPerSec(bps) {
    if (!bps || bps < 1) {
      return "";
    }
    const units = ["B/s", "KiB/s", "MiB/s", "GiB/s"];
    const i = Math.min(3, Math.max(0, Math.floor(Math.log2(bps) / 10)));
    return `${(bps / 1024 ** i).toFixed(i ? 1 : 0)} ${units[i]}`;
  }

  function init() {
    const root = document.getElementById("contentAreaDownloadsView");
    const listBox = document.getElementById("downloadsListBox");
    if (!root || !listBox || document.getElementById("zenith-downloads-chrome")) {
      return;
    }

    let activeFilter = "all";
    let sortMode = "newest";
    let groupByDate = true;
    let filterTimer = null;
    let scrollRaf = 0;

    const isPrivate = PrivateBrowsingUtils.isContentWindowPrivate(window);

    const countEl = h(
      "p",
      { className: "zenith-dl-subtitle", id: "zenith-downloads-count" },
      "Loading…"
    );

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
      "Clear"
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

    const searchWrap = h(
      "div",
      { className: "zenith-dl-search-wrap" },
      svg(["M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z", "M20 20l-4-4"], "zenith-dl-search-icon"),
      searchInput,
      h("kbd", { className: "zenith-dl-search-kbd", "aria-hidden": "true" }, "/"),
      searchClearBtn
    );

    const filterGroup = h("div", {
      className: "zenith-dl-filters",
      role: "group",
      "aria-label": "Filter downloads by status",
    });

    const chipButtons = new Map();
    const chipCounts = new Map();
    for (const f of FILTERS) {
      const countSpan = h("span", { className: "zenith-dl-chip-count" });
      const btn = h(
        "button",
        {
          type: "button",
          className: "zenith-dl-chip",
          "data-filter": f.id,
          "aria-pressed": f.id === activeFilter ? "true" : "false",
        },
        f.label,
        countSpan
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
      chipCounts.set(f.id, countSpan);
      filterGroup.append(btn);
    }

    const sortSelect = h(
      "select",
      {
        id: "zenith-downloads-sort",
        className: "zenith-dl-select",
        "aria-label": "Sort downloads",
        title: "Sort downloads",
      },
      ...SORTS.map(s => h("option", { value: s.id }, s.label))
    );
    sortSelect.addEventListener("change", () => {
      sortMode = sortSelect.value;
      updateGroupBtn();
      applyFilters();
    });

    const groupBtn = h(
      "button",
      {
        type: "button",
        id: "zenith-downloads-group",
        className: "zenith-dl-btn zenith-dl-btn-sm zenith-dl-btn-icon is-active",
        "aria-pressed": "true",
        title: "Group files by date",
        "aria-label": "Group files by date",
      },
      svg(["M3 6h18", "M3 12h12", "M3 18h8"])
    );
    groupBtn.addEventListener("click", () => {
      groupByDate = !groupByDate;
      updateGroupBtn();
      applyFilters();
    });

    function updateGroupBtn() {
      const canGroup = sortMode === "newest" || sortMode === "oldest";
      groupBtn.disabled = !canGroup;
      const pressed = canGroup && groupByDate;
      groupBtn.setAttribute("aria-pressed", pressed ? "true" : "false");
      groupBtn.classList.toggle("is-active", pressed);
    }

    // Bulk selection bar for native downloads
    const bulkLabel = h("span", { className: "zenith-dl-bulk-label" });
    const bulkSelectAllBtn = h(
      "button",
      { type: "button", className: "zenith-dl-btn zenith-dl-btn-sm" },
      "Select all"
    );
    const bulkPauseBtn = h(
      "button",
      { type: "button", className: "zenith-dl-btn zenith-dl-btn-sm" },
      "Pause"
    );
    const bulkResumeBtn = h(
      "button",
      { type: "button", className: "zenith-dl-btn zenith-dl-btn-sm" },
      "Resume"
    );
    const bulkRetryBtn = h(
      "button",
      { type: "button", className: "zenith-dl-btn zenith-dl-btn-sm" },
      "Retry"
    );
    const bulkRemoveBtn = h(
      "button",
      { type: "button", className: "zenith-dl-btn zenith-dl-btn-sm is-danger" },
      "Remove"
    );
    const bulkClearSelBtn = h(
      "button",
      { type: "button", className: "zenith-dl-btn zenith-dl-btn-sm" },
      "Cancel"
    );

    const bulkBar = h(
      "div",
      { id: "zenith-downloads-bulk-bar", hidden: true, role: "region", "aria-label": "Selected downloads" },
      bulkLabel,
      h(
        "div",
        { className: "zenith-dl-bulk-actions" },
        bulkSelectAllBtn,
        bulkPauseBtn,
        bulkResumeBtn,
        bulkRetryBtn,
        bulkRemoveBtn,
        bulkClearSelBtn
      )
    );

    const titleRow = h(
      "div",
      { className: "zenith-dl-title-row" },
      h("h1", { className: "zenith-dl-title" }, "Downloads"),
      isPrivate
        ? h("span", { className: "zenith-dl-badge zenith-dl-badge-private" }, "Private")
        : null
    );

    const actionsEl = h(
      "div",
      { className: "zenith-dl-actions" },
      h("span", { className: "zenith-dl-actions-divider", "aria-hidden": "true" }),
      openFolderBtn,
      clearBtn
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
        actionsEl
      ),
      h(
        "div",
        { className: "zenith-dl-toolbar" },
        searchWrap,
        filterGroup,
        h("div", { className: "zenith-dl-view-controls" }, sortSelect, groupBtn)
      ),
      bulkBar
    );

    const torrentsMeta = h("span", { className: "zenith-dl-section-meta" });
    const torrentsHeader = h(
      "div",
      { className: "zenith-dl-section-header", id: "zenith-downloads-torrents-header", hidden: true },
      h("h2", { className: "zenith-dl-section-title" }, "Torrents"),
      torrentsMeta
    );

    const filesMeta = h("span", { className: "zenith-dl-section-meta" });
    const filesHeader = h(
      "div",
      { className: "zenith-dl-section-header", id: "zenith-downloads-files-header", hidden: true },
      h("h2", { className: "zenith-dl-section-title" }, "Files"),
      filesMeta
    );

    const resetBtn = h(
      "button",
      { type: "button", className: "zenith-dl-btn zenith-dl-btn-sm" },
      "Reset filters"
    );
    resetBtn.addEventListener("click", () => {
      searchInput.value = "";
      activeFilter = "all";
      for (const [id, chip] of chipButtons) {
        chip.setAttribute("aria-pressed", id === activeFilter ? "true" : "false");
      }
      applyFilters();
    });

    const noMatch = h(
      "div",
      { id: "zenith-downloads-no-match", hidden: true },
      h(
        "div",
        { className: "zenith-dl-empty-icon" },
        svg(["M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z", "M20 20l-4-4"])
      ),
      h("p", { className: "zenith-dl-empty-title" }, "No matching downloads"),
      h("p", { className: "zenith-dl-empty-hint" }, "Try a different search term or status filter."),
      resetBtn
    );

    // Insert before #downloadsListBox and after #downloadsListEmptyDescription
    // so Firefox's native parentNode/sibling invariants remain untouched.
    root.insertBefore(chrome, listBox);
    Services.scriptloader.loadSubScript("chrome://zenith/content/downloads/zenith-torrents.js", window);
    const torrents = window.zenithTorrentView({ root, listBox, h, svg, isPrivate, scheduleFilter });
    if (torrents.board) {
      root.insertBefore(torrentsHeader, torrents.board);
    }
    root.insertBefore(filesHeader, listBox);
    root.append(noMatch);

    // Hide divider if torrent actions were not mounted (e.g., torrents disabled).
    const divider = actionsEl.querySelector(".zenith-dl-actions-divider");
    if (divider && divider.previousElementSibling == null) {
      divider.hidden = true;
    }

    function selectedRows() {
      return Array.from(listBox.selectedItems || []).filter(item => item._shell?.download && !item.hidden);
    }

    function updateBulkBar() {
      const selected = selectedRows();
      if (!selected.length) {
        bulkBar.hidden = true;
        return;
      }
      bulkBar.hidden = false;
      bulkLabel.textContent = `${selected.length} selected`;

      let pausable = 0;
      let resumable = 0;
      let retryable = 0;
      let removable = 0;
      for (const item of selected) {
        const dl = item._shell.download;
        const st = downloadState(item);
        if (st === DownloadsCommon.DOWNLOAD_DOWNLOADING) {
          pausable++;
        } else if (st === DownloadsCommon.DOWNLOAD_PAUSED) {
          resumable++;
        } else if (FAILED_STATES.has(st)) {
          retryable++;
        }
        if (dl.stopped) {
          removable++;
        }
      }

      bulkPauseBtn.hidden = !pausable;
      bulkResumeBtn.hidden = !resumable;
      bulkRetryBtn.hidden = !retryable;
      bulkRemoveBtn.disabled = !removable;
    }

    async function runBulkCommand(kind) {
      const selected = selectedRows();
      let list = null;
      if (kind === "remove") {
        list = await Downloads.getList(isPrivate ? Downloads.PRIVATE : Downloads.PUBLIC);
      }
      for (const item of selected) {
        const shell = item._shell;
        const dl = shell?.download;
        if (!dl) {
          continue;
        }
        const st = downloadState(item);
        try {
          if (kind === "pause" && st === DownloadsCommon.DOWNLOAD_DOWNLOADING) {
            if (shell.doCommand) {
              shell.doCommand("downloadsCmd_pauseResume");
            } else {
              await dl.cancel();
            }
          } else if (kind === "resume" && st === DownloadsCommon.DOWNLOAD_PAUSED) {
            if (shell.doCommand) {
              shell.doCommand("downloadsCmd_pauseResume");
            } else {
              await dl.start();
            }
          } else if (kind === "retry" && FAILED_STATES.has(st)) {
            if (shell.doCommand) {
              shell.doCommand("downloadsCmd_retry");
            } else {
              await dl.start();
            }
          } else if (kind === "remove" && dl.stopped && list) {
            await list.remove(dl);
          }
        } catch (err) {
          console.error("[zenith] bulk action failed:", kind, err);
        }
      }
      scheduleFilter();
    }

    bulkSelectAllBtn.addEventListener("click", () => {
      for (const item of listBox.childNodes) {
        if (item._shell && !item.hidden) {
          listBox.addItemToSelection(item);
        }
      }
      updateBulkBar();
    });
    bulkPauseBtn.addEventListener("click", () => runBulkCommand("pause"));
    bulkResumeBtn.addEventListener("click", () => runBulkCommand("resume"));
    bulkRetryBtn.addEventListener("click", () => runBulkCommand("retry"));
    bulkRemoveBtn.addEventListener("click", () => runBulkCommand("remove"));
    bulkClearSelBtn.addEventListener("click", () => {
      listBox.clearSelection();
      updateBulkBar();
    });

    function applyFilters() {
      const view = listBox._placesView;
      const query = searchInput.value.trim();
      searchClearBtn.hidden = !searchInput.value.length;
      searchWrap.classList.toggle("has-value", Boolean(searchInput.value.length));

      if (view) {
        // Keep DownloadsPlacesView's searchTerm in sync so cmd_selectAll skips hidden rows.
        view._searchTerm = query;
      }

      const torrentStats = torrents.filter(activeFilter, query, sortMode);
      const counts = {
        all: torrentStats.counts?.all ?? torrentStats.total,
        active: torrentStats.counts?.active ?? 0,
        completed: torrentStats.counts?.completed ?? 0,
        failed: torrentStats.counts?.failed ?? 0,
        torrents: torrentStats.counts?.torrents ?? torrentStats.total,
        seeding: torrentStats.counts?.seeding ?? 0,
      };

      const entries = [];
      let fileTotal = 0;
      let fileVisible = 0;

      for (const item of listBox.childNodes) {
        if (!item._shell) {
          continue;
        }
        fileTotal += 1;
        counts.all += 1;
        const state = downloadState(item);
        if (ACTIVE_STATES.has(state)) {
          counts.active += 1;
        } else if (state === DownloadsCommon.DOWNLOAD_FINISHED) {
          counts.completed += 1;
        } else if (FAILED_STATES.has(state)) {
          counts.failed += 1;
        }

        const matchQuery = item._shell.matchesSearchTerm(query);
        const matchStatus = matchesFilter(state, activeFilter);
        const show = matchQuery && matchStatus;
        item.hidden = !show;
        if (show) {
          fileVisible += 1;
          entries.push({ item, state, index: entries.length });
        } else {
          if (item.selected) {
            listBox.removeItemFromSelection(item);
          }
          item.removeAttribute("data-zenith-group");
          item.removeAttribute("data-zenith-first-group");
          item.style.order = "";
        }
      }

      // Visual sorting via CSS order preserves DownloadsPlacesView's DOM ordering invariants.
      if (sortMode === "newest") {
        for (const e of entries) {
          e.item.style.order = "";
        }
      } else {
        const sorted = [...entries].sort((a, b) => {
          if (sortMode === "oldest") {
            return getTimestamp(a.item) - getTimestamp(b.item) || b.index - a.index;
          }
          if (sortMode === "name") {
            return getName(a.item).localeCompare(getName(b.item));
          }
          if (sortMode === "size") {
            return getSize(b.item) - getSize(a.item);
          }
          if (sortMode === "state") {
            return getStateRank(a.state) - getStateRank(b.state) || getTimestamp(b.item) - getTimestamp(a.item);
          }
          return 0;
        });
        sorted.forEach((e, idx) => {
          e.item.style.order = String(idx);
        });
        entries.splice(0, entries.length, ...sorted);
      }

      // Date group labels via CSS ::before so zero extra nodes enter #downloadsListBox.
      const canGroup = groupByDate && (sortMode === "newest" || sortMode === "oldest");
      const now = new Date();
      let prevGroup = null;
      let firstGroupSet = false;
      for (const e of entries) {
        e.item.removeAttribute("data-zenith-group");
        e.item.removeAttribute("data-zenith-first-group");
        if (!canGroup || entries.length === 0) {
          continue;
        }
        const label = getDateGroup(getTimestamp(e.item), now);
        if (label !== prevGroup) {
          e.item.setAttribute("data-zenith-group", label);
          if (!firstGroupSet) {
            e.item.setAttribute("data-zenith-first-group", "true");
            firstGroupSet = true;
          }
          prevGroup = label;
        }
      }

      for (const [id, span] of chipCounts) {
        const n = counts[id] || 0;
        span.textContent = id === "all" || n > 0 ? String(n) : "";
      }

      const total = torrentStats.total + fileTotal;
      const visible = torrentStats.visible + fileVisible;

      const summaryParts = [];
      if (total === 0) {
        summaryParts.push("No downloads yet");
      } else if (visible === total && !query && activeFilter === "all") {
        summaryParts.push(`${total} ${total === 1 ? "item" : "items"}`);
      } else {
        summaryParts.push(`${visible} of ${total} shown`);
      }
      if (counts.active > 0) {
        summaryParts.push(`${counts.active} active`);
      }
      const downText = formatBytesPerSec(torrentStats.downloadSpeed);
      const upText = formatBytesPerSec(torrentStats.uploadSpeed);
      if (downText) {
        summaryParts.push(`↓ ${downText}`);
      }
      if (upText) {
        summaryParts.push(`↑ ${upText}`);
      }
      countEl.textContent = summaryParts.join(" · ");

      const showBothSections = torrentStats.visible > 0 && fileVisible > 0 && !["torrents", "seeding"].includes(activeFilter);
      torrentsHeader.hidden = !showBothSections;
      filesHeader.hidden = !showBothSections;
      if (showBothSections) {
        const tMeta = [`${torrentStats.visible}`];
        if (downText) {
          tMeta.push(`↓ ${downText}`);
        }
        if (upText) {
          tMeta.push(`↑ ${upText}`);
        }
        torrentsMeta.textContent = tMeta.join(" · ");
        filesMeta.textContent = `${fileVisible}`;
      }

      const showNoMatch = total > 0 && visible === 0;
      noMatch.hidden = !showNoMatch;
      root.classList.toggle("zenith-has-no-matches", showNoMatch);

      if (view) {
        view._ensureVisibleElementsAreActive?.(false);
        clearBtn.disabled = !torrents.canClear() && !view.canClearDownloads(listBox);
      } else {
        clearBtn.disabled = !torrents.canClear();
      }

      updateBulkBar();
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

    root.addEventListener("scroll", () => {
      if (scrollRaf) {
        return;
      }
      scrollRaf = window.requestAnimationFrame(() => {
        scrollRaf = 0;
        root.classList.toggle("zenith-is-scrolled", root.scrollTop > 4);
        listBox._placesView?._ensureVisibleElementsAreActive?.(false);
      });
    });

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
      if (!torrents.clear()) {
        return;
      }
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

    listBox.addEventListener("select", updateBulkBar);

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
        !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)
      ) {
        event.preventDefault();
        searchInput.focus();
      } else if (
        event.key === "Escape" &&
        !searchInput.value &&
        selectedRows().length &&
        !root.querySelector("dialog[open]")
      ) {
        listBox.clearSelection();
        updateBulkBar();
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
        if (scrollRaf) {
          window.cancelAnimationFrame(scrollRaf);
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
