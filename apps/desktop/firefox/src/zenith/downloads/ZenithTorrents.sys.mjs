import { HelperClient } from "resource://zenith/media/ZenithMediaService.sys.mjs";
import { OSKeyStore } from "resource://gre/modules/OSKeyStore.sys.mjs";
import { PrivateBrowsingUtils } from "resource://gre/modules/PrivateBrowsingUtils.sys.mjs";
import { setInterval, clearInterval } from "resource://gre/modules/Timer.sys.mjs";
import { Downloads } from "resource://gre/modules/Downloads.sys.mjs";

const prefs = Services.prefs;
const branch = "zenith.torrents.";
const path = PathUtils.join(PathUtils.profileDir, "zenith-torrents.json");
const states = new Map();
export function options() {
  return {
    external: "", dht: true, pex: true, local: false, upnp: false, port: 0, interface: "",
    proxy: "", up: 0, down: 0, seeds: 3, slots: 3, minutes: 0, ratio: 1,
    folder: "", watch: "", auto: false, notify: true, rules: [], categories: [],
    ...JSON.parse(prefs.getStringPref(branch + "options", "{}")),
    enabled: prefs.getBoolPref(branch + "enabled", true),
  };
}

export async function protect(value) {
  // Keep individual decryptions below OSKeyStore's String.fromCharCode argument limit even for 3-byte UTF-8.
  const text = JSON.stringify(value);
  const chunks = [];
  for (let i = 0; i < text.length;) {
    let end = Math.min(text.length, i + 16000);
    if (end < text.length && /[\ud800-\udbff]/.test(text[end - 1])) end--;
    chunks.push(await OSKeyStore.encrypt(text.slice(i, end)));
    i = end;
  }
  return chunks;
}

async function reveal(chunks) {
  let text = "";
  for (const chunk of chunks) {
    const raw = await OSKeyStore.decrypt(chunk, "zenith_torrent");
    text += new TextDecoder().decode(Uint8Array.from(raw, c => c.charCodeAt(0)));
  }
  return JSON.parse(text);
}

function schedule(cfg) {
  const now = new Date();
  const hour = now.toTimeString().slice(0,5);
  return cfg.rules.find(r => r.days.includes(now.getDay()) && r.start <= hour && hour < r.end);
}

export function normalize(source) {
  const s = source.trim();
  if (/^[a-f0-9]{40}$/i.test(s) || /^[a-z2-7]{32}$/i.test(s)) return "magnet:?xt=urn:btih:" + s;
  if (/^[a-f0-9]{64}$/i.test(s)) return "magnet:?xt=urn:btmh:1220" + s;
  return s.replace(/^magnet:/i, "magnet:");
}

export function encode(bytes) {
  if (bytes.length > 12 * 1024 * 1024) throw new Error("Torrent metadata exceeds 12 MiB");
  let raw = "";
  for (let i = 0; i < bytes.length; i += 16384) raw += String.fromCharCode(...bytes.subarray(i,i+16384));
  return btoa(raw);
}

export async function readTorrent(file) {
  if ((await IOUtils.stat(file)).size > 12 * 1024 * 1024) throw new Error("Torrent metadata exceeds 12 MiB");
  return encode(await IOUtils.read(file, { maxBytes: 12 * 1024 * 1024 + 1 }));
}

