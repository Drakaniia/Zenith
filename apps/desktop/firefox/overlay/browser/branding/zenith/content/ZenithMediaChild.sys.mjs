/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Renders a compact IDM-style docked pill strictly ABOVE the playing <video> frame
// (never as an overlay blocking video controls) with a click-to-open quality/format picker.

const MIN_VIDEO_W = 200;
const MIN_VIDEO_H = 120;
const PILL_GAP_PX = 4;

const SHADOW_CSS = `
:host {
  all: initial;
  position: fixed;
  inset: 0;
  z-index: 2147483645;
  pointer-events: none;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
}
.z-dock {
  position: fixed;
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px 0 9px;
  border-radius: 8px 8px 4px 4px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(20, 21, 26, 0.92);
  color: #f4f5f8;
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  user-select: none;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.36);
  backdrop-filter: blur(10px);
  transition: background 120ms ease, border-color 120ms ease, opacity 140ms ease;
}
.z-dock:hover {
  background: rgba(30, 33, 44, 0.96);
  border-color: rgba(112, 152, 255, 0.55);
}
.z-dock[hidden] {
  display: none;
}
.z-dock-ico {
  width: 14px;
  height: 14px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #7aa2ff;
  flex-shrink: 0;
}
.z-dock-badge {
  font-size: 10px;
  font-weight: 700;
  padding: 2px 5px;
  border-radius: 999px;
  background: rgba(79, 124, 255, 0.24);
  color: #a7c2ff;
}
.z-pop {
  position: fixed;
  pointer-events: auto;
  width: 320px;
  max-height: 430px;
  display: flex;
  flex-direction: column;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(20, 21, 26, 0.97);
  color: #f4f5f8;
  font-size: 12px;
  box-shadow: 0 18px 44px rgba(0, 0, 0, 0.52);
  backdrop-filter: blur(14px);
  overflow: hidden;
}
.z-pop[hidden] {
  display: none;
}
.z-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px 8px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}
.z-title {
  font-size: 12px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.z-icon-btn {
  appearance: none;
  border: 0;
  background: transparent;
  color: #a1a6b4;
  width: 22px;
  height: 22px;
  border-radius: 6px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
}
.z-icon-btn:hover {
  background: rgba(255, 255, 255, 0.1);
  color: #fff;
}
.z-body {
  padding: 10px 12px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.z-seg {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 4px;
  padding: 3px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.06);
}
.z-seg button {
  appearance: none;
  border: 0;
  background: transparent;
  color: #b5bac7;
  font-size: 11px;
  font-weight: 600;
  padding: 5px 4px;
  border-radius: 6px;
  cursor: pointer;
}
.z-seg button.active {
  background: #4f7cff;
  color: #fff;
}
.z-label {
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: #8f96a6;
  margin-bottom: 4px;
}
.z-select {
  width: 100%;
  padding: 6px 8px;
  border-radius: 7px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: #14161c;
  color: #f4f5f8;
  font-size: 12px;
}
.z-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.z-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.05);
}
.z-row-info {
  min-width: 0;
  flex: 1;
}
.z-row-main {
  font-size: 12px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.z-row-sub {
  font-size: 10px;
  color: #9ba1b0;
}
.z-btn {
  appearance: none;
  border: 0;
  border-radius: 7px;
  padding: 5px 10px;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  background: #4f7cff;
  color: #fff;
  flex-shrink: 0;
}
.z-btn:hover { filter: brightness(1.08); }
.z-btn:disabled { opacity: 0.5; cursor: default; }
.z-btn.sec {
  background: rgba(255, 255, 255, 0.1);
  color: #e4e7ee;
}
.z-btn.danger {
  background: rgba(239, 68, 68, 0.2);
  color: #fca5a5;
}
.z-note {
  font-size: 11px;
  line-height: 1.4;
  color: #b4bac8;
  padding: 6px 8px;
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.05);
}
.z-note.warn {
  color: #fcd34d;
  background: rgba(245, 158, 11, 0.14);
}
.z-bar-track {
  height: 4px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.12);
  overflow: hidden;
  margin-top: 4px;
}
.z-bar-fill {
  height: 100%;
  background: #4f7cff;
  transition: width 180ms ease;
}
.z-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  background: rgba(0, 0, 0, 0.16);
}
.z-link {
  appearance: none;
  border: 0;
  background: transparent;
  color: #9ba2b2;
  font-size: 11px;
  cursor: pointer;
  padding: 2px 4px;
  border-radius: 4px;
}
.z-link:hover {
  color: #fff;
  background: rgba(255, 255, 255, 0.08);
}
`;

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

