const STREAM_URL_RE = /\.(m3u8|mpd|mp4|webm|m4v|mov|m4a|mp3|opus)(\?|$)/i;
const STREAM_MIME_RE = /^(video\/|audio\/|application\/(vnd\.apple\.mpegurl|x-mpegurl|dash\+xml))/i;
const IGNORE_URL_RE =
  /(seg[-_]?\d+|chunk[-_]?\d+|frag[-_]?\d+|\.(m4s|key|vtt|srt|jpg|jpeg|png|webp|gif|svg|js|css|woff2?))(\?|$)|\/(license|widevine|playready|ping|telemetry|log_event|ptracking|stats\/)/i;

const tabStreams = new Map();
let nativePort = null;
let reqSeq = 1;
const pending = new Map();
let cachedJobs = [];
let helperStatus = { connected: false, yt_dlp: false, ffmpeg: false };
let settings = { aboveVideoEnabled: true, hiddenHosts: [] };

browser.storage.local.get(["aboveVideoEnabled", "hiddenHosts"]).then(res => {
  if (typeof res.aboveVideoEnabled === "boolean") settings.aboveVideoEnabled = res.aboveVideoEnabled;
  if (Array.isArray(res.hiddenHosts)) settings.hiddenHosts = res.hiddenHosts;
});

function classifyStream(url, mime) {
  const clean = (url || "").split("?")[0].toLowerCase();
  const low = (mime || "").toLowerCase();
  if (clean.endsWith(".m3u8") || low.includes("mpegurl")) return "hls";
  if (clean.endsWith(".mpd") || low.includes("dash+xml")) return "dash";
  if (low.startsWith("audio/") || /\.(m4a|mp3|opus|ogg)$/.test(clean)) return "audio";
  return "direct";
}

function streamPriority(kind) {
  return kind === "hls" || kind === "dash" ? 3 : kind === "direct" ? 2 : 1;
}

function ensurePort() {
  if (nativePort) return nativePort;
  const port = browser.runtime.connectNative("zenith.helper");
  nativePort = port;
  helperStatus.connected = true;

  port.onMessage.addListener(msg => {
    if (msg?.req_id && pending.has(msg.req_id)) {
      const { resolve } = pending.get(msg.req_id);
      pending.delete(msg.req_id);
      resolve(msg);
      return;
    }
    if (msg?.event === "job_update" && msg.job) {
      upsertJob(msg.job);
    }
  });

  port.onDisconnect.addListener(() => {
    nativePort = null;
    helperStatus.connected = false;
    for (const { reject } of pending.values()) {
      reject(new Error("zenith-helper disconnected"));
    }
    pending.clear();
  });

  callHelper({ cmd: "subscribe" })
    .then(res => {
      if (res?.ok) {
        helperStatus.yt_dlp = Boolean(res.yt_dlp);
        helperStatus.ffmpeg = Boolean(res.ffmpeg);
        if (Array.isArray(res.jobs)) {
          cachedJobs = res.jobs;
          broadcastState();
        }
      }
    })
    .catch(() => {});

  return port;
}

function callHelper(payload) {
  return new Promise((resolve, reject) => {
    try {
      const port = ensurePort();
      const req_id = `e${reqSeq++}`;
      pending.set(req_id, { resolve, reject });
      port.postMessage({ ...payload, req_id });
    } catch (err) {
      reject(err);
    }
  });
}

function upsertJob(job) {
  const idx = cachedJobs.findIndex(j => j.id === job.id);
  if (idx >= 0) cachedJobs[idx] = job;
  else {
    cachedJobs.unshift(job);
    if (cachedJobs.length > 60) cachedJobs.length = 60;
  }
  updateAllBadges();
  broadcastState();
}

function updateBadgeForTab(tabId) {
  const active = cachedJobs.find(j => j.status === "downloading");
  if (active) {
    const text = active.is_live ? "REC" : `${Math.round(active.percent || 0)}%`;
    browser.browserAction.setBadgeText({ tabId, text }).catch(() => {});
    browser.browserAction.setBadgeBackgroundColor({ tabId, color: "#22c55e" }).catch(() => {});
    return;
  }
  const list = tabStreams.get(tabId) || [];
  browser.browserAction.setBadgeText({ tabId, text: list.length ? String(list.length) : "" }).catch(() => {});
  browser.browserAction.setBadgeBackgroundColor({ tabId, color: "#4f7cff" }).catch(() => {});
}

async function updateAllBadges() {
  const tabs = await browser.tabs.query({}).catch(() => []);
  for (const t of tabs) {
    if (t.id != null) updateBadgeForTab(t.id);
  }
}

async function broadcastState() {
  const tabs = await browser.tabs.query({}).catch(() => []);
  for (const t of tabs) {
    if (t.id == null) continue;
    browser.tabs
      .sendMessage(t.id, {
        type: "state_update",
        settings,
        jobs: cachedJobs,
        helper: helperStatus,
        streams: tabStreams.get(t.id) || [],
      })
      .catch(() => {});
  }
  browser.runtime.sendMessage({ type: "state_update", settings, jobs: cachedJobs, helper: helperStatus }).catch(() => {});
}

async function getCookieHeader(url, storeId) {
  try {
    const opts = { url };
    if (storeId) opts.storeId = storeId;
    const cookies = await browser.cookies.getAll(opts);
    return cookies.length ? cookies.map(c => `${c.name}=${c.value}`).join("; ") : null;
  } catch {
    return null;
  }
}

