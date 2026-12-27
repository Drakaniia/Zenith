/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Zenith Video Downloader controls in the Firefox browser header (#nav-bar):
// toolbar button with detected-stream badge & circular progress ring, plus the full
// media picker, paste-URL prober, active download queue, and above-video toggle panel.
(() => {
  const HTML_NS = "http://www.w3.org/1999/xhtml";
  const SVG_NS = "http://www.w3.org/2000/svg";
  const RING_CIRCUMFERENCE = 2 * Math.PI * 10;

  let service = null;
  let btn = null;
  let badgeEl = null;
  let ringEl = null;
  let panel = null;
  let panelOpen = false;
  let selectedFormat = "video";
  let selectedStreamIdx = 0;
  let selectedVariantId = "";
  let selectedAudioId = "";
  let selectedSubUrls = new Set();
  let pasteValue = "";
  let probeState = {
    loading: false,
    sourceUrl: "",
    probeId: "",
    engine: "none",
    items: [],
    hint: "",
    error: "",
  };
  let lastAutoProbedKey = "";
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

  function fmtBytes(b) {
    if (!b || b <= 0) return "";
    const units = ["B", "KB", "MB", "GB"];
    let v = b;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i++;
    }
    return `${v >= 10 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
  }

  function fmtSpeed(bps) {
    if (!bps || bps <= 0) return "";
    return `${fmtBytes(bps)}/s`;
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
    const arrow = svgEl("path", {
      d: "M12 6.5v7.2m0 0l-3.1-3.1M12 13.7l3.1-3.1M7.5 16.8h9",
      class: "zenith-media-btn-icon",
    });
    svg.append(ringTrack, ring, arrow);

    const badge = el("span", { className: "zenith-media-badge", hidden: true });
    wrap.append(svg, badge);
    button.appendChild(wrap);

    button.addEventListener("command", togglePanel);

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
    panel = el("div", { id: "zenith-media-panel", hidden: true });
    panel.addEventListener("click", e => e.stopPropagation());
    document.getElementById("main-window")?.appendChild(panel);

    window.addEventListener(
      "mousedown",
      e => {
        if (!panelOpen) return;
        if (panel.contains(e.target) || btn?.contains(e.target)) return;
        closePanel();
      },
      true
    );
    window.addEventListener(
      "keydown",
      e => {
        if (e.key === "Escape" && panelOpen) {
          e.preventDefault();
          closePanel();
        }
      },
      true
    );
  }

  function positionPanel() {
    if (!panel || !btn) return;
    const rect = btn.getBoundingClientRect();
    const panelW = 388;
    const vw = window.innerWidth;
    const left = Math.max(10, Math.min(vw - panelW - 10, Math.round(rect.right - panelW)));
    const top = Math.max(40, Math.round(rect.bottom + 6));
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
  }

  function openPanel() {
    ensurePanelDom();
    panelOpen = true;
    panel.hidden = false;
    btn?.setAttribute("open", "true");
    positionPanel();
    maybeAutoProbeActiveTab();
    renderPanel();
  }

  function closePanel() {
    if (!panel) return;
    panelOpen = false;
    panel.hidden = true;
    btn?.removeAttribute("open");
  }

  function togglePanel() {
    if (panelOpen) closePanel();
    else openPanel();
  }

  function maybeAutoProbeActiveTab() {
    if (!service) return;
    const tab = activeTabInfo();
    const streams = service.getStreams(tab.browserId);
    const candidate = streams[selectedStreamIdx]?.url || streams[0]?.url || "";
    if (!candidate) return;
    const key = `${tab.browserId}|${candidate}`;
    if (key === lastAutoProbedKey && (probeState.loading || probeState.items.length)) return;
    lastAutoProbedKey = key;
    runProbe(candidate, false, tab);
  }

  async function runProbe(targetUrl, preferYtdlp = false, tabOverride = null) {
    if (!service) return;
    const tab = tabOverride || activeTabInfo();
    const url = (targetUrl || "").trim();
    if (!/^https?:\/\//i.test(url)) {
      probeState = {
        loading: false,
        sourceUrl: url,
        probeId: "",
        engine: "none",
        items: [],
        hint: "",
        error: "Enter a valid http:// or https:// URL.",
      };
      renderPanel();
      return;
    }

    probeState = {
      loading: true,
      sourceUrl: url,
      probeId: "",
      engine: "none",
      items: [],
      hint: "",
      error: "",
    };
    selectedVariantId = "";
    selectedAudioId = "";
    selectedSubUrls = new Set();
    renderPanel();

    try {
      const res = await service.probeUrl({
        url,
        title: tab.title,
        referer: /^https?:\/\//i.test(tab.url) ? tab.url : url,
        userContextId: tab.userContextId,
        preferYtdlp,
      });
      if (!res?.ok) {
        probeState = {
          loading: false,
          sourceUrl: url,
          probeId: "",
          engine: "none",
          items: [],
          hint: "",
          error: res?.error || "Could not inspect this URL.",
        };
      } else {
        const pr = res.probe_result || {};
        const items = pr.items || [];
        probeState = {
          loading: false,
          sourceUrl: url,
          probeId: pr.probe_id || "",
          engine: pr.engine || "none",
          items,
          hint: pr.hint || "",
          error: "",
        };
        selectedVariantId = items[0]?.variants?.[0]?.id || "";
        const probedSubs = items[0]?.subtitles || [];
        const defSub = probedSubs.find(s => s.default) || probedSubs[0];
        if (defSub?.url) selectedSubUrls.add(defSub.url);
      }
    } catch (err) {
      probeState = {
        loading: false,
        sourceUrl: url,
        probeId: "",
        engine: "none",
        items: [],
        hint: "",
        error: err?.message || String(err),
      };
    }
    renderPanel();
  }

  function mergedSubtitles(item, pageSubs) {
    const out = [];
    const seen = new Set();
    for (const s of [...(item?.subtitles || []), ...(pageSubs || [])]) {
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

  async function startProbedDownload(item) {
    if (!service || !item) return;
    const tab = activeTabInfo();
    const variant =
      (item.variants || []).find(v => v.id === selectedVariantId) || item.variants?.[0] || null;
    const allSubs = mergedSubtitles(item, service.getSubtitles(tab.browserId));
    const chosenSubs =
      selectedFormat === "video"
        ? allSubs
            .filter(s => selectedSubUrls.has(s.url))
            .map(s => ({ url: s.url, lang: s.lang || null, label: s.label || null, default: s.default }))
        : [];
    try {
      const res = await service.startDownload({
        url: item.url,
        probeId: probeState.probeId || null,
        variantId: variant?.id || null,
        audioId: selectedAudioId || null,
        outputFormat: selectedFormat,
        title: item.title || tab.title || "Video",
        qualityLabel: variant?.label || "Best",
        referer: /^https?:\/\//i.test(tab.url) ? tab.url : item.url,
        userContextId: tab.userContextId,
        forceYtdlp: item.kind === "ytdlp",
        isLive: Boolean(item.is_live),
        subtitles: chosenSubs,
      });
      if (!res?.ok) {
        probeState.error = res?.error || "Failed to start download";
        renderPanel();
      }
    } catch (err) {
      probeState.error = err?.message || String(err);
      renderPanel();
    }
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

  function renderPanel() {
    updateHeaderIndicator();
    if (!panelOpen || !panel || !service) return;

    const tab = activeTabInfo();
    const streams = service.getStreams(tab.browserId);
    const settings = service.getSettings();
    const helper = service.getHelperStatus();
    const jobs = service.getJobs();
    const isHostHidden = Boolean(tab.host && settings.hiddenHosts.includes(tab.host));

    panel.textContent = "";

    // 1. Header with helper status & above-video toggle.
    const header = el("div", { className: "zm-head" });
    const titleWrap = el("div", { className: "zm-head-left" });
    titleWrap.appendChild(el("span", { className: "zm-title" }, "Video Downloader"));
    const chips = el("div", { className: "zm-chips" });
    chips.appendChild(
      el(
        "span",
        { className: `zm-chip ${helper.yt_dlp ? "ok" : ""}` },
        helper.yt_dlp ? "yt-dlp" : "no yt-dlp"
      )
    );
    chips.appendChild(
      el(
        "span",
        { className: `zm-chip ${helper.ffmpeg ? "ok" : ""}` },
        helper.ffmpeg ? "FFmpeg" : "no FFmpeg"
      )
    );
    titleWrap.appendChild(chips);

    const toggleWrap = el("label", {
      className: "zm-toggle",
      title: "Show docked Download pill above playing videos",
    });
    const toggleCb = el("input", { type: "checkbox" });
    toggleCb.checked = settings.aboveVideoEnabled;
    toggleCb.addEventListener("change", () => service.setAboveVideoEnabled(toggleCb.checked));
    toggleWrap.append(toggleCb, el("span", {}, "On videos"));
    header.append(titleWrap, toggleWrap);
    panel.appendChild(header);

    const body = el("div", { className: "zm-body" });

    if (helper.error) {
      body.appendChild(el("div", { className: "zm-banner warn" }, helper.error));
    }

    if (isHostHidden) {
      const hiddenBar = el("div", { className: "zm-banner" });
      hiddenBar.appendChild(el("span", {}, `Video pill hidden on ${tab.host}`));
      const showBtn = el("button", { type: "button", className: "zm-btn sec" }, "Show again");
      showBtn.addEventListener("click", () => service.unhideHost(tab.host));
      hiddenBar.appendChild(showBtn);
      body.appendChild(hiddenBar);
    }

    // 2. Paste URL bar.
    const urlRow = el("div", { className: "zm-url-row" });
    const urlInput = el("input", {
      type: "text",
      className: "zm-input",
      placeholder: "Paste video or stream URL (.m3u8, .mpd, page)...",
    });
    urlInput.value = pasteValue;
    urlInput.addEventListener("input", () => {
      pasteValue = urlInput.value;
    });
    urlInput.addEventListener("keydown", e => {
      if (e.key === "Enter" && urlInput.value.trim()) {
        runProbe(urlInput.value.trim(), false);
      }
    });
    const inspectBtn = el("button", { type: "button", className: "zm-btn sec" }, "Inspect");
    inspectBtn.addEventListener("click", () => {
      const target = urlInput.value.trim() || tab.url;
      if (target) runProbe(target, false);
    });
    urlRow.append(urlInput, inspectBtn);
    body.appendChild(urlRow);

    // 3. Detected streams on current tab.
    const streamsSection = el("div", { className: "zm-section" });
    const streamsTop = el("div", { className: "zm-sec-head" });
    streamsTop.appendChild(el("span", { className: "zm-sec-title" }, "This Page"));
    if (/^https?:\/\//i.test(tab.url)) {
      const ytBtn = el(
        "button",
        { type: "button", className: "zm-link" },
        probeState.engine === "ytdlp" ? "Re-check page (yt-dlp)" : "Check page URL (yt-dlp)"
      );
      ytBtn.addEventListener("click", () => runProbe(tab.url, true, tab));
      streamsTop.appendChild(ytBtn);
    }
    streamsSection.appendChild(streamsTop);

    if (streams.length) {
      const streamPills = el("div", { className: "zm-stream-pills" });
      streams.slice(0, 6).forEach((s, idx) => {
        const pill = el(
          "button",
          {
            type: "button",
            className: `zm-stream-pill ${idx === selectedStreamIdx ? "active" : ""}`,
            title: s.url,
          },
          `${s.kind.toUpperCase()} #${idx + 1}${s.size ? ` · ${fmtBytes(s.size)}` : ""}`
        );
        pill.addEventListener("click", () => {
          selectedStreamIdx = idx;
          lastAutoProbedKey = `${tab.browserId}|${s.url}`;
          runProbe(s.url, false, tab);
        });
        streamPills.appendChild(pill);
      });
      streamsSection.appendChild(streamPills);
    } else if (!probeState.loading && !probeState.items.length) {
      const playbackSeen = service.hasPlaybackSeen(tab.browserId);
      streamsSection.appendChild(
        el(
          "div",
          { className: "zm-empty" },
          playbackSeen
            ? "Video playback detected, but no direct stream URL was captured. Try Check page URL (yt-dlp) or the stream may be DRM/MSE-protected."
            : "Play a video to detect streams automatically, or click Check page URL / paste a link."
        )
      );
    }

    // 4. Probed quality, audio track, and output format picker.
    if (probeState.loading) {
      streamsSection.appendChild(el("div", { className: "zm-banner" }, "Inspecting qualities and formats..."));
    } else if (probeState.error) {
      streamsSection.appendChild(el("div", { className: "zm-banner warn" }, probeState.error));
    } else if (probeState.items.length) {
      const item = probeState.items[0];
      const picker = el("div", { className: "zm-picker" });
      picker.appendChild(
        el("div", { className: "zm-picker-title", title: item.title }, item.title || tab.title)
      );

      if (item.protected) {
        picker.appendChild(
          el("div", { className: "zm-banner warn" }, item.note || "DRM-protected video cannot be downloaded.")
        );
      } else {
        const fmtBar = el("div", { className: "zm-seg" });
        for (const [val, lbl] of [
          ["video", "Video"],
          ["m4a", "M4A"],
          ["mp3", "MP3"],
          ["opus", "Opus"],
        ]) {
          const b = el(
            "button",
            { type: "button", className: selectedFormat === val ? "active" : "" },
            lbl
          );
          b.addEventListener("click", () => {
            selectedFormat = val;
            renderPanel();
          });
          fmtBar.appendChild(b);
        }
        picker.appendChild(fmtBar);

        const controls = el("div", { className: "zm-picker-controls" });
        const qSel = el("select", { className: "zm-select" });
        const variants = item.variants?.length
          ? item.variants
          : [{ id: "", label: item.is_live ? "Live stream" : "Best quality" }];
        for (const v of variants) {
          const opt = el(
            "option",
            { value: v.id },
            v.size_bytes ? `${v.label} (${fmtBytes(v.size_bytes)})` : v.label
          );
          if (v.id === selectedVariantId) opt.selected = true;
          qSel.appendChild(opt);
        }
        qSel.addEventListener("change", () => {
          selectedVariantId = qSel.value;
        });
        controls.appendChild(qSel);

        if (item.audio_tracks?.length) {
          const aSel = el("select", { className: "zm-select" });
          aSel.appendChild(el("option", { value: "" }, "Default audio"));
          for (const a of item.audio_tracks) {
            const opt = el("option", { value: a.id }, a.label);
            if (a.id === selectedAudioId) opt.selected = true;
            aSel.appendChild(opt);
          }
          aSel.addEventListener("change", () => {
            selectedAudioId = aSel.value;
          });
          controls.appendChild(aSel);
        }

        const dlBtn = el(
          "button",
          { type: "button", className: "zm-btn primary" },
          item.is_live ? "Record Live" : "Download"
        );
        dlBtn.addEventListener("click", () => startProbedDownload(item));
        controls.appendChild(dlBtn);
        picker.appendChild(controls);

        const subs = selectedFormat === "video" ? mergedSubtitles(item, service.getSubtitles(tab.browserId)) : [];
        if (subs.length) {
          const subsWrap = el("div", { className: "zm-subs" });
          subsWrap.appendChild(el("div", { className: "zm-sec-title" }, "Subtitles"));
          for (const s of subs) {
            const lbl = el("label", { className: "zm-sub-item", title: s.url });
            const cb = el("input", { type: "checkbox" });
            cb.checked = selectedSubUrls.has(s.url);
            cb.addEventListener("change", () => {
              if (cb.checked) selectedSubUrls.add(s.url);
              else selectedSubUrls.delete(s.url);
            });
            lbl.append(cb, el("span", {}, s.label || s.lang || "Subtitle"));
            subsWrap.appendChild(lbl);
          }
          picker.appendChild(subsWrap);
        }
      }
      streamsSection.appendChild(picker);
    } else if (probeState.hint) {
      streamsSection.appendChild(el("div", { className: "zm-banner" }, probeState.hint));
    }
    body.appendChild(streamsSection);

    // 5. Active & recent download queue.
    const queueSection = el("div", { className: "zm-section" });
    const qHead = el("div", { className: "zm-sec-head" });
    qHead.appendChild(el("span", { className: "zm-sec-title" }, `Downloads (${jobs.length})`));
    const openDirBtn = el("button", { type: "button", className: "zm-link" }, "Open folder");
    openDirBtn.addEventListener("click", () => service.jobAction("open_path", { reveal: false }));
    qHead.appendChild(openDirBtn);
    queueSection.appendChild(qHead);

    if (!jobs.length) {
      queueSection.appendChild(el("div", { className: "zm-empty" }, "No video downloads yet."));
    } else {
      const list = el("div", { className: "zm-jobs" });
      for (const j of jobs.slice(0, 12)) {
        const row = el("div", { className: `zm-job status-${j.status}` });
        const top = el("div", { className: "zm-job-top" });
        top.appendChild(el("span", { className: "zm-job-title", title: j.title }, j.title));
        top.appendChild(
          el(
            "span",
            { className: "zm-job-tag" },
            `${j.quality || "Best"} · ${(j.output_format || "video").toUpperCase()}`
          )
        );
        row.appendChild(top);

        const meta = el("div", { className: "zm-job-meta" });
        if (j.status === "downloading") {
          const parts = [j.stage || "Downloading"];
          if (j.is_live) parts.push(`REC ${j.recorded_secs || 0}s`);
          else if (j.percent > 0) parts.push(`${Math.round(j.percent)}%`);
          if (j.downloaded_bytes > 0) {
            parts.push(
              j.total_bytes > 0
                ? `${fmtBytes(j.downloaded_bytes)} / ${fmtBytes(j.total_bytes)}`
                : fmtBytes(j.downloaded_bytes)
            );
          }
          if (j.speed_bps > 0) parts.push(fmtSpeed(j.speed_bps));
          meta.textContent = parts.join(" · ");
        } else if (j.status === "queued") {
          meta.textContent = "Queued — waiting for an active download slot";
        } else if (j.status === "paused") {
          const parts = ["Paused"];
          if (j.percent > 0) parts.push(`${Math.round(j.percent)}%`);
          if (j.downloaded_bytes > 0) parts.push(fmtBytes(j.downloaded_bytes));
          meta.textContent = parts.join(" · ");
        } else if (j.status === "completed") {
          meta.textContent = j.note || `Completed · ${fmtBytes(j.downloaded_bytes) || "Saved"}`;
        } else if (j.status === "failed") {
          meta.textContent = j.error || "Download failed";
        } else {
          meta.textContent = "Canceled";
        }
        row.appendChild(meta);

        if (j.status === "downloading" || (j.status === "paused" && j.percent > 0)) {
          const track = el("div", { className: "zm-bar-track" });
          const fill = el("div", { className: "zm-bar-fill" });
          fill.style.width = j.is_live ? "100%" : `${Math.max(4, Math.min(100, j.percent || 8))}%`;
          if (j.is_live) fill.classList.add("is-live");
          if (j.status === "paused") fill.classList.add("is-paused");
          track.appendChild(fill);
          row.appendChild(track);
        }

        const actions = el("div", { className: "zm-job-actions" });
        if (j.status === "downloading") {
          if (j.is_live) {
            const stopBtn = el("button", { type: "button", className: "zm-btn sec" }, "Stop & Save");
            stopBtn.addEventListener("click", () => service.jobAction("stop_recording", { id: j.id }));
            actions.appendChild(stopBtn);
          } else {
            const pauseBtn = el("button", { type: "button", className: "zm-btn sec" }, "Pause");
            pauseBtn.addEventListener("click", () => service.jobAction("pause_job", { id: j.id }));
            actions.appendChild(pauseBtn);
          }
          const cancelBtn = el("button", { type: "button", className: "zm-btn danger" }, "Cancel");
          cancelBtn.addEventListener("click", () => service.jobAction("cancel_job", { id: j.id }));
          actions.appendChild(cancelBtn);
        } else if (j.status === "queued") {
          const pauseBtn = el("button", { type: "button", className: "zm-btn sec" }, "Pause");
          pauseBtn.addEventListener("click", () => service.jobAction("pause_job", { id: j.id }));
          const cancelBtn = el("button", { type: "button", className: "zm-btn danger" }, "Cancel");
          cancelBtn.addEventListener("click", () => service.jobAction("cancel_job", { id: j.id }));
          actions.append(pauseBtn, cancelBtn);
        } else if (j.status === "paused") {
          const resumeBtn = el("button", { type: "button", className: "zm-btn primary" }, "Resume");
          resumeBtn.addEventListener("click", () => service.jobAction("resume_job", { id: j.id }));
          const cancelBtn = el("button", { type: "button", className: "zm-btn danger" }, "Cancel");
          cancelBtn.addEventListener("click", () => service.jobAction("cancel_job", { id: j.id }));
          const rmBtn = el("button", { type: "button", className: "zm-link" }, "Clear");
          rmBtn.addEventListener("click", () => service.jobAction("remove_job", { id: j.id }));
          actions.append(resumeBtn, cancelBtn, rmBtn);
        } else if (j.status === "completed" && j.output_path) {
          const openBtn = el("button", { type: "button", className: "zm-btn sec" }, "Open");
          openBtn.addEventListener("click", () =>
            service.jobAction("open_path", { path: j.output_path, reveal: false })
          );
          const folderBtn = el("button", { type: "button", className: "zm-btn sec" }, "Folder");
          folderBtn.addEventListener("click", () =>
            service.jobAction("open_path", { path: j.output_path, reveal: true })
          );
          const rmBtn = el("button", { type: "button", className: "zm-link" }, "Clear");
          rmBtn.addEventListener("click", () => service.jobAction("remove_job", { id: j.id }));
          actions.append(openBtn, folderBtn, rmBtn);
        } else {
          const resumeBtn = el("button", { type: "button", className: "zm-btn sec" }, "Resume");
          resumeBtn.addEventListener("click", () => service.jobAction("resume_job", { id: j.id }));
          const retryBtn = el("button", { type: "button", className: "zm-link" }, "Restart");
          retryBtn.addEventListener("click", () => service.jobAction("retry_job", { id: j.id }));
          const rmBtn = el("button", { type: "button", className: "zm-link" }, "Clear");
          rmBtn.addEventListener("click", () => service.jobAction("remove_job", { id: j.id }));
          actions.append(resumeBtn, retryBtn, rmBtn);
        }
        row.appendChild(actions);
        list.appendChild(row);
      }
      queueSection.appendChild(list);
    }
    body.appendChild(queueSection);
    panel.appendChild(body);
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
      selectedStreamIdx = 0;
      lastAutoProbedKey = "";
      updateHeaderIndicator();
      if (panelOpen) {
        maybeAutoProbeActiveTab();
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
            selectedStreamIdx = 0;
            lastAutoProbedKey = "";
            probeState = {
              loading: false,
              sourceUrl: "",
              probeId: "",
              engine: "none",
              items: [],
              hint: "",
              error: "",
            };
          }
        }
      },
    });

    window.addEventListener("unload", () => unsubscribe?.(), { once: true });
    updateHeaderIndicator();

    window.ZenithMediaHeader = {
      openPanel,
      closePanel,
      togglePanel,
      probeUrl: (u, yt) => runProbe(u, yt),
    };
  }

  window.ZenithInitMediaHeader = initHeader;
})();