export class ZenithMediaChild extends JSWindowActorChild {
  constructor() {
    super();
    this.settings = { aboveVideoEnabled: true, hiddenHosts: [] };
    this.streams = [];
    this.subtitles = [];
    this.playbackSeen = false;
    this.jobs = [];
    this.helper = { connected: false, yt_dlp: false, ffmpeg: false };
    this.activeVideo = null;
    this.popoverOpen = false;
    this.selectedFormat = "video";
    this.selectedAudio = "";
    this.selectedSubUrls = new Set();
    this.probeState = null; // { loading, error, probeId, engine, items, hint }
    this.hostEl = null;
    this.shadow = null;
    this.dockEl = null;
    this.popEl = null;
    this.rafId = 0;
    this.boundDocClick = null;
    this.boundReposition = null;
  }

  _host() {
    try {
      return (this.contentWindow?.location?.hostname || "").toLowerCase();
    } catch {
      return "";
    }
  }

  _isAllowed() {
    if (!this.settings.aboveVideoEnabled) return false;
    const h = this._host();
    if (!h) return false;
    if (this.settings.hiddenHosts.includes(h)) return false;
    if (this.document?.fullscreenElement || this.document?.mozFullScreenElement) return false;
    return true;
  }

  async _syncState() {
    try {
      const state = await this.sendQuery("ZenithMedia:GetState", {});
      if (state) {
        this.settings = state.settings || this.settings;
        this.streams = state.streams || [];
        this.subtitles = state.subtitles || [];
        this.playbackSeen = Boolean(state.playbackSeen);
        this.jobs = state.jobs || [];
        this.helper = state.helper || this.helper;
        this._refreshUi();
      }
    } catch {}
  }

  receiveMessage(msg) {
    if (msg.name === "ZenithMedia:StateUpdate" && msg.data) {
      this.settings = msg.data.settings || this.settings;
      this.streams = msg.data.streams || this.streams;
      this.subtitles = msg.data.subtitles || this.subtitles;
      this.playbackSeen = Boolean(msg.data.playbackSeen);
      this.jobs = msg.data.jobs || this.jobs;
      this.helper = msg.data.helper || this.helper;
      this._refreshUi();
    }
  }

  handleEvent(event) {
    switch (event.type) {
      case "DOMContentLoaded": {
        this._syncState();
        const existing = this._findPlayingVideo();
        if (existing) {
          this.activeVideo = existing;
          this._notifyVideoDetected(existing);
          this._startTracking();
        }
        break;
      }
      case "fullscreenchange":
        this._refreshUi();
        break;
      case "play":
      case "playing":
      case "loadedmetadata": {
        const target = event.target;
        if (!target || target.localName !== "video") return;
        if (!this._isQualifyingVideo(target)) return;
        if (event.type === "loadedmetadata" && target.paused) return;
        this.activeVideo = target;
        this._notifyVideoDetected(target);
        this._syncState();
        this._startTracking();
        break;
      }
      case "ended":
        if (event.target === this.activeVideo && !this.popoverOpen) {
          this.activeVideo = this._findPlayingVideo();
          this._refreshUi();
        }
        break;
      case "pause":
        if (event.target === this.activeVideo) {
          this._refreshUi();
        }
        break;
    }
  }

  _isQualifyingVideo(v) {
    if (!v || !v.isConnected) return false;
    const rect = v.getBoundingClientRect();
    return rect.width >= MIN_VIDEO_W && rect.height >= MIN_VIDEO_H;
  }

