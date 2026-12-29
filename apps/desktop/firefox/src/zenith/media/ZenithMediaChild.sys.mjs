/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Renders a compact docked Download pill strictly ABOVE the playing <video> frame
// (never blocking player controls) and opens the unified chrome Video Downloader panel
// anchored near the pill when clicked.

const MIN_VIDEO_W = 200;
const MIN_VIDEO_H = 120;
const PILL_GAP_PX = 5;

const SHADOW_CSS = `
:host {
  all: initial;
  position: fixed;
  inset: 0;
  z-index: 2147483647;
  pointer-events: none;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
}
.z-dock {
  position: fixed;
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px 0 9px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(24, 24, 29, 0.92);
  color: #f4f5f8;
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  user-select: none;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.34);
  backdrop-filter: blur(12px);
  transition: background 140ms ease, border-color 140ms ease, transform 140ms ease, box-shadow 140ms ease;
}
.z-dock:hover {
  background: rgba(34, 36, 44, 0.98);
  border-color: rgba(56, 189, 248, 0.65);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.42);
  transform: translateY(-1px);
}
.z-dock:active {
  transform: translateY(0);
}
.z-dock[hidden] {
  display: none;
}
.z-dock.is-light {
  background: rgba(255, 255, 255, 0.94);
  color: #18181b;
  border-color: rgba(24, 24, 27, 0.14);
  box-shadow: 0 6px 20px rgba(15, 23, 42, 0.14);
}
.z-dock.is-light:hover {
  background: #ffffff;
  border-color: rgba(14, 165, 233, 0.55);
}
.z-dock-ico {
  width: 15px;
  height: 15px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #0ea5e9;
  flex-shrink: 0;
}
.z-dock-ico svg {
  width: 15px;
  height: 15px;
  display: block;
}
.z-dock-badge {
  font-size: 10px;
  font-weight: 700;
  padding: 2px 6px;
  border-radius: 999px;
  background: rgba(14, 165, 233, 0.22);
  color: #7dd3fc;
}
.z-dock.is-light .z-dock-badge {
  background: rgba(14, 165, 233, 0.14);
  color: #0369a1;
}
.z-dock-badge[hidden] {
  display: none;
}
.z-dock-badge.is-active {
  background: rgba(34, 197, 94, 0.22);
  color: #4ade80;
}
.z-dock.is-light .z-dock-badge.is-active {
  background: rgba(22, 163, 74, 0.14);
  color: #15803d;
}
`;

function normalizeMatchUrl(raw) {
  if (!raw || typeof raw !== "string") return "";
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    u.hash = "";
    return u.href;
  } catch {
    return "";
  }
}