class Manager {
  constructor(isPrivate) {
    this.private = isPrivate;
    this.client = new HelperClient(null, null, true);
    this.jobs = [];
    this.pending = [];
    this.watchPending = [];
    this.watchFolder = "";
    this.watchSeen = new Set();
    this.listeners = new Set();
    this.writes = Promise.resolve();
    this.ready = this.load();
  }
  async load() {
    if (!this.private && await IOUtils.exists(path)) {
      const stored = await IOUtils.readJSON(path);
      this.watchFolder = stored.watchFolder || "";
      this.watchSeen = new Set(stored.watchSeen || []);
      for (const row of stored.jobs || []) {
        const { meta, ...job } = row;
        this.jobs.push({ ...job, meta, ...await reveal(meta), state: job.finished ? "finished" : "queued" });
      }
    }
    if (!this.closed) this.wake();
  }
  async call(cmd, fields = {}) {
    if (this.closed || !options().enabled) throw new Error("Torrent downloads disabled");
    const response = await this.client.call({ cmd, ...fields });
    if (!response.ok) throw new Error(response.error || "Torrent operation failed");
    return response.result;
  }
  async network() {
    const c = options();
    const rule = schedule(c);
    const alt = rule?.mode === "limits" ? rule : c;
    return { dht:c.dht, pex:c.pex, local:c.local, upnp:c.upnp, port:c.port,
      down:alt.down*1024, up:alt.up*1024, interface:c.interface || null,
      proxy:c.proxy ? await reveal(c.proxy) : null };
  }
  emit() {
    for (const f of this.listeners) {
      try { f(); } catch (e) { console.error(e); }
    }
  }
  async save() {
    this.emit();
    if (this.private || this.closed) return;
    const jobs = this.jobs.map(({meta, directory, priorities, paused, finished, uploaded, seeded,
      category, tags, ratio, minutes, up, down, root, owned, done, trackers, private: isPriv}) =>
      ({meta, directory, priorities, paused, finished, uploaded, seeded, category, tags, ratio, minutes, up, down, root, owned, done,
        trackers: isPriv ? undefined : trackers}));
    const payload = { jobs, watchFolder: this.watchFolder, watchSeen: [...this.watchSeen].slice(-5000) };
    this.writes = this.writes.catch(() => {}).then(() => IOUtils.writeJSON(path, payload, {tmpPath:path+".tmp"}));
    return this.writes;
  }
  wake() {
    if (!this.timer && !this.closed && options().enabled) {
      this.timer = setInterval(() => this.tick(), 1000);
      this.tick();
    }
  }
  close() {
    this.closed = true;
    clearInterval(this.timer);
    this.client.shutdown();
    this.pending.length = 0;
    this.jobs.length = 0;
    this.listeners.clear();
    states.delete(this.private);
  }
  exclusiveFiles(job) {
    const shared = new Set();
    for (const other of this.jobs) {
      if (other === job) continue;
      for (const f of other.owned || []) shared.add(f.toLowerCase());
    }
    const owned = [];
    const excluded = [];
    const ownedSet = new Set((job.owned || []).map(f => f.toLowerCase()));
    for (const f of job.owned || []) {
      if (shared.has(f.toLowerCase())) excluded.push(f);
      else owned.push(f);
    }
    for (const [i, f] of job.files.entries()) {
      if (!job.priorities[i]) continue;
      const full = PathUtils.join(job.root, ...f.name.split("/"));
      if (!ownedSet.has(full.toLowerCase())) excluded.push(full);
    }
    return { owned, excluded };
  }
  async deleteFiles(job) {
    const { owned, excluded } = this.exclusiveFiles(job);
    const result = await this.call("delete_owned", {
      id: job.handle ?? 0,
      forget: job.handle != null,
      directory: job.root,
      files: owned,
    });
    job.handle = null;
    this.jobs = this.jobs.filter(j => j !== job);
    await this.save();
    return { ...result, excluded };
  }
  findDuplicate(preview) {
    return this.jobs.find(j => j.id === preview.id || (j.hash2 && j.hash2 === preview.hash2)) || null;
  }
  async mergeTrackers(job, incoming) {
    if (job.private) throw new Error("Private torrents cannot merge trackers.");
    const current = new Set(job.trackers || []);
    const added = [];
    for (const raw of incoming || []) {
      const t = String(raw).trim();
      if (!t || current.has(t)) continue;
      try {
        const u = new URL(t);
        if (!["http:", "https:", "udp:"].includes(u.protocol)) continue;
      } catch { continue; }
      current.add(t);
      added.push(t);
    }
    if (!added.length) return 0;
    job.trackers = [...current];
    if (job.handle != null) {
      await this.call("remove", { id: job.handle });
      job.handle = null;
    }
    await this.save();
    this.wake();
    return added.length;
  }
  async applyCategory(name, folder, ratio) {
    let updated = 0;
    for (const job of this.jobs) {
      if (job.category !== name) continue;
      if (Number.isFinite(ratio) && ratio >= -1) job.ratio = ratio;
      if (folder && folder !== job.directory && !job.started) {
        job.directory = folder;
        const { root } = await this.call("check", { data: job.data, directory: folder });
        job.root = root;
      }
      updated++;
    }
    if (updated) await this.save();
    return updated;
  }
  async findSubtitles(job, mediaFile) {
    const ext = /\.(srt|vtt)$/i;
    const stem = name => PathUtils.filename(name).replace(/\.[^.]+$/, "").toLowerCase();
    const dir = name => name.includes("/") ? name.slice(0, name.lastIndexOf("/")) : "";
    const targetStem = stem(mediaFile.name);
    const targetDir = dir(mediaFile.name);
    const results = [];
    const seen = new Set();
    for (const [pos, f] of job.files.entries()) {
      if (!ext.test(f.name) || dir(f.name) !== targetDir) continue;
      const fs = stem(f.name);
      if (fs === targetStem || fs.startsWith(targetStem + ".")) {
        const path = PathUtils.join(job.root, ...f.name.split("/"));
        seen.add(path.toLowerCase());
        results.push({ label: f.name, path, pos, selected: Boolean(job.priorities[pos]), source: "torrent" });
      }
    }
    try {
      const mediaPath = PathUtils.join(job.root, ...mediaFile.name.split("/"));
      const folder = PathUtils.parent(mediaPath);
      if (await IOUtils.exists(folder)) {
        for (const child of await IOUtils.getChildren(folder)) {
          const name = PathUtils.filename(child);
          if (!ext.test(name) || seen.has(child.toLowerCase())) continue;
          const fs = stem(name);
          if (fs === targetStem || fs.startsWith(targetStem + ".")) {
            results.push({ label: name, path: child, selected: true, source: "local" });
          }
        }
      }
    } catch {}
    return results;
  }
  async openExternal(job, file, subtitlePath = "") {
    const player = options().external;
    if (!player) throw new Error("Set an external player path in Torrents settings first.");
    const exe = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    exe.initWithPath(player);
    if (!exe.exists() || !exe.isFile()) throw new Error("External player executable not found.");
    const url = await this.call("stream", { id: job.handle, file: file.index });
    const args = [url];
    if (subtitlePath) args.push("--sub-file=" + subtitlePath);
    const proc = Cc["@mozilla.org/process/util;1"].createInstance(Ci.nsIProcess);
    proc.init(exe);
    proc.runwAsync(args, args.length);
  }
  async scanWatch(cfg) {
    if (this.private || !cfg.enabled || !cfg.watch) return;
    if (Date.now() - (this.lastWatch || 0) < 5000) return;
    this.lastWatch = Date.now();
    const dir = cfg.watch;
    let children;
    try {
      const f = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      f.initWithPath(dir);
      if (!f.exists() || !f.isDirectory() || f.isSymlink()) return;
      children = await IOUtils.getChildren(dir);
    } catch { return; }
    const firstSetup = this.watchFolder !== dir;
    if (firstSetup) {
      this.watchFolder = dir;
      this.watchSeen.clear();
      this.watchPending = [];
    }
    let changed = firstSetup;
    for (const fullPath of children) {
      if (!/\.torrent$/i.test(fullPath)) continue;
      try {
        const nf = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
        nf.initWithPath(fullPath);
        if (!nf.exists() || !nf.isFile() || nf.isSymlink()) continue;
        const st = await IOUtils.stat(fullPath);
        if (st.size === 0 || st.size > 12 * 1024 * 1024) continue;
        const key = `${PathUtils.filename(fullPath)}|${st.size}|${Math.floor(st.lastModified || 0)}`;
        if (this.watchSeen.has(key)) continue;
        const data = await readTorrent(fullPath);
        const preview = await this.call("inspect", { data });
        this.watchSeen.add(key);
        changed = true;
        if (firstSetup) {
          this.watchPending.push({ file: fullPath, origin: "watch" });
          continue;
        }
        if (this.findDuplicate(preview)) continue;
        if (cfg.auto) {
          const directory = await defaultFolder();
          const { existing } = await this.call("check", { data: preview.data, directory });
          if (existing.length) {
            this.pending.push({ file: fullPath, origin: "watch" });
          } else {
            await this.add(preview, {
              directory, reuse: false, priorities: preview.files.map(() => 2),
              paused: false, ratio: cfg.ratio, minutes: cfg.minutes,
              category: "", tags: "", up: 0, down: 0,
            });
          }
        } else {
          this.pending.push({ file: fullPath, origin: "watch" });
        }
      } catch {
        // Incomplete or invalid .torrent files are left untouched and retried on next scan.
      }
    }
    if (changed) await this.save();
  }
  async add(preview, config) {
    const duplicate = this.findDuplicate(preview);
    if (duplicate) throw new Error("Already in Downloads: " + duplicate.name);
    const {root,existing} = await this.call("check",{data:preview.data,directory:config.directory});
    if (existing.length && !config.reuse) throw new Error("Files already exist. Review destination first.");
    const meta = this.private ? null : await protect(preview);
    const job = {...preview, ...config, root, meta, state:"queued", uploaded:0, seeded:0, owned:[]};
    this.jobs.push(job);
    await this.save();
    this.wake();
    return job;
  }
  async action(job, action) {
    if (action === "pause" || action === "resume") {
      job.paused = action === "pause";
      if (!job.paused) {
        job.error = null;
        job.finished = false;
        job.retryAt = 0;
      }
    } else if (action === "remove" || action === "recheck") {
      if (job.handle != null) await this.call("remove",{id:job.handle});
      job.handle = null;
      if (action === "remove") this.jobs = this.jobs.filter(j => j !== job);
      else Object.assign(job,{done:false,finished:false,paused:false,error:null,state:"queued"});
    } else if (action === "stop") {
      job.finished = true;
    } else if (action === "first") {
      this.jobs = [job,...this.jobs.filter(j => j !== job)];
    }
    await this.save();
    this.wake();
    await this.tick();
  }
  async select(job, priorities) {
    if (!priorities.some(Boolean)) throw new Error("Choose at least one file");
    if (job.handle != null) await this.call("select", {id:job.handle,data:job.data,directory:job.directory,priorities});
    Object.assign(job,{priorities,done:false,finished:false,seeded:0});
    await this.save();
    this.wake();
  }
  async tick() {
    if (this.busy || this.closed || !options().enabled) return;
    this.busy = true;
    try {
      const cfg = options();
      const rule = schedule(cfg);
      const now = Date.now();
      const stats = this.client.proc ? await this.call("list") : [];
      let changed = false;
      let slots = cfg.slots, seeds = cfg.seeds;
      const order = [...this.jobs].sort((a,b) => Number(!!b.playing) - Number(!!a.playing));
      for (const job of order) {
        const old = job.state;
        const st = stats.find(s => s.id === job.handle);
        if (st) {
          if (old === "seeding" && st.status === "live") job.seeded += Math.min(5, Math.max(0, (now - (job.last || now)) / 1000));
          job.uploaded = (job.base || 0) + st.uploaded;
          if (st.progress !== job.stats?.progress) job.progressAt = now;
          if (st.status === "error") job.error = "Transfer failed. Check the destination and retry.";
          if (st.done && !job.done) {
            job.done = true;
            if (cfg.notify) this.notify("Download complete",job.name);
          }
          job.stats = st;
          if (!st.done && st.status === "live" && now-job.progressAt > 300000) {
            job.retryAt = now + Math.min(300000, 10000 * 2 ** (job.retries || 0));
            job.retries = (job.retries || 0)+1;
            job.progressAt = now;
          }
        }
        job.last = now;
        const total = job.files.reduce((n,f,i) => n+(job.priorities[i]?f.bytes:0),0);
        if (job.done && ((job.ratio >= 0 && job.uploaded >= total * job.ratio) ||
            (job.minutes > 0 && job.seeded >= job.minutes*60))) job.finished = true;
        const blocked = !this.override || this.override < now;
        let state = job.error ? "failed" : job.finished ? "finished" : job.paused ? "paused" :
          job.retryAt > now ? "stalled" :
          blocked && (rule?.mode === "pause" || (rule?.mode === "seed" && !job.done)) ? "scheduled" :
          job.done ? (seeds-- > 0 ? "seeding" : "queued") : slots-- > 0 ? "downloading" : "queued";
        const active = state === "seeding" || state === "downloading";
        try {
          if (job.handle == null && active) {
            const started = await this.call("start",{data:job.data,directory:job.directory,priorities:job.priorities,
              network:await this.network(),reuse:!!job.started || !!job.reuse || !!job.owned?.length,
              trackers: job.private ? [] : (job.trackers || []), up:job.up,down:job.down});
            job.handle = started.id;
            job.started = true;
            job.base = job.uploaded;
            job.progressAt = now;
            if (!this.jobs.includes(job)) { await this.call("remove",{id:started.id}); continue; }
            if (!job.owned.length) job.owned = job.files.filter((f,i)=>job.priorities[i])
              .map(f=>PathUtils.join(job.root,...f.name.split("/"))).filter(f=>!started.existing.includes(f));
          } else if (st && st.status !== "initializing" && !job.error) {
            if (active && st.status === "paused") await this.call("resume",{id:job.handle});
            if (!active && st.status === "live") await this.call("pause",{id:job.handle});
          }
        } catch (e) {
          job.error = e.message;
          state = "failed";
          if (cfg.notify) this.notify("Torrent needs attention", job.name);
        }
        job.state = state;
        changed ||= old !== state;
      }
      if (this.client.proc && this.lastRule !== rule?.mode) {
        this.lastRule = rule?.mode;
        await this.call("limits",{network:await this.network()});
      }
      await this.scanWatch(cfg);
      if (changed || (this.jobs.length && now-(this.saved || 0)>30000)) {
        this.saved = now;
        await this.save();
      } else this.emit();
    } catch (e) {
      this.error = e.message;
      this.emit();
    } finally { this.busy = false; }
  }
  notify(title,name) {
    try { Cc["@mozilla.org/alerts-service;1"].getService(Ci.nsIAlertsService)
      .showAlertNotification("",title,this.private ? "Private download" : name); } catch {}
  }
}

