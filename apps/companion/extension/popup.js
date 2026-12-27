const statusEl = document.getElementById("status");
const streamsEl = document.getElementById("streams");
const pickerEl = document.getElementById("picker");
const jobsEl = document.getElementById("jobs");
const aboveToggle = document.getElementById("above-toggle");
const hiddenBanner = document.getElementById("hidden-banner");

let activeTab = null;
let state = { settings: { aboveVideoEnabled: true, hiddenHosts: [] }, streams: [], jobs: [], helper: {} };
let selectedStreamIdx = 0;
let selectedFormat = "video";
let selectedVariantId = "";
let selectedAudioId = "";
let probeState = null;

function fmtBytes(b) {
  if (!b || b <= 0) return "";
  const u = ["B", "KB", "MB", "GB"];
  let v = b, i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v >= 10 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${u[i]}`;
}

async function refreshState() {
  if (!activeTab?.id) return;
  const res = await browser.runtime.sendMessage({ type: "get_state", tabId: activeTab.id }).catch(() => null);
  if (res) {
    state = res;
    renderAll();
  }
}

async function runProbe(url, preferYtdlp = false) {
  probeState = { loading: true, items: [], error: "" };
  renderPicker();
  try {
    const res = await browser.runtime.sendMessage({
      type: "probe",
      url,
      title: activeTab?.title || "",
      referer: activeTab?.url || url,
      preferYtdlp,
    });
    if (!res?.ok) {
      probeState = { loading: false, items: [], error: res?.error || "Inspect failed" };
    } else {
      const pr = res.probe_result || {};
      probeState = { loading: false, probeId: pr.probe_id, engine: pr.engine, items: pr.items || [], hint: pr.hint || "" };
      selectedVariantId = pr.items?.[0]?.variants?.[0]?.id || "";
    }
  } catch (err) {
    probeState = { loading: false, items: [], error: err.message || String(err) };
  }
  renderPicker();
}

function renderAll() {
  aboveToggle.checked = Boolean(state.settings?.aboveVideoEnabled);
  let host = "";
  try { host = new URL(activeTab?.url || "").hostname.toLowerCase(); } catch {}
  hiddenBanner.textContent = "";
  if (host && (state.settings?.hiddenHosts || []).includes(host)) {
    const bar = document.createElement("div");
    bar.className = "card row";
    bar.appendChild(Object.assign(document.createElement("span"), { textContent: `Hidden on ${host}`, style: "flex:1" }));
    const btn = Object.assign(document.createElement("button"), { className: "sec", textContent: "Show again" });
    btn.addEventListener("click", async () => {
      await browser.runtime.sendMessage({ type: "unhide_host", host });
      refreshState();
    });
    bar.appendChild(btn);
    hiddenBanner.appendChild(bar);
  }

  streamsEl.textContent = "";
  if (!state.streams.length) {
    streamsEl.textContent = "No direct streams detected on this tab yet.";
  } else {
    state.streams.slice(0, 6).forEach((s, idx) => {
      const b = document.createElement("button");
      b.className = `pill ${idx === selectedStreamIdx ? "active" : ""}`;
      b.title = s.url;
      b.textContent = `${(s.kind || "stream").toUpperCase()} #${idx + 1}`;
      b.addEventListener("click", () => {
        selectedStreamIdx = idx;
        renderAll();
        runProbe(s.url, false);
      });
      streamsEl.appendChild(b);
    });
  }
  renderPicker();
  renderJobs();
}

function renderPicker() {
  pickerEl.textContent = "";
  if (!probeState) return;
  if (probeState.loading) {
    pickerEl.textContent = "Inspecting qualities and formats...";
    return;
  }
  if (probeState.error) {
    pickerEl.textContent = probeState.error;
    return;
  }
  const item = probeState.items?.[0];
  if (!item) {
    pickerEl.textContent = probeState.hint || "";
    return;
  }
  const card = document.createElement("div");
  card.className = "card";
  card.appendChild(Object.assign(document.createElement("div"), { textContent: item.title || activeTab?.title || "Video", style: "font-weight:600;margin-bottom:6px" }));
  if (item.protected) {
    card.appendChild(Object.assign(document.createElement("div"), { className: "muted", textContent: item.note || "DRM-protected video." }));
    pickerEl.appendChild(card);
    return;
  }
  const seg = document.createElement("div");
  seg.className = "seg";
  for (const [val, lbl] of [["video", "Video"], ["m4a", "M4A"], ["mp3", "MP3"], ["opus", "Opus"]]) {
    const b = document.createElement("button");
    b.textContent = lbl;
    if (selectedFormat === val) b.className = "active";
    b.addEventListener("click", () => { selectedFormat = val; renderPicker(); });
    seg.appendChild(b);
  }
  card.appendChild(seg);

  const row = document.createElement("div");
  row.className = "row";
  const sel = document.createElement("select");
  for (const v of item.variants?.length ? item.variants : [{ id: "", label: "Best" }]) {
    const opt = document.createElement("option");
    opt.value = v.id;
    opt.textContent = v.size_bytes ? `${v.label} (${fmtBytes(v.size_bytes)})` : v.label;
    if (v.id === selectedVariantId) opt.selected = true;
    sel.appendChild(opt);
  }
  sel.addEventListener("change", () => { selectedVariantId = sel.value; });
  row.appendChild(sel);

  if (item.audio_tracks?.length) {
    const aSel = document.createElement("select");
    aSel.appendChild(Object.assign(document.createElement("option"), { value: "", textContent: "Default audio" }));
    for (const a of item.audio_tracks) {
      const opt = Object.assign(document.createElement("option"), { value: a.id, textContent: a.label });
      if (a.id === selectedAudioId) opt.selected = true;
      aSel.appendChild(opt);
    }
    aSel.addEventListener("change", () => { selectedAudioId = aSel.value; });
    row.appendChild(aSel);
  }

  const dl = Object.assign(document.createElement("button"), { textContent: item.is_live ? "Record" : "Download" });
  dl.addEventListener("click", async () => {
    const variant = (item.variants || []).find(v => v.id === selectedVariantId) || item.variants?.[0];
    const res = await browser.runtime.sendMessage({
      type: "start_download",
      url: item.url,
      probeId: probeState.probeId,
      variantId: variant?.id || null,
      audioId: selectedAudioId || null,
      outputFormat: selectedFormat,
      title: item.title || activeTab?.title || "Video",
      qualityLabel: variant?.label || "Best",
      referer: activeTab?.url || item.url,
      forceYtdlp: item.kind === "ytdlp",
      isLive: Boolean(item.is_live),
    });
    statusEl.textContent = res?.ok ? "Download started" : (res?.error || "Failed");
    refreshState();
  });
  row.appendChild(dl);
  card.appendChild(row);
  pickerEl.appendChild(card);
}