export class ZenithMediaChild extends JSWindowActorChild {
  constructor() {
    super();
    this.settings = { aboveVideoEnabled: true, hiddenHosts: [], panelTheme: "auto" };
    this.streams = [];
    this.jobs = [];
    this.topPageUrl = "";
    this.activeVideo = null;
    this.hostEl = null;
    this.shadow = null;
    this.dockEl = null;
    this.labelEl = null;
    this.badgeEl = null;
    this.rafId = 0;
    this.boundReposition = null;
    this.lastThumbVideo = null;
    this.lastThumbUrl = "";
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

  _useLightTheme() {
    const pref = this.settings?.panelTheme || "auto";
    if (pref === "light") return true;
    if (pref === "dark") return false;
    try {
      return Boolean(this.contentWindow?.matchMedia?.("(prefers-color-scheme: light)")?.matches);
    } catch {
      return false;
    }
  }

  async _syncState() {
    try {
      const state = await this.sendQuery("ZenithMedia:GetState", {});
      if (state) {
        this.settings = state.settings || this.settings;
        this.streams = state.streams || [];
        this.jobs = state.jobs || [];
        if (typeof state.topPageUrl === "string") this.topPageUrl = state.topPageUrl;
        this._refreshUi();
      }
    } catch {}
  }

  receiveMessage(msg) {
    if (msg.name === "ZenithMedia:StateUpdate" && msg.data) {
      this.settings = msg.data.settings || this.settings;
      this.streams = msg.data.streams || this.streams;
      this.jobs = msg.data.jobs || this.jobs;
      if (typeof msg.data.topPageUrl === "string") this.topPageUrl = msg.data.topPageUrl;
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
        if (event.target === this.activeVideo) {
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

  _captureThumbnail(video) {
    if (!video) return "";
    if (video.poster && /^https?:\/\//i.test(video.poster)) {
      return video.poster;
    }
    if (this.lastThumbVideo === video && this.lastThumbUrl) {
      return this.lastThumbUrl;
    }
    try {
      const ogImg = this.document?.querySelector?.('meta[property="og:image"], meta[name="twitter:image"]')?.content;
      if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
        const canvas = this.document.createElement("canvas");
        const w = 240;
        const h = Math.max(90, Math.min(180, Math.round((video.videoHeight / video.videoWidth) * w)));
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(video, 0, 0, w, h);
          const dataUrl = canvas.toDataURL("image/jpeg", 0.72);
          if (dataUrl && dataUrl.length < 90000) {
            this.lastThumbVideo = video;
            this.lastThumbUrl = dataUrl;
            return dataUrl;
          }
        }
      }
      if (ogImg && /^https?:\/\//i.test(ogImg)) {
        return ogImg;
      }
    } catch {
      // Cross-origin canvas taint falls back cleanly to og:image or styled placeholder.
      try {
        const ogImg = this.document?.querySelector?.('meta[property="og:image"], meta[name="twitter:image"]')?.content;
        if (ogImg && /^https?:\/\//i.test(ogImg)) return ogImg;
      } catch {}
    }
    return "";
  }

  _extractVideoMeta(video) {
    const src = video?.currentSrc || video?.src || "";
    const dur = Number(video?.duration);
    return {
      src: /^https?:\/\//i.test(src) ? src : "",
      pageUrl: this.contentWindow?.location?.href || "",
      title: this.document?.title || "",
      thumbnail: this._captureThumbnail(video),
      duration: Number.isFinite(dur) && dur > 0 ? dur : 0,
      width: Number(video?.videoWidth) || 0,
      height: Number(video?.videoHeight) || 0,
    };
  }

  _notifyVideoDetected(video) {
    try {
      this.sendAsyncMessage("ZenithMedia:VideoDetected", this._extractVideoMeta(video));
    } catch {}
  }

  _openChromePanel() {
    const rect = this.dockEl?.getBoundingClientRect();
    // Compute coordinates relative to the top-level content viewport (handles iframes cleanly).
    let offsetX = 0;
    let offsetY = 0;
    try {
      let win = this.contentWindow;
      while (win && win !== win.top) {
        const frameRect = win.frameElement?.getBoundingClientRect();
        if (!frameRect) break;
        offsetX += frameRect.left;
        offsetY += frameRect.top;
        win = win.parent;
      }
    } catch {}
    const anchor = rect
      ? {
          left: rect.left + offsetX,
          top: rect.top + offsetY,
          right: rect.right + offsetX,
          bottom: rect.bottom + offsetY,
        }
      : null;
    try {
      this.sendAsyncMessage("ZenithMedia:OpenPanel", {
        anchor,
        videoMeta: this._extractVideoMeta(this.activeVideo),
      });
    } catch (err) {
      console.error("[zenith-media] failed to open panel:", err);
    }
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
    dock.title = "Open Zenith Video Downloader";

    const SVG_NS = "http://www.w3.org/2000/svg";
    const ico = doc.createElement("span");
    ico.className = "z-dock-ico";
    const svg = doc.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 20 20");
    svg.setAttribute("fill", "none");
    const circle = doc.createElementNS(SVG_NS, "circle");
    circle.setAttribute("cx", "10");
    circle.setAttribute("cy", "10");
    circle.setAttribute("r", "8.5");
    circle.setAttribute("stroke", "currentColor");
    circle.setAttribute("stroke-width", "1.6");
    const path = doc.createElementNS(SVG_NS, "path");
    path.setAttribute("d", "M10 6.2v6.6m0 0-2.6-2.6M10 12.8l2.6-2.6");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.7");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    svg.append(circle, path);
    ico.appendChild(svg);

    const label = doc.createElement("span");
    label.textContent = "Download";
    const badge = doc.createElement("span");
    badge.className = "z-dock-badge";
    badge.hidden = true;
    dock.append(ico, label, badge);

    // Keep clicks isolated from page players and immune to content capture stopPropagation().
    const stopContentEvent = e => e.stopPropagation();
    dock.addEventListener("pointerdown", stopContentEvent, true);
    dock.addEventListener("mousedown", stopContentEvent, true);
    dock.addEventListener("mouseup", stopContentEvent, true);
    dock.addEventListener(
      "click",
      e => {
        e.preventDefault();
        e.stopPropagation();
      },
      true
    );
    dock.addEventListener(
      "click",
      e => {
        if (!e.isTrusted || e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        this._openChromePanel();
      },
      { capture: true, mozSystemGroup: true }
    );

    shadow.append(style, dock);
    doc.documentElement.appendChild(host);

    this.hostEl = host;
    this.shadow = shadow;
    this.dockEl = dock;
    this.labelEl = label;
    this.badgeEl = badge;

    if (!this.boundReposition) {
      this.boundReposition = () => this._position();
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
        return;
      }
      this._position();
      if (!this.activeVideo.paused) {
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
      return;
    }

    this.dockEl.hidden = false;
    const pillW = this.dockEl.offsetWidth || 110;
    const pillH = this.dockEl.offsetHeight || 30;
    const top = Math.max(4, Math.round(rect.top - pillH - PILL_GAP_PX));
    const left = Math.max(6, Math.min(vw - pillW - 6, Math.round(rect.right - pillW)));
    this.dockEl.style.top = `${top}px`;
    this.dockEl.style.left = `${left}px`;
  }

  _refreshUi() {
    this._ensureDom();
    if (!this.dockEl) return;
    if (!this._isAllowed() || !this.activeVideo || !this.activeVideo.isConnected) {
      this.dockEl.hidden = true;
      return;
    }
    this._renderDock();
    this._position();
  }

  _findActiveJobForVideo(video) {
    const downloading = this.jobs.filter(j => j.status === "downloading");
    if (!downloading.length) return null;
    const videoSrc = normalizeMatchUrl(video?.currentSrc || video?.src);
    const pageUrl = normalizeMatchUrl(this.contentWindow?.location?.href);
    let isSubframe = false;
    try {
      isSubframe = Boolean(this.contentWindow && this.contentWindow !== this.contentWindow.top);
    } catch {
      isSubframe = true;
    }
    const topPageUrl = isSubframe ? normalizeMatchUrl(this.topPageUrl) : "";

    if (videoSrc) {
      const exactVideo = downloading.find(j => normalizeMatchUrl(j.url) === videoSrc);
      if (exactVideo) return exactVideo;
      // Do not bleed a different direct video download onto sibling <video> elements on the same page.
      return (
        downloading.find(j => {
          const ju = normalizeMatchUrl(j.url);
          return ju && (ju === pageUrl || ju === topPageUrl);
        }) || null
      );
    }

    return (
      downloading.find(j => {
        const ju = normalizeMatchUrl(j.url);
        const jp = normalizeMatchUrl(j.pageUrl);
        return (
          (ju && (ju === pageUrl || ju === topPageUrl)) ||
          (jp && (jp === pageUrl || jp === topPageUrl)) ||
          j.streamMatch
        );
      }) || null
    );
  }

  _renderDock() {
    if (!this.dockEl || !this.labelEl || !this.badgeEl) return;
    this.dockEl.classList.toggle("is-light", this._useLightTheme());

    // Mutate existing nodes in place so 250ms progress updates never drop an in-flight click.
    const activeJob = this._findActiveJobForVideo(this.activeVideo);
    this.labelEl.textContent = activeJob ? "Downloading" : "Download";

    if (activeJob) {
      this.badgeEl.hidden = false;
      this.badgeEl.classList.add("is-active");
      this.badgeEl.textContent = activeJob.is_live
        ? `REC ${activeJob.recorded_secs || 0}s`
        : `${Math.round(activeJob.percent || 0)}%`;
    } else if (this.streams.length > 0) {
      this.badgeEl.hidden = false;
      this.badgeEl.classList.remove("is-active");
      this.badgeEl.textContent = String(this.streams.length);
    } else {
      this.badgeEl.hidden = true;
      this.badgeEl.classList.remove("is-active");
      this.badgeEl.textContent = "";
    }
  }

  didDestroy() {
    if (this.rafId && this.contentWindow) {
      try {
        this.contentWindow.cancelAnimationFrame(this.rafId);
      } catch {}
    }
    if (this.boundReposition) {
      try {
        this.contentWindow?.removeEventListener("scroll", this.boundReposition, true);
        this.contentWindow?.removeEventListener("resize", this.boundReposition, true);
      } catch {}
    }
    try {
      this.hostEl?.remove();
    } catch {}
  }
}
