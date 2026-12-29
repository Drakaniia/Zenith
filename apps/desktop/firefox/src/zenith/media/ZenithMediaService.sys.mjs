/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Subprocess } from "resource://gre/modules/Subprocess.sys.mjs";

const PREF_BRANCH = "zenith.media.";
const PREF_ABOVE_VIDEO = "zenith.media.aboveVideoEnabled";
const PREF_HIDDEN_HOSTS = "zenith.media.hiddenHosts";
const PREF_DOWNLOAD_DIR = "zenith.media.downloadDir";
const PREF_MAX_CONCURRENT = "zenith.media.maxConcurrent";
const PREF_PREFERRED_QUALITY = "zenith.media.preferredQuality";
const PREF_PREFERRED_CONTAINER = "zenith.media.preferredContainer";
const PREF_AUTO_SUBTITLES = "zenith.media.autoSubtitles";
const PREF_PANEL_THEME = "zenith.media.panelTheme";

const STREAM_URL_RE = /\.(m3u8|m3u|mpd|mp4|webm|m4v|mov|m4a|mp3|opus|vtt|srt)(\?|$)/i;
const STREAM_MIME_RE =
  /^(video\/|audio\/|application\/(vnd\.apple\.mpegurl|x-mpegurl|dash\+xml|x-subrip)|text\/vtt)/i;
const IGNORE_URL_RE =
  /(seg[-_]?\d+|chunk[-_]?\d+|frag[-_]?\d+|\.(m4s|key|jpg|jpeg|png|webp|gif|svg|js|css|woff2?))(\?|$)|\/(license|widevine|playready|ping|telemetry|log_event|ptracking|stats\/)/i;
const PLAYBACK_TRAFFIC_RE = /\.(ts|m4s|aac|m4a|m4v|vfm)(\?|$)/i;

const MAX_READ_BYTES = 8 * 1024 * 1024;
const MAX_STREAMS_PER_TAB = 24;
const MAX_SUBS_PER_TAB = 8;

export class HelperClient {
  constructor(onEvent, getConfig, torrentWorker = false) {
    this.torrentWorker = torrentWorker;
    this.onEvent = onEvent;
    this.getConfig = getConfig;
    this.proc = null;
    this.startPromise = null;
    this.pending = new Map();
    this.seq = 1;
    this.writeQueue = [];
    this.writing = false;
    this.helperPath = null;
    this.status = { connected: false, yt_dlp: false, ffmpeg: false, download_dir: "", error: "" };
  }

  async resolveBinary() {
    if (this.helperPath && (await IOUtils.exists(this.helperPath))) {
      return this.helperPath;
    }
    const candidates = [];
    try {
      const exeDir = PathUtils.parent(Services.dirsvc.get("XREExeF", Ci.nsIFile).path);
      let cur = exeDir;
      for (let i = 0; i < 10; i++) {
        candidates.push(PathUtils.join(cur, "zenith-helper.exe"));
        candidates.push(PathUtils.join(cur, "apps", "companion", "target", "x86_64-pc-windows-msvc", "release", "zenith-helper.exe"));
        candidates.push(PathUtils.join(cur, "apps", "companion", "target", "release", "zenith-helper.exe"));
        candidates.push(PathUtils.join(cur, "apps", "companion", "target", "debug", "zenith-helper.exe"));
        const parent = PathUtils.parent(cur);
        if (!parent || parent === cur) break;
        cur = parent;
      }
    } catch {}

    try {
      const localAppData = Services.env.get("LOCALAPPDATA");
      if (localAppData) {
        const manifestPath = PathUtils.join(localAppData, "Zenith", "native-messaging", "zenith.helper.json");
        if (await IOUtils.exists(manifestPath)) {
          const raw = await IOUtils.readUTF8(manifestPath);
          const parsed = JSON.parse(raw);
          if (parsed?.path) candidates.push(parsed.path);
        }
      }
    } catch {}

    for (const p of candidates) {
      try {
        if (p && (await IOUtils.exists(p))) {
          this.helperPath = p;
          return p;
        }
      } catch {}
    }
    return null;
  }

