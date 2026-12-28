import {manager, options, protect} from "resource://zenith/downloads/ZenithTorrents.sys.mjs";

function element(name,attrs,...children) {
  const el=document.createElementNS("http://www.w3.org/1999/xhtml",name);
  for (const [k,v] of Object.entries(attrs)) el.setAttribute(k,v);
  el.append(...children);
  return el;
}

export class ZenithSettingsTorrents {
  init() {
    const pane=document.getElementById("zenith-settings-pane-torrents");
    const values=options(), fields=new Map();
    let card;
    const section=title=>{
      card=element("div",{class:"zenith-settings-card"});
      pane.append(element("div",{class:"zenith-settings-group"},element("h2",{},title),card));
    };
    const add=(key,title,hint="",min=0,max=2147483)=>{
      const value=values[key];
      const type=typeof value==="boolean"?"checkbox":typeof value==="number"?"number":key==="proxy"?"password":"text";
      const input=element("input",{type,id:"zenith-torrent-"+key});
      if (type==="checkbox") input.checked=value;
      else if (type==="number") Object.assign(input,{min,max,step:key==="ratio"?"any":1,value});
      else if (key==="proxy") input.placeholder=value?"Saved · leave blank to keep":"socks5h://host:port";
      else input.value=value;
      fields.set(key,input);
      card.append(element("label",{class:"zenith-settings-row"},
        element("span",{class:"zenith-settings-row-text"},
          element("span",{class:"zenith-settings-row-title"},title),
          element("span",{class:"zenith-settings-row-desc"},hint)),input));
    };
    section("Basics");
    add("enabled","Download torrents in Zenith","Review files before downloading.");
    add("folder","Torrent destination","Leave blank to use the browser download folder.");
    add("notify","Notify on completion or errors");
    section("Network");
    add("proxy","Proxy URL","SOCKS5 or HTTP CONNECT. Include credentials in the URL if needed. Type off to clear.");
    add("interface","Network interface","Use the Windows adapter name. Leave blank for the default route.");
    add("port","Listening port","0 selects a free port.",0,65535);
    add("dht","Distributed hash table (DHT)");
    add("pex","Peer exchange");
    add("local","Local peer discovery");
    add("upnp","Allow automatic router port mapping");
    add("down","Download limit (KiB/s)","0 means unlimited.");
    add("up","Upload limit (KiB/s)","0 means unlimited.");
    section("Queue and seeding");
    add("slots","Active downloads","",1,100);
    add("seeds","Active seeds","",1,100);
    add("ratio","Seed ratio","0 stops at completion. −1 disables the ratio limit.",-1,1000);
    add("minutes","Seed time (minutes)","0 disables the timer. The first limit reached stops seeding.");
    section("Streaming");
    add("external","External player","Full path to a media player executable.");
    section("Automation");
    add("watch","Watch folder","Only new .torrent files in this folder. Existing files require review.");
    add("auto","Start new arrivals automatically","Enabling this allows peer connections and downloads without review.");
    const rules=element("textarea",{rows:3,"aria-label":"Schedule",placeholder:"1,2,3,4,5 09:00 17:00 limits 512 64"});
    rules.value=values.rules.map(r=>[r.days.join(","),r.start,r.end,r.mode,r.down,r.up].join(" ")).join("\n");
    const cats=element("textarea",{rows:3,"aria-label":"Categories",placeholder:"Movies | D:\\Movies | 1"});
    cats.value=values.categories.map(c=>[c.name,c.folder,c.ratio].join(" | ")).join("\n");
    card.append(element("label",{class:"zenith-settings-row"},"Weekly hours (Sun 0–Sat 6), start, end, pause / seed / limits, down and up KiB/s",rules),
      element("label",{class:"zenith-settings-row"},"Categories · name | folder | ratio",cats));
    const save=element("button",{class:"zenith-settings-button"},"Save torrent settings");
    const status=element("span",{role:"status"});
    pane.append(save,status);
    const lines=node=>node.value.trim().split(/\n/).filter(Boolean);
    save.onclick=async()=>{
      try {
        const prev=options();
        const cfg={...prev};
        for (const [key,el] of fields) {
          if (!el.reportValidity()) return;
          if (key==="proxy") {
            if (el.value==="off") cfg.proxy="";
            else if (el.value) {
              const url=new URL(el.value);
              if (!["socks5:","socks5h:","http:"].includes(url.protocol) || !url.hostname) throw new Error("Invalid proxy");
              cfg.proxy=await protect(el.value);
            }
          } else cfg[key]=el.type==="checkbox"?el.checked:el.type==="number"?el.valueAsNumber:el.value.trim();
        }
        cfg.rules=lines(rules).map(line=>{
          const [days,start,end,mode,down="0",up="0"]=line.trim().split(/\s+/);
          const time=/^([01]\d|2[0-3]):[0-5]\d$/;
          if (!/^[0-6](,[0-6])*$/.test(days)||!time.test(start)||!time.test(end)||end<=start||
            !["limits","pause","seed"].includes(mode)||![down,up].every(n=>/^\d+$/.test(n)&&+n<=2147483)) throw new Error("Invalid schedule row");
          return {days:days.split(",").map(Number),start,end,mode,down:+down,up:+up};
        });
        cfg.categories=lines(cats).map(line=>{
          const [name,folder,ratio]=line.split("|").map(s=>s.trim());
          if (!name || !Number.isFinite(+ratio) || +ratio < -1) throw new Error("Invalid category");
          return {name,folder,ratio:+ratio};
        });
        Services.prefs.setStringPref("zenith.torrents.options",JSON.stringify(cfg));
        Services.prefs.setBoolPref("zenith.torrents.enabled",cfg.enabled);
        const store=manager(false);
        const changedCats=cfg.categories.filter(next=>{
          const old=prev.categories.find(c=>c.name===next.name);
          return old && (old.folder!==next.folder || old.ratio!==next.ratio);
        });
        for (const cat of changedCats) {
          const affected=store.jobs.filter(j=>j.category===cat.name);
          if (!affected.length) continue;
          const names=affected.slice(0,10).map(j=>"• "+j.name).join("\n");
          const msg=`Category "${cat.name}" changed. Apply new rules to ${affected.length} existing torrent(s)?\n${names}\n\nNote: already-started jobs keep their current folder on disk.`;
          if (Services.prompt.confirm(window,"Zenith Torrents",msg)) {
            await store.applyCategory(cat.name,cat.folder,cat.ratio);
          }
        }
        fields.get("proxy").value="";
        status.textContent=" Saved";
      } catch(e) {status.textContent=e.message;}
    };
  }
}