  _findPlayingVideo() {
    const videos = this.document?.querySelectorAll?.("video");
    if (!videos) return null;
    for (const v of videos) {
      if (!v.paused && !v.ended && this._isQualifyingVideo(v)) return v;
    }
    return null;
  }

  _notifyVideoDetected(video) {
    try {
      const src = video.currentSrc || video.src || "";
      this.sendAsyncMessage("ZenithMedia:VideoDetected", {
        src: /^https?:\/\//i.test(src) ? src : "",
        pageUrl: this.contentWindow?.location?.href || "",
        title: this.document?.title || "",
      });
    } catch {}
  }

  _ensureDom() {
    if (this.hostEl && this.hostEl.isConnected) return;
    const doc = this.document;
    if (!doc?.documentElement) return;

    const host = doc.createElement("div");
    host.setAttribute("data-zenith-media-dock", "1");
    const shadow = host.attachShadow({ mode: "closed" });

    const style = doc.createElement("style");
    style.textContent = SHADOW_CSS;

    const dock = doc.createElement("button");
    dock.type = "button";
    dock.className = "z-dock";
    dock.hidden = true;
    dock.title = "Download playing video with Zenith";
    dock.addEventListener("click", e => {
      e.preventDefault();
      e.stopPropagation();
      this._togglePopover();
    });

    const pop = doc.createElement("div");
    pop.className = "z-pop";
    pop.hidden = true;
    pop.addEventListener("click", e => e.stopPropagation());

    shadow.append(style, dock, pop);
    doc.documentElement.appendChild(host);

    this.hostEl = host;
    this.shadow = shadow;
    this.dockEl = dock;
    this.popEl = pop;

    if (!this.boundDocClick) {
      this.boundDocClick = e => {
        if (!this.popoverOpen) return;
        const path = e.composedPath?.() || [];
        if (path.includes(this.hostEl)) return;
        this.popoverOpen = false;
        this._refreshUi();
      };
      this.boundReposition = () => this._position();
      doc.addEventListener("click", this.boundDocClick, true);
      this.contentWindow?.addEventListener("scroll", this.boundReposition, true);
      this.contentWindow?.addEventListener("resize", this.boundReposition, true);
    }
  }

  _startTracking() {
    if (this.rafId || !this.contentWindow) return;
    const tick = () => {
      this.rafId = 0;
      if (!this.activeVideo || !this.activeVideo.isConnected) {
        this.activeVideo = this._findPlayingVideo();
      }
      if (!this.activeVideo || !this._isAllowed()) {
        if (this.dockEl) this.dockEl.hidden = true;
        if (this.popEl && !this.popoverOpen) this.popEl.hidden = true;
        return;
      }
      this._position();
      if (!this.activeVideo.paused || this.popoverOpen) {
        this.rafId = this.contentWindow.requestAnimationFrame(tick);
      }
    };
    this.rafId = this.contentWindow.requestAnimationFrame(tick);
  }

