/* This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. */
window.zenithTorrentView = ({root, listBox, h, isPrivate, scheduleFilter}) => {
  const api = ChromeUtils.importESModule("resource://zenith/downloads/ZenithTorrents.sys.mjs");
  const {FileUtils} = ChromeUtils.importESModule("resource://gre/modules/FileUtils.sys.mjs");
  const manager = api.manager(isPrivate);
  const browser = window.browsingContext.top.embedderElement?.ownerGlobal || window.browsingContext.topChromeWindow;
  const confirm = (msg) => Services.prompt.confirm(window,"Zenith Torrents",msg);
  const board = h("section",{className:"zt-board","aria-label":"Torrent downloads"});
  const error = h("div",{className:"zt-error",role:"alert"});
  const dialog = h("dialog",{className:"zt-dialog","aria-labelledby":"zt-title"});
  const body = h("section",{className:"zt-body"});
  const heading = h("h2",{id:"zt-title"});
  const dialogError = h("div",{className:"zt-error",role:"alert"});
  const actions = root.querySelector(".zenith-dl-actions");
  const rows = new Map();
  const bytes = n => {
    const i = Math.min(4,Math.max(0,Math.floor(Math.log2(n || 1)/10)));
    return (n / 1024**i).toFixed(i ? 1 : 0)+" "+["B","KiB","MiB","GiB","TiB"][i];
  };
  function report(e) {
    (dialog.open ? dialogError : error).textContent = e.message || String(e);
  }
  function button(text, run, primary = false) {
    const b = h("button",{className:"zenith-dl-btn"+(primary?" zt-primary":""),type:"button"},text);
    b.onclick = async () => {
      b.disabled = true;
      error.textContent = dialogError.textContent = "";
      try { await run(); } catch(e) { report(e); } finally { b.disabled = false; }
    };
    return b;
  }
  function field(label, node) { return h("label",{className:"zt-field"},label,node); }
  function input(value="",type="text") { return h("input",{type,value}); }
  function select(items,value) {
    const el = h("select",{},...items.map(([id,label])=>h("option",{value:id},label)));
    el.value = String(value);
    return el;
  }
  function line(...nodes) { return h("div",{className:"zt-line"},...nodes); }
  function show(title,...nodes) {
    heading.textContent = title;
    body.replaceChildren(...nodes);
    dialogError.textContent = "";
    if (!dialog.open) dialog.showModal();
  }
  async function pick(mode, title, name) {
    const fp = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
    fp.init(window.browsingContext,title,Ci.nsIFilePicker[mode]);
    if (name) fp.defaultString = name;
    if (mode === "modeOpenMultiple" || name) fp.appendFilter("BitTorrent","*.torrent");
    if (await new Promise(r=>fp.open(r)) === Ci.nsIFilePicker.returnCancel) return [];
    return mode === "modeOpenMultiple" ? Array.from(fp.files).map(f=>f.path) : [fp.file.path];
  }
  async function write(data,name) {
    const [file] = await pick("modeSave","Save torrent",name+".torrent");
    if (file) await IOUtils.write(file,Uint8Array.from(atob(data),c=>c.charCodeAt(0)));
  }
  async function create() {
    const version = select([["hybrid","Hybrid"],["v1","v1"],["v2","v2"]],"hybrid");
    const source = input(), trackers = h("textarea",{rows:3}), priv = input("","checkbox");
    async function choose(mode) { source.value = (await pick(mode,"Select source"))[0] || source.value; }
    show("Create torrent",field("File or folder",source),
      line(button("Choose file",()=>choose("modeOpen")),button("Choose folder",()=>choose("modeGetFolder"))),
      field("Format",version),field("Trackers, one per line",trackers),
      h("label",{},priv," Private tracker only"),
      button("Create and save…",async()=>{
        const {data}=await manager.call("create",{directory:source.value,format:version.value,private:priv.checked,
          trackers:trackers.value.split(/\s+/).filter(Boolean)});
        await write(data,PathUtils.filename(source.value));
        dialog.close();
      },true));
  }
  function fileList(meta, priorities, job) {
    const search = h("input",{type:"search",placeholder:"Search files or extensions","aria-label":"Search files"});
    const count = h("span",{});
    const area = h("div",{className:"zt-files"});
    const labels = ["Skip","Low","Normal","High"].map((v,i)=>[i,v]);
    const entries = meta.files.map((file,i)=>{
      const priority = select(labels,priorities[i]);
      priority.setAttribute("aria-label",file.name+" priority");
      priority.onchange=()=>{priorities[i]=Number(priority.value);update();};
      const row=line(h("span",{title:file.name},file.name),bytes(file.bytes),priority);
      if (job && playable(file.name)) {
        row.append(button("Play",()=>play(job,file)));
        if (api.options().external) row.append(button("External",()=>playExternal(job,file)));
      }
      area.append(row);
      return {row,priority};
    });
    function update() {
      const size = meta.files.reduce((n,f,i)=>n+(priorities[i]?f.bytes:0),0);
      count.textContent = priorities.filter(Boolean).length+" selected · "+bytes(size);
    }
    function set(value) {
      entries.forEach(({row,priority},i)=>{
        if (!row.hidden) { priority.value=String(value); priorities[i]=value; }
      });
      update();
    }
    search.oninput=()=>entries.forEach(({row},i)=>{
      row.hidden=!meta.files[i].name.toLowerCase().includes(search.value.toLowerCase());
    });
    update();
    return h("div",{},line(search,button("All",()=>set(2)),button("None",()=>set(0)),count),area);
  }
  function allowed(item) {
    if (isPrivate) return false;
    if (item.principal) return Services.perms.testExactPermissionFromPrincipal(item.principal,"zenith-metadata") === Services.perms.ALLOW_ACTION;
    return Services.prefs.getBoolPref("zenith.torrents.allow."+item.origin,false);
  }
  function remember(item) {
    if (item.principal) Services.perms.addFromPrincipal(item.principal,"zenith-metadata",Services.perms.ALLOW_ACTION);
    else Services.prefs.setBoolPref("zenith.torrents.allow."+item.origin,true);
  }
  async function fetchMetadata(item) {
    const cfg=api.options();
    if (cfg.proxy || cfg.interface) throw new Error("Browser routing cannot be guaranteed. Import a local .torrent file.");
    const uri=Services.io.newURI(item.source);
    if (!["http","https"].includes(uri.scheme) || uri.userPass) throw new Error("Expected an HTTP(S) torrent URL");
    const principal = item.principal || Services.scriptSecurityManager.createContentPrincipal(uri,{privateBrowsingId:Number(isPrivate)});
    const channel=Services.io.newChannelFromURI(uri,null,principal,principal,
      Ci.nsILoadInfo.SEC_ALLOW_CROSS_ORIGIN_INHERITS_SEC_CONTEXT,Ci.nsIContentPolicy.TYPE_OTHER);
    channel.loadFlags |= Ci.nsIRequest.LOAD_BYPASS_CACHE | Ci.nsIRequest.INHIBIT_CACHING;
    return new Promise((resolve,reject)=>{
      const chunks = [];
      let length=0;
      channel.asyncOpen({
        onStartRequest() {},
        onDataAvailable(req,stream,offset,n) {
          length+=n;
          if (length>12582912) {req.cancel(Cr.NS_ERROR_FILE_TOO_BIG);return;}
          const b=Cc["@mozilla.org/binaryinputstream;1"].createInstance(Ci.nsIBinaryInputStream);
          b.setInputStream(stream);
          chunks.push(Uint8Array.from(b.readByteArray(n)));
        },
        onStopRequest(req,status) {
          if (!Components.isSuccessCode(status)) {reject(new Error("Metadata request failed"));return;}
          const data=new Uint8Array(length);
          let i=0;
          for (const c of chunks) {data.set(c,i);i+=c.length;}
          resolve(api.encode(data));
        }
      });
    });
  }
  async function review(items) {
    const cfg = api.options();
    const directory = input(await api.defaultFolder());
    const list=h("div",{className:"zt-review"});
    const browse=async()=>{directory.value=(await pick("modeGetFolder","Save files to"))[0] || directory.value;};
    const notice=h("p",{},"Torrent peers and trackers can see your IP address. Downloading also uploads data to peers.");
    const entries=[];
    const start=button("Download selected",async()=>{
      for (const e of entries) {
        if (!e.use.checked || !e.meta || e.started) continue;
        try {
          const dest=e.folder.value.trim() || directory.value;
          const {existing} = await manager.call("check",{data:e.meta.data,directory:dest});
          if (existing.length && !confirm("Verify and reuse these files? Downloading will replace conflicting bytes.\n"+existing.slice(0,12).join("\n"))) continue;
          if (!e.priorities.some(Boolean)) throw new Error("Select at least one file");
          const job=await manager.add(e.meta,{directory:dest,reuse:!!existing.length,priorities:e.priorities,
            paused:e.paused.checked,ratio:Number(e.ratio.value),minutes:cfg.minutes,category:e.category.value,
            tags:e.tags.value,up:Number(e.up.value)*1024,down:Number(e.down.value)*1024});
          e.started=true;
          e.box.replaceChildren(h("p",{},"Added "+job.name));
        } catch(err) {e.error.textContent=err.message;}
      }
      if (entries.every(e=>!e.use.checked || e.started)) dialog.close();
    },true);
    const space=h("span",{});
    const publicBox=h("div",{className:"zt-item"});publicBox.hidden=true;
    const publicChecks=[];
    function refreshPublicBox() {
      const waiting=publicChecks.filter(p=>!p.entry.meta);
      publicBox.hidden=waiting.length<2;
    }
    publicBox.append(h("strong",{},"Public discovery approval"),
      h("p",{},"Selected magnets will contact public DHT/peers to fetch metadata. Check only items you approve for this batch."),
      button("Allow checked",async()=>{
        for (const p of [...publicChecks]) {
          if (p.box.checked && !p.entry.meta) await p.load(true);
        }
        refreshPublicBox();
      },true));
    function available() {
      try {space.textContent=bytes(new FileUtils.File(directory.value).diskSpaceAvailable)+" available";}
      catch {space.textContent="";}
    }
    directory.oninput=()=>{available();for (const e of entries) e.updateEffective?.();};
    available();
    show("Add torrent",notice,line(field("Save files to",directory),button("Browse…",async()=>{await browse();available();for (const e of entries) e.updateEffective?.();}),space),publicBox,list,start);
    if (!cfg.folder && !Services.prefs.getBoolPref("browser.download.useDownloadDir",true)) {
      const [dest]=await pick("modeGetFolder","Save files to");
      if (!dest) { dialog.close(); return; }
      directory.value=dest; available();
    }
    for (const item of items) {
      const use=input("","checkbox");use.checked=true;
      const box=h("section",{className:"zt-item"});
      const err=h("div",{className:"zt-error",role:"alert"});
      const e={use,box,error:err,folder:input(),paused:input("","checkbox"),tags:input(),
        ratio:input(cfg.ratio,"number"),down:input(0,"number"),up:input(0,"number"),
        category:select([["","Uncategorized"],...cfg.categories.map(c=>[c.name,c.name])],"")};
      entries.push(e);list.append(box);
      const source = api.normalize(item.source || "");
      const origin = item.principal?.originNoSuffix || item.origin || "local";
      const rememberBox=input("","checkbox");
      const label=h("span",{},item.file?PathUtils.filename(item.file):source.split("?")[0]+" · "+origin);
      box.append(line(use,label),err);
      async function load(publicLookup=false) {
        err.textContent="Reading metadata…";
        try {
          if (!isPrivate && rememberBox.checked && !publicLookup) remember(item);
          if (source.startsWith("magnet:")) {
            e.meta=await manager.call("resolve",{source,public:publicLookup,network:await manager.network()});
          } else {
            const data=item.file ? await api.readTorrent(item.file) : await fetchMetadata({...item,source});
            e.meta=await manager.call("inspect",{data});
          }
          refreshPublicBox();
          const meta=e.meta;
          const dup=manager.findDuplicate(meta);
          if (dup) {
            e.use.checked=false; e.started=true; err.textContent="";
            const existingSet=new Set(dup.trackers||[]);
            const extra=meta.private?[]:(meta.trackers||[]).filter(t=>!existingSet.has(t));
            const nodes=[line(h("strong",{},dup.name),"Already in Downloads ("+dup.state+")")];
            if (dup.private) nodes.push(h("p",{},"Private torrent: automatic tracker merging is disabled."));
            else if (extra.length) nodes.push(button("Merge "+extra.length+" new tracker"+(extra.length===1?"":"s"),async()=>{
              const count=await manager.mergeTrackers(dup,extra);
              err.textContent="Merged "+count+" tracker"+(count===1?"":"s")+" into "+dup.name+".";
            },true));
            else nodes.push(h("p",{},"No new trackers to merge."));
            box.replaceChildren(...nodes,err);
            return;
          }
          e.priorities=meta.files.map(()=>2);
          e.folder.placeholder="Use shared folder";
          const effective=h("p",{});
          e.updateEffective=()=>{
            const cat=cfg.categories.find(c=>c.name===e.category.value);
            const dest=e.folder.value.trim()?e.folder.value.trim()+" (torrent)":cat?.folder?cat.folder+" (category)":directory.value+" (default)";
            const ratioVal=e.ratio.value!==String(cfg.ratio)?e.ratio.value+" (torrent)":cat?String(cat.ratio)+" (category)":String(cfg.ratio)+" (default)";
            effective.textContent="Effective: "+dest+" · Ratio "+ratioVal+" · Down "+(Number(e.down.value)||cfg.down||"∞")+" · Up "+(Number(e.up.value)||cfg.up||"∞")+" KiB/s · Profile network rules apply.";
          };
          e.category.onchange=()=>{
            const cat=cfg.categories.find(c=>c.name===e.category.value);
            e.folder.value=cat?.folder || ""; e.ratio.value=cat?.ratio ?? cfg.ratio;
            e.updateEffective();
          };
          for (const node of [e.folder,e.ratio,e.down,e.up]) node.addEventListener("input",e.updateEffective);
          e.updateEffective();
          const details=h("details",{},h("summary",{},"Options"),field("Save folder override",e.folder),
            line(field("Category",e.category),field("Tags",e.tags)),line(field("Seed ratio (−1 unlimited)",e.ratio),
              field("Down KiB/s",e.down),field("Up KiB/s",e.up)),h("label",{},e.paused," Start paused"));
          err.textContent="";
          box.replaceChildren(line(use,h("strong",{},meta.name),meta.private?"Private":meta.hash2?(meta.id.length===64?"v2":"Hybrid"):"v1",
            button("Save .torrent",()=>write(meta.data,meta.name))),effective,fileList(meta,e.priorities),details,err);
        } catch(ex) {err.textContent=ex.message;}
      }
      if (source.startsWith("magnet:")) {
        const tracked=new URL(source).searchParams.has("tr");
        if (tracked) {
          box.append(button("Fetch from listed trackers",()=>load()));
          if (!isPrivate) box.append(h("label",{},rememberBox," Remember metadata permission for "+origin));
          if (allowed(item)) await load();
        }
        box.append(button("Allow public discovery",()=>load(true)));
        if (!e.meta) {
          const check=input("","checkbox");
          publicChecks.push({entry:e,box:check,load});
          publicBox.append(h("label",{},check," "+source.split("?")[0]+" ("+origin+")"));
          refreshPublicBox();
        }
      } else if (item.file) await load();
      else box.append(button("Read .torrent from website",()=>load()));
    }
  }
  function add() {
    const text=h("textarea",{placeholder:"Magnet links, info hashes or torrent URLs, one per line",rows:4});
    show("Add torrent",field("Links",text),line(button("Open .torrent files…",async()=>{
      const files=await pick("modeOpenMultiple","Open torrents");
      if (files.length) await review(files.map(file=>({file,origin:"local"})));
    }),button("Review links",async()=>{
      const items=text.value.trim().split(/\s+/).filter(Boolean).map(source=>({source,origin:"paste"}));
      if (items.length) await review(items);
    },true)));
  }
  function playable(name) {return /\.(mp4|webm|m4v|mov|mkv|ogv|opus|mp3|ogg|m4a|wav|flac)$/i.test(name);}
  async function play(job,file) {
    if (job.handle==null || job.paused) throw new Error("Resume the torrent before playback.");
    const url=await manager.call("stream",{id:job.handle,file:file.index});
    const tab=browser.gBrowser.addTab(url,{triggeringPrincipal:Services.scriptSecurityManager.getSystemPrincipal()});
    browser.gBrowser.selectedTab=tab;
    job.playing=true;
    tab.addEventListener("TabClose",()=>{job.playing=false;},{once:true});
  }
  async function playExternal(job,file) {
    if (job.handle==null || job.paused) throw new Error("Resume the torrent before playback.");
    if (isPrivate && !confirm("Opening private-window content in an external player may leave history in that player. Continue?")) return;
    const subs=await manager.findSubtitles(job,file);
    let subPath="";
    const skipped=subs.find(s=>s.source==="torrent" && !s.selected);
    if (skipped && confirm("A matching subtitle ("+skipped.label+") is skipped. Select it to download now?")) {
      const next=[...job.priorities];
      next[skipped.pos]=2;
      await manager.select(job,next);
    } else {
      const ready=subs.find(s=>s.selected);
      if (ready) subPath=ready.path;
    }
    if (!subPath && confirm("Load a local subtitle (.srt/.vtt) file?")) {
      const fp=Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
      fp.init(window.browsingContext,"Select subtitle",Ci.nsIFilePicker.modeOpen);
      fp.appendFilter("Subtitles","*.srt;*.vtt");
      if (await new Promise(r=>fp.open(r)) !== Ci.nsIFilePicker.returnCancel) subPath=fp.file.path;
    }
    await manager.openExternal(job,file,subPath);
  }
  function confirmDelete(job) {
    const {owned,excluded}=manager.exclusiveFiles(job);
    const list=owned.length?h("pre",{className:"zt-files"},owned.slice(0,50).join("\n")+(owned.length>50?"\n…":"")):
      h("p",{},"No files created exclusively for this torrent.");
    const note=excluded.length?h("p",{},excluded.length+" pre-existing or shared file(s) will be kept."):null;
    show("Delete files",h("p",{},"Remove "+job.name+" and permanently delete only files Zenith created exclusively for it?"),
      list,note,line(button("Delete files",async()=>{
        await manager.deleteFiles(job);
        dialog.close();
      },true),button("Cancel",()=>dialog.close())));
  }
  async function details(job,area,tab) {
    area.replaceChildren();
    if (tab==="Files") {
      const priorities=[...job.priorities];
      area.append(fileList(job,priorities,job),button("Apply priorities",()=>manager.select(job,priorities)));
    } else if (tab==="Overview") {
      area.append(h("p",{},job.root),h("p",{},[job.category,job.tags].filter(Boolean).join(" · ")),
        line(button("Move to front",()=>manager.action(job,"first")),button("Force recheck",()=>manager.action(job,"recheck")),
        button("Remove",()=>manager.action(job,"remove")),
        button("Delete files…",()=>confirmDelete(job)),
        button("Save .torrent",async()=>{
          if (!job.private || confirm("Export private tracker credentials in this file?")) await write(job.data,job.name);
        })));
    } else if (tab==="Speed") {
      area.append(h("p",{},"Uploaded "+bytes(job.uploaded)+" · Seed time "+Math.floor(job.seeded/60)+" min"),
        h("p",{},"Ratio target "+job.ratio+" · Down "+(job.down || "unlimited")+" · Up "+(job.up || "unlimited")));
    } else {
      const info=job.handle==null?{}:await manager.call("details",{id:job.handle});
      const lines=tab==="Peers" ? (info.peers||[]).map(([addr,pieces])=>addr+" · "+pieces+" pieces"):
        (info.trackers||[]).map((t,i)=>"Tracker "+(i+1)+" · "+(t.seeds??"–")+" seeds · "+t.failures+" failures");
      area.append(h("p",{},lines.join("\n") || "No reports yet"));
    }
  }
  function render(job) {
    const panel=h("div",{className:"zt-panel"});panel.hidden=true;
    const area=h("div",{});
    const status=h("span",{className:"zt-status"});
    const bar=h("progress",{max:1,"aria-label":job.name});
    const toggle=button("Pause",()=>manager.action(job,job.state==="seeding"?"stop":
      job.paused || job.error || job.finished ? "resume":"pause"));
    const controls=line(toggle);
    const media=job.files.find((f,i)=>playable(f.name)&&job.priorities[i]);
    if (media) controls.append(button("Play",()=>play(job,media)));
    controls.append(button("Open folder",()=>new FileUtils.File(job.root).launch()),
      button("More",()=>{panel.hidden=!panel.hidden;if(!panel.hidden)return details(job,area,"Overview");}));
    panel.append(line(...["Overview","Files","Trackers","Peers","Speed"].map(t=>button(t,()=>details(job,area,t)))),area);
    const row=h("article",{className:"zt-item"},line(h("strong",{title:job.name},job.name),controls),bar,status,panel);
    board.append(row);
    return {row,update(){
      const s=job.stats;
      const total=job.files.reduce((n,f,i)=>n+(job.priorities[i]?f.bytes:0),0);
      bar.value=job.done?1:Math.min(1,(s?.progress||0)/(total||1));
      status.textContent=job.error || [job.state,Math.round(bar.value*100)+"% of "+bytes(total),
        s?.live?.download_speed?.human_readable,s?.live?.upload_speed?.human_readable?"↑ "+s.live.upload_speed.human_readable:"",
        "Ratio "+(job.uploaded/(total||1)).toFixed(2)].filter(Boolean).join(" · ");
      toggle.textContent=job.state==="seeding"?"Stop seeding":job.error?"Retry":job.finished?"Seed":job.paused?"Resume":"Pause";
    }};
  }
  const watchBtn=button("Review watch folder",()=>review(manager.watchPending.splice(0)));
  watchBtn.hidden=true;
  function refresh() {
    error.textContent=manager.error || "";
    watchBtn.hidden=!manager.watchPending.length;
    if (manager.watchPending.length) watchBtn.textContent="Review watch folder ("+manager.watchPending.length+")";
    for (const [job,entry] of rows) if (!manager.jobs.includes(job)) {entry.row.remove();rows.delete(job);}
    for (const job of manager.jobs) {
      if (!rows.has(job)) rows.set(job,render(job));
      rows.get(job).update();
    }
    if (!dialog.open && manager.pending.length && !document.hidden) review(manager.pending.splice(0)).catch(report);
    scheduleFilter();
  }
  function drop(event) {
    const files=Array.from(event.dataTransfer.files).filter(f=>/\.torrent$/i.test(f.name)).map(f=>({file:f.mozFullPath,origin:"local"}));
    const sources=event.dataTransfer.getData("text/plain").split(/\s+/).filter(Boolean).map(source=>({source,origin:"drop"}));
    if (!files.length && !sources.length) return;
    event.preventDefault();
    review(files.length?files:sources).catch(report);
  }
  root.insertBefore(error,listBox);
  root.insertBefore(board,listBox);
  root.append(dialog);
  dialog.append(line(heading,button("Close",()=>dialog.close())),body,dialogError);
  dialog.onclose=refresh;
  if (api.options().enabled) {
    actions.prepend(button("Add torrent",add,true),button("Create",create),watchBtn);
    root.addEventListener("dragover",e=>e.preventDefault());
    root.addEventListener("drop",drop);
  }
  manager.listeners.add(refresh);
  manager.ready.then(refresh).catch(report);
  window.addEventListener("unload",()=>manager.listeners.delete(refresh),{once:true});
  document.addEventListener("visibilitychange",refresh);
  return {
    filter(filter,query) {
      const needle=(query||"").toLowerCase();
      let visible=0;
      for (const [job,{row}] of rows) {
        const state=job.finished?"completed":job.error?"failed":"active";
        row.hidden=!(filter==="all" || filter==="torrents" || filter===state || (filter==="seeding" && job.state==="seeding")) ||
          ![job.name,job.tags,job.category].join(" ").toLowerCase().includes(needle);
        if (!row.hidden) visible++;
      }
      board.hidden=!visible;
      root.classList.toggle("zt-only",["torrents","seeding"].includes(filter));
      return {total:rows.size,visible};
    },
    canClear:()=>manager.jobs.some(j=>j.finished),
    clear() {
      const finished=manager.jobs.filter(j=>j.finished);
      if (finished.length && !confirm("Clear "+finished.length+" finished torrent entries and resume records? Saved files will stay.")) return false;
      for (const j of finished) manager.action(j,"remove").catch(report);
      return true;
    }
  };
};