export function manager(isPrivate) {
  if (!states.has(isPrivate)) states.set(isPrivate,new Manager(isPrivate));
  return states.get(isPrivate);
}

export function routeTorrent(browser,source,principal) {
  const win = browser.ownerGlobal;
  if (!options().enabled) return;
  const store = manager(PrivateBrowsingUtils.isWindowPrivate(win));
  store.pending.push({source,principal});
  win.BrowserCommands.downloadsUI();
  store.emit();
}

let initialized = false;
export function initTorrents(win) {
  if (!initialized) {
    initialized = true;
    ChromeUtils.registerWindowActor("ZenithTorrent", {
      parent:{esModuleURI:"resource://zenith/downloads/ZenithTorrentParent.sys.mjs"},
      child:{esModuleURI:"resource://zenith/downloads/ZenithTorrentChild.sys.mjs",
        events:{click:{capture:true}}}, allFrames:true, matches:["http://*/*","https://*/*"],
      safeForUntrustedWebProcess:true
    });
    Services.obs.addObserver(() => states.get(true)?.close(),"last-pb-context-exited");
    Services.obs.addObserver(() => { for (const m of states.values()) m.close(); },"quit-application-granted");
    prefs.addObserver(branch, () => {
      for (const m of states.values()) {
        m.client.shutdown();
        for (const j of m.jobs) { j.handle = null; j.state = "paused"; }
        if (options().enabled) m.wake();
        m.emit();
      }
    });
  }
  if (options().enabled && !PrivateBrowsingUtils.isWindowPrivate(win)) manager(false).ready.catch(console.error);
}

export async function defaultFolder() {
  return options().folder || Downloads.getPreferredDownloadsDirectory();
}
