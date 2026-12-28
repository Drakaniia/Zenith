/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Zenith Video Downloader: toolbar indicator + unified VDH-style card panel
// opened from either the #nav-bar toolbar button or the docked above-video pill.
(() => {
  const HTML_NS = "http://www.w3.org/1999/xhtml";
  const SVG_NS = "http://www.w3.org/2000/svg";
  const RING_CIRCUMFERENCE = 2 * Math.PI * 10;
  const PANEL_WIDTH = 438;
  const AUTO_PROBE_LIMIT = 4;

  let service = null;
  let btn = null;
  let badgeEl = null;
  let ringEl = null;
  let panel = null;
  let activePopover = null; // floating format or overflow menu DOM node
  let panelOpen = false;
  let customAnchor = null; // { left, top, right, bottom } when opened from video pill

  // Filter / UI state
  let activeFilter = "all"; // "all" | "page" | "active" | "done"
  let searchOpen = false;
  let searchQuery = "";
  let activeDrawer = ""; // "" | "missing" | "paste" | "help"
  let pasteValue = "";
  let pendingFocus = ""; // "search" | "paste" | ""
  let toastText = "";
  let toastTimer = 0;

  // Per-card interactive state
  let probedByUrl = new Map(); // url -> { loading, probeId, engine, item, error }
  let pastedItems = []; // Array<{ key, probeId, item, playlistTitle }>
  let playlistBanner = null; // { title, count }
  let cardSelection = new Map(); // cardKey -> { variantId, audioFormat, audioId, subUrls: Set }
  let dismissedKeys = new Set(); // ready card keys dismissed on current page
  let confirmDeleteJobId = "";
  let expandedDebugJobId = "";
  let lastAutoProbedUrls = new Set();
  let autoPageProbedKey = "";
  let unsubscribe = null;

  function el(tag, attrs = {}, text = "") {
    const node = document.createElementNS(HTML_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null) continue;
      if (k === "className") node.className = v;
      else if (k === "hidden") node.hidden = Boolean(v);
      else node.setAttribute(k, String(v));
    }
    if (text) node.textContent = text;
    return node;
  }

  function svgEl(tag, attrs = {}) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, String(v));
    }
    return node;
  }

  function iconSvg(paths, viewBox = "0 0 24 24", opts = {}) {
    const svg = svgEl("svg", { viewBox, fill: opts.fill || "none" });
    for (const p of paths) {
      if (typeof p === "string") {
        svg.appendChild(
          svgEl("path", {
            d: p,
            stroke: opts.stroke ?? "currentColor",
            "stroke-width": opts.strokeWidth ?? "1.9",
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
            fill: opts.pathFill || "none",
          })
        );
      } else {
        svg.appendChild(svgEl(p.tag, p.attrs));
      }
    }
    return svg;
  }

  function brandIconSvg() {
    const svg = svgEl("svg", { viewBox: "0 0 32 32", class: "zm-brand-icon" });
    const defs = svgEl("defs");
    const grad = svgEl("linearGradient", { id: "zm-brand-grad", x1: "0.1", y1: "0", x2: "0.9", y2: "1" });
    grad.append(
      svgEl("stop", { offset: "0", "stop-color": "#5B6CFF" }),
      svgEl("stop", { offset: "0.55", "stop-color": "#8B5CF6" }),
      svgEl("stop", { offset: "1", "stop-color": "#E5489E" })
    );
    defs.appendChild(grad);
    svg.append(
      defs,
      svgEl("rect", { x: "2", y: "2", width: "28", height: "28", rx: "7", fill: "url(#zm-brand-grad)" }),
      svgEl("circle", { cx: "16", cy: "11.2", r: "3", fill: "#ffffff" }),
      svgEl("path", {
        d: "M7.8 22.4 L16 15.2 L24.2 22.4",
        fill: "none",
        stroke: "#ffffff",
        "stroke-width": "3.1",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      })
    );
    return svg;
  }

  function fmtBytes(b) {
    if (!b || b <= 0) return "";
    const units = ["B", "KB", "MB", "GB"];
    let v = b;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i++;
    }
    return `${v >= 10 || i === 0 ? v.toFixed(0) : v.toFixed(1)}${units[i]}`;
  }

  function fmtSpeed(bps) {
    if (!bps || bps <= 0) return "";
    return `${fmtBytes(bps)}/s`;
  }

  function fmtBitrateRate(bps) {
    if (!bps || bps <= 0) return "";
    const bytesPerSec = bps / 8;
    if (bytesPerSec >= 1024 * 1024) return `${(bytesPerSec / (1024 * 1024)).toFixed(1)}MB/s`;
    return `${Math.max(1, Math.round(bytesPerSec / 1024))}KB/s`;
  }

  function fmtDuration(sec) {
    const s = Math.floor(Number(sec) || 0);
    if (!Number.isFinite(s) || s <= 0) return "";
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const pad = n => String(n).padStart(2, "0");
    return h > 0 ? `${pad(h)}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
  }

  function fmtEta(job) {
    if (!job || !job.speed_bps || !job.total_bytes || job.downloaded_bytes >= job.total_bytes) return "";
    const secs = Math.ceil((job.total_bytes - job.downloaded_bytes) / job.speed_bps);
    if (!Number.isFinite(secs) || secs <= 0 || secs > 86400) return "";
    if (secs < 60) return `${secs}s left`;
    const m = Math.floor(secs / 60);
    const r = secs % 60;
    return `${m}m ${r}s left`;
  }

  function showToast(msg) {
    toastText = msg;
    if (toastTimer) window.clearTimeout(toastTimer);
    renderPanel();
    toastTimer = window.setTimeout(() => {
      toastText = "";
      renderPanel();
    }, 2400);
  }

  function copyText(text) {
    try {
      Cc["@mozilla.org/widget/clipboardhelper;1"]
        .getService(Ci.nsIClipboardHelper)
        .copyString(String(text || ""));
      showToast("Copied to clipboard");
    } catch {
      showToast("Could not copy to clipboard");
    }
  }

  async function pickSaveTarget(defaultStem, defaultExt) {
    try {
      const fp = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
      fp.init(window.browsingContext, "Download Video As", Ci.nsIFilePicker.modeSave);
      const cleanExt = (defaultExt || "mp4").replace(/^\./, "");
      const cleanStem = (defaultStem || "video").replace(/[<>:"/\\|?*]+/g, " ").trim() || "video";
      fp.defaultString = `${cleanStem}.${cleanExt}`;
      fp.defaultExtension = cleanExt;
      fp.appendFilters(Ci.nsIFilePicker.filterAll);
      const rv = await new Promise(resolve => fp.open(resolve));
      if (rv !== Ci.nsIFilePicker.returnOK && rv !== Ci.nsIFilePicker.returnReplace) return null;
      const file = fp.file;
      if (!file) return null;
      const dir = file.parent?.path || "";
      const stem = (file.leafName || "").replace(/\.[^.]+$/, "").trim() || cleanStem;
      return { dir, title: stem };
    } catch (err) {
      console.error("[zenith-media] filepicker failed:", err);
      return null;
    }
  }

  function activeTabInfo() {
    const tab = window.gBrowser?.selectedTab;
    const browser = tab?.linkedBrowser;
    const url = browser?.currentURI?.spec || "";
    let host = "";
    try {
      if (/^https?:\/\//i.test(url)) host = new URL(url).hostname.toLowerCase();
    } catch {}
    return {
      browserId: browser?.browserId || 0,
      userContextId: Number(tab?.getAttribute("usercontextid") || 0),
      url,
      host,
      title: browser?.contentTitle || tab?.label || "Video",
    };
  }

  function closeActivePopover() {
    if (activePopover) {
      activePopover.remove();
      activePopover = null;
    }
  }

  function createHeaderButton() {
    const target =
      document.getElementById("nav-bar-customization-target") ||
      document.getElementById("nav-bar");
    if (!target || document.getElementById("zenith-media-button")) return;

    const button = document.createXULElement("toolbarbutton");
    button.id = "zenith-media-button";
    button.className = "toolbarbutton-1 chromeclass-toolbar-additional zenith-header-media-btn";
    button.setAttribute("tooltiptext", "Zenith Video Downloader");
    button.setAttribute("label", "Video Downloader");

    const wrap = el("span", { className: "zenith-media-btn-inner" });
    const svg = svgEl("svg", { viewBox: "0 0 24 24", class: "zenith-media-btn-svg" });
    const ringTrack = svgEl("circle", {
      cx: "12",
      cy: "12",
      r: "10",
      class: "zenith-media-ring-track",
    });
    const ring = svgEl("circle", {
      cx: "12",
      cy: "12",
      r: "10",
      class: "zenith-media-ring-progress",
      "stroke-dasharray": String(RING_CIRCUMFERENCE),
      "stroke-dashoffset": String(RING_CIRCUMFERENCE),
    });
    const icon = svgEl("path", {
      d: "M5 7.5A1.5 1.5 0 0 1 6.5 6h11A1.5 1.5 0 0 1 19 7.5v9a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 16.5v-9ZM10.2 9.4v5.2l4.4-2.6-4.4-2.6Z",
      class: "zenith-media-btn-icon",
    });
    svg.append(ringTrack, ring, icon);

    const badge = el("span", { className: "zenith-media-badge", hidden: true });
    wrap.append(svg, badge);
    button.appendChild(wrap);
    button.addEventListener("command", () => togglePanel(null));

    const downloadsBtn = document.getElementById("downloads-button");
    if (downloadsBtn && downloadsBtn.parentNode === target) {
      target.insertBefore(button, downloadsBtn);
    } else {
      target.appendChild(button);
    }

    btn = button;
    badgeEl = badge;
    ringEl = ring;
  }

  function ensurePanelDom() {
    if (panel) return;
    panel = el("div", { id: "zenith-media-panel", hidden: true, "data-theme": "auto" });
    panel.addEventListener("click", e => {
      e.stopPropagation();
      if (activePopover && !activePopover.contains(e.target)) {
        closeActivePopover();
      }
    });
    document.getElementById("main-window")?.appendChild(panel);

    window.addEventListener(
      "mousedown",
      e => {
        if (!panelOpen) return;
        if (activePopover && activePopover.contains(e.target)) return;
        if (panel.contains(e.target)) {
          if (activePopover && !e.target.closest?.(".zm-fmt-pill, .zm-split-side, .zm-track-dot")) {
            closeActivePopover();
          }
          return;
        }
        if (btn?.contains(e.target)) return;
        closePanel();
      },
      true
    );
    window.addEventListener(
      "keydown",
      e => {
        if (e.key === "Escape" && panelOpen) {
          e.preventDefault();
          if (activePopover) {
            closeActivePopover();
          } else {
            closePanel();
          }
        }
      },
      true
    );
  }

  function positionPanel() {
    if (!panel) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const estH = Math.min(640, Math.max(360, panel.offsetHeight || 460));

    let left;
    let top;
    const a = customAnchor;
    const anchorValid =
      a &&
      a.right > 20 &&
      a.left < vw - 20 &&
      a.bottom > 20 &&
      a.top < vh - 20;

    if (anchorValid) {
      left = Math.max(10, Math.min(vw - PANEL_WIDTH - 10, Math.round(a.right - PANEL_WIDTH)));
      const below = Math.round(a.bottom + 8);
      const above = Math.round(a.top - estH - 8);
      if (below + estH <= vh - 10) top = below;
      else if (above >= 40) top = above;
      else top = Math.max(44, Math.min(vh - estH - 10, below));
    } else if (btn) {
      const rect = btn.getBoundingClientRect();
      const below = Math.round(rect.bottom + 8);
      const above = Math.round(rect.top - estH - 8);
      // Flip upward when button sits near the bottom of the viewport (e.g. sidebar footer).
      if (below + estH <= vh - 10) top = below;
      else if (above >= 12) top = above;
      else top = Math.max(12, Math.min(vh - estH - 10, above));
      const inSidebar = Boolean(btn.closest("#sidebar-container"));
      const desiredLeft = inSidebar ? Math.round(rect.left) : Math.round(rect.right - PANEL_WIDTH);
      left = Math.max(10, Math.min(vw - PANEL_WIDTH - 10, desiredLeft));
    } else {
      left = Math.max(10, vw - PANEL_WIDTH - 16);
      top = 56;
    }

    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
  }

  function openPanel(anchor = null) {
    ensurePanelDom();
    closeActivePopover();
    customAnchor = anchor;
    panelOpen = true;
    panel.hidden = false;
    btn?.setAttribute("open", "true");
    renderPanel();
    positionPanel();
    requestAnimationFrame(() => {
      if (panelOpen) positionPanel();
    });
    autoProbeCurrentTab();
  }

  function openPanelFromVideo(chromeAnchor, _videoMeta) {
    if (panelOpen && customAnchor) {
      closePanel();
      return;
    }
    openPanel(chromeAnchor || null);
  }

  function closePanel() {
    closeActivePopover();
    if (!panel) return;
    panelOpen = false;
    customAnchor = null;
    confirmDeleteJobId = "";
    panel.hidden = true;
    btn?.removeAttribute("open");
  }

  function togglePanel(anchor = null) {
    if (panelOpen) closePanel();
    else openPanel(anchor);
  }

  function autoProbeCurrentTab() {
    if (!service) return;
    const tab = activeTabInfo();
    const streams = service.getStreams(tab.browserId);
    if (streams.length) {
      let queued = 0;
      for (const s of streams) {
        if (queued >= AUTO_PROBE_LIMIT) break;
        if (lastAutoProbedUrls.has(s.url) || probedByUrl.has(s.url)) continue;
        lastAutoProbedUrls.add(s.url);
        queued++;
        probeStreamUrl(s.url, false, tab, {
          title: s.title || tab.title,
          thumbnail: s.thumbnail,
          duration: s.duration,
          width: s.width,
          height: s.height,
        });
      }
      return;
    }
    // If video playback is active via MSE/blob with no direct stream captured, auto-check page URL via yt-dlp.
    const helper = service.getHelperStatus();
    if (
      service.hasPlaybackSeen(tab.browserId) &&
      helper.yt_dlp &&
      /^https?:\/\//i.test(tab.url) &&
      autoPageProbedKey !== `${tab.browserId}|${tab.url}`
    ) {
      autoPageProbedKey = `${tab.browserId}|${tab.url}`;
      probeStreamUrl(tab.url, true, tab, service.getVideoMeta(tab.browserId));
    }
  }

  async function probeStreamUrl(targetUrl, preferYtdlp = false, tabOverride = null, fallbackMeta = null) {
    if (!service) return;
    const tab = tabOverride || activeTabInfo();
    const url = (targetUrl || "").trim();
    if (!/^https?:\/\//i.test(url)) return;

    probedByUrl.set(url, {
      loading: true,
      probeId: "",
      engine: "none",
      item: null,
      error: "",
      hint: "",
    });
    renderPanel();

    try {
      const res = await service.probeUrl({
        url,
        title: fallbackMeta?.title || tab.title,
        referer: /^https?:\/\//i.test(tab.url) ? tab.url : url,
        userContextId: tab.userContextId,
        preferYtdlp,
      });
      if (!res?.ok) {
        probedByUrl.set(url, {
          loading: false,
          probeId: "",
          engine: "none",
          item: null,
          error: res?.error || "Could not inspect stream",
          hint: "",
        });
      } else {
        const pr = res.probe_result || {};
        const items = pr.items || [];
        if (items.length > 1 || pr.is_playlist) {
          playlistBanner = {
            title: pr.playlist_title || "Playlist",
            count: items.length,
          };
          pastedItems = items.map((it, idx) => ({
            key: `pl:${idx}:${it.url}`,
            probeId: "",
            item: it,
            fromPaste: true,
          }));
          probedByUrl.delete(url);
        } else if (items.length === 1) {
          const item = { ...items[0] };
          if (!item.thumbnail && fallbackMeta?.thumbnail) item.thumbnail = fallbackMeta.thumbnail;
          if (!item.duration && fallbackMeta?.duration) item.duration = fallbackMeta.duration;
          if (!item.width && fallbackMeta?.width) item.width = fallbackMeta.width;
          if (!item.height && fallbackMeta?.height) item.height = fallbackMeta.height;
          probedByUrl.set(url, {
            loading: false,
            probeId: pr.probe_id || "",
            engine: pr.engine || "none",
            item,
            error: "",
            hint: pr.hint || "",
          });
        } else {
          probedByUrl.set(url, {
            loading: false,
            probeId: "",
            engine: "none",
            item: null,
            error: "",
            hint: pr.hint || "No downloadable stream found at this URL.",
          });
        }
      }
    } catch (err) {
      probedByUrl.set(url, {
        loading: false,
        probeId: "",
        engine: "none",
        item: null,
        error: err?.message || String(err),
        hint: "",
      });
    }
    renderPanel();
  }

  async function probePastedUrl(rawUrl, preferYtdlp = false) {
    const url = (rawUrl || "").trim();
    if (!/^https?:\/\//i.test(url)) {
      showToast("Enter a valid http:// or https:// link");
      return;
    }
    const tab = activeTabInfo();
    activeDrawer = "";
    playlistBanner = null;
    probedByUrl.set(url, { loading: true, probeId: "", engine: "none", item: null, error: "", hint: "" });
    pastedItems = pastedItems.filter(p => p.item.url !== url);
    renderPanel();

    try {
      const res = await service.probeUrl({
        url,
        title: "",
        referer: /^https?:\/\//i.test(tab.url) ? tab.url : url,
        userContextId: tab.userContextId,
        preferYtdlp,
      });
      probedByUrl.delete(url);
      if (!res?.ok) {
        showToast(res?.error || "Could not inspect URL");
      } else {
        const pr = res.probe_result || {};
        const items = pr.items || [];
        if (!items.length) {
          showToast(pr.hint || "No downloadable video found at that URL");
        } else if (items.length > 1 || pr.is_playlist) {
          playlistBanner = { title: pr.playlist_title || "Playlist", count: items.length };
          pastedItems = items.map((it, idx) => ({
            key: `pl:${idx}:${it.url}`,
            probeId: "",
            item: it,
            fromPaste: true,
          }));
          activeFilter = "all";
        } else {
          pastedItems.unshift({
            key: `paste:${items[0].url}`,
            probeId: pr.probe_id || "",
            item: items[0],
            fromPaste: true,
          });
          activeFilter = "all";
        }
      }
    } catch (err) {
      probedByUrl.delete(url);
      showToast(err?.message || String(err));
    }
    renderPanel();
  }

  function mergedSubtitles(item, tab) {
    const out = [];
    const seen = new Set();
    const pageSubs = tab ? service.getSubtitles(tab.browserId) : [];
    for (const s of [...(item?.subtitles || []), ...pageSubs]) {
      if (!s?.url || seen.has(s.url)) continue;
      seen.add(s.url);
      out.push({
        url: s.url,
        lang: s.lang || "",
        label: s.label || s.lang || `Subtitle ${out.length + 1}`,
        default: Boolean(s.default),
      });
    }
    return out.slice(0, 8);
  }

  function pickDefaultSelection(item, settings, tab) {
    const prefQ = settings.preferredQuality || "best";
    const prefC = settings.preferredContainer || "auto";
    const variants = item.variants || [];
    let audioFormat = prefQ === "audio" ? "m4a" : "video";
    let variant = variants[0] || null;

    if (audioFormat === "video" && variants.length) {
      const targetH = /^\d+$/.test(prefQ) ? Number(prefQ) : 0;
      const matchesContainer = v =>
        prefC === "auto" || (v.ext || item.ext || "mp4").toLowerCase() === prefC;

      const videoVariants = variants.filter(v => !v.audio_only);
      const pool = videoVariants.length ? videoVariants : variants;
      const cPool = pool.filter(matchesContainer);
      const candidates = cPool.length ? cPool : pool;

      if (targetH > 0) {
        variant =
          candidates.find(v => Number(v.height) <= targetH) ||
          candidates[candidates.length - 1] ||
          candidates[0];
      } else {
        variant = candidates[0];
      }
    }

    const subUrls = new Set();
    if (settings.autoSubtitles) {
      const subs = mergedSubtitles(item, tab);
      const def = subs.find(s => s.default) || subs[0];
      if (def?.url) subUrls.add(def.url);
    }

    return {
      variantId: variant?.id || "",
      audioFormat,
      audioId: "",
      subUrls,
    };
  }

  function getSelection(cardKey, item, tab) {
    if (!cardSelection.has(cardKey)) {
      cardSelection.set(cardKey, pickDefaultSelection(item, service.getSettings(), tab));
    }
    return cardSelection.get(cardKey);
  }

  function formatOptionLine(variant, fallbackExt) {
    const ext = (variant.ext || fallbackExt || "mp4").toUpperCase();
    const dim =
      variant.width && variant.height
        ? `${variant.width}x${variant.height}`
        : variant.height
        ? `${variant.height}p`
        : variant.label || "Best";
    const rate = variant.bandwidth
      ? fmtBitrateRate(variant.bandwidth)
      : variant.size_bytes
      ? fmtBytes(variant.size_bytes)
      : "";
    return [ext, dim, rate].filter(Boolean).join(" - ");
  }

  function formatPillParts(item, sel) {
    if (sel.audioFormat && sel.audioFormat !== "video") {
      return { ext: sel.audioFormat.toUpperCase(), res: "Audio" };
    }
    const v = (item.variants || []).find(x => x.id === sel.variantId) || item.variants?.[0];
    const ext = (v?.ext || item.ext || "MP4").toUpperCase();
    let res = "Best";
    if (item.is_live) res = "LIVE";
    else if (v?.audio_only || item.audio_only) res = "Audio";
    else if (v?.height) res = `${v.height}p${v.fps && v.fps > 31 ? Math.round(v.fps) : ""}`;
    else if (item.height) res = `${item.height}p`;
    return { ext, res };
  }

  async function startCardDownload(entry, tab, overrideSave = null) {
    if (!service || !entry?.item) return;
    const item = entry.item;
    const sel = getSelection(entry.key, item, tab);
    const variant = (item.variants || []).find(v => v.id === sel.variantId) || item.variants?.[0] || null;
    const allSubs = mergedSubtitles(item, entry.fromPaste ? null : tab);
    const chosenSubs =
      sel.audioFormat === "video"
        ? allSubs
            .filter(s => sel.subUrls.has(s.url))
            .map(s => ({ url: s.url, lang: s.lang || null, label: s.label || null, default: s.default }))
        : [];
    const ext = sel.audioFormat !== "video" ? sel.audioFormat : variant?.ext || item.ext || "mp4";
    const qualityLabel =
      sel.audioFormat !== "video"
        ? sel.audioFormat.toUpperCase()
        : variant?.height
        ? `${variant.height}p`
        : variant?.label || "Best";

    try {
      const res = await service.startDownload({
        url: item.url,
        probeId: entry.probeId || null,
        variantId: variant?.id || null,
        audioId: sel.audioId || null,
        outputFormat: sel.audioFormat,
        outputDir: overrideSave?.dir || null,
        title: overrideSave?.title || item.title || tab.title || "Video",
        qualityLabel,
        referer: /^https?:\/\//i.test(tab.url) ? tab.url : item.url,
        userContextId: tab.userContextId,
        forceYtdlp: item.kind === "ytdlp",
        isLive: Boolean(item.is_live),
        subtitles: chosenSubs,
        thumbnail: item.thumbnail || null,
        duration: item.duration || null,
        ext,
        width: variant?.width || item.width || null,
        height: variant?.height || item.height || null,
      });
      if (!res?.ok) {
        showToast(res?.error || "Failed to start download");
      }
    } catch (err) {
      showToast(err?.message || String(err));
    }
  }

  function buildReadyEntries(tab) {
    const entries = [];
    const seenUrls = new Set();

    // 1. Pasted / playlist items first.
    for (const p of pastedItems) {
      if (dismissedKeys.has(p.key)) continue;
      seenUrls.add(p.item.url);
      entries.push(p);
    }

    // 2. Detected streams on current tab (enriched with probe results & <video> metadata).
    const streams = service.getStreams(tab.browserId);
    for (const s of streams) {
      if (seenUrls.has(s.url)) continue;
      seenUrls.add(s.url);
      const key = `stream:${s.url}`;
      if (dismissedKeys.has(key)) continue;
      const probed = probedByUrl.get(s.url);
      if (probed?.item) {
        entries.push({
          key,
          probeId: probed.probeId,
          loading: false,
          item: probed.item,
          fromPaste: false,
        });
      } else {
        const ext = s.kind === "audio" ? "m4a" : "mp4";
        entries.push({
          key,
          probeId: "",
          loading: Boolean(probed?.loading),
          error: probed?.error || "",
          item: {
            id: key,
            kind: s.kind || "direct",
            url: s.url,
            title: s.title || tab.title || "Video",
            ext,
            size_bytes: s.size || null,
            duration: s.duration || null,
            width: s.width || null,
            height: s.height || null,
            audio_only: s.kind === "audio",
            is_live: false,
            protected: false,
            note: "",
            thumbnail: s.thumbnail || null,
            variants: [
              {
                id: "",
                label: s.height ? `${s.height}p` : "Best quality",
                width: s.width || null,
                height: s.height || null,
                ext,
                size_bytes: s.size || null,
                audio_only: s.kind === "audio",
              },
            ],
            audio_tracks: [],
            subtitles: [],
          },
          fromPaste: false,
        });
      }
    }

    // 3. Page-level yt-dlp probe result (e.g. YouTube/Vimeo/MSE page with no raw stream URL).
    if (tab.url && !seenUrls.has(tab.url)) {
      const pageProbe = probedByUrl.get(tab.url);
      const key = `page:${tab.url}`;
      if (pageProbe && !dismissedKeys.has(key)) {
        if (pageProbe.item) {
          entries.push({
            key,
            probeId: pageProbe.probeId,
            loading: false,
            item: pageProbe.item,
            fromPaste: false,
          });
        } else if (pageProbe.loading) {
          const meta = service.getVideoMeta(tab.browserId);
          entries.push({
            key,
            probeId: "",
            loading: true,
            item: {
              id: key,
              kind: "ytdlp",
              url: tab.url,
              title: meta?.title || tab.title || "Inspecting page...",
              ext: "mp4",
              duration: meta?.duration || null,
              thumbnail: meta?.thumbnail || null,
              variants: [],
              audio_tracks: [],
              subtitles: [],
            },
            fromPaste: false,
          });
        }
      }
    }

    return entries;
  }

  function openPopoverNear(anchorEl, contentBuilder) {
    closeActivePopover();
    const pop = el("div", { className: "zm-popover" });
    pop.dataset.theme = panel?.dataset.theme || "auto";
    // Inherit resolved panel colors via inline custom properties copied from #zenith-media-panel.
    if (panel) {
      const cs = window.getComputedStyle(panel);
      for (const v of [
        "--zm-popover-bg",
        "--zm-fg",
        "--zm-muted",
        "--zm-border",
        "--zm-border-subtle",
        "--zm-pill-hover",
        "--zm-accent",
      ]) {
        pop.style.setProperty(v, cs.getPropertyValue(v));
      }
    }
    pop.addEventListener("click", e => e.stopPropagation());
    contentBuilder(pop);
    document.getElementById("main-window")?.appendChild(pop);

    const aRect = anchorEl.getBoundingClientRect();
    const pRect = pop.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = Math.max(10, Math.min(vw - pRect.width - 10, Math.round(aRect.left)));
    const below = Math.round(aRect.bottom + 4);
    const above = Math.round(aRect.top - pRect.height - 4);
    const top = below + pRect.height <= vh - 10 ? below : Math.max(10, above);
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
    activePopover = pop;
  }

  function openFormatDropdown(anchorEl, entry, tab) {
    const item = entry.item;
    const sel = getSelection(entry.key, item, tab);
    openPopoverNear(anchorEl, pop => {
      const variants = item.variants?.length
        ? item.variants
        : [{ id: "", label: item.is_live ? "Live stream" : "Best quality", ext: item.ext || "mp4" }];

      const videoChoices = variants.filter(v => !v.audio_only);
      const audioChoices = variants.filter(v => v.audio_only);

      if (videoChoices.length) {
        for (const v of videoChoices) {
          const isSelected = sel.audioFormat === "video" && sel.variantId === v.id;
          const row = el("button", { type: "button", className: "zm-pop-item" });
          row.append(
            el("span", { className: "zm-pop-check" }, isSelected ? "✓" : ""),
            el("span", {}, formatOptionLine(v, item.ext))
          );
          row.addEventListener("click", () => {
            sel.audioFormat = "video";
            sel.variantId = v.id;
            closeActivePopover();
            renderPanel();
          });
          pop.appendChild(row);
        }
      }

      if (audioChoices.length && !videoChoices.length) {
        for (const v of audioChoices) {
          const isSelected = sel.audioFormat === "video" && sel.variantId === v.id;
          const row = el("button", { type: "button", className: "zm-pop-item" });
          row.append(
            el("span", { className: "zm-pop-check" }, isSelected ? "✓" : ""),
            el("span", {}, formatOptionLine(v, item.ext || "m4a"))
          );
          row.addEventListener("click", () => {
            sel.audioFormat = "video";
            sel.variantId = v.id;
            closeActivePopover();
            renderPanel();
          });
          pop.appendChild(row);
        }
      }

      if (!item.is_live) {
        pop.appendChild(el("div", { className: "zm-pop-sep" }));
        pop.appendChild(el("div", { className: "zm-pop-sec" }, "Audio Only"));
        for (const [fmt, label] of [
          ["m4a", "M4A - Audio Only (AAC)"],
          ["mp3", "MP3 - Audio Only"],
          ["opus", "OPUS - Audio Only"],
        ]) {
          const isSelected = sel.audioFormat === fmt;
          const row = el("button", { type: "button", className: "zm-pop-item" });
          row.append(
            el("span", { className: "zm-pop-check" }, isSelected ? "✓" : ""),
            el("span", {}, label)
          );
          row.addEventListener("click", () => {
            sel.audioFormat = fmt;
            closeActivePopover();
            renderPanel();
          });
          pop.appendChild(row);
        }
      }
    });
  }

  function openOverflowMenu(anchorEl, entry, tab) {
    const item = entry.item;
    const sel = getSelection(entry.key, item, tab);
    const subs = mergedSubtitles(item, entry.fromPaste ? null : tab);

    openPopoverNear(anchorEl, pop => {
      const saveAsBtn = el("button", { type: "button", className: "zm-pop-item" });
      saveAsBtn.append(el("span", { className: "zm-pop-check" }, "↓"), el("span", {}, "Download As..."));
      saveAsBtn.addEventListener("click", async () => {
        closeActivePopover();
        const variant = (item.variants || []).find(v => v.id === sel.variantId) || item.variants?.[0];
        const ext = sel.audioFormat !== "video" ? sel.audioFormat : variant?.ext || item.ext || "mp4";
        const picked = await pickSaveTarget(item.title || tab.title, ext);
        if (picked) {
          startCardDownload(entry, tab, picked);
        }
      });
      pop.appendChild(saveAsBtn);

      if (item.kind === "ytdlp" && (item.variants?.length || 0) <= 1) {
        const inspectMore = el("button", { type: "button", className: "zm-pop-item" });
        inspectMore.append(el("span", { className: "zm-pop-check" }, "↻"), el("span", {}, "Load all qualities (yt-dlp)"));
        inspectMore.addEventListener("click", () => {
          closeActivePopover();
          probeStreamUrl(item.url, true, tab, item);
        });
        pop.appendChild(inspectMore);
      }

      const copyBtn = el("button", { type: "button", className: "zm-pop-item" });
      copyBtn.append(el("span", { className: "zm-pop-check" }, "⧉"), el("span", {}, "Copy media URL"));
      copyBtn.addEventListener("click", () => {
        closeActivePopover();
        copyText(item.url);
      });
      pop.appendChild(copyBtn);

      if (item.audio_tracks?.length) {
        pop.appendChild(el("div", { className: "zm-pop-sep" }));
        pop.appendChild(el("div", { className: "zm-pop-sec" }, "Audio Track"));
        for (const a of [{ id: "", label: "Default audio" }, ...item.audio_tracks]) {
          const row = el("button", { type: "button", className: "zm-pop-item" });
          row.append(
            el("span", { className: "zm-pop-check" }, sel.audioId === a.id ? "✓" : ""),
            el("span", {}, a.label)
          );
          row.addEventListener("click", () => {
            sel.audioId = a.id;
            closeActivePopover();
            renderPanel();
          });
          pop.appendChild(row);
        }
      }

      if (subs.length && sel.audioFormat === "video") {
        pop.appendChild(el("div", { className: "zm-pop-sep" }));
        pop.appendChild(el("div", { className: "zm-pop-sec" }, "Subtitles"));
        for (const s of subs) {
          const row = el("label", { className: "zm-pop-sub-row" });
          const cb = el("input", { type: "checkbox" });
          cb.checked = sel.subUrls.has(s.url);
          cb.addEventListener("change", () => {
            if (cb.checked) sel.subUrls.add(s.url);
            else sel.subUrls.delete(s.url);
            renderPanel();
          });
          row.append(cb, el("span", {}, s.label || s.lang || "Subtitle"));
          pop.appendChild(row);
        }
      }

      if (tab.host && !entry.fromPaste) {
        pop.appendChild(el("div", { className: "zm-pop-sep" }));
        const hideBtn = el("button", { type: "button", className: "zm-pop-item" });
        hideBtn.append(el("span", { className: "zm-pop-check" }, "⊘"), el("span", {}, `Hide pill on ${tab.host}`));
        hideBtn.addEventListener("click", () => {
          closeActivePopover();
          service.hideHost(tab.host);
          showToast(`Hidden above-video pill on ${tab.host}`);
        });
        pop.appendChild(hideBtn);
      }
    });
  }

  function renderThumbnail({ thumbnail, duration, isLive, isAudio }) {
    const thumb = el("div", { className: `zm-thumb${isAudio ? " is-audio" : ""}` });
    const fallback = el("span", { className: "zm-thumb-fallback" });
    fallback.appendChild(
      isAudio
        ? iconSvg(["M9 18V5l12-2v13", { tag: "circle", attrs: { cx: "6", cy: "18", r: "3", stroke: "currentColor", "stroke-width": "1.8", fill: "none" } }, { tag: "circle", attrs: { cx: "18", cy: "16", r: "3", stroke: "currentColor", "stroke-width": "1.8", fill: "none" } }])
        : iconSvg([{ tag: "polygon", attrs: { points: "9 7 18 12 9 17 9 7", fill: "currentColor" } }])
    );

    if (thumbnail && (/^https?:\/\//i.test(thumbnail) || /^data:image\//i.test(thumbnail))) {
      const img = el("img", { src: thumbnail, alt: "", referrerpolicy: "no-referrer" });
      img.addEventListener("error", () => {
        img.remove();
        thumb.prepend(fallback);
      });
      thumb.appendChild(img);
    } else {
      thumb.appendChild(fallback);
    }

    if (isLive) {
      thumb.appendChild(el("span", { className: "zm-dur is-live" }, "LIVE"));
    } else {
      const durText = fmtDuration(duration);
      if (durText) {
        thumb.appendChild(el("span", { className: "zm-dur" }, durText));
      }
    }
    return thumb;
  }

  function renderStatusBadge(kind) {
    const wrap = el("span", {
      className: `zm-status-ico${
        kind === "done" ? " is-done" : kind === "warn" ? " is-warn" : kind === "err" ? " is-err" : ""
      }`,
    });
    if (kind === "err") {
      wrap.appendChild(iconSvg([{ tag: "circle", attrs: { cx: "12", cy: "12", r: "9", stroke: "currentColor", "stroke-width": "2", fill: "none" } }, "M12 8v4", "M12 16h.01"]));
    } else if (kind === "warn") {
      wrap.appendChild(iconSvg([{ tag: "rect", attrs: { x: "6", y: "11", width: "12", height: "9", rx: "2", stroke: "currentColor", "stroke-width": "1.9", fill: "none" } }, "M9 11V8a3 3 0 0 1 6 0v3"]));
    } else {
      // Verified badge seal matching VDH screenshots.
      wrap.appendChild(
        iconSvg(
          [
            {
              tag: "path",
              attrs: {
                d: "M12 2.4l2.2 1.7 2.8-.2 1.1 2.6 2.5 1.3-.3 2.8 1.7 2.2-1.7 2.2.3 2.8-2.5 1.3-1.1 2.6-2.8-.2L12 21.6l-2.2-1.7-2.8.2-1.1-2.6-2.5-1.3.3-2.8L2 12l1.7-2.2-.3-2.8 2.5-1.3L7 3.1l2.8.2L12 2.4z",
                fill: "currentColor",
              },
            },
            {
              tag: "path",
              attrs: {
                d: "M8.8 12.2l2.1 2.1 4.4-4.5",
                stroke: "#ffffff",
                "stroke-width": "2.1",
                "stroke-linecap": "round",
                "stroke-linejoin": "round",
                fill: "none",
              },
            },
          ],
          "0 0 24 24"
        )
      );
    }
    return wrap;
  }

  function renderReadyCard(entry, tab) {
    const item = entry.item;
    const sel = getSelection(entry.key, item, tab);
    const card = el("div", { className: "zm-card" });
    const row = el("div", { className: "zm-card-row" });

    row.appendChild(
      renderThumbnail({
        thumbnail: item.thumbnail,
        duration: item.duration,
        isLive: item.is_live,
        isAudio: item.audio_only || sel.audioFormat !== "video",
      })
    );

    const main = el("div", { className: "zm-card-main" });
    const top = el("div", { className: "zm-card-top" });
    top.appendChild(renderStatusBadge(item.protected ? "warn" : "ready"));

    const extSuffix =
      sel.audioFormat !== "video"
        ? `.${sel.audioFormat}`
        : item.ext && !item.title?.toLowerCase().endsWith(`.${item.ext.toLowerCase()}`)
        ? `.${item.ext}`
        : "";
    const displayName = `${item.title || tab.title || "Video"}${extSuffix}`;
    top.appendChild(el("span", { className: "zm-card-title", title: displayName }, displayName));

    const dismissBtn = el("button", { type: "button", className: "zm-dismiss", title: "Dismiss" }, "×");
    dismissBtn.addEventListener("click", () => {
      dismissedKeys.add(entry.key);
      renderPanel();
    });
    top.appendChild(dismissBtn);
    main.appendChild(top);

    if (entry.loading) {
      main.appendChild(el("div", { className: "zm-prog-pct" }, "Inspecting qualities and formats..."));
    } else if (item.protected) {
      main.appendChild(el("div", { className: "zm-err-line", title: item.note }, item.note || "DRM-protected"));
    } else {
      const bottom = el("div", { className: "zm-card-bottom" });
      const fmtGroup = el("div", { className: "zm-fmt-group" });

      const { ext, res } = formatPillParts(item, sel);
      const fmtBtn = el("button", {
        type: "button",
        className: "zm-fmt-pill",
        title: "Choose container, quality, or audio format",
      });
      fmtBtn.append(
        el("span", { className: "zm-fmt-ext" }, ext),
        el("span", { className: "zm-fmt-res" }, res),
        iconSvg(["M8 9l4-4 4 4", "M8 15l4 4 4-4"], "0 0 24 24", { strokeWidth: "2.1" })
      );
      fmtBtn.lastChild.classList.add("zm-fmt-chev");
      fmtBtn.addEventListener("click", e => {
        e.stopPropagation();
        openFormatDropdown(fmtBtn, entry, tab);
      });
      fmtGroup.appendChild(fmtBtn);

      const subs = mergedSubtitles(item, entry.fromPaste ? null : tab);
      const extraCount = (sel.subUrls.size || 0) + (sel.audioId ? 1 : 0);
      if (subs.length || item.audio_tracks?.length) {
        const trackDot = el(
          "button",
          {
            type: "button",
            className: "zm-track-dot",
            title: "Configure audio tracks & subtitles",
          },
          extraCount > 0 ? `CC·${extraCount}` : "CC"
        );
        trackDot.addEventListener("click", e => {
          e.stopPropagation();
          openOverflowMenu(trackDot, entry, tab);
        });
        fmtGroup.appendChild(trackDot);
      }

      const split = el("div", { className: "zm-split primary" });
      const dlMain = el("button", { type: "button", className: "zm-split-main" });
      dlMain.append(
        iconSvg([
          { tag: "circle", attrs: { cx: "12", cy: "12", r: "9", stroke: "currentColor", "stroke-width": "1.9", fill: "none" } },
          "M12 8v7m0 0-3-3m3 3 3-3",
        ]),
        el("span", {}, item.is_live ? "Record" : "Download")
      );
      dlMain.addEventListener("click", () => startCardDownload(entry, tab));

      const moreBtn = el("button", {
        type: "button",
        className: "zm-split-side",
        title: "More download options",
      });
      moreBtn.appendChild(
        iconSvg([
          { tag: "circle", attrs: { cx: "12", cy: "6", r: "1.4", fill: "currentColor" } },
          { tag: "circle", attrs: { cx: "12", cy: "12", r: "1.4", fill: "currentColor" } },
          { tag: "circle", attrs: { cx: "12", cy: "18", r: "1.4", fill: "currentColor" } },
        ])
      );
      moreBtn.addEventListener("click", e => {
        e.stopPropagation();
        openOverflowMenu(moreBtn, entry, tab);
      });

      split.append(dlMain, moreBtn);
      bottom.append(fmtGroup, split);
      main.appendChild(bottom);
    }

    row.appendChild(main);
    card.appendChild(row);
    return card;
  }

  function renderJobCard(job) {
    const card = el("div", { className: `zm-card status-${job.status}` });
    const row = el("div", { className: "zm-card-row" });

    const isAudio = ["m4a", "mp3", "opus"].includes((job.output_format || "").toLowerCase());
    row.appendChild(
      renderThumbnail({
        thumbnail: job.thumbnail,
        duration: job.duration,
        isLive: job.is_live,
        isAudio,
      })
    );

    const main = el("div", { className: "zm-card-main" });
    const top = el("div", { className: "zm-card-top" });
    const badgeKind =
      job.status === "completed"
        ? "done"
        : job.status === "failed"
        ? "err"
        : job.status === "paused"
        ? "warn"
        : "ready";
    top.appendChild(renderStatusBadge(badgeKind));

    const extLabel = job.ext || (isAudio ? job.output_format : "mp4");
    const titleStr =
      extLabel && !job.title?.toLowerCase().endsWith(`.${extLabel.toLowerCase()}`)
        ? `${job.title}.${extLabel}`
        : job.title || "Video";
    top.appendChild(el("span", { className: "zm-card-title", title: titleStr }, titleStr));

    if (job.status !== "downloading") {
      const dismissBtn = el("button", { type: "button", className: "zm-dismiss", title: "Remove from list" }, "×");
      dismissBtn.addEventListener("click", () => service.jobAction("remove_job", { id: job.id }));
      top.appendChild(dismissBtn);
    }
    main.appendChild(top);

    // Bottom state-specific row
    if (job.status === "downloading" || job.status === "queued" || job.status === "paused") {
      const bottom = el("div", { className: "zm-card-bottom" });
      const progWrap = el("div", { className: "zm-prog-wrap" });

      const meta = el("div", { className: "zm-prog-meta" });
      const leftLabel = el("span", { className: "zm-prog-label" });
      if (job.status === "queued") {
        leftLabel.textContent = "Queued ";
        leftLabel.appendChild(el("span", { className: "zm-prog-pct" }, "(waiting)"));
      } else if (job.status === "paused") {
        leftLabel.textContent = "Paused ";
        leftLabel.appendChild(el("span", { className: "zm-prog-pct" }, `(${Math.round(job.percent || 0)}%)`));
      } else if (job.is_live) {
        leftLabel.textContent = "Recording ";
        leftLabel.appendChild(el("span", { className: "zm-prog-pct" }, `(${fmtDuration(job.recorded_secs) || `${job.recorded_secs || 0}s`})`));
      } else {
        const stageText = job.stage && job.stage !== "Downloading" ? job.stage : "Progress";
        leftLabel.textContent = `${stageText} `;
        leftLabel.appendChild(el("span", { className: "zm-prog-pct" }, `(${Math.round(job.percent || 0)}%)`));
      }

      const speedParts = [];
      if (job.status === "downloading" && job.speed_bps > 0) speedParts.push(fmtSpeed(job.speed_bps));
      const eta = job.status === "downloading" ? fmtEta(job) : "";
      if (eta) speedParts.push(eta);
      else if (job.downloaded_bytes > 0) {
        speedParts.push(
          job.total_bytes > 0
            ? `${fmtBytes(job.downloaded_bytes)} / ${fmtBytes(job.total_bytes)}`
            : fmtBytes(job.downloaded_bytes)
        );
      }
      meta.append(leftLabel, el("span", { className: "zm-prog-speed" }, speedParts.join(" · ")));

      const track = el("div", { className: "zm-bar-track" });
      const fill = el("div", {
        className: `zm-bar-fill${job.is_live ? " is-live" : ""}${job.status === "paused" ? " is-paused" : ""}`,
      });
      fill.style.width = job.is_live
        ? "100%"
        : job.status === "queued"
        ? "8%"
        : `${Math.max(4, Math.min(100, job.percent || 6))}%`;
      track.appendChild(fill);
      progWrap.append(meta, track);

      const btns = el("div", { className: "zm-prog-btns" });
      if (job.status === "downloading") {
        if (job.is_live) {
          const saveLiveBtn = el("button", {
            type: "button",
            className: "zm-round-btn resume",
            title: "Stop & save recording",
          });
          saveLiveBtn.appendChild(iconSvg(["M5 13l4 4L19 7"]));
          saveLiveBtn.addEventListener("click", () => service.jobAction("stop_recording", { id: job.id }));
          btns.appendChild(saveLiveBtn);
        } else {
          const pauseBtn = el("button", { type: "button", className: "zm-round-btn", title: "Pause download" });
          pauseBtn.appendChild(
            iconSvg([
              { tag: "rect", attrs: { x: "7", y: "5", width: "3.5", height: "14", rx: "1", fill: "currentColor" } },
              { tag: "rect", attrs: { x: "13.5", y: "5", width: "3.5", height: "14", rx: "1", fill: "currentColor" } },
            ])
          );
          pauseBtn.addEventListener("click", () => service.jobAction("pause_job", { id: job.id }));
          btns.appendChild(pauseBtn);
        }
      } else if (job.status === "paused") {
        const resumeBtn = el("button", { type: "button", className: "zm-round-btn resume", title: "Resume download" });
        resumeBtn.appendChild(iconSvg([{ tag: "polygon", attrs: { points: "8 5 19 12 8 19 8 5", fill: "currentColor" } }]));
        resumeBtn.addEventListener("click", () => service.jobAction("resume_job", { id: job.id }));
        btns.appendChild(resumeBtn);
      }

      const stopBtn = el("button", { type: "button", className: "zm-round-btn stop", title: "Stop & cancel download" });
      stopBtn.appendChild(
        iconSvg([{ tag: "rect", attrs: { x: "7", y: "7", width: "10", height: "10", rx: "1.6", stroke: "currentColor", "stroke-width": "2", fill: "none" } }])
      );
      stopBtn.addEventListener("click", () => service.jobAction("cancel_job", { id: job.id }));
      btns.appendChild(stopBtn);

      bottom.append(progWrap, btns);
      main.appendChild(bottom);
    } else if (job.status === "completed") {
      const bottom = el("div", { className: "zm-card-bottom" });

      const seg = el("div", { className: "zm-icon-seg" });
      const retryBtn = el("button", { type: "button", title: "Download again" });
      retryBtn.appendChild(iconSvg(["M21 12a9 9 0 1 1-2.6-6.4", "M21 3v6h-6"]));
      retryBtn.addEventListener("click", () => service.jobAction("retry_job", { id: job.id }));

      const delBtn = el("button", { type: "button", className: "danger", title: "Move file to Recycle Bin" });
      delBtn.appendChild(iconSvg(["M3 6h18", "M8 6V4h8v2", "M6 6l1 14h10l1-14", "M10 11v6", "M14 11v6"]));
      delBtn.addEventListener("click", () => {
        confirmDeleteJobId = confirmDeleteJobId === job.id ? "" : job.id;
        renderPanel();
      });

      const debugBtn = el("button", {
        type: "button",
        className: expandedDebugJobId === job.id ? "active" : "",
        title: "Details & diagnostics",
      });
      debugBtn.appendChild(
        iconSvg([
          "M8 8a4 4 0 0 1 8 0v6a4 4 0 0 1-8 0V8z",
          "M10 4l-1-2",
          "M14 4l1-2",
          "M4 11h4",
          "M16 11h4",
          "M5 15h3",
          "M16 15h3",
        ])
      );
      debugBtn.addEventListener("click", () => {
        expandedDebugJobId = expandedDebugJobId === job.id ? "" : job.id;
        renderPanel();
      });

      seg.append(retryBtn, delBtn, debugBtn);

      const split = el("div", { className: "zm-split success" });
      const playBtn = el("button", { type: "button", className: "zm-split-main", title: "Play file" });
      playBtn.append(
        iconSvg([
          { tag: "circle", attrs: { cx: "12", cy: "12", r: "9", fill: "#ffffff" } },
          { tag: "polygon", attrs: { points: "10 8.5 16 12 10 15.5 10 8.5", fill: "#15803d" } },
        ]),
        el("span", {}, "Play")
      );
      playBtn.addEventListener("click", async () => {
        if (!job.output_path) return;
        const res = await service.jobAction("open_path", { path: job.output_path, reveal: false });
        if (!res?.ok) showToast(res?.error || "Could not open file");
      });

      const folderBtn = el("button", { type: "button", className: "zm-split-side", title: "Show in folder" });
      folderBtn.appendChild(
        iconSvg(["M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"])
      );
      folderBtn.addEventListener("click", async () => {
        if (!job.output_path) return;
        const res = await service.jobAction("open_path", { path: job.output_path, reveal: true });
        if (!res?.ok) showToast(res?.error || "File not found on disk");
      });

      split.append(playBtn, folderBtn);
      bottom.append(seg, split);
      main.appendChild(bottom);
    } else {
      // Failed or Canceled
      const errText = job.status === "failed" ? job.error || "Download failed" : "Canceled";
      main.appendChild(el("div", { className: "zm-err-line", title: errText }, errText));

      const bottom = el("div", { className: "zm-card-bottom" });
      const seg = el("div", { className: "zm-icon-seg" });
      const debugBtn = el("button", {
        type: "button",
        className: expandedDebugJobId === job.id ? "active" : "",
        title: "Details & diagnostics",
      });
      debugBtn.appendChild(iconSvg(["M8 8a4 4 0 0 1 8 0v6a4 4 0 0 1-8 0V8z", "M4 11h4", "M16 11h4"]));
      debugBtn.addEventListener("click", () => {
        expandedDebugJobId = expandedDebugJobId === job.id ? "" : job.id;
        renderPanel();
      });
      seg.appendChild(debugBtn);

      const actWrap = el("div", { className: "zm-card-sub-actions" });
      const resumeBtn = el("button", { type: "button", className: "zm-btn primary" }, "Resume");
      resumeBtn.addEventListener("click", () => service.jobAction("resume_job", { id: job.id }));
      const restartBtn = el("button", { type: "button", className: "zm-btn" }, "Retry");
      restartBtn.addEventListener("click", () => service.jobAction("retry_job", { id: job.id }));
      actWrap.append(resumeBtn, restartBtn);

      bottom.append(seg, actWrap);
      main.appendChild(bottom);
    }

    row.appendChild(main);
    card.appendChild(row);

    // Inline Recycle Bin confirmation drawer
    if (confirmDeleteJobId === job.id) {
      const conf = el("div", { className: "zm-card-sub confirm" });
      conf.appendChild(el("span", {}, "Move downloaded file to Recycle Bin?"));
      const actions = el("div", { className: "zm-card-sub-actions" });
      const yesBtn = el("button", { type: "button", className: "zm-btn danger" }, "Delete");
      yesBtn.addEventListener("click", async () => {
        confirmDeleteJobId = "";
        const res = await service.jobAction("delete_job_file", { id: job.id });
        if (!res?.ok) showToast(res?.error || "Could not delete file");
        else showToast("Moved file to Recycle Bin");
      });
      const noBtn = el("button", { type: "button", className: "zm-btn" }, "Cancel");
      noBtn.addEventListener("click", () => {
        confirmDeleteJobId = "";
        renderPanel();
      });
      actions.append(yesBtn, noBtn);
      conf.appendChild(actions);
      card.appendChild(conf);
    }

    // Inline diagnostics drawer (🐞)
    if (expandedDebugJobId === job.id) {
      const dbg = el("div", { className: "zm-card-sub" });
      const grid = el("div", { className: "zm-debug-grid" });
      const rows = [
        ["Engine", job.engine || "native"],
        ["Format", `${job.quality || "Best"} · ${(job.ext || job.output_format || "mp4").toUpperCase()}`],
        ["Size", fmtBytes(job.downloaded_bytes || job.total_bytes) || "Unknown"],
        ["Source", job.url || ""],
        ["Saved to", job.output_path || "Not saved yet"],
      ];
      if (job.note) rows.push(["Note", job.note]);
      if (job.error) rows.push(["Error", job.error]);
      for (const [k, v] of rows) {
        grid.append(el("span", { className: "zm-debug-key" }, k), el("span", {}, v));
      }
      dbg.appendChild(grid);
      const copyDiag = el("button", { type: "button", className: "zm-btn", style: "align-self:flex-end" }, "Copy diagnostics");
      copyDiag.addEventListener("click", () => {
        copyText(rows.map(([k, v]) => `${k}: ${v}`).join("\n"));
      });
      dbg.appendChild(copyDiag);
      card.appendChild(dbg);
    }

    return card;
  }

  function updateHeaderIndicator() {
    if (!service || !btn || !badgeEl || !ringEl) return;
    const tab = activeTabInfo();
    const streams = service.getStreams(tab.browserId);
    const jobs = service.getJobs();
    const activeJobs = jobs.filter(j => j.status === "downloading" || j.status === "queued");

    if (activeJobs.length) {
      const running = activeJobs.find(j => j.status === "downloading") || activeJobs[0];
      const avgPct =
        activeJobs.reduce((acc, j) => acc + (j.is_live ? 50 : Number(j.percent) || 0), 0) /
        activeJobs.length;
      const offset = RING_CIRCUMFERENCE * (1 - Math.max(0.06, Math.min(1, avgPct / 100)));
      ringEl.setAttribute("stroke-dashoffset", String(offset));
      btn.classList.add("is-downloading");
      badgeEl.hidden = false;
      badgeEl.classList.add("is-active");
      badgeEl.textContent = running.is_live
        ? "REC"
        : running.status === "queued"
        ? "Q"
        : `${Math.round(running.percent || 0)}%`;
    } else {
      ringEl.setAttribute("stroke-dashoffset", String(RING_CIRCUMFERENCE));
      btn.classList.remove("is-downloading");
      badgeEl.classList.remove("is-active");
      if (streams.length > 0) {
        badgeEl.hidden = false;
        badgeEl.textContent = String(streams.length);
      } else {
        badgeEl.hidden = true;
      }
    }
  }

  function renderDrawer(tab, settings, helper) {
    if (!activeDrawer) return null;
    const drawer = el("div", { className: "zm-drawer" });

    if (activeDrawer === "missing" || activeDrawer === "paste") {
      const head = el("div", { className: "zm-drawer-head" });
      head.appendChild(
        el(
          "span",
          {},
          activeDrawer === "missing" ? "Video missing? Scan or paste a link" : "Paste video, stream, or playlist URL"
        )
      );
      const closeD = el("button", { type: "button", className: "zm-dismiss" }, "×");
      closeD.addEventListener("click", () => {
        activeDrawer = "";
        renderPanel();
      });
      head.appendChild(closeD);
      drawer.appendChild(head);

      const inputRow = el("div", { className: "zm-drawer-row" });
      const urlInput = el("input", {
        type: "text",
        className: "zm-input",
        "data-zm-focus": "paste",
        placeholder: "https://... (video, playlist, .m3u8, .mpd)",
      });
      urlInput.value = pasteValue;
      urlInput.addEventListener("input", () => {
        pasteValue = urlInput.value;
      });
      urlInput.addEventListener("keydown", e => {
        if (e.key === "Enter" && urlInput.value.trim()) {
          probePastedUrl(urlInput.value.trim(), false);
        }
      });
      const goBtn = el("button", { type: "button", className: "zm-btn primary" }, "Inspect");
      goBtn.addEventListener("click", () => {
        const target = urlInput.value.trim() || tab.url;
        if (target) probePastedUrl(target, false);
      });
      inputRow.append(urlInput, goBtn);
      drawer.appendChild(inputRow);

      if (activeDrawer === "missing") {
        const actionRow = el("div", { className: "zm-drawer-row" });
        if (/^https?:\/\//i.test(tab.url)) {
          const scanBtn = el("button", { type: "button", className: "zm-btn" }, "Deep scan this page (yt-dlp)");
          scanBtn.addEventListener("click", () => {
            if (!helper.yt_dlp) {
              service.installMediaTools?.();
              showToast("Downloading yt-dlp and FFmpeg…");
              return;
            }
            activeDrawer = "";
            probeStreamUrl(tab.url, true, tab, service.getVideoMeta(tab.browserId));
          });
          actionRow.appendChild(scanBtn);
        }
        if (tab.host && settings.hiddenHosts.includes(tab.host)) {
          const unhideBtn = el("button", { type: "button", className: "zm-btn" }, `Show pill on ${tab.host}`);
          unhideBtn.addEventListener("click", () => service.unhideHost(tab.host));
          actionRow.appendChild(unhideBtn);
        }
        if (actionRow.childNodes.length) drawer.appendChild(actionRow);

        const chips = el("div", { className: "zm-chips" });
        chips.append(
          el("span", { className: `zm-chip ${helper.yt_dlp ? "ok" : ""}` }, helper.yt_dlp ? "yt-dlp ready" : "yt-dlp missing"),
          el("span", { className: `zm-chip ${helper.ffmpeg ? "ok" : ""}` }, helper.ffmpeg ? "FFmpeg ready" : "FFmpeg missing")
        );
        drawer.appendChild(chips);
        if (!helper.yt_dlp || !helper.ffmpeg) {
          const install = service.getToolsInstallState?.() || {};
          const dlRow = el("div", { className: "zm-drawer-row" });
          const dlBtn = el(
            "button",
            { type: "button", className: "zm-btn primary", disabled: install.active ? "disabled" : null },
            install.active ? install.message || "Downloading…" : "Download media tools"
          );
          dlBtn.addEventListener("click", () => service.installMediaTools?.());
          dlRow.appendChild(dlBtn);
          drawer.appendChild(dlRow);
          if (install.error) {
            drawer.appendChild(el("div", { className: "zm-prog-pct" }, install.error));
          }
        }
      }
    } else if (activeDrawer === "help") {
      const head = el("div", { className: "zm-drawer-head" });
      head.appendChild(el("span", {}, "Downloader Status & Help"));
      const closeD = el("button", { type: "button", className: "zm-dismiss" }, "×");
      closeD.addEventListener("click", () => {
        activeDrawer = "";
        renderPanel();
      });
      head.appendChild(closeD);
      drawer.appendChild(head);

      const chips = el("div", { className: "zm-chips" });
      chips.append(
        el("span", { className: `zm-chip ${helper.connected ? "ok" : ""}` }, helper.connected ? "Helper connected" : "Helper offline"),
        el("span", { className: `zm-chip ${helper.yt_dlp ? "ok" : ""}` }, helper.yt_dlp ? "yt-dlp" : "no yt-dlp"),
        el("span", { className: `zm-chip ${helper.ffmpeg ? "ok" : ""}` }, helper.ffmpeg ? "FFmpeg" : "no FFmpeg")
      );
      drawer.appendChild(chips);

      const dir = settings.downloadDir || helper.download_dir || "Default Downloads folder";
      drawer.appendChild(el("div", { className: "zm-prog-pct" }, `Save folder: ${dir}`));
      drawer.appendChild(
        el("div", { className: "zm-prog-pct" }, `Concurrency: up to ${settings.maxConcurrent} simultaneous downloads`)
      );

      const row = el("div", { className: "zm-drawer-row" });
      if (!helper.yt_dlp || !helper.ffmpeg) {
        const install = service.getToolsInstallState?.() || {};
        const dlBtn = el(
          "button",
          { type: "button", className: "zm-btn primary", disabled: install.active ? "disabled" : null },
          install.active ? install.message || "Downloading…" : "Download media tools"
        );
        dlBtn.addEventListener("click", () => service.installMediaTools?.());
        row.appendChild(dlBtn);
      }
      const openSet = el("button", { type: "button", className: "zm-btn" }, "Open Media Settings");
      openSet.addEventListener("click", () => {
        closePanel();
        window.ZenithChrome?.openSettings?.("media");
      });
      row.appendChild(openSet);
      drawer.appendChild(row);
    }

    return drawer;
  }

  function renderPanel() {
    updateHeaderIndicator();
    if (!panelOpen || !panel || !service) return;

    const tab = activeTabInfo();
    const settings = service.getSettings();
    const helper = service.getHelperStatus();
    const jobs = service.getJobs();
    const readyEntries = buildReadyEntries(tab);

    // Preserve scroll position and input caret across live 250ms job_update re-renders.
    const prevScroll = panel.querySelector(".zm-body")?.scrollTop || 0;
    const activeEl = document.activeElement;
    const focusedKey =
      activeEl && panel.contains(activeEl) ? activeEl.getAttribute?.("data-zm-focus") || "" : "";
    const caretStart = focusedKey ? activeEl.selectionStart : null;
    const caretEnd = focusedKey ? activeEl.selectionEnd : null;

    panel.dataset.theme = settings.panelTheme || "auto";
    panel.textContent = "";

    // 1. Header: Zenith logo + Video Downloader + Settings gear
    const head = el("div", { className: "zm-head" });
    const brand = el("div", { className: "zm-head-brand" });
    brand.append(brandIconSvg(), el("span", { className: "zm-title" }, "Video Downloader"));

    const gearBtn = el("button", {
      type: "button",
      className: "zm-icon-btn",
      title: "Downloader Settings",
    });
    gearBtn.appendChild(
      iconSvg([
        { tag: "circle", attrs: { cx: "12", cy: "12", r: "3", stroke: "currentColor", "stroke-width": "1.9", fill: "none" } },
        "M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z",
      ])
    );
    gearBtn.addEventListener("click", () => {
      closePanel();
      window.ZenithChrome?.openSettings?.("media");
    });
    head.append(brand, gearBtn);
    panel.appendChild(head);

    // 2. Quick Filter Chips + Contextual Batch Action
    const activeJobs = jobs.filter(j => ["downloading", "queued", "paused"].includes(j.status));
    const doneJobs = jobs.filter(j => ["completed", "failed", "canceled"].includes(j.status));
    const activeJobUrls = new Set(jobs.filter(j => j.status === "downloading" || j.status === "queued").map(j => j.url));
    const visibleReady = readyEntries.filter(e => !activeJobUrls.has(e.item.url));

    const filterBar = el("div", { className: "zm-filter-bar" });
    const chips = el("div", { className: "zm-filter-chips" });
    for (const [id, lbl] of [
      ["all", "All"],
      ["page", `Page (${visibleReady.length})`],
      ["active", `Active (${activeJobs.length})`],
      ["done", `Done (${doneJobs.length})`],
    ]) {
      const c = el(
        "button",
        { type: "button", className: `zm-filter-chip${activeFilter === id ? " active" : ""}` },
        lbl
      );
      c.addEventListener("click", () => {
        activeFilter = id;
        renderPanel();
      });
      chips.appendChild(c);
    }
    filterBar.appendChild(chips);

    const runningJobs = jobs.filter(j => j.status === "downloading" || j.status === "queued");
    const pausedJobs = jobs.filter(j => j.status === "paused");
    if ((playlistBanner || visibleReady.length >= 2) && (activeFilter === "all" || activeFilter === "page")) {
      const dlAll = el("button", { type: "button", className: "zm-batch-btn primary" }, `Download All (${visibleReady.length})`);
      dlAll.addEventListener("click", async () => {
        for (const entry of visibleReady) {
          if (!entry.item.protected) {
            await startCardDownload(entry, tab);
          }
        }
        showToast(`Queued ${visibleReady.length} download(s)`);
      });
      filterBar.appendChild(dlAll);
    } else if (runningJobs.length > 0) {
      const pauseAll = el("button", { type: "button", className: "zm-batch-btn" }, "Pause All");
      pauseAll.addEventListener("click", () => service.jobAction("pause_all"));
      filterBar.appendChild(pauseAll);
    } else if (pausedJobs.length > 0) {
      const resumeAll = el("button", { type: "button", className: "zm-batch-btn primary" }, "Resume All");
      resumeAll.addEventListener("click", () => service.jobAction("resume_all"));
      filterBar.appendChild(resumeAll);
    } else if (doneJobs.length > 0 && (activeFilter === "all" || activeFilter === "done")) {
      const clearDone = el("button", { type: "button", className: "zm-batch-btn" }, "Clear Done");
      clearDone.addEventListener("click", () => service.jobAction("clear_completed"));
      filterBar.appendChild(clearDone);
    }
    panel.appendChild(filterBar);

    // 3. Optional Search Bar
    if (searchOpen) {
      const sw = el("div", { className: "zm-search-wrap" });
      const sInput = el("input", {
        type: "text",
        className: "zm-input",
        "data-zm-focus": "search",
        placeholder: "Filter videos by title, format, or URL...",
      });
      sInput.value = searchQuery;
      sInput.addEventListener("input", () => {
        searchQuery = sInput.value;
        renderPanel();
      });
      sw.appendChild(sInput);
      panel.appendChild(sw);
    }

    if (helper.error) {
      panel.appendChild(el("div", { className: "zm-banner warn" }, helper.error));
    }

    if (playlistBanner) {
      const plBar = el("div", { className: "zm-banner" });
      plBar.appendChild(el("span", {}, `Playlist: ${playlistBanner.title} (${playlistBanner.count} videos)`));
      const clearPl = el("button", { type: "button", className: "zm-dismiss", title: "Clear playlist" }, "×");
      clearPl.addEventListener("click", () => {
        playlistBanner = null;
        pastedItems = [];
        renderPanel();
      });
      plBar.appendChild(clearPl);
      panel.appendChild(plBar);
    }

    // 4. Unified Card Feed
    const body = el("div", { className: "zm-body" });
    const q = searchQuery.trim().toLowerCase();
    const matchesSearch = (title, url, fmt) =>
      !q ||
      (title || "").toLowerCase().includes(q) ||
      (url || "").toLowerCase().includes(q) ||
      (fmt || "").toLowerCase().includes(q);

    let renderedCount = 0;

    // Active (downloading / queued / paused) cards first when in All or Active.
    if (activeFilter === "all" || activeFilter === "active") {
      for (const job of activeJobs) {
        if (!matchesSearch(job.title, job.url, `${job.quality} ${job.ext || job.output_format}`)) continue;
        body.appendChild(renderJobCard(job));
        renderedCount++;
      }
    }

    // Ready detected / pasted / playlist cards.
    if (activeFilter === "all" || activeFilter === "page") {
      for (const entry of visibleReady) {
        if (!matchesSearch(entry.item.title, entry.item.url, entry.item.ext)) continue;
        body.appendChild(renderReadyCard(entry, tab));
        renderedCount++;
      }
    }

    // Completed / failed / canceled cards.
    if (activeFilter === "all" || activeFilter === "done") {
      for (const job of doneJobs.slice(0, activeFilter === "done" ? 30 : 12)) {
        if (!matchesSearch(job.title, job.url, `${job.quality} ${job.ext || job.output_format}`)) continue;
        body.appendChild(renderJobCard(job));
        renderedCount++;
      }
    }

    if (renderedCount === 0) {
      const empty = el("div", { className: "zm-empty" });
      const playbackSeen = service.hasPlaybackSeen(tab.browserId);
      empty.append(
        el(
          "div",
          { className: "zm-empty-title" },
          q
            ? "No matching videos"
            : activeFilter === "active"
            ? "No active downloads"
            : activeFilter === "done"
            ? "No completed downloads yet"
            : "No videos detected yet"
        ),
        el(
          "div",
          { className: "zm-empty-sub" },
          q
            ? "Try a different search term or clear the filter."
            : playbackSeen
            ? "Video playback was detected, but no direct stream URL was captured. Use Deep Scan or Paste URL below."
            : "Play a video on this page to detect it automatically, or click Video missing? to scan or paste a link."
        )
      );
      if (!q && (activeFilter === "all" || activeFilter === "page") && /^https?:\/\//i.test(tab.url)) {
        const scanCta = el("button", { type: "button", className: "zm-btn primary" }, "Scan page with yt-dlp");
        scanCta.addEventListener("click", () => {
          if (!helper.yt_dlp) {
            activeDrawer = "missing";
            showToast("yt-dlp is not installed yet — click Download media tools below.");
            renderPanel();
            return;
          }
          probeStreamUrl(tab.url, true, tab, service.getVideoMeta(tab.browserId));
        });
        empty.appendChild(scanCta);
      }
      body.appendChild(empty);
    }

    panel.appendChild(body);

    // 5. Optional Expandable Drawer ("Video missing?", Paste URL, Help)
    const drawer = renderDrawer(tab, settings, helper);
    if (drawer) panel.appendChild(drawer);

    // 6. Footer ("Video missing?" + 5 icon buttons)
    const foot = el("div", { className: "zm-foot" });
    const missingBtn = el(
      "button",
      {
        type: "button",
        className: `zm-missing-btn${activeDrawer === "missing" ? " active" : ""}`,
      },
      "Video missing?"
    );
    missingBtn.addEventListener("click", () => {
      activeDrawer = activeDrawer === "missing" ? "" : "missing";
      if (activeDrawer === "missing") pendingFocus = "paste";
      renderPanel();
    });

    const icons = el("div", { className: "zm-foot-icons" });

    // 1. Search / Filter
    const searchBtn = el("button", {
      type: "button",
      className: `zm-icon-btn${searchOpen ? " active" : ""}`,
      title: "Filter & search videos",
    });
    searchBtn.appendChild(
      iconSvg([
        "M3 6h10",
        "M3 12h7",
        "M3 18h7",
        { tag: "circle", attrs: { cx: "16.5", cy: "15.5", r: "3.5", stroke: "currentColor", "stroke-width": "1.9", fill: "none" } },
        "M19.2 18.2L21 20",
      ])
    );
    searchBtn.addEventListener("click", () => {
      searchOpen = !searchOpen;
      if (searchOpen) pendingFocus = "search";
      else searchQuery = "";
      renderPanel();
    });

    // 2. Open Downloads Folder
    const dirBtn = el("button", {
      type: "button",
      className: "zm-icon-btn",
      title: "Open downloads folder",
    });
    dirBtn.appendChild(
      iconSvg(["M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"])
    );
    dirBtn.addEventListener("click", () => service.jobAction("open_path", { reveal: false }));

    // 3. Paste URL / Playlist
    const pasteBtn = el("button", {
      type: "button",
      className: `zm-icon-btn${activeDrawer === "paste" ? " active" : ""}`,
      title: "Paste video or playlist URL",
    });
    pasteBtn.appendChild(
      iconSvg([
        "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71",
        "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71",
      ])
    );
    pasteBtn.addEventListener("click", () => {
      activeDrawer = activeDrawer === "paste" ? "" : "paste";
      if (activeDrawer === "paste") pendingFocus = "paste";
      renderPanel();
    });

    // 4. Help / Helper Status
    const helpBtn = el("button", {
      type: "button",
      className: `zm-icon-btn${activeDrawer === "help" ? " active" : ""}`,
      title: "Helper status & help",
    });
    helpBtn.appendChild(
      iconSvg([
        { tag: "circle", attrs: { cx: "12", cy: "12", r: "9", stroke: "currentColor", "stroke-width": "1.9", fill: "none" } },
        "M9.5 9.5a2.5 2.5 0 1 1 3.7 2.2c-.8.4-1.2 1-1.2 1.8",
        "M12 17h.01",
      ])
    );
    helpBtn.addEventListener("click", () => {
      activeDrawer = activeDrawer === "help" ? "" : "help";
      renderPanel();
    });

    // 5. Theme Toggle (Auto -> Light -> Dark)
    const themeLabel =
      settings.panelTheme === "light"
        ? "Theme: Light (click for Dark)"
        : settings.panelTheme === "dark"
        ? "Theme: Dark (click for Auto)"
        : "Theme: Auto (click for Light)";
    const themeBtn = el("button", {
      type: "button",
      className: `zm-icon-btn${settings.panelTheme !== "auto" ? " active" : ""}`,
      title: themeLabel,
    });
    themeBtn.appendChild(
      iconSvg([
        { tag: "rect", attrs: { x: "3.5", y: "4.5", width: "17", height: "15", rx: "2.5", stroke: "currentColor", "stroke-width": "1.8", fill: "none" } },
        { tag: "path", attrs: { d: "M12 4.5v15", stroke: "currentColor", "stroke-width": "1.8" } },
        { tag: "rect", attrs: { x: "12", y: "5", width: "8", height: "14", rx: "1", fill: "currentColor", opacity: "0.35" } },
      ])
    );
    themeBtn.addEventListener("click", () => {
      const next =
        settings.panelTheme === "auto"
          ? "light"
          : settings.panelTheme === "light"
          ? "dark"
          : "auto";
      service.setPanelTheme(next);
      showToast(`Panel theme: ${next[0].toUpperCase()}${next.slice(1)}`);
    });

    icons.append(searchBtn, dirBtn, pasteBtn, helpBtn, themeBtn);
    foot.append(missingBtn, icons);
    panel.appendChild(foot);

    if (toastText) {
      panel.appendChild(el("div", { className: "zm-toast" }, toastText));
    }

    body.scrollTop = prevScroll;
    const focusKey = pendingFocus || focusedKey;
    pendingFocus = "";
    if (focusKey) {
      const target = panel.querySelector(`[data-zm-focus="${focusKey}"]`);
      if (target) {
        target.focus();
        if (caretStart !== null && caretEnd !== null && !pendingFocus) {
          try {
            target.setSelectionRange(caretStart, caretEnd);
          } catch {}
        }
      }
    }
  }

  function resetTabProbeState() {
    dismissedKeys.clear();
    lastAutoProbedUrls.clear();
    autoPageProbedKey = "";
  }

  function initHeader() {
    try {
      const mod = ChromeUtils.importESModule("resource://zenith/media/ZenithMediaService.sys.mjs");
      service = mod.ZenithMediaService;
      service.init();
    } catch (err) {
      console.error("[zenith-media] failed to load ZenithMediaService:", err);
      return;
    }

    createHeaderButton();
    unsubscribe = service.registerWindowListener(() => {
      updateHeaderIndicator();
      if (panelOpen) renderPanel();
    });

    window.gBrowser?.tabContainer?.addEventListener("TabSelect", () => {
      resetTabProbeState();
      updateHeaderIndicator();
      if (panelOpen) {
        autoProbeCurrentTab();
        renderPanel();
      }
    });

    window.gBrowser?.tabContainer?.addEventListener("TabClose", e => {
      const bid = e.target?.linkedBrowser?.browserId;
      if (bid) service.clearTabStreams(bid);
    });

    window.gBrowser?.addTabsProgressListener?.({
      onLocationChange(browser, _webProgress, _request, _location, flags) {
        if (flags & Ci.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT) return;
        if (browser?.browserId) {
          service.clearTabStreams(browser.browserId);
          if (browser === window.gBrowser.selectedBrowser) {
            resetTabProbeState();
            if (panelOpen) renderPanel();
          }
        }
      },
    });

    window.addEventListener("unload", () => unsubscribe?.(), { once: true });
    updateHeaderIndicator();

    window.ZenithMediaHeader = {
      openPanel,
      openPanelFromVideo,
      closePanel,
      togglePanel,
    };
  }

  if (document.readyState === "complete" || document.readyState === "interactive") {
    initHeader();
  } else {
    window.addEventListener("DOMContentLoaded", initHeader, { once: true });
  }
})();
