/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. */
window.zenithTorrentView = ({ root, listBox, h, svg, isPrivate, scheduleFilter }) => {
  const api = ChromeUtils.importESModule("resource://zenith/downloads/ZenithTorrents.sys.mjs");
  const { FileUtils } = ChromeUtils.importESModule("resource://gre/modules/FileUtils.sys.mjs");
  const manager = api.manager(isPrivate);
  const browser =
    window.browsingContext.top.embedderElement?.ownerGlobal ||
    window.browsingContext.topChromeWindow;
  const confirm = msg => Services.prompt.confirm(window, "Zenith Torrents", msg);

  const board = h("section", { className: "zt-board", "aria-label": "Torrent downloads" });
  const error = h("div", { className: "zt-error", role: "alert" });
  const dialog = h("dialog", { className: "zt-dialog", "aria-labelledby": "zt-title" });
  const body = h("section", { className: "zt-body" });
  const heading = h("h2", { id: "zt-title" });
  const dialogError = h("div", { className: "zt-error", role: "alert" });
  const actions = root.querySelector(".zenith-dl-actions");
  const dropOverlay = h(
    "div",
    { id: "zenith-drop-overlay", "aria-hidden": "true" },
    svg(["M12 16V4", "M7 9l5-5 5 5", "M5 20h14"]),
    h("strong", {}, "Drop to add torrent"),
    h("span", {}, "Supports .torrent files, magnet links, and info hashes")
  );
  const rows = new Map();

  const STATE_RANK = {
    downloading: 0,
    seeding: 0,
    stalled: 1,
    paused: 1,
    failed: 2,
    queued: 3,
    scheduled: 3,
    finished: 4,
  };

  const ICONS = {
    downloading: ["M12 4v12", "M7 11l5 5 5-5", "M5 20h14"],
    seeding: ["M12 20V8", "M7 13l5-5 5 5", "M5 4h14"],
    paused: ["M8 5h3v14H8z", "M13 5h3v14h-3z"],
    finished: ["M20 6L9 17l-5-5"],
    failed: ["M12 9v4", "M12 17h.01", "M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"],
    queued: ["M12 6v6l4 2", "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z"],
    folder: ["M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"],
    play: ["M8 5v14l11-7z"],
    plus: ["M12 5v14", "M5 12h14"],
    chevron: ["M6 9l6 6 6-6"],
    close: ["M18 6 6 18", "M6 6l12 12"],
    magnet: ["M6 3v7a6 6 0 0 0 12 0V3", "M6 7h4", "M14 7h4", "M10 3v7a2 2 0 0 0 4 0V3"],
  };

  const bytes = n => {
    const i = Math.min(4, Math.max(0, Math.floor(Math.log2(n || 1) / 10)));
    return (n / 1024 ** i).toFixed(i ? 1 : 0) + " " + ["B", "KiB", "MiB", "GiB", "TiB"][i];
  };

  function parseSpeed(text) {
    if (!text) {
      return 0;
    }
    const m = String(text).match(/([\d.]+)\s*(TiB|TB|GiB|GB|MiB|MB|KiB|KB|B|T|G|M|K)/i);
    if (!m) {
      return 0;
    }
    const n = Number(m[1]) || 0;
    const unit = m[2].toUpperCase();
    if (unit.startsWith("T")) return n * 1024 ** 4;
    if (unit.startsWith("G")) return n * 1024 ** 3;
    if (unit.startsWith("M")) return n * 1024 ** 2;
    if (unit.startsWith("K")) return n * 1024;
    return n;
  }

  function formatSize(job) {
    return job.files.reduce((n, f, i) => n + (job.priorities[i] ? f.bytes : 0), 0);
  }

  function report(e) {
    (dialog.open ? dialogError : error).textContent = e.message || String(e);
  }

  function button(text, run, opts = {}) {
    const extra = typeof opts === "boolean" ? { primary: opts } : opts;
    const cls = ["zenith-dl-btn"];
    if (extra.primary) cls.push("zt-primary");
    if (extra.small) cls.push("zenith-dl-btn-sm");
    if (extra.iconOnly) cls.push("zenith-dl-btn-icon");
    if (extra.danger) cls.push("is-danger");
    if (extra.className) cls.push(extra.className);
    const attrs = { className: cls.join(" "), type: "button" };
    if (extra.title) attrs.title = extra.title;
    if (extra.ariaLabel) attrs["aria-label"] = extra.ariaLabel;
    const b = h(
      "button",
      attrs,
      extra.icon ? svg(extra.icon) : null,
      extra.iconOnly ? null : text
    );
    b.onclick = async () => {
      b.disabled = true;
      error.textContent = dialogError.textContent = "";
      try {
        await run();
      } catch (e) {
        report(e);
      } finally {
        b.disabled = false;
      }
    };
    return b;
  }

  function field(label, node) {
    return h("label", { className: "zt-field" }, label, node);
  }
  function input(value = "", type = "text") {
    return h("input", { type, value });
  }
  function select(items, value) {
    const el = h(
      "select",
      {},
      ...items.map(([id, label]) => h("option", { value: id }, label))
    );
    el.value = String(value);
    return el;
  }
  function line(...nodes) {
    return h("div", { className: "zt-line" }, ...nodes);
  }
  function kv(key, val) {
    return h(
      "div",
      { className: "zt-kv" },
      h("span", { className: "zt-kv-key" }, key),
      h("span", { className: "zt-kv-val" }, val)
    );
  }
  function statCard(label, value) {
    return h(
      "div",
      { className: "zt-stat-card" },
      h("span", { className: "zt-stat-label" }, label),
      h("span", { className: "zt-stat-value" }, value)
    );
  }
  function show(title, ...nodes) {
    heading.textContent = title;
    body.replaceChildren(...nodes);
    dialogError.textContent = "";
    if (!dialog.open) {
      dialog.showModal();
    }
  }

  async function pick(mode, title, name) {
    const fp = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
    fp.init(window.browsingContext, title, Ci.nsIFilePicker[mode]);
    if (name) fp.defaultString = name;
    if (mode === "modeOpenMultiple" || name) fp.appendFilter("BitTorrent", "*.torrent");
    if ((await new Promise(r => fp.open(r))) === Ci.nsIFilePicker.returnCancel) return [];
    return mode === "modeOpenMultiple"
      ? Array.from(fp.files).map(f => f.path)
      : [fp.file.path];
  }

  async function write(data, name) {
    const [file] = await pick("modeSave", "Save torrent", name + ".torrent");
    if (file) {
      await IOUtils.write(
        file,
        Uint8Array.from(atob(data), c => c.charCodeAt(0))
      );
    }
  }

  async function create() {
    const version = select([["hybrid", "Hybrid"], ["v1", "v1"], ["v2", "v2"]], "hybrid");
    const source = input();
    const trackers = h("textarea", { rows: 3, placeholder: "https://tracker.example/announce" });
    const priv = input("", "checkbox");
    async function choose(mode) {
      source.value = (await pick(mode, "Select source"))[0] || source.value;
    }
    show(
      "Create torrent",
      field("File or folder", source),
      line(
        button("Choose file", () => choose("modeOpen"), { small: true }),
        button("Choose folder", () => choose("modeGetFolder"), { small: true })
      ),
      field("Format", version),
      field("Trackers, one per line", trackers),
      h("label", { className: "zt-line" }, h("span", {}, priv, " Private tracker only")),
      line(
        h("span"),
        button("Cancel", () => dialog.close()),
        button(
          "Create and save…",
          async () => {
            const { data } = await manager.call("create", {
              directory: source.value,
              format: version.value,
              private: priv.checked,
              trackers: trackers.value.split(/\s+/).filter(Boolean),
            });
            await write(data, PathUtils.filename(source.value));
            dialog.close();
          },
          true
        )
      )
    );
  }

  function fileList(meta, priorities, job) {
    const search = h("input", {
      type: "search",
      placeholder: "Search files or extensions",
      "aria-label": "Search files",
    });
    const count = h("span", { className: "zt-status" });
    const area = h("div", { className: "zt-files" });
    const labels = ["Skip", "Low", "Normal", "High"].map((v, i) => [i, v]);
    const entries = meta.files.map((file, i) => {
      const priority = select(labels, priorities[i]);
      priority.setAttribute("aria-label", file.name + " priority");
      priority.onchange = () => {
        priorities[i] = Number(priority.value);
        update();
      };
      const row = line(h("span", { title: file.name }, file.name), h("span", { className: "zt-status" }, bytes(file.bytes)), priority);
      if (job && playable(file.name)) {
        row.append(button("Play", () => play(job, file), { small: true, icon: ICONS.play }));
        if (api.options().external) {
          row.append(button("External", () => playExternal(job, file), { small: true }));
        }
      }
      area.append(row);
      return { row, priority };
    });
    function update() {
      const size = meta.files.reduce((n, f, i) => n + (priorities[i] ? f.bytes : 0), 0);
      count.textContent = priorities.filter(Boolean).length + " selected · " + bytes(size);
    }
    function set(value) {
      entries.forEach(({ row, priority }, i) => {
        if (!row.hidden) {
          priority.value = String(value);
          priorities[i] = value;
        }
      });
      update();
    }
    search.oninput = () =>
      entries.forEach(({ row }, i) => {
        row.hidden = !meta.files[i].name.toLowerCase().includes(search.value.toLowerCase());
      });
    update();
    return h(
      "div",
      {},
      line(
        search,
        button("All", () => set(2), { small: true }),
        button("None", () => set(0), { small: true }),
        count
      ),
      area
    );
  }

  function allowed(item) {
    if (isPrivate) return false;
    if (item.principal) {
      return (
        Services.perms.testExactPermissionFromPrincipal(item.principal, "zenith-metadata") ===
        Services.perms.ALLOW_ACTION
      );
    }
    return Services.prefs.getBoolPref("zenith.torrents.allow." + item.origin, false);
  }

  function remember(item) {
    if (item.principal) {
      Services.perms.addFromPrincipal(item.principal, "zenith-metadata", Services.perms.ALLOW_ACTION);
    } else {
      Services.prefs.setBoolPref("zenith.torrents.allow." + item.origin, true);
    }
  }

  async function fetchMetadata(item) {
    const cfg = api.options();
    if (cfg.proxy || cfg.interface) {
      throw new Error("Browser routing cannot be guaranteed. Import a local .torrent file.");
    }
    const uri = Services.io.newURI(item.source);
    if (!["http", "https"].includes(uri.scheme) || uri.userPass) {
      throw new Error("Expected an HTTP(S) torrent URL");
    }
    const principal =
      item.principal ||
      Services.scriptSecurityManager.createContentPrincipal(uri, {
        privateBrowsingId: Number(isPrivate),
      });
    const channel = Services.io.newChannelFromURI(
      uri,
      null,
      principal,
      principal,
      Ci.nsILoadInfo.SEC_ALLOW_CROSS_ORIGIN_INHERITS_SEC_CONTEXT,
      Ci.nsIContentPolicy.TYPE_OTHER
    );
    channel.loadFlags |= Ci.nsIRequest.LOAD_BYPASS_CACHE | Ci.nsIRequest.INHIBIT_CACHING;
    return new Promise((resolve, reject) => {
      const chunks = [];
      let length = 0;
      channel.asyncOpen({
        onStartRequest() {},
        onDataAvailable(req, stream, offset, n) {
          length += n;
          if (length > 12582912) {
            req.cancel(Cr.NS_ERROR_FILE_TOO_BIG);
            return;
          }
          const b = Cc["@mozilla.org/binaryinputstream;1"].createInstance(Ci.nsIBinaryInputStream);
          b.setInputStream(stream);
          chunks.push(Uint8Array.from(b.readByteArray(n)));
        },
        onStopRequest(req, status) {
          if (!Components.isSuccessCode(status)) {
            reject(new Error("Metadata request failed"));
            return;
          }
          const data = new Uint8Array(length);
          let i = 0;
          for (const c of chunks) {
            data.set(c, i);
            i += c.length;
          }
          resolve(api.encode(data));
        },
      });
    });
  }

  async function review(items) {
    const cfg = api.options();
    const directory = input(await api.defaultFolder());
    const list = h("div", { className: "zt-review" });
    const browse = async () => {
      directory.value = (await pick("modeGetFolder", "Save files to"))[0] || directory.value;
    };
    const notice = h(
      "p",
      {},
      "Torrent peers and trackers can see your IP address. Downloading also uploads data to peers."
    );
    const entries = [];
    const start = button(
      "Download selected",
      async () => {
        for (const e of entries) {
          if (!e.use.checked || !e.meta || e.started) continue;
          try {
            const dest = e.folder.value.trim() || directory.value;
            const { existing } = await manager.call("check", {
              data: e.meta.data,
              directory: dest,
            });
            if (
              existing.length &&
              !confirm(
                "Verify and reuse these files? Downloading will replace conflicting bytes.\n" +
                  existing.slice(0, 12).join("\n")
              )
            ) {
              continue;
            }
            if (!e.priorities.some(Boolean)) throw new Error("Select at least one file");
            const job = await manager.add(e.meta, {
              directory: dest,
              reuse: !!existing.length,
              priorities: e.priorities,
              paused: e.paused.checked,
              ratio: Number(e.ratio.value),
              minutes: cfg.minutes,
              category: e.category.value,
              tags: e.tags.value,
              up: Number(e.up.value) * 1024,
              down: Number(e.down.value) * 1024,
            });
            e.started = true;
            e.box.replaceChildren(h("p", {}, "Added " + job.name));
          } catch (err) {
            e.error.textContent = err.message;
          }
        }
        if (entries.every(e => !e.use.checked || e.started)) dialog.close();
      },
      true
    );
    const space = h("span", { className: "zt-status" });
    const publicBox = h("div", { className: "zt-item" });
    publicBox.hidden = true;
    const publicChecks = [];
    function refreshPublicBox() {
      const waiting = publicChecks.filter(p => !p.entry.meta);
      publicBox.hidden = waiting.length < 2;
    }
    publicBox.append(
      h("strong", {}, "Public discovery approval"),
      h(
        "p",
        {},
        "Selected magnets will contact public DHT/peers to fetch metadata. Check only items you approve for this batch."
      ),
      button(
        "Allow checked",
        async () => {
          for (const p of [...publicChecks]) {
            if (p.box.checked && !p.entry.meta) await p.load(true);
          }
          refreshPublicBox();
        },
        true
      )
    );
    function available() {
      try {
        space.textContent = bytes(new FileUtils.File(directory.value).diskSpaceAvailable) + " available";
      } catch {
        space.textContent = "";
      }
    }
    directory.oninput = () => {
      available();
      for (const e of entries) e.updateEffective?.();
    };
    available();
    show(
      "Add torrent",
      notice,
      line(
        field("Save files to", directory),
        button("Browse…", async () => {
          await browse();
          available();
          for (const e of entries) e.updateEffective?.();
        }),
        space
      ),
      publicBox,
      list,
      line(h("span"), button("Cancel", () => dialog.close()), start)
    );
    if (!cfg.folder && !Services.prefs.getBoolPref("browser.download.useDownloadDir", true)) {
      const [dest] = await pick("modeGetFolder", "Save files to");
      if (!dest) {
        dialog.close();
        return;
      }
      directory.value = dest;
      available();
    }
    for (const item of items) {
      const use = input("", "checkbox");
      use.checked = true;
      const box = h("section", { className: "zt-item" });
      const err = h("div", { className: "zt-error", role: "alert" });
      const e = {
        use,
        box,
        error: err,
        folder: input(),
        paused: input("", "checkbox"),
        tags: input(),
        ratio: input(cfg.ratio, "number"),
        down: input(0, "number"),
        up: input(0, "number"),
        category: select([["", "Uncategorized"], ...cfg.categories.map(c => [c.name, c.name])], ""),
      };
      entries.push(e);
      list.append(box);
      const source = api.normalize(item.source || "");
      const origin = item.principal?.originNoSuffix || item.origin || "local";
      const rememberBox = input("", "checkbox");
      const label = h(
        "span",
        {},
        item.file ? PathUtils.filename(item.file) : source.split("?")[0] + " · " + origin
      );
      box.append(line(use, label), err);
      async function load(publicLookup = false) {
        err.textContent = "Reading metadata…";
        try {
          if (!isPrivate && rememberBox.checked && !publicLookup) remember(item);
          if (source.startsWith("magnet:")) {
            e.meta = await manager.call("resolve", {
              source,
              public: publicLookup,
              network: await manager.network(),
            });
          } else {
            const data = item.file
              ? await api.readTorrent(item.file)
              : await fetchMetadata({ ...item, source });
            e.meta = await manager.call("inspect", { data });
          }
          refreshPublicBox();
          const meta = e.meta;
          const dup = manager.findDuplicate(meta);
          if (dup) {
            e.use.checked = false;
            e.started = true;
            err.textContent = "";
            const existingSet = new Set(dup.trackers || []);
            const extra = meta.private ? [] : (meta.trackers || []).filter(t => !existingSet.has(t));
            const nodes = [
              line(h("strong", {}, dup.name), "Already in Downloads (" + dup.state + ")"),
            ];
            if (dup.private) {
              nodes.push(h("p", {}, "Private torrent: automatic tracker merging is disabled."));
            } else if (extra.length) {
              nodes.push(
                button(
                  "Merge " + extra.length + " new tracker" + (extra.length === 1 ? "" : "s"),
                  async () => {
                    const count = await manager.mergeTrackers(dup, extra);
                    err.textContent =
                      "Merged " + count + " tracker" + (count === 1 ? "" : "s") + " into " + dup.name + ".";
                  },
                  true
                )
              );
            } else {
              nodes.push(h("p", {}, "No new trackers to merge."));
            }
            box.replaceChildren(...nodes, err);
            return;
          }
          e.priorities = meta.files.map(() => 2);
          e.folder.placeholder = "Use shared folder";
          const effective = h("p", { className: "zt-status" });
          e.updateEffective = () => {
            const cat = cfg.categories.find(c => c.name === e.category.value);
            const dest = e.folder.value.trim()
              ? e.folder.value.trim() + " (torrent)"
              : cat?.folder
                ? cat.folder + " (category)"
                : directory.value + " (default)";
            const ratioVal =
              e.ratio.value !== String(cfg.ratio)
                ? e.ratio.value + " (torrent)"
                : cat
                  ? String(cat.ratio) + " (category)"
                  : String(cfg.ratio) + " (default)";
            effective.textContent =
              "Effective: " +
              dest +
              " · Ratio " +
              ratioVal +
              " · Down " +
              (Number(e.down.value) || cfg.down || "∞") +
              " · Up " +
              (Number(e.up.value) || cfg.up || "∞") +
              " KiB/s · Profile network rules apply.";
          };
          e.category.onchange = () => {
            const cat = cfg.categories.find(c => c.name === e.category.value);
            e.folder.value = cat?.folder || "";
            e.ratio.value = cat?.ratio ?? cfg.ratio;
            e.updateEffective();
          };
          for (const node of [e.folder, e.ratio, e.down, e.up]) {
            node.addEventListener("input", e.updateEffective);
          }
          e.updateEffective();
          const details = h(
            "details",
            {},
            h("summary", {}, "Options"),
            field("Save folder override", e.folder),
            line(field("Category", e.category), field("Tags", e.tags)),
            line(
              field("Seed ratio (−1 unlimited)", e.ratio),
              field("Down KiB/s", e.down),
              field("Up KiB/s", e.up)
            ),
            h("label", {}, e.paused, " Start paused")
          );
          err.textContent = "";
          box.replaceChildren(
            line(
              use,
              h("strong", {}, meta.name),
              h(
                "span",
                { className: "zenith-dl-badge" },
                meta.private ? "Private" : meta.hash2 ? (meta.id.length === 64 ? "v2" : "Hybrid") : "v1"
              ),
              button("Save .torrent", () => write(meta.data, meta.name), { small: true })
            ),
            effective,
            fileList(meta, e.priorities),
            details,
            err
          );
        } catch (ex) {
          err.textContent = ex.message;
        }
      }
      if (source.startsWith("magnet:")) {
        const tracked = new URL(source).searchParams.has("tr");
        if (tracked) {
          box.append(button("Fetch from listed trackers", () => load(), { small: true }));
          if (!isPrivate) {
            box.append(h("label", {}, rememberBox, " Remember metadata permission for " + origin));
          }
          if (allowed(item)) await load();
        }
        box.append(button("Allow public discovery", () => load(true), { small: true }));
        if (!e.meta) {
          const check = input("", "checkbox");
          publicChecks.push({ entry: e, box: check, load });
          publicBox.append(h("label", {}, check, " " + source.split("?")[0] + " (" + origin + ")"));
          refreshPublicBox();
        }
      } else if (item.file) {
        await load();
      } else {
        box.append(button("Read .torrent from website", () => load(), { small: true }));
      }
    }
  }

  function add() {
    const text = h("textarea", {
      placeholder: "Magnet links, info hashes or torrent URLs, one per line",
      rows: 4,
    });
    show(
      "Add torrent",
      field("Links", text),
      line(
        button("Open .torrent files…", async () => {
          const files = await pick("modeOpenMultiple", "Open torrents");
          if (files.length) await review(files.map(file => ({ file, origin: "local" })));
        }),
        button(
          "Review links",
          async () => {
            const items = text.value
              .trim()
              .split(/\s+/)
              .filter(Boolean)
              .map(source => ({ source, origin: "paste" }));
            if (items.length) await review(items);
          },
          true
        )
      )
    );
  }

  function playable(name) {
    return /\.(mp4|webm|m4v|mov|mkv|ogv|opus|mp3|ogg|m4a|wav|flac)$/i.test(name);
  }

  async function play(job, file) {
    if (job.handle == null || job.paused) throw new Error("Resume the torrent before playback.");
    const url = await manager.call("stream", { id: job.handle, file: file.index });
    const tab = browser.gBrowser.addTab(url, {
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    });
    browser.gBrowser.selectedTab = tab;
    job.playing = true;
    tab.addEventListener("TabClose", () => { job.playing = false; }, { once: true });
  }

  async function playExternal(job, file) {
    if (job.handle == null || job.paused) throw new Error("Resume the torrent before playback.");
    if (
      isPrivate &&
      !confirm("Opening private-window content in an external player may leave history in that player. Continue?")
    ) {
      return;
    }
    const subs = await manager.findSubtitles(job, file);
    let subPath = "";
    const skipped = subs.find(s => s.source === "torrent" && !s.selected);
    if (skipped && confirm("A matching subtitle (" + skipped.label + ") is skipped. Select it to download now?")) {
      const next = [...job.priorities];
      next[skipped.pos] = 2;
      await manager.select(job, next);
    } else {
      const ready = subs.find(s => s.selected);
      if (ready) subPath = ready.path;
    }
    if (!subPath && confirm("Load a local subtitle (.srt/.vtt) file?")) {
      const fp = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
      fp.init(window.browsingContext, "Select subtitle", Ci.nsIFilePicker.modeOpen);
      fp.appendFilter("Subtitles", "*.srt;*.vtt");
      if ((await new Promise(r => fp.open(r))) !== Ci.nsIFilePicker.returnCancel) {
        subPath = fp.file.path;
      }
    }
    await manager.openExternal(job, file, subPath);
  }

  function confirmDelete(job) {
    const { owned, excluded } = manager.exclusiveFiles(job);
    const list = owned.length
      ? h("pre", { className: "zt-files zt-file-list-plain" }, owned.slice(0, 50).join("\n") + (owned.length > 50 ? "\n…" : ""))
      : h("p", {}, "No files created exclusively for this torrent.");
    const note = excluded.length
      ? h("p", {}, excluded.length + " pre-existing or shared file(s) will be kept.")
      : null;
    show(
      "Delete files",
      h("p", {}, "Remove " + job.name + " and permanently delete only files Zenith created exclusively for it?"),
      list,
      note,
      line(
        h("span"),
        button("Cancel", () => dialog.close()),
        button(
          "Delete files",
          async () => {
            await manager.deleteFiles(job);
            dialog.close();
          },
          { danger: true }
        )
      )
    );
  }

  async function details(job, area, tab) {
    area.replaceChildren();
    if (tab === "Files") {
      const priorities = [...job.priorities];
      area.append(
        fileList(job, priorities, job),
        line(h("span"), button("Apply priorities", () => manager.select(job, priorities), { small: true, primary: true }))
      );
    } else if (tab === "Overview") {
      const format = job.hash2 ? (job.id.length === 64 ? "v2" : "Hybrid") : "v1";
      area.append(
        h(
          "div",
          { className: "zt-kv-list" },
          kv("Location", job.root),
          job.category ? kv("Category", job.category) : null,
          job.tags ? kv("Tags", job.tags) : null,
          kv("Format", format + (job.private ? " · Private" : " · Public"))
        ),
        line(
          button("Move to front", () => manager.action(job, "first"), { small: true }),
          button("Force recheck", () => manager.action(job, "recheck"), { small: true }),
          button(
            "Save .torrent",
            async () => {
              if (!job.private || confirm("Export private tracker credentials in this file?")) {
                await write(job.data, job.name);
              }
            },
            { small: true }
          ),
          button("Remove", () => manager.action(job, "remove"), { small: true }),
          button("Delete files…", () => confirmDelete(job), { small: true, danger: true })
        )
      );
    } else if (tab === "Speed") {
      area.append(
        h(
          "div",
          { className: "zt-stat-grid" },
          statCard("Uploaded", bytes(job.uploaded)),
          statCard("Seed time", Math.floor(job.seeded / 60) + " min"),
          statCard("Ratio target", job.ratio < 0 ? "Unlimited" : String(job.ratio)),
          statCard("Down limit", job.down ? bytes(job.down) + "/s" : "Unlimited"),
          statCard("Up limit", job.up ? bytes(job.up) + "/s" : "Unlimited")
        )
      );
    } else {
      const info = job.handle == null ? {} : await manager.call("details", { id: job.handle });
      const items =
        tab === "Peers"
          ? (info.peers || []).map(([addr, pieces]) => kv(addr, pieces + " pieces"))
          : (info.trackers || []).map((t, i) =>
              kv("Tracker " + (i + 1), (t.seeds ?? "–") + " seeds · " + t.failures + " failures")
            );
      area.append(
        items.length
          ? h("div", { className: "zt-kv-list" }, ...items)
          : h("div", { className: "zt-empty-note" }, "No reports yet")
      );
    }
  }

  function render(job) {
    let activeTab = "Overview";
    const panel = h("div", { className: "zt-panel" });
    panel.hidden = true;
    const area = h("div", {});
    const iconEl = h("div", { className: "zt-icon" }, svg(ICONS.magnet));
    const nameEl = h("strong", { className: "zt-name", title: job.name }, job.name);
    const statePill = h("span", { className: "zt-state-pill" });
    const categoryBadge = job.category ? h("span", { className: "zenith-dl-badge" }, job.category) : null;
    const privateBadge = job.private ? h("span", { className: "zenith-dl-badge zenith-dl-badge-private" }, "Private") : null;
    const status = h("span", { className: "zt-status" });
    const bar = h("progress", { className: "zt-progress", max: 1, "aria-label": job.name });

    const playBtn = button(
      "Play",
      () => {
        const media = job.files.find((f, i) => playable(f.name) && job.priorities[i]);
        if (media) return play(job, media);
      },
      { small: true, icon: ICONS.play, className: "zt-play-btn", title: "Stream media file" }
    );
    const toggle = button(
      "Pause",
      () =>
        manager.action(
          job,
          job.state === "seeding"
            ? "stop"
            : job.paused || job.error || job.finished
              ? "resume"
              : "pause"
        ),
      { small: true }
    );
    const openBtn = button(
      "",
      () => new FileUtils.File(job.root).launch(),
      { small: true, iconOnly: true, icon: ICONS.folder, title: "Open folder", ariaLabel: "Open folder for " + job.name }
    );
    const moreBtn = h(
      "button",
      {
        type: "button",
        className: "zenith-dl-btn zenith-dl-btn-sm zenith-dl-btn-icon zt-chevron",
        "aria-expanded": "false",
        "aria-label": "Toggle details for " + job.name,
        title: "Details",
      },
      svg(ICONS.chevron)
    );

    const tabs = ["Overview", "Files", "Trackers", "Peers", "Speed"];
    const tabButtons = new Map();
    const tabBar = h(
      "div",
      { className: "zt-tabs", role: "tablist", "aria-label": "Torrent details" },
      ...tabs.map(t => {
        const tb = h(
          "button",
          {
            type: "button",
            className: "zt-tab",
            role: "tab",
            "aria-selected": t === activeTab ? "true" : "false",
          },
          t
        );
        tb.onclick = async () => {
          activeTab = t;
          for (const [label, el] of tabButtons) {
            el.setAttribute("aria-selected", label === activeTab ? "true" : "false");
          }
          try {
            await details(job, area, activeTab);
          } catch (e) {
            report(e);
          }
        };
        tabButtons.set(t, tb);
        return tb;
      })
    );

    moreBtn.onclick = async () => {
      panel.hidden = !panel.hidden;
      moreBtn.setAttribute("aria-expanded", panel.hidden ? "false" : "true");
      if (!panel.hidden) {
        try {
          await details(job, area, activeTab);
        } catch (e) {
          report(e);
        }
      }
    };

    panel.append(tabBar, area);

    const row = h(
      "article",
      { className: "zt-item", "data-state": job.state || "queued" },
      h(
        "div",
        { className: "zt-item-row" },
        iconEl,
        h(
          "div",
          { className: "zt-main" },
          h("div", { className: "zt-title-row" }, nameEl, statePill, categoryBadge, privateBadge),
          bar,
          status
        ),
        h("div", { className: "zt-actions" }, playBtn, toggle, openBtn, moreBtn)
      ),
      panel
    );
    board.append(row);

    let lastIconState = "";
    return {
      row,
      update() {
        const s = job.stats;
        const total = formatSize(job);
        const stateKey = job.error ? "failed" : job.state || "queued";
        row.setAttribute("data-state", stateKey);
        statePill.textContent = stateKey;

        const iconPath = ICONS[stateKey] || ICONS.magnet;
        if (lastIconState !== stateKey) {
          lastIconState = stateKey;
          iconEl.replaceChildren(svg(iconPath));
        }

        const pct = job.done ? 1 : Math.min(1, (s?.progress || 0) / (total || 1));
        bar.value = pct;

        const down = s?.live?.download_speed?.human_readable;
        const up = s?.live?.upload_speed?.human_readable;
        const transferred = job.done ? bytes(total) : bytes(s?.progress || 0) + " / " + bytes(total);
        status.textContent =
          job.error ||
          [
            Math.round(pct * 100) + "%",
            transferred,
            down ? "↓ " + down : "",
            up ? "↑ " + up : "",
            "Ratio " + (job.uploaded / (total || 1)).toFixed(2),
          ]
            .filter(Boolean)
            .join(" · ");

        const hasMedia = job.files.some((f, i) => playable(f.name) && job.priorities[i]);
        playBtn.hidden = !hasMedia;

        toggle.textContent =
          job.state === "seeding"
            ? "Stop seeding"
            : job.error
              ? "Retry"
              : job.finished
                ? "Seed"
                : job.paused
                  ? "Resume"
                  : "Pause";
      },
    };
  }

  const watchBtn = button(
    "Review watch folder",
    () => review(manager.watchPending.splice(0)),
    { className: "zt-watch-btn" }
  );
  watchBtn.hidden = true;

  function refresh() {
    error.textContent = manager.error || "";
    watchBtn.hidden = !manager.watchPending.length;
    if (manager.watchPending.length) {
      watchBtn.textContent = "Review watch folder (" + manager.watchPending.length + ")";
    }
    for (const [job, entry] of rows) {
      if (!manager.jobs.includes(job)) {
        entry.row.remove();
        rows.delete(job);
      }
    }
    for (const job of manager.jobs) {
      if (!rows.has(job)) rows.set(job, render(job));
      rows.get(job).update();
    }
    if (!dialog.open && manager.pending.length && !document.hidden) {
      review(manager.pending.splice(0)).catch(report);
    }
    scheduleFilter();
  }

  let dragDepth = 0;
  function hasDropPayload(event) {
    const types = Array.from(event.dataTransfer?.types || []);
    return types.includes("Files") || types.includes("text/plain") || types.includes("text/uri-list");
  }
  function drop(event) {
    dragDepth = 0;
    root.classList.remove("is-dragover");
    const files = Array.from(event.dataTransfer.files)
      .filter(f => /\.torrent$/i.test(f.name))
      .map(f => ({ file: f.mozFullPath, origin: "local" }));
    const rawText = event.dataTransfer.getData("text/plain") || event.dataTransfer.getData("text/uri-list");
    const sources = rawText
      .split(/\s+/)
      .filter(s => /^(magnet:|https?:\/\/|[a-f0-9]{40}$|[a-f0-9]{64}$|[a-z2-7]{32}$)/i.test(s))
      .map(source => ({ source, origin: "drop" }));
    if (!files.length && !sources.length) return;
    event.preventDefault();
    review(files.length ? files : sources).catch(report);
  }

  const closeBtn = h(
    "button",
    {
      type: "button",
      className: "zenith-dl-btn zenith-dl-btn-sm zenith-dl-btn-icon",
      "aria-label": "Close dialog",
      title: "Close",
    },
    svg(ICONS.close)
  );
  closeBtn.onclick = () => dialog.close();

  root.insertBefore(error, listBox);
  root.insertBefore(board, listBox);
  root.append(dropOverlay, dialog);
  dialog.append(h("div", { className: "zt-dialog-header" }, heading, closeBtn), body, dialogError);
  dialog.onclose = refresh;

  if (api.options().enabled) {
    actions.prepend(
      button("Add torrent", add, { primary: true, icon: ICONS.plus }),
      button("Create", create),
      watchBtn
    );
    root.addEventListener("dragenter", e => {
      if (!hasDropPayload(e)) return;
      dragDepth += 1;
      root.classList.add("is-dragover");
    });
    root.addEventListener("dragover", e => {
      if (!hasDropPayload(e)) return;
      e.preventDefault();
    });
    root.addEventListener("dragleave", () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) root.classList.remove("is-dragover");
    });
    root.addEventListener("drop", drop);
    window.addEventListener("dragend", clearDragOverlay);
  }

  function clearDragOverlay() {
    dragDepth = 0;
    root.classList.remove("is-dragover");
  }
  manager.listeners.add(refresh);
  manager.ready.then(refresh).catch(report);
  window.addEventListener("unload", () => {
    manager.listeners.delete(refresh);
    document.removeEventListener("visibilitychange", refresh);
    window.removeEventListener("dragend", clearDragOverlay);
  }, { once: true });
  document.addEventListener("visibilitychange", refresh);

  return {
    board,
    filter(filter, query, sortMode = "newest") {
      const needle = (query || "").toLowerCase();
      const counts = { all: 0, active: 0, completed: 0, failed: 0, torrents: rows.size, seeding: 0 };
      let downloadSpeed = 0;
      let uploadSpeed = 0;
      const visibleEntries = [];

      let idx = 0;
      for (const [job, { row }] of rows) {
        const bucket = job.finished ? "completed" : job.error ? "failed" : "active";
        counts.all += 1;
        counts[bucket] += 1;
        if (job.state === "seeding") counts.seeding += 1;
        downloadSpeed += parseSpeed(job.stats?.live?.download_speed?.human_readable);
        uploadSpeed += parseSpeed(job.stats?.live?.upload_speed?.human_readable);

        const show =
          (filter === "all" ||
            filter === "torrents" ||
            filter === bucket ||
            (filter === "seeding" && job.state === "seeding")) &&
          [job.name, job.tags, job.category].join(" ").toLowerCase().includes(needle);
        row.hidden = !show;
        if (show) {
          visibleEntries.push({ job, row, index: idx });
        } else {
          row.style.order = "";
        }
        idx += 1;
      }

      if (sortMode === "newest") {
        for (const e of visibleEntries) e.row.style.order = "";
      } else {
        visibleEntries.sort((a, b) => {
          if (sortMode === "oldest") return b.index - a.index;
          if (sortMode === "name") return (a.job.name || "").localeCompare(b.job.name || "");
          if (sortMode === "size") return formatSize(b.job) - formatSize(a.job);
          if (sortMode === "state") {
            return (STATE_RANK[a.job.state] ?? 3) - (STATE_RANK[b.job.state] ?? 3);
          }
          return 0;
        });
        visibleEntries.forEach((e, i) => {
          e.row.style.order = String(i);
        });
      }

      board.hidden = !visibleEntries.length;
      root.classList.toggle("zt-only", ["torrents", "seeding"].includes(filter));
      return {
        total: rows.size,
        visible: visibleEntries.length,
        counts,
        downloadSpeed,
        uploadSpeed,
      };
    },
    canClear: () => manager.jobs.some(j => j.finished),
    clear() {
      const finished = manager.jobs.filter(j => j.finished);
      if (
        finished.length &&
        !confirm(
          "Clear " +
            finished.length +
            " finished torrent entries and resume records? Saved files will stay."
        )
      ) {
        return false;
      }
      for (const j of finished) manager.action(j, "remove").catch(report);
      return true;
    },
  };
};