  async ensureStarted() {
    if (this.proc) return this.proc;
    if (this.startPromise) return this.startPromise;

    this.startPromise = (async () => {
      const bin = await this.resolveBinary();
      if (!bin) {
        this.status = {
          connected: false,
          yt_dlp: false,
          ffmpeg: false,
          download_dir: "",
          error: "zenith-helper.exe not found (run pnpm companion:build)",
        };
        throw new Error(this.status.error);
      }
      this.status.error = "";
      try {
        const proc = await Subprocess.call({
          command: bin,
          arguments: this.torrentWorker ? ["--torrents"] : [],
          workdir: PathUtils.parent(bin),
          stderr: "pipe",
        });
        this.proc = proc;
        this.status.connected = true;
        this._readLoop(proc);
        this._drainStderr(proc);
        if (this.torrentWorker) return proc;
        const sub = await this._sendRaw({ cmd: "subscribe" });
        if (sub?.ok) {
          this.status.yt_dlp = Boolean(sub.yt_dlp);
          this.status.ffmpeg = Boolean(sub.ffmpeg);
          this.status.download_dir = sub.download_dir || "";
          if (Array.isArray(sub.jobs)) {
            this.onEvent({ event: "jobs_snapshot", jobs: sub.jobs, status: { ...this.status } });
          }
        }
        const cfg = this.getConfig?.();
        if (cfg) {
          const res = await this._sendRaw({
            cmd: "set_config",
            max_concurrent: cfg.maxConcurrent,
            download_dir: cfg.downloadDir,
          });
          if (res?.download_dir) this.status.download_dir = res.download_dir;
        }
        return proc;
      } catch (err) {
        this.status.connected = false;
        this.status.error = err?.message || String(err);
        throw err;
      }
    })();

    try {
      return await this.startPromise;
    } finally {
      this.startPromise = null;
    }
  }

  async _readLoop(proc) {
    try {
      while (this.proc === proc) {
        const len = await proc.stdout.readUint32();
        if (!len || len > (this.torrentWorker ? 32 * 1024 * 1024 : MAX_READ_BYTES)) {
          throw new Error(`Invalid helper frame size: ${len}`);
        }
        const msg = await proc.stdout.readJSON(len);
        if (msg?.req_id && this.pending.has(msg.req_id)) {
          const { resolve } = this.pending.get(msg.req_id);
          this.pending.delete(msg.req_id);
          resolve(msg);
        } else if (msg?.event) {
          this.onEvent(msg);
        }
      }
    } catch {
      this._cleanup(proc);
    }
  }

  async _drainStderr(proc) {
    try {
      while (this.proc === proc) {
        const chunk = await proc.stderr.readString();
        if (!chunk) break;
      }
    } catch {}
  }

  _cleanup(proc) {
    if (this.proc !== proc) return;
    this.proc = null;
    this.status.connected = false;
    for (const { reject } of this.pending.values()) {
      reject(new Error("zenith-helper disconnected"));
    }
    this.pending.clear();
    this.writeQueue = [];
    this.writing = false;
  }

  _sendRaw(payload) {
    const req_id = `r${this.seq++}`;
    const body = JSON.stringify({ ...payload, req_id });
    const bytes = new TextEncoder().encode(body).buffer;
    return new Promise((resolve, reject) => {
      this.pending.set(req_id, { resolve, reject });
      this.writeQueue.push(bytes);
      this._flushWrites();
    });
  }

  async _flushWrites() {
    if (this.writing || !this.proc || !this.writeQueue.length) return;
    this.writing = true;
    try {
      while (this.proc && this.writeQueue.length) {
        const buf = this.writeQueue.shift();
        const header = Uint32Array.of(buf.byteLength).buffer;
        await this.proc.stdin.write(header);
        await this.proc.stdin.write(buf);
      }
    } catch {
      this._cleanup(this.proc);
    } finally {
      this.writing = false;
    }
  }

  async call(payload) {
    await this.ensureStarted();
    return this._sendRaw(payload);
  }

  shutdown() {
    if (this.proc) {
      const p = this.proc;
      this._cleanup(p);
      try {
        p.kill();
      } catch {}
    }
  }
}

function normalizeHost(rawUrlOrHost) {
  if (!rawUrlOrHost) return "";
  try {
    if (rawUrlOrHost.includes("://")) {
      return new URL(rawUrlOrHost).hostname.toLowerCase();
    }
  } catch {}
  return String(rawUrlOrHost).trim().toLowerCase();
}