  _position() {
    if (!this.dockEl || !this.activeVideo || !this._isAllowed()) return;
    const rect = this.activeVideo.getBoundingClientRect();
    const vw = this.contentWindow.innerWidth;
    const vh = this.contentWindow.innerHeight;
    const visible =
      rect.width >= MIN_VIDEO_W &&
      rect.height >= MIN_VIDEO_H &&
      rect.bottom > 40 &&
      rect.top < vh - 20 &&
      rect.right > 40 &&
      rect.left < vw - 20;

    if (!visible) {
      this.dockEl.hidden = true;
      if (this.popEl) this.popEl.hidden = true;
      return;
    }

    this.dockEl.hidden = false;
    const pillW = this.dockEl.offsetWidth || 108;
    const pillH = this.dockEl.offsetHeight || 28;
    // Anchor strictly ABOVE the video frame (never over player controls).
    // Only clamp to top viewport edge when the video itself touches y=0.
    const top = Math.max(4, Math.round(rect.top - pillH - PILL_GAP_PX));
    const left = Math.max(6, Math.min(vw - pillW - 6, Math.round(rect.right - pillW)));
    this.dockEl.style.top = `${top}px`;
    this.dockEl.style.left = `${left}px`;

    if (this.popEl && this.popoverOpen) {
      this.popEl.hidden = false;
      const popW = 320;
      const popH = Math.min(430, this.popEl.scrollHeight || 300);
      const popLeft = Math.max(8, Math.min(vw - popW - 8, Math.round(rect.right - popW)));
      const belowTop = top + pillH + 6;
      const aboveTop = top - popH - 6;
      const popTop =
        belowTop + popH <= vh - 8
          ? belowTop
          : aboveTop >= 8
          ? aboveTop
          : Math.max(8, vh - popH - 8);
      this.popEl.style.top = `${popTop}px`;
      this.popEl.style.left = `${popLeft}px`;
    } else if (this.popEl) {
      this.popEl.hidden = true;
    }
  }

  _togglePopover() {
    this.popoverOpen = !this.popoverOpen;
    if (this.popoverOpen) {
      this._probeCurrent(false);
    }
    this._refreshUi();
    this._startTracking();
  }

  _bestCandidateUrl() {
    if (this.streams.length) return this.streams[0].url;
    const src = this.activeVideo?.currentSrc || this.activeVideo?.src || "";
    if (/^https?:\/\//i.test(src)) return src;
    return this.contentWindow?.location?.href || "";
  }

  async _probeCurrent(preferYtdlp) {
    const targetUrl = preferYtdlp
      ? this.contentWindow?.location?.href || this._bestCandidateUrl()
      : this._bestCandidateUrl();
    if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
      this.probeState = { loading: false, error: "No downloadable URL detected on this video.", items: [] };
      this._renderPopover();
      return;
    }
    this.probeState = { loading: true, error: "", items: [], hint: "" };
    this._renderPopover();
    const res = await this.sendQuery("ZenithMedia:Probe", {
      url: targetUrl,
      title: this.document?.title || "",
      referer: this.contentWindow?.location?.href || "",
      preferYtdlp,
    });
    if (!res?.ok) {
      this.probeState = { loading: false, error: res?.error || "Could not inspect video", items: [] };
    } else {
      const pr = res.probe_result || {};
      this.probeState = {
        loading: false,
        error: "",
        probeId: pr.probe_id || "",
        engine: pr.engine || "none",
        items: pr.items || [],
        hint: pr.hint || "",
      };
      this.selectedSubUrls = new Set();
      const probedSubs = this.probeState.items[0]?.subtitles || [];
      const defSub = probedSubs.find(s => s.default) || probedSubs[0];
      if (defSub?.url) this.selectedSubUrls.add(defSub.url);
    }
    this._renderPopover();
    this._position();
  }

