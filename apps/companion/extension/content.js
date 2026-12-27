// Standalone extension fallback for the docked above-video pill.
// Skips itself automatically when running inside Zenith Firefox (which renders the native chrome actor pill).
(() => {
  const MIN_W = 200;
  const MIN_H = 120;
  const GAP = 4;

  let settings = { aboveVideoEnabled: true, hiddenHosts: [] };
  let streams = [];
  let jobs = [];
  let activeVideo = null;
  let popoverOpen = false;
  let selectedFormat = "video";
  let selectedAudio = "";
  let probeState = null;
  let hostEl = null;
  let dockEl = null;
  let popEl = null;
  let rafId = 0;

  const hasNativeChromeDock = () => Boolean(document.documentElement?.querySelector?.("[data-zenith-media-dock]"));
  const hostName = () => (location.hostname || "").toLowerCase();
  const isAllowed = () =>
    !hasNativeChromeDock() &&
    settings.aboveVideoEnabled &&
    !settings.hiddenHosts.includes(hostName()) &&
    !document.fullscreenElement;

  const CSS = `
    :host{all:initial;position:fixed;inset:0;z-index:2147483645;pointer-events:none;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}
    .d{position:fixed;pointer-events:auto;display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border-radius:8px 8px 4px 4px;border:1px solid rgba(255,255,255,.16);background:rgba(20,21,26,.92);color:#f4f5f8;font-size:12px;font-weight:600;cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,.36);backdrop-filter:blur(10px)}
    .d[hidden],.p[hidden]{display:none}
    .p{position:fixed;pointer-events:auto;width:310px;max-height:400px;display:flex;flex-direction:column;border-radius:12px;border:1px solid rgba(255,255,255,.14);background:rgba(20,21,26,.97);color:#f4f5f8;font-size:12px;box-shadow:0 18px 44px rgba(0,0,0,.5);overflow:hidden}
    .h{display:flex;align-items:center;justify-content:space-between;padding:9px 12px;border-bottom:1px solid rgba(255,255,255,.08);font-weight:600}
    .b{padding:10px 12px;overflow-y:auto;display:flex;flex-direction:column;gap:8px}
    .seg{display:grid;grid-template-columns:repeat(4,1fr);gap:4px;padding:3px;border-radius:7px;background:rgba(255,255,255,.06)}
    .seg button{border:0;background:transparent;color:#b5bac7;padding:4px;border-radius:5px;font-size:11px;font-weight:600;cursor:pointer}
    .seg button.a{background:#4f7cff;color:#fff}
    .row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;border-radius:7px;background:rgba(255,255,255,.05)}
    .btn{border:0;border-radius:6px;padding:5px 9px;font-size:11px;font-weight:600;background:#4f7cff;color:#fff;cursor:pointer}
    .f{display:flex;justify-content:space-between;padding:8px 12px;border-top:1px solid rgba(255,255,255,.08)}
    .lnk{border:0;background:transparent;color:#9ba2b2;font-size:11px;cursor:pointer}
  `;

  function ensureDom() {
    if (hostEl?.isConnected || hasNativeChromeDock()) return;
    hostEl = document.createElement("div");
    hostEl.setAttribute("data-zenith-ext-dock", "1");
    const shadow = hostEl.attachShadow({ mode: "closed" });
    const st = document.createElement("style");
    st.textContent = CSS;
    dockEl = document.createElement("button");
    dockEl.type = "button";
    dockEl.className = "d";
    dockEl.hidden = true;
    dockEl.addEventListener("click", e => {
      e.preventDefault();
      e.stopPropagation();
      popoverOpen = !popoverOpen;
      if (popoverOpen) probeCurrent(false);
      render();
      track();
    });
    popEl = document.createElement("div");
    popEl.className = "p";
    popEl.hidden = true;
    popEl.addEventListener("click", e => e.stopPropagation());
    shadow.append(st, dockEl, popEl);
    document.documentElement.appendChild(hostEl);
  }

  function position() {
    if (!dockEl || !activeVideo || !isAllowed()) {
      if (dockEl) dockEl.hidden = true;
      if (popEl) popEl.hidden = true;
      return;
    }
    const r = activeVideo.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (r.width < MIN_W || r.height < MIN_H || r.bottom < 40 || r.top > vh - 20) {
      dockEl.hidden = true;
      if (popEl) popEl.hidden = true;
      return;
    }
    dockEl.hidden = false;
    const pw = dockEl.offsetWidth || 104;
    const ph = dockEl.offsetHeight || 28;
    const top = Math.max(4, Math.round(r.top - ph - GAP));
    const left = Math.max(6, Math.min(vw - pw - 6, Math.round(r.right - pw)));
    dockEl.style.top = `${top}px`;
    dockEl.style.left = `${left}px`;
    if (popEl) {
      popEl.hidden = !popoverOpen;
      if (popoverOpen) {
        popEl.style.top = `${Math.min(vh - 320, top + ph + 6)}px`;
        popEl.style.left = `${Math.max(8, Math.min(vw - 318, Math.round(r.right - 310)))}px`;
      }
    }
  }

  function track() {
    if (rafId) return;
    const step = () => {
      rafId = 0;
      position();
      if (activeVideo && (!activeVideo.paused || popoverOpen) && isAllowed()) {
        rafId = requestAnimationFrame(step);
      }
    };
    rafId = requestAnimationFrame(step);
  }

  async function probeCurrent(preferYtdlp) {
    const url = preferYtdlp ? location.href : streams[0]?.url || activeVideo?.currentSrc || location.href;
    probeState = { loading: true, items: [], error: "" };
    render();
    try {
      const res = await browser.runtime.sendMessage({
        type: "probe",
        url,
        title: document.title,
        referer: location.href,
        preferYtdlp,
      });
      probeState = res?.ok
        ? { loading: false, probeId: res.probe_result?.probe_id, engine: res.probe_result?.engine, items: res.probe_result?.items || [], hint: res.probe_result?.hint || "" }
        : { loading: false, items: [], error: res?.error || "Inspect failed" };
    } catch (err) {
      probeState = { loading: false, items: [], error: err.message || String(err) };
    }
    render();
  }

  function render() {
    ensureDom();
    if (!dockEl) return;
    const activeJob = jobs.find(j => j.status === "downloading");
    dockEl.textContent = activeJob ? `↓ ${Math.round(activeJob.percent || 0)}%` : "↓ Download";
    if (popoverOpen && popEl) {
      popEl.textContent = "";
      const h = document.createElement("div");
      h.className = "h";
      h.textContent = probeState?.items?.[0]?.title || document.title || "Download Video";
      const b = document.createElement("div");
      b.className = "b";
      const seg = document.createElement("div");
      seg.className = "seg";
      for (const [val, lbl] of [["video", "Video"], ["m4a", "M4A"], ["mp3", "MP3"], ["opus", "Opus"]]) {
        const btn = document.createElement("button");
        btn.textContent = lbl;
        if (selectedFormat === val) btn.className = "a";
        btn.addEventListener("click", () => { selectedFormat = val; render(); });
        seg.appendChild(btn);
      }
      b.appendChild(seg);
      if (probeState?.loading) {
        b.appendChild(Object.assign(document.createElement("div"), { textContent: "Inspecting formats..." }));
      } else if (probeState?.error) {
        b.appendChild(Object.assign(document.createElement("div"), { textContent: probeState.error }));
      } else if (probeState?.items?.length) {
        const item = probeState.items[0];
        for (const v of (item.variants || [{ id: "", label: "Best" }]).slice(0, 6)) {
          const row = document.createElement("div");
          row.className = "row";
          row.appendChild(Object.assign(document.createElement("span"), { textContent: v.label }));
          const dl = document.createElement("button");
          dl.className = "btn";
          dl.textContent = item.is_live ? "Record" : "Download";
          dl.addEventListener("click", () => {
            browser.runtime.sendMessage({
              type: "start_download",
              url: item.url,
              probeId: probeState.probeId,
              variantId: v.id,
              audioId: selectedAudio || null,
              outputFormat: selectedFormat,
              title: item.title || document.title,
              qualityLabel: v.label,
              referer: location.href,
              forceYtdlp: item.kind === "ytdlp",
              isLive: Boolean(item.is_live),
            });
          });
          row.appendChild(dl);
          b.appendChild(row);
        }
      } else if (probeState?.hint) {
        b.appendChild(Object.assign(document.createElement("div"), { textContent: probeState.hint }));
      }
      const f = document.createElement("div");
      f.className = "f";
      const hideBtn = document.createElement("button");
      hideBtn.className = "lnk";
      hideBtn.textContent = `Hide on ${hostName()}`;
      hideBtn.addEventListener("click", () => {
        popoverOpen = false;
        browser.runtime.sendMessage({ type: "hide_host", host: hostName() });
      });
      const moreBtn = document.createElement("button");
      moreBtn.className = "lnk";
      moreBtn.textContent = "More formats (yt-dlp)";
      moreBtn.addEventListener("click", () => probeCurrent(true));
      f.append(hideBtn, moreBtn);
      popEl.append(h, b, f);
    }
    position();
  }

  document.addEventListener("play", e => {
    const v = e.target;
    if (!v || v.localName !== "video" || hasNativeChromeDock()) return;
    const r = v.getBoundingClientRect();
    if (r.width < MIN_W || r.height < MIN_H) return;
    activeVideo = v;
    if (/^https?:\/\//i.test(v.currentSrc || "")) {
      browser.runtime.sendMessage({ type: "video_detected", src: v.currentSrc }).catch(() => {});
    }
    browser.runtime.sendMessage({ type: "get_state" }).then(s => {
      if (s) { settings = s.settings || settings; streams = s.streams || []; jobs = s.jobs || []; }
      render();
      track();
    }).catch(() => {});
  }, true);

  document.addEventListener("fullscreenchange", () => position(), true);
  window.addEventListener("scroll", () => position(), true);
  window.addEventListener("resize", () => position(), true);
  browser.runtime.onMessage.addListener(msg => {
    if (msg?.type === "state_update") {
      settings = msg.settings || settings;
      streams = msg.streams || streams;
      jobs = msg.jobs || jobs;
      render();
    }
  });
})();