function classifyStream(url, mime) {
  const lower = (url || "").toLowerCase();
  const cleanUrl = lower.split("?")[0];
  const lowMime = (mime || "").toLowerCase();
  if (
    cleanUrl.endsWith(".m3u8") ||
    cleanUrl.endsWith(".m3u") ||
    lower.includes(".m3u8") ||
    lower.includes("mpegurl") ||
    lowMime.includes("mpegurl")
  ) {
    return "hls";
  }
  if (cleanUrl.endsWith(".mpd") || lowMime.includes("dash+xml")) return "dash";
  if (
    cleanUrl.endsWith(".vtt") ||
    cleanUrl.endsWith(".srt") ||
    lowMime === "text/vtt" ||
    lowMime === "application/x-subrip"
  ) {
    return "subtitle";
  }
  if (lowMime.startsWith("audio/") || /\.(m4a|mp3|opus|ogg)$/.test(cleanUrl)) return "audio";
  return "direct";
}

function isLocalHostUrl(rawUrl) {
  try {
    const h = new URL(rawUrl).hostname.toLowerCase();
    return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1";
  } catch {
    return true;
  }
}

function streamPriority(kind) {
  if (kind === "hls" || kind === "dash") return 3;
  if (kind === "direct") return 2;
  return 1;
}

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

class ZenithMediaServiceImpl {
  constructor() {
    this.initialized = false;
    this.tabStreams = new Map(); // browserId -> Array<{ url, kind, mime, size, title, thumbnail, duration, width, height, source, ts }>
    this.tabSubtitles = new Map(); // browserId -> Array<{ url, lang, label, default, ts }>
    this.tabVideoMeta = new Map(); // browserId -> { src, title, thumbnail, duration, width, height, ts }
    this.tabPlaybackSeen = new Set(); // Set<browserId>
    this.jobs = [];
    this.jobPageUrls = new Map(); // jobId -> normalized referer URL used when starting the download
    this.toolsInstall = { active: false, message: "", error: "" };
    this.windows = new Set();
    this.actors = new Set();
    this.helper = new HelperClient(
      ev => this._onHelperEvent(ev),
      () => this.getSettings()
    );
    this._httpObserver = null;
    this._prefObserver = null;
    this._quitObserver = null;
  }

  init() {
    if (this.initialized) return;
    this.initialized = true;

    try {
      ChromeUtils.registerWindowActor("ZenithMedia", {
        parent: {
          esModuleURI: "resource://zenith/media/ZenithMediaParent.sys.mjs",
        },
        child: {
          esModuleURI: "resource://zenith/media/ZenithMediaChild.sys.mjs",
          events: {
            play: { capture: true },
            playing: { capture: true },
            loadedmetadata: { capture: true },
            pause: { capture: true },
            ended: { capture: true },
            fullscreenchange: { capture: true },
            DOMContentLoaded: {},
          },
        },
        allFrames: true,
        matches: ["http://*/*", "https://*/*"],
        safeForUntrustedWebProcess: true,
      });
    } catch (err) {
      if (!String(err).includes("already registered")) {
        console.error("[zenith-media] actor registration failed:", err);
      }
    }

    this._httpObserver = {
      observe: (subject, topic) => {
        if (topic !== "http-on-examine-response") return;
        this._inspectHttpResponse(subject);
      },
    };
    Services.obs.addObserver(this._httpObserver, "http-on-examine-response");

    this._prefObserver = {
      observe: (_subject, _topic, data) => {
        if (data === PREF_MAX_CONCURRENT || data === PREF_DOWNLOAD_DIR) {
          this.syncHelperConfig();
        }
        this._broadcastAll();
      },
    };
    Services.prefs.addObserver(PREF_BRANCH, this._prefObserver);

    this._quitObserver = {
      observe: () => {
        this.helper.shutdown();
        try {
          Services.obs.removeObserver(this._httpObserver, "http-on-examine-response");
          Services.prefs.removeObserver(PREF_BRANCH, this._prefObserver);
        } catch {}
      },
    };
    Services.obs.addObserver(this._quitObserver, "quit-application-granted");

    this.helper.ensureStarted().then(() => this._broadcastAll()).catch(() => {});
  }

  registerWindowListener(cb) {
    this.windows.add(cb);
    return () => this.windows.delete(cb);
  }

  registerActor(actor) {
    this.actors.add(actor);
  }

  unregisterActor(actor) {
    this.actors.delete(actor);
  }