function recordStream(tabId, url, mime, size = 0) {
  if (tabId < 0 || !url || IGNORE_URL_RE.test(url)) return;
  const kind = classifyStream(url, mime);
  if (kind !== "hls" && kind !== "dash" && size > 0 && size < 16384) return;
  const list = tabStreams.get(tabId) || [];
  if (list.some(item => item.url === url)) return;
  list.unshift({ url, kind, mime: mime || "", size, ts: Date.now() });
  list.sort((a, b) => streamPriority(b.kind) - streamPriority(a.kind) || b.ts - a.ts);
  if (list.length > 24) list.length = 24;
  tabStreams.set(tabId, list);
  updateBadgeForTab(tabId);
}

browser.webRequest.onHeadersReceived.addListener(
  details => {
    if (details.tabId < 0) return;
    const hdrs = details.responseHeaders || [];
    const ct = hdrs.find(h => h.name.toLowerCase() === "content-type")?.value || "";
    const len = Number(hdrs.find(h => h.name.toLowerCase() === "content-length")?.value || 0);
    if (STREAM_MIME_RE.test(ct) || STREAM_URL_RE.test(details.url)) {
      recordStream(details.tabId, details.url, ct.split(";")[0].trim(), Number.isFinite(len) ? len : 0);
    }
  },
  { urls: ["http://*/*", "https://*/*"] },
  ["responseHeaders"]
);

browser.tabs.onRemoved.addListener(tabId => tabStreams.delete(tabId));
browser.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === "loading") {
    tabStreams.delete(tabId);
    updateBadgeForTab(tabId);
  }
});

browser.contextMenus.create({
  id: "zenith-download-video",
  title: "Download video with Zenith",
  contexts: ["page", "video", "link"],
});

browser.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "zenith-download-video") return;
  const url = info.srcUrl || info.linkUrl || info.pageUrl || tab?.url;
  if (!url) return;
  const cookies = await getCookieHeader(url, tab?.cookieStoreId);
  try {
    const res = await callHelper({
      cmd: "start_download",
      url,
      title: tab?.title || "Video",
      referer: tab?.url || null,
      cookies,
      force_ytdlp: !STREAM_URL_RE.test(url),
    });
    if (res?.job) upsertJob(res.job);
  } catch (err) {
    console.error("[zenith-companion] download failed:", err);
  }
});

browser.runtime.onMessage.addListener(async (msg, sender) => {
  const tabId = msg?.tabId ?? sender?.tab?.id;
  const storeId = sender?.tab?.cookieStoreId;

  if (msg?.type === "get_state") {
    return {
      settings,
      streams: tabId != null ? tabStreams.get(tabId) || [] : [],
      jobs: cachedJobs,
      helper: helperStatus,
    };
  }
  if (msg?.type === "get_streams") {
    return { streams: tabStreams.get(tabId) || [] };
  }
  if (msg?.type === "video_detected" && tabId != null && msg.src) {
    recordStream(tabId, msg.src, "video/mp4", 0);
    return { streams: tabStreams.get(tabId) || [] };
  }
  if (msg?.type === "set_above_video") {
    settings.aboveVideoEnabled = Boolean(msg.enabled);
    await browser.storage.local.set({ aboveVideoEnabled: settings.aboveVideoEnabled });
    broadcastState();
    return { ok: true, settings };
  }
  if (msg?.type === "hide_host" && msg.host) {
    const h = String(msg.host).toLowerCase();
    if (!settings.hiddenHosts.includes(h)) {
      settings.hiddenHosts.push(h);
      await browser.storage.local.set({ hiddenHosts: settings.hiddenHosts });
    }
    broadcastState();
    return { ok: true, settings };
  }
  if (msg?.type === "unhide_host" && msg.host) {
    const h = String(msg.host).toLowerCase();
    settings.hiddenHosts = settings.hiddenHosts.filter(x => x !== h);
    await browser.storage.local.set({ hiddenHosts: settings.hiddenHosts });
    broadcastState();
    return { ok: true, settings };
  }
  if (msg?.type === "probe") {
    const cookies = await getCookieHeader(msg.url, storeId);
    const res = await callHelper({
      cmd: "probe_url",
      url: msg.url,
      title: msg.title || null,
      referer: msg.referer || null,
      cookies,
      prefer_ytdlp: Boolean(msg.preferYtdlp),
    });
    if (res?.probe_result) {
      helperStatus.yt_dlp = Boolean(res.probe_result.ytdlp);
      helperStatus.ffmpeg = Boolean(res.probe_result.ffmpeg);
    }
    return res;
  }
  if (msg?.type === "start_download") {
    const cookies = await getCookieHeader(msg.url, storeId);
    const res = await callHelper({
      cmd: "start_download",
      url: msg.url,
      probe_id: msg.probeId || null,
      variant_id: msg.variantId || null,
      audio_id: msg.audioId || null,
      output_format: msg.outputFormat && msg.outputFormat !== "video" ? msg.outputFormat : null,
      title: msg.title || "Video",
      quality_label: msg.qualityLabel || "Best",
      referer: msg.referer || null,
      cookies,
      force_ytdlp: Boolean(msg.forceYtdlp),
      is_live: Boolean(msg.isLive),
    });
    if (res?.job) upsertJob(res.job);
    return res;
  }
  if (msg?.type === "native") {
    const res = await callHelper(msg.payload);
    if (res?.job) upsertJob(res.job);
    else if (Array.isArray(res?.jobs)) {
      cachedJobs = res.jobs;
      broadcastState();
    }
    return res;
  }
});