function renderJobs() {
  jobsEl.textContent = "";
  if (!state.jobs?.length) {
    jobsEl.textContent = "No video downloads yet.";
    return;
  }
  for (const j of state.jobs.slice(0, 10)) {
    const card = document.createElement("div");
    card.className = "job";
    card.appendChild(Object.assign(document.createElement("div"), { textContent: `${j.title} (${j.quality} · ${j.output_format.toUpperCase()})`, style: "font-weight:600" }));
    card.appendChild(Object.assign(document.createElement("div"), {
      className: "muted",
      textContent: j.status === "downloading"
        ? `${j.stage} · ${j.is_live ? `${j.recorded_secs}s` : `${Math.round(j.percent)}%`} ${fmtBytes(j.downloaded_bytes)}`
        : j.status === "completed" ? "Completed" : (j.error || j.status),
    }));
    if (j.status === "downloading") {
      const bar = document.createElement("div");
      bar.className = "bar";
      const fill = document.createElement("div");
      fill.style.width = `${Math.max(5, Math.min(100, j.percent || 10))}%`;
      bar.appendChild(fill);
      card.appendChild(bar);
    }
    const acts = document.createElement("div");
    acts.className = "row";
    acts.style.marginBottom = "0";
    if (j.status === "downloading") {
      if (j.is_live) {
        const stop = Object.assign(document.createElement("button"), { className: "sec", textContent: "Stop & Save" });
        stop.addEventListener("click", () => browser.runtime.sendMessage({ type: "native", payload: { cmd: "stop_recording", id: j.id } }));
        acts.appendChild(stop);
      }
      const cancel = Object.assign(document.createElement("button"), { className: "danger", textContent: "Cancel" });
      cancel.addEventListener("click", () => browser.runtime.sendMessage({ type: "native", payload: { cmd: "cancel_job", id: j.id } }));
      acts.appendChild(cancel);
    } else if (j.status === "completed" && j.output_path) {
      const open = Object.assign(document.createElement("button"), { className: "sec", textContent: "Open" });
      open.addEventListener("click", () => browser.runtime.sendMessage({ type: "native", payload: { cmd: "open_path", path: j.output_path, reveal: false } }));
      const folder = Object.assign(document.createElement("button"), { className: "sec", textContent: "Folder" });
      folder.addEventListener("click", () => browser.runtime.sendMessage({ type: "native", payload: { cmd: "open_path", path: j.output_path, reveal: true } }));
      acts.append(open, folder);
    } else {
      const retry = Object.assign(document.createElement("button"), { className: "sec", textContent: "Retry" });
      retry.addEventListener("click", () => browser.runtime.sendMessage({ type: "native", payload: { cmd: "retry_job", id: j.id } }));
      acts.appendChild(retry);
    }
    card.appendChild(acts);
    jobsEl.appendChild(card);
  }
}

async function init() {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  activeTab = tab;
  aboveToggle.addEventListener("change", () => browser.runtime.sendMessage({ type: "set_above_video", enabled: aboveToggle.checked }));
  document.getElementById("inspect-btn").addEventListener("click", () => {
    const u = document.getElementById("paste-url").value.trim() || activeTab?.url;
    if (u) runProbe(u, false);
  });
  document.getElementById("yt-page-btn").addEventListener("click", () => {
    if (activeTab?.url) runProbe(activeTab.url, true);
  });
  document.getElementById("open-dir-btn").addEventListener("click", () => {
    browser.runtime.sendMessage({ type: "native", payload: { cmd: "open_path", reveal: false } });
  });
  browser.runtime.onMessage.addListener(msg => {
    if (msg?.type === "state_update") {
      state.settings = msg.settings || state.settings;
      state.jobs = msg.jobs || state.jobs;
      renderAll();
    }
  });
  await refreshState();
  if (state.streams.length) runProbe(state.streams[0].url, false);
}

init();