  getSettings() {
    let aboveVideoEnabled = true;
    try {
      aboveVideoEnabled = Services.prefs.getBoolPref(PREF_ABOVE_VIDEO, true);
    } catch {}
    let hiddenHosts = [];
    try {
      const parsed = JSON.parse(Services.prefs.getStringPref(PREF_HIDDEN_HOSTS, "[]"));
      if (Array.isArray(parsed)) hiddenHosts = parsed.map(h => normalizeHost(h)).filter(Boolean);
    } catch {}
    let downloadDir = "";
    try {
      downloadDir = Services.prefs.getStringPref(PREF_DOWNLOAD_DIR, "").trim();
    } catch {}
    let maxConcurrent = 2;
    try {
      maxConcurrent = Math.max(1, Math.min(5, Services.prefs.getIntPref(PREF_MAX_CONCURRENT, 2)));
    } catch {}
    let preferredQuality = "best";
    try {
      preferredQuality = Services.prefs.getStringPref(PREF_PREFERRED_QUALITY, "best") || "best";
    } catch {}
    let preferredContainer = "auto";
    try {
      preferredContainer = Services.prefs.getStringPref(PREF_PREFERRED_CONTAINER, "auto") || "auto";
    } catch {}
    let autoSubtitles = false;
    try {
      autoSubtitles = Services.prefs.getBoolPref(PREF_AUTO_SUBTITLES, false);
    } catch {}
    let panelTheme = "auto";
    try {
      panelTheme = Services.prefs.getStringPref(PREF_PANEL_THEME, "auto") || "auto";
    } catch {}
    return {
      aboveVideoEnabled,
      hiddenHosts,
      downloadDir,
      maxConcurrent,
      preferredQuality,
      preferredContainer,
      autoSubtitles,
      panelTheme,
    };
  }

  setAboveVideoEnabled(enabled) {
    Services.prefs.setBoolPref(PREF_ABOVE_VIDEO, Boolean(enabled));
  }

  setPanelTheme(theme) {
    const valid = ["auto", "light", "dark"].includes(theme) ? theme : "auto";
    Services.prefs.setStringPref(PREF_PANEL_THEME, valid);
  }

  setDownloadDir(dir) {
    Services.prefs.setStringPref(PREF_DOWNLOAD_DIR, String(dir || "").trim());
  }

  async syncHelperConfig() {
    if (!this.helper.proc) return;
    const s = this.getSettings();
    try {
      const res = await this.helper.call({
        cmd: "set_config",
        max_concurrent: s.maxConcurrent,
        download_dir: s.downloadDir,
      });
      if (res?.download_dir) {
        this.helper.status.download_dir = res.download_dir;
        this._notifyWindows();
      }
    } catch {}
  }

  hideHost(host) {
    const h = normalizeHost(host);
    if (!h) return;
    const settings = this.getSettings();
    if (!settings.hiddenHosts.includes(h)) {
      settings.hiddenHosts.push(h);
      Services.prefs.setStringPref(PREF_HIDDEN_HOSTS, JSON.stringify(settings.hiddenHosts));
    }
  }

  unhideHost(host) {
    const h = normalizeHost(host);
    if (!h) return;
    const settings = this.getSettings();
    const next = settings.hiddenHosts.filter(x => x !== h);
    Services.prefs.setStringPref(PREF_HIDDEN_HOSTS, JSON.stringify(next));
  }

  getStreams(browserId) {
    if (!browserId) return [];
    const meta = this.tabVideoMeta.get(browserId) || null;
    return (this.tabStreams.get(browserId) || []).map(item => ({
      ...item,
      thumbnail: item.thumbnail || meta?.thumbnail || "",
      duration: item.duration || meta?.duration || 0,
      width: item.width || meta?.width || 0,
      height: item.height || meta?.height || 0,
      title: item.title || meta?.title || "",
    }));
  }

  getVideoMeta(browserId) {
    if (!browserId) return null;
    return this.tabVideoMeta.get(browserId) || null;
  }

  recordVideoMeta(browserId, meta) {
    if (!browserId || !meta) return;
    const prev = this.tabVideoMeta.get(browserId) || {};
    const next = {
      src: meta.src || prev.src || "",
      title: meta.title || prev.title || "",
      thumbnail: meta.thumbnail || prev.thumbnail || "",
      duration: Number(meta.duration) > 0 ? Number(meta.duration) : prev.duration || 0,
      width: Number(meta.width) > 0 ? Number(meta.width) : prev.width || 0,
      height: Number(meta.height) > 0 ? Number(meta.height) : prev.height || 0,
      ts: Date.now(),
    };
    this.tabVideoMeta.set(browserId, next);
    this._notifyWindows();
  }