  _mergedSubtitles(item) {
    const out = [];
    const seen = new Set();
    for (const s of [...(item?.subtitles || []), ...(this.subtitles || [])]) {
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

  async _startDownload(item, variant) {
    const chosenSubs =
      this.selectedFormat === "video"
        ? this._mergedSubtitles(item)
            .filter(s => this.selectedSubUrls.has(s.url))
            .map(s => ({ url: s.url, lang: s.lang || null, label: s.label || null, default: s.default }))
        : [];
    const res = await this.sendQuery("ZenithMedia:StartDownload", {
      url: item.url,
      probeId: this.probeState?.probeId || null,
      variantId: variant?.id || null,
      audioId: this.selectedAudio || null,
      outputFormat: this.selectedFormat,
      title: item.title || this.document?.title || "Video",
      qualityLabel: variant?.label || "Best",
      referer: this.contentWindow?.location?.href || "",
      forceYtdlp: item.kind === "ytdlp",
      isLive: Boolean(item.is_live),
      subtitles: chosenSubs,
    });
    if (!res?.ok && this.probeState) {
      this.probeState.error = res?.error || "Failed to start download";
    }
    this._refreshUi();
  }

  _refreshUi() {
    this._ensureDom();
    if (!this.dockEl) return;
    if (!this._isAllowed() || !this.activeVideo || !this.activeVideo.isConnected) {
      this.dockEl.hidden = true;
      if (this.popEl) this.popEl.hidden = true;
      return;
    }
    this._renderDock();
    if (this.popoverOpen) {
      this._renderPopover();
    }
    this._position();
  }

  _renderDock() {
    const doc = this.document;
    this.dockEl.textContent = "";

    const ico = doc.createElement("span");
    ico.className = "z-dock-ico";
    ico.textContent = "↓";

    const activeJob = this.jobs.find(j => j.status === "downloading");
    const label = doc.createElement("span");
    label.textContent = activeJob ? "Downloading" : "Download";
    this.dockEl.append(ico, label);

    if (activeJob) {
      const badge = doc.createElement("span");
      badge.className = "z-dock-badge";
      badge.textContent = activeJob.is_live
        ? `REC ${activeJob.recorded_secs || 0}s`
        : `${Math.round(activeJob.percent || 0)}%`;
      this.dockEl.appendChild(badge);
    } else if (this.streams.length > 1) {
      const badge = doc.createElement("span");
      badge.className = "z-dock-badge";
      badge.textContent = String(this.streams.length);
      this.dockEl.appendChild(badge);
    }
  }

  _renderPopover() {
    if (!this.popEl) return;
    const doc = this.document;
    this.popEl.textContent = "";

    const head = doc.createElement("div");
    head.className = "z-head";
    const title = doc.createElement("div");
    title.className = "z-title";
    title.textContent = this.probeState?.items?.[0]?.title || this.document?.title || "Download Video";
    const closeBtn = doc.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "z-icon-btn";
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", () => {
      this.popoverOpen = false;
      this._refreshUi();
    });
    head.append(title, closeBtn);

    const body = doc.createElement("div");
    body.className = "z-body";

    // Output format segmented buttons.
    const seg = doc.createElement("div");
    seg.className = "z-seg";
    for (const [val, lbl] of [
      ["video", "Video"],
      ["m4a", "M4A"],
      ["mp3", "MP3"],
      ["opus", "Opus"],
    ]) {
      const b = doc.createElement("button");
      b.type = "button";
      b.textContent = lbl;
      if (this.selectedFormat === val) b.className = "active";
      b.addEventListener("click", () => {
        this.selectedFormat = val;
        this._renderPopover();
      });
      seg.appendChild(b);
    }
    body.appendChild(seg);

    // Probed item & qualities.
    if (this.probeState?.loading) {
      const note = doc.createElement("div");
      note.className = "z-note";
      note.textContent = "Inspecting available qualities and audio tracks...";
      body.appendChild(note);
    } else if (this.probeState?.error) {
      const note = doc.createElement("div");
      note.className = "z-note warn";
      note.textContent = this.probeState.error;
      body.appendChild(note);
    } else if (this.probeState?.items?.length) {
      const item = this.probeState.items[0];
      if (item.protected) {
        const note = doc.createElement("div");
        note.className = "z-note warn";
        note.textContent = item.note || "DRM-protected video cannot be downloaded.";
        body.appendChild(note);
      } else {
        if (item.audio_tracks?.length) {
          const wrap = doc.createElement("div");
          const lbl = doc.createElement("div");
          lbl.className = "z-label";
          lbl.textContent = "Audio Track";
          const sel = doc.createElement("select");
          sel.className = "z-select";
          const defOpt = doc.createElement("option");
          defOpt.value = "";
          defOpt.textContent = "Default audio";
          sel.appendChild(defOpt);
          for (const a of item.audio_tracks) {
            const opt = doc.createElement("option");
            opt.value = a.id;
            opt.textContent = a.label;
            if (this.selectedAudio === a.id) opt.selected = true;
            sel.appendChild(opt);
          }
          sel.addEventListener("change", () => {
            this.selectedAudio = sel.value;
          });
          wrap.append(lbl, sel);
          body.appendChild(wrap);
        }

        const subs = this.selectedFormat === "video" ? this._mergedSubtitles(item) : [];
        if (subs.length) {
          const sWrap = doc.createElement("div");
          const sLbl = doc.createElement("div");
          sLbl.className = "z-label";
          sLbl.textContent = "Subtitles";
          sWrap.appendChild(sLbl);
          const sList = doc.createElement("div");
          sList.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;";
          for (const s of subs) {
            const lbl = doc.createElement("label");
            lbl.style.cssText = "display:flex;align-items:center;gap:4px;font-size:11px;color:#d6dae5;cursor:pointer;";
            const cb = doc.createElement("input");
            cb.type = "checkbox";
            cb.checked = this.selectedSubUrls.has(s.url);
            cb.addEventListener("change", () => {
              if (cb.checked) this.selectedSubUrls.add(s.url);
              else this.selectedSubUrls.delete(s.url);
            });
            lbl.append(cb, doc.createTextNode(s.label || s.lang || "Subtitle"));
            sList.appendChild(lbl);
          }
          sWrap.appendChild(sList);
          body.appendChild(sWrap);
        }

        const list = doc.createElement("div");
        list.className = "z-list";
        const choices = item.variants?.length
          ? item.variants
          : [{ id: "", label: item.is_live ? "Record Live Stream" : "Best Quality", size_bytes: item.size_bytes }];
        for (const v of choices.slice(0, 8)) {
          const row = doc.createElement("div");
          row.className = "z-row";
          const info = doc.createElement("div");
          info.className = "z-row-info";
          const main = doc.createElement("div");
          main.className = "z-row-main";
          main.textContent = v.label;
          const sub = doc.createElement("div");
          sub.className = "z-row-sub";
          sub.textContent = [
            item.kind.toUpperCase(),
            this.selectedFormat === "video" ? item.ext?.toUpperCase() : this.selectedFormat.toUpperCase(),
            fmtBytes(v.size_bytes),
          ]
            .filter(Boolean)
            .join(" · ");
          info.append(main, sub);

          const dl = doc.createElement("button");
          dl.type = "button";
          dl.className = "z-btn";
          dl.textContent = item.is_live ? "Record" : "Download";
          dl.addEventListener("click", () => this._startDownload(item, v));
          row.append(info, dl);
          list.appendChild(row);
        }
        body.appendChild(list);
      }
    } else if (this.probeState?.hint) {
      const note = doc.createElement("div");
      note.className = "z-note";
      note.textContent = this.probeState.hint;
      body.appendChild(note);
    } else if (this.playbackSeen && !this.streams.length) {
      const note = doc.createElement("div");
      note.className = "z-note";
      note.textContent = "Playback detected, but no direct stream URL was captured. Try More formats (yt-dlp).";
      body.appendChild(note);
    }

    // Active / latest job summary inside popover.
    const latestJob = this.jobs[0];
    if (latestJob && ["queued", "downloading", "paused", "completed", "failed"].includes(latestJob.status)) {
      const jWrap = doc.createElement("div");
      const jLbl = doc.createElement("div");
      jLbl.className = "z-label";
      jLbl.textContent = "Latest Download";
      const jRow = doc.createElement("div");
      jRow.className = "z-row";
      const jInfo = doc.createElement("div");
      jInfo.className = "z-row-info";
      const jMain = doc.createElement("div");
      jMain.className = "z-row-main";
      jMain.textContent = latestJob.title;
      const jSub = doc.createElement("div");
      jSub.className = "z-row-sub";
      jSub.textContent =
        latestJob.status === "downloading"
          ? `${latestJob.stage} · ${latestJob.is_live ? `${latestJob.recorded_secs}s` : `${Math.round(latestJob.percent)}%`}`
          : latestJob.status === "queued"
          ? "Queued"
          : latestJob.status === "paused"
          ? `Paused · ${Math.round(latestJob.percent || 0)}%`
          : latestJob.status === "completed"
          ? latestJob.note || "Saved to Downloads"
          : latestJob.error || "Failed";
      jInfo.append(jMain, jSub);
      if (latestJob.status === "downloading" || (latestJob.status === "paused" && latestJob.percent > 0)) {
        const track = doc.createElement("div");
        track.className = "z-bar-track";
        const fill = doc.createElement("div");
        fill.className = "z-bar-fill";
        fill.style.width = `${Math.max(4, Math.min(100, latestJob.percent || 12))}%`;
        if (latestJob.status === "paused") fill.style.opacity = "0.55";
        track.appendChild(fill);
        jInfo.appendChild(track);
      }
      jRow.appendChild(jInfo);

      if (latestJob.status === "downloading" && latestJob.is_live) {
        const stopBtn = doc.createElement("button");
        stopBtn.type = "button";
        stopBtn.className = "z-btn sec";
        stopBtn.textContent = "Stop";
        stopBtn.addEventListener("click", () =>
          this.sendQuery("ZenithMedia:JobAction", { cmd: "stop_recording", params: { id: latestJob.id } })
        );
        jRow.appendChild(stopBtn);
      } else if (latestJob.status === "downloading") {
        const pauseBtn = doc.createElement("button");
        pauseBtn.type = "button";
        pauseBtn.className = "z-btn sec";
        pauseBtn.textContent = "Pause";
        pauseBtn.addEventListener("click", () =>
          this.sendQuery("ZenithMedia:JobAction", { cmd: "pause_job", params: { id: latestJob.id } })
        );
        jRow.appendChild(pauseBtn);
      } else if (latestJob.status === "paused" || latestJob.status === "failed") {
        const resumeBtn = doc.createElement("button");
        resumeBtn.type = "button";
        resumeBtn.className = "z-btn";
        resumeBtn.textContent = "Resume";
        resumeBtn.addEventListener("click", () =>
          this.sendQuery("ZenithMedia:JobAction", { cmd: "resume_job", params: { id: latestJob.id } })
        );
        jRow.appendChild(resumeBtn);
      } else if (latestJob.status === "completed" && latestJob.output_path) {
        const openBtn = doc.createElement("button");
        openBtn.type = "button";
        openBtn.className = "z-btn sec";
        openBtn.textContent = "Folder";
        openBtn.addEventListener("click", () =>
          this.sendQuery("ZenithMedia:JobAction", {
            cmd: "open_path",
            params: { path: latestJob.output_path, reveal: true },
          })
        );
        jRow.appendChild(openBtn);
      }
      jWrap.append(jLbl, jRow);
      body.appendChild(jWrap);
    }

    const foot = doc.createElement("div");
    foot.className = "z-foot";

    const host = this._host();
    const hideBtn = doc.createElement("button");
    hideBtn.type = "button";
    hideBtn.className = "z-link";
    hideBtn.textContent = host ? `Hide on ${host}` : "Hide on this site";
    hideBtn.addEventListener("click", () => {
      this.popoverOpen = false;
      this.sendAsyncMessage("ZenithMedia:HideHost", { host });
    });

    const moreBtn = doc.createElement("button");
    moreBtn.type = "button";
    moreBtn.className = "z-link";
    moreBtn.textContent = this.probeState?.engine === "ytdlp" ? "Re-scan" : "More formats (yt-dlp)";
    moreBtn.addEventListener("click", () => this._probeCurrent(true));

    foot.append(hideBtn, moreBtn);
    this.popEl.append(head, body, foot);
  }

  didDestroy() {
    if (this.rafId && this.contentWindow) {
      try {
        this.contentWindow.cancelAnimationFrame(this.rafId);
      } catch {}
    }
    if (this.boundDocClick) {
      try {
        this.document?.removeEventListener("click", this.boundDocClick, true);
        this.contentWindow?.removeEventListener("scroll", this.boundReposition, true);
        this.contentWindow?.removeEventListener("resize", this.boundReposition, true);
      } catch {}
    }
    try {
      this.hostEl?.remove();
    } catch {}
  }
}