  getSubtitles(browserId) {
    if (!browserId) return [];
    return (this.tabSubtitles.get(browserId) || []).slice();
  }

  hasPlaybackSeen(browserId) {
    return Boolean(browserId && this.tabPlaybackSeen.has(browserId));
  }

  markPlaybackSeen(browserId) {
    if (!browserId || this.tabPlaybackSeen.has(browserId)) return;
    this.tabPlaybackSeen.add(browserId);
    this._broadcastAll();
  }

  clearTabStreams(browserId) {
    if (!browserId) return;
    const changed =
      this.tabStreams.delete(browserId) |
      this.tabSubtitles.delete(browserId) |
      this.tabVideoMeta.delete(browserId) |
      this.tabPlaybackSeen.delete(browserId);
    if (changed) {
      this._notifyWindows();
    }
  }

  recordSubtitle(browserId, entry) {
    if (!browserId || !entry?.url || !/^https?:\/\//i.test(entry.url) || isLocalHostUrl(entry.url)) return;
    const list = this.tabSubtitles.get(browserId) || [];
    if (list.some(s => s.url === entry.url)) return;
    list.push({
      url: entry.url,
      lang: entry.lang || "",
      label: entry.label || "",
      default: list.length === 0,
      ts: Date.now(),
    });
    if (list.length > MAX_SUBS_PER_TAB) list.shift();
    this.tabSubtitles.set(browserId, list);
    this._broadcastAll();
  }

  recordStream(browserId, entry) {
    if (!browserId || !entry?.url || !/^https?:\/\//i.test(entry.url)) return;
    const list = this.tabStreams.get(browserId) || [];
    const existingIdx = list.findIndex(item => item.url === entry.url);
    if (existingIdx >= 0) {
      const prev = list[existingIdx];
      list[existingIdx] = {
        ...prev,
        ...entry,
        title: entry.title || prev.title || "",
        thumbnail: entry.thumbnail || prev.thumbnail || "",
        duration: entry.duration || prev.duration || 0,
        width: entry.width || prev.width || 0,
        height: entry.height || prev.height || 0,
        size: entry.size || prev.size || 0,
        ts: Date.now(),
      };
    } else {
      list.unshift({
        url: entry.url,
        kind: entry.kind || classifyStream(entry.url, entry.mime),
        mime: entry.mime || "",
        size: entry.size || 0,
        title: entry.title || "",
        thumbnail: entry.thumbnail || "",
        duration: entry.duration || 0,
        width: entry.width || 0,
        height: entry.height || 0,
        source: entry.source || "network",
        ts: Date.now(),
      });
      list.sort((a, b) => streamPriority(b.kind) - streamPriority(a.kind) || b.ts - a.ts);
      if (list.length > MAX_STREAMS_PER_TAB) list.length = MAX_STREAMS_PER_TAB;
    }
    this.tabStreams.set(browserId, list);
    this._notifyWindows();
  }

  _inspectHttpResponse(subject) {
    try {
      const channel = subject.QueryInterface(Ci.nsIHttpChannel);
      const url = channel.URI?.spec;
      if (!url || !/^https?:\/\//i.test(url) || isLocalHostUrl(url)) return;

      const bc = channel.loadInfo?.browsingContext?.top;
      const browserId = bc?.browserId;
      if (!browserId) return;

      let ct = "";
      try {
        ct = channel.contentType || "";
      } catch {}
      const cleanMime = ct.split(";")[0].trim().toLowerCase();

      if (PLAYBACK_TRAFFIC_RE.test(url) || cleanMime.startsWith("video/") || cleanMime.startsWith("audio/")) {
        this.markPlaybackSeen(browserId);
      }

      if (IGNORE_URL_RE.test(url)) return;
      const lowerUrl = url.toLowerCase();
      const isProxyManifest = lowerUrl.includes(".m3u8") || lowerUrl.includes("mpegurl");
      if (!STREAM_MIME_RE.test(cleanMime) && !STREAM_URL_RE.test(url) && !isProxyManifest) return;

      const kind = classifyStream(url, cleanMime);
      if (kind === "subtitle") {
        this.recordSubtitle(browserId, { url });
        return;
      }

      let size = 0;
      try {
        if (channel.contentLength > 0) size = channel.contentLength;
      } catch {}
      if (kind !== "hls" && kind !== "dash" && size > 0 && size < 16384) return;

      this.recordStream(browserId, {
        url,
        kind,
        mime: cleanMime,
        size,
        source: "network",
      });
    } catch {}
  }

  getCookiesForUrl(rawUrl, userContextId = 0) {
    try {
      const uri = Services.io.newURI(rawUrl);
      const isHttps = uri.scheme === "https";
      const path = uri.filePath || "/";
      const pairs = [];
      for (const cookie of Services.cookies.getCookiesFromHost(uri.host, {
        userContextId: Number(userContextId) || 0,
      })) {
        if (cookie.isSecure && !isHttps) continue;
        if (cookie.path && !path.startsWith(cookie.path)) continue;
        pairs.push(`${cookie.name}=${cookie.value}`);
      }
      return pairs.length ? pairs.join("; ") : null;
    } catch {
      return null;
    }
  }

  getHelperStatus() {
    return { ...this.helper.status };
  }

  getToolsInstallState() {
    return { ...this.toolsInstall };
  }

  async installMediaTools() {
    if (this.toolsInstall.active) {
      return { ok: true, installing: true };
    }
    this.toolsInstall = { active: true, message: "Starting download...", error: "" };
    this._broadcastAll();
    try {
      const res = await this.helper.call({ cmd: "install_media_tools" });
      if (res?.ok) {
        this.helper.status.yt_dlp = Boolean(res.yt_dlp);
        this.helper.status.ffmpeg = Boolean(res.ffmpeg);
        this.toolsInstall = { active: false, message: "Installed", error: "" };
      } else {
        this.toolsInstall = {
          active: false,
          message: "",
          error: res?.error || "Failed to download media tools",
        };
      }
      this._broadcastAll();
      return res;
    } catch (err) {
      const error = err?.message || String(err);
      this.toolsInstall = { active: false, message: "", error };
      this._broadcastAll();
      return { ok: false, error };
    }
  }

  getJobs() {
    return this.jobs.slice();
  }

  getJobsForPage(browserId, pageUrl) {
    const normPage = normalizeMatchUrl(pageUrl);
    const streamUrls = new Set(
      (browserId ? this.tabStreams.get(browserId) || [] : [])
        .map(s => normalizeMatchUrl(s.url))
        .filter(Boolean)
    );
    const videoSrc = normalizeMatchUrl(browserId ? this.tabVideoMeta.get(browserId)?.src : "");
    const out = [];
    for (const job of this.jobs) {
      if (job.status !== "downloading") continue;
      const normJobUrl = normalizeMatchUrl(job.url);
      const normJobPage = this.jobPageUrls.get(job.id) || "";
      const streamMatch = Boolean(normJobUrl && streamUrls.has(normJobUrl));
      const matched =
        (normJobUrl && (normJobUrl === normPage || normJobUrl === videoSrc || streamMatch)) ||
        (normJobPage && normPage && normJobPage === normPage);
      if (matched) {
        out.push({
          id: job.id,
          url: job.url,
          status: job.status,
          is_live: job.is_live,
          recorded_secs: job.recorded_secs,
          percent: job.percent,
          pageUrl: normJobPage,
          streamMatch,
        });
      }
    }
    return out;
  }

  _getUserAgent() {
    try {
      return (
        Cc["@mozilla.org/network/protocol;1?name=http"].getService(
          Ci.nsIHttpProtocolHandler
        ).userAgent || null
      );
    } catch {
      return null;
    }
  }

  async probeUrl({ url, title, referer, userContextId = 0, preferYtdlp = false }) {
    const cookies =
      this.getCookiesForUrl(url, userContextId) ||
      (referer ? this.getCookiesForUrl(referer, userContextId) : null);
    const res = await this.helper.call({
      cmd: "probe_url",
      url,
      title: title || null,
      referer: referer || null,
      cookies,
      user_agent: this._getUserAgent(),
      prefer_ytdlp: Boolean(preferYtdlp),
    });
    if (res?.probe_result) {
      this.helper.status.yt_dlp = Boolean(res.probe_result.ytdlp);
      this.helper.status.ffmpeg = Boolean(res.probe_result.ffmpeg);
      this._notifyWindows();
    }
    return res;
  }

  async startDownload({
    url,
    probeId,
    variantId,
    audioId,
    outputFormat,
    outputDir,
    title,
    qualityLabel,
    referer,
    userContextId = 0,
    forceYtdlp = false,
    isLive = false,
    subtitles = [],
    thumbnail = null,
    duration = null,
    ext = null,
    width = null,
    height = null,
  }) {
    const cookies =
      this.getCookiesForUrl(url, userContextId) ||
      (referer ? this.getCookiesForUrl(referer, userContextId) : null);
    const configuredDir = this.getSettings().downloadDir;
    const effectiveDir = (outputDir && outputDir.trim()) || configuredDir || null;
    const res = await this.helper.call({
      cmd: "start_download",
      url,
      probe_id: probeId || null,
      variant_id: variantId || null,
      audio_id: audioId || null,
      output_format: outputFormat && outputFormat !== "video" ? outputFormat : null,
      output_dir: effectiveDir,
      title: title || "Video",
      quality_label: qualityLabel || "Best",
      referer: referer || null,
      cookies,
      user_agent: this._getUserAgent(),
      force_ytdlp: Boolean(forceYtdlp),
      is_live: Boolean(isLive),
      subtitles: Array.isArray(subtitles) ? subtitles : [],
      thumbnail: thumbnail || null,
      duration: Number(duration) > 0 ? Number(duration) : null,
      ext: ext || null,
      width: Number(width) > 0 ? Number(width) : null,
      height: Number(height) > 0 ? Number(height) : null,
    });
    if (res?.job) {
      const normPage = normalizeMatchUrl(referer);
      if (normPage && res.job.id) {
        this.jobPageUrls.set(res.job.id, normPage);
      }
      this._upsertJob(res.job);
    }
    return res;
  }

  async jobAction(cmd, params = {}) {
    const res = await this.helper.call({ cmd, ...params });
    if (res?.job) {
      this._upsertJob(res.job);
    } else if (Array.isArray(res?.jobs)) {
      this.jobs = res.jobs;
      this._pruneJobPageUrls();
      this._broadcastAll();
    }
    return res;
  }

  _onHelperEvent(ev) {
    if (ev.event === "jobs_snapshot" && Array.isArray(ev.jobs)) {
      this.jobs = ev.jobs;
      this._pruneJobPageUrls();
      this._broadcastAll();
      return;
    }
    if (ev.event === "tools_progress") {
      this.toolsInstall = {
        active: true,
        message: ev.message || "Downloading media tools...",
        error: "",
      };
      this._broadcastAll();
      return;
    }
    if (ev.event === "job_update" && ev.job) {
      this._upsertJob(ev.job);
    }
  }

  _upsertJob(job) {
    const idx = this.jobs.findIndex(j => j.id === job.id);
    if (idx >= 0) {
      this.jobs[idx] = job;
    } else {
      this.jobs.unshift(job);
      if (this.jobs.length > 60) {
        this.jobs.length = 60;
        this._pruneJobPageUrls();
      }
    }
    this._broadcastAll();
  }

  _pruneJobPageUrls() {
    const alive = new Set(this.jobs.map(j => j.id));
    for (const id of this.jobPageUrls.keys()) {
      if (!alive.has(id)) this.jobPageUrls.delete(id);
    }
  }

  _notifyWindows() {
    for (const cb of this.windows) {
      try {
        cb();
      } catch {}
    }
  }

  _broadcastAll() {
    this._notifyWindows();
    const settings = this.getSettings();
    const helper = this.getHelperStatus();
    for (const actor of this.actors) {
      try {
        const topBc = actor.browsingContext?.top;
        const browserId = topBc?.browserId;
        const topPageUrl = topBc?.currentWindowGlobal?.documentURI?.spec || "";
        actor.sendAsyncMessage("ZenithMedia:StateUpdate", {
          settings,
          jobs: this.getJobsForPage(browserId, topPageUrl),
          topPageUrl,
          helper,
          streams: this.getStreams(browserId),
          subtitles: this.getSubtitles(browserId),
          playbackSeen: this.hasPlaybackSeen(browserId),
        });
      } catch {}
    }
  }
}

export const ZenithMediaService = new ZenithMediaServiceImpl();
