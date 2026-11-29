"""Windows staged release benchmark. Requires Python 3.11+ and psutil. No CDP or global input.
From repo root: python -B apps/desktop/scripts/measure-visited.py
One JSON per attempted run in a new results directory; an invalid run aborts the sequence.
"""
import argparse, ctypes as C, hashlib, json, os, platform, secrets, shutil, socketserver, subprocess, tempfile, threading, time
from ctypes import wintypes as W
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import psutil

BASE = Path(__file__).resolve().parents[1]
EXE = BASE / 'src-tauri/target/release/zenith.exe'
HTML = Path(__file__).with_suffix('.html').read_text(encoding='utf-8')
CLOCK = time.monotonic

def wait(fn, what, seconds=12, tick=.015):
    end = CLOCK() + seconds
    while CLOCK() < end:
        value = fn()
        if value: return value
        time.sleep(tick)
    raise RuntimeError('Timed out: ' + what)

def fingerprint():
    manifest = json.loads((EXE.parent / 'runtime-manifest.json').read_text(encoding='utf-8-sig'))
    actual = {}
    for name, expected in manifest['files'].items():
        with (EXE.parent / name).open('rb') as f: actual[name] = hashlib.file_digest(f, 'sha256').hexdigest()
        if actual[name] != expected: raise RuntimeError('Staged manifest mismatch: ' + name)
    return {k: manifest[k] for k in ('version','cefVersion')} | {'sha256': {k:actual[k] for k in ('zenith.exe','zenith.dll','libcef.dll','ui/index.html')}}

# Separate loopback IPs are distinct schemeful sites, not just different ports. Bind only
# these exact addresses. A fresh unguessable path and document challenge scope each run.
class Fixture:
    def __init__(self, clip):
        self.cv = threading.Condition(); self.epoch = ''; self.replies = {}; self.done = False
        self.urls = []; self.servers = []; self.path = '/' + secrets.token_urlsafe(16) + '/'; self.clip = clip
    def start(self):
        fx = self
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_): pass
            def reply(self, body, mime, status=200):
                self.send_response(status); self.send_header('Content-Type', mime)
                self.send_header('Cache-Control','no-store'); self.send_header('Content-Length',str(len(body)))
                self.end_headers(); self.wfile.write(body)
            def do_GET(self):
                if self.path == fx.path: self.reply(HTML.replace('TAB',str(self.server.tab)).encode(), 'text/html; charset=utf-8')
                elif self.path == fx.path + 'clip.webm': self.reply(fx.clip,'video/webm')
                elif self.path == fx.path + 'probe':
                    self.send_response(200); self.send_header('Content-Type','text/event-stream'); self.end_headers()
                    last = ''
                    try:
                        while not fx.done:
                            with fx.cv: fx.cv.wait_for(lambda: fx.epoch != last or fx.done, 8); last = fx.epoch
                            if fx.done: break
                            self.wfile.write((f'data: {last}\n\n' if last else ': keepalive\n\n').encode()); self.wfile.flush()
                    except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError): pass
                else: self.send_error(404)
            def do_POST(self):
                size = int(self.headers.get('Content-Length','0'))
                if self.path != fx.path + 'proof' or not 0 < size < 2048: return self.send_error(404)
                proof = json.loads(self.rfile.read(size))
                with fx.cv:
                    if proof.get('epoch') == fx.epoch and proof.get('id') == self.server.tab:
                        fx.replies[self.server.tab] = proof; fx.cv.notify_all()
                self.reply(b'', 'text/plain',204)
        class LoopbackServer(ThreadingHTTPServer):
            # Avoid reverse-DNS lookups for 127/8 on corporate and offline networks.
            def server_bind(self):
                socketserver.TCPServer.server_bind(self)
                self.server_name,self.server_port = self.socket.getsockname()
        for i in range(1,16):
            ip = '127.0.0.' + str(i); s = LoopbackServer((ip,0), Handler); s.tab = i
            self.servers.append(s); self.urls.append(f'http://{ip}:{s.server_port}{self.path}')
            threading.Thread(target=s.serve_forever, kwargs={'poll_interval':.05}, daemon=True).start()
    def close(self):
        with self.cv: self.done = True; self.cv.notify_all()
        for s in self.servers: s.shutdown(); s.server_close()
    def probe(self):
        with self.cv:
            self.epoch = secrets.token_hex(8); self.replies = {}; self.cv.notify_all()
            if not self.cv.wait_for(lambda: len(self.replies) == 15, 18):
                raise RuntimeError(f'Missing live documents: {sorted(set(range(1,16)) - self.replies.keys())}')
            rows = self.replies.copy()
        for i,p in rows.items():
            if p['ready'] != 'complete' or p['title'] != f'Zenith fixture {i}' or p['error'] or not p['stamp']:
                raise RuntimeError(f'Incomplete or errored page: {p}')
        if rows[1].get('draft') != 'Unsaved fixture draft (not submitted)' or not rows[2].get('playing') or not rows[2]['frames']:
            raise RuntimeError(f'Draft or playback failed: {rows[1]}, {rows[2]}')
        if rows[3].get('connection') != 'connected' or rows[3].get('track') != 'live' or not rows[3]['packets']:
            raise RuntimeError(f'Loopback call not carrying video: {rows[3]}')
        return rows

u = C.windll.user32

u.FindWindowExW.argtypes = [W.HWND,W.HWND,W.LPCWSTR,W.LPCWSTR]; u.FindWindowExW.restype = W.HWND
u.PostMessageW.argtypes = [W.HWND,W.UINT,W.WPARAM,W.LPARAM]
def owner(h):
    pid = W.DWORD(); u.GetWindowThreadProcessId(h,C.byref(pid)); return pid.value
def main_window(pid):
    h = None
    while h := u.FindWindowExW(None,h,'ZenithBrowserWindow',None):
        if owner(h) == pid: return h
    return None
def containers(window):
    h = None; result = []
    while h := u.FindWindowExW(window,h,'ZenithTabContainer',None): result.append(h)
    return result
def key(window, root, f):
    if not root.is_running() or owner(window) != root.pid: raise RuntimeError('Owned window no longer available')
    if not u.PostMessageW(window,0x100,0x6f+f,1): raise OSError('PostMessage failed')
    u.PostMessageW(window,0x101,0x6f+f,0xc0000001)
def active(profile, urls):
    try:
        doc = json.loads((profile/'roaming/session.json').read_text(encoding='utf-8')); space = next(s for s in doc['spaces'] if s['id'] == doc['activeSpaceId'])
        url = next(t['url'] for t in doc['tabs'] if t['id'] == space['activeTabId']); return urls.index(url)+1
    except (FileNotFoundError,PermissionError,ValueError,StopIteration,KeyError): return None

def memory(root, owned):
    rows = []; roles = {}; total = [0,0]
    for p in [root, *root.children(recursive=True)]:
        if not p.is_running(): raise RuntimeError('Process exited during snapshot')
        owned.add(p); m = p.memory_info(); args = p.cmdline() if p != root else []
        role = next((a[7:] for a in args if a.startswith('--type=')), 'zenith+browser' if p == root else p.name())
        data = roles.setdefault(role,[0,0,0]); data[0] += 1; data[1] += m.private; data[2] += m.wset
        total[0] += m.private; total[1] += m.wset
        rows.append([p.pid,role,m.private,m.wset])
    if len(rows) < 2 or 'renderer' not in roles: raise RuntimeError('Incomplete CEF process tree')
    return {'utc':datetime.now(timezone.utc).isoformat(), 'hostLoadPct':psutil.virtual_memory().percent,
            'processes':len(rows),'privateBytes':total[0],'workingSetBytes':total[1], 'roles':roles, 'pids':rows}

def run(number, soak, clip, record):
    fx = Fixture(clip); root = window = None; owned = set()
    with tempfile.TemporaryDirectory(prefix='zenith-15-visited-',ignore_cleanup_errors=False) as tmp:
        profile = Path(tmp); roaming = profile/'roaming'; roaming.mkdir()
        settings = {'onboarded':True,'autoUpdate':False,'filterListsUpdated':int(time.time()*1000), 'extensionUpdates':False,
                    'sleepMinutes':0,'suspendHidden':False,'newTabsAtTop':False,'notesGlobalShortcut':False,
                    'shortcuts':{k:[f'F{n}'] for n,k in enumerate(['selectTab1','selectTab2','selectTab3','nextTab','closeTab'],13)}}
        (roaming/'settings.json').write_text(json.dumps(settings),encoding='utf-8')
        marker = profile/'local/CEF/v1/.migrated-v1'; marker.parent.mkdir(parents=True)
        marker.write_text(json.dumps({'migratedAt':0,'engine':'cef-v1','fromLegacy':False,'noticeSeen':True}))
        try:
            fx.start()
            # Restore initially cold entries; explicit selection must create and load each page.
            tabs = [{'id':f't{i}','url':url,'title':'','spaceId':'s1'} for i,url in enumerate(fx.urls,1)]
            space = {'id':'s1','name':'Home','icon':'H','color':'#8b7cf6','pinnedIds':[],
                     'tabIds':[t['id'] for t in tabs],'activeTabId':'t15'}
            (roaming/'session.json').write_text(json.dumps({'v':1,'activeSpaceId':'s1','spaces':[space],'tabs':tabs}))
            env = os.environ.copy(); env.pop('ZENITH_REMOTE_DEBUG_PORT',None); env.pop('ZENITH_UPDATE_ENDPOINT',None)
            env.update(ZENITH_PROFILE_DIR=tmp,ZENITH_PERF='1'); record['hostBeforeLoadPct'] = psutil.virtual_memory().percent
            root = psutil.Popen([str(EXE)],env=env, cwd=EXE.parent, stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            window = wait(lambda: main_window(root.pid),'isolated window (exit='+str(root.poll())+')',30)
            wait((profile/'local/perf.json').exists,'ui_ready'); record['startupMs'] = json.loads((profile/'local/perf.json').read_text())['startupMs']
            wait(lambda: 'Zenith fixture 15' in (roaming/'session.json').read_text(encoding='utf-8'),'restored page 15 loaded',30)
            hmap = {}; visited = []
            for i in range(1,16):
                def selected(): return active(profile,fx.urls) == i and f'\"Zenith fixture {i}\"' in (roaming/'session.json').read_text(encoding='utf-8')
                for attempt in range(4):
                    if active(profile,fx.urls) != i: key(window,root,13 if i == 1 else 16)
                    try: wait(selected, f'loaded tab {i} in app session',4); break
                    except RuntimeError:
                        if attempt == 3: raise
                hs = [h for h in containers(window) if u.IsWindowVisible(h)]
                if len(hs) != 1 or hs[0] in hmap.values(): raise RuntimeError(f'Ambiguous visible container on tab {i}: {hs}')
                hmap[i] = hs[0]; visited.append(i)
            record['visited'] = visited; print(f'run {number}: all 15 fixture selections verified',flush=True)
            hot_ms = record['switchMs'] = []
            def rotate(i):
                if u.IsWindowVisible(hmap[i]): return  # never time a no-op
                t = CLOCK()
                for attempt in range(4):
                    key(window,root,12+i)  # absolute selection is idempotent
                    try: wait(lambda: u.IsWindowVisible(hmap[i]),f'hot tab {i} shown',1,.002); break
                    except RuntimeError:
                        if attempt == 3: raise
                hot_ms.append(round(1000*(CLOCK()-t),2))
            start = CLOCK(); stamps = None; latest = None
            def sample(label):
                nonlocal stamps, latest
                checks = fx.probe(); new_stamps = {i:p['stamp'] for i,p in checks.items()}
                if stamps is not None and stamps != new_stamps: raise RuntimeError('Document was recreated between samples')
                if latest and (checks[2]['frames'] <= latest[2]['frames'] or checks[3]['packets'] <= latest[3]['packets']):
                    raise RuntimeError('Media frames or RTP packets stopped advancing')
                stamps = new_stamps; latest = checks
                snap = memory(root,owned); snap.update(ageS=round(CLOCK()-start,2),documents=len(checks),
                    videoFrames=checks[2]['frames'],receivedRtpPackets=checks[3]['packets'],draftIntact=True)
                record[label] = snap
                print(f"run {number} {label}: 15 confirmed; private {snap['privateBytes']/2**20:.1f} MiB; WS {snap['workingSetBytes']/2**20:.1f} MiB",flush=True)
            for i in (1,2,3): rotate(i); time.sleep(1)
            sample('visitedCheck'); time.sleep(12)
            for i in (1,2,3): rotate(i); time.sleep(.25)
            sample('settled')
            if soak:
                i = 0
                while CLOCK()-start < 600:
                    time.sleep(min(10,max(0,600-(CLOCK()-start)))); rotate(1+i%3); i+=1
                sample('tenMinute')
            # Leave a live one-tab window to measure reclamation, not process exit.
            def saved_tabs():
                return json.loads((roaming/'session.json').read_text(encoding='utf-8'))['tabs']
            try:
                for remaining in range(14,0,-1):
                    for attempt in range(3):
                        key(window,root,17)
                        try: wait(lambda: len(saved_tabs()) == remaining,'session after close',3); break
                        except RuntimeError:
                            if attempt == 2 or len(saved_tabs()) != remaining+1: raise
                time.sleep(12); tabs = saved_tabs()
                if len(tabs) != 1: raise RuntimeError('After-close is not a one-tab session')
                record['afterCloseToOne'] = memory(root,owned) | {'remainingTitle':tabs[0]['title']}
            except (RuntimeError, OSError, ValueError) as e:
                record['afterCloseError'] = repr(e); record['afterCloseCount'] = len(saved_tabs())
        except Exception:
            if (roaming/'session.json').exists():
                session = json.loads((roaming/'session.json').read_text(encoding='utf-8')); record['failureSession'] = {
                    'activePage':active(profile,fx.urls),'titles':[t['title'] for t in session['tabs']]}
            raise
        finally:
            if root:
                if root.is_running():
                    owned.update(root.children(recursive=True)); owned.add(root)
                    if window and owner(window)==root.pid: u.PostMessageW(window,0x10,0,0)
                _, left = psutil.wait_procs(owned,timeout=4)
                for p in left:
                    if p.is_running(): p.kill()  # psutil checks PID + creation time; no name-wide kills
                _, left = psutil.wait_procs(left,timeout=5)
                if left: raise RuntimeError('Owned processes survived cleanup')
            fx.close()

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__); parser.add_argument('--runs',type=int,default=5)
    parser.add_argument('--soak-run',type=int,default=1)
    # The installer no longer bundles media-tools/, so ffmpeg comes from the flag or PATH.
    parser.add_argument('--ffmpeg',default=shutil.which('ffmpeg')); args = parser.parse_args()
    if not args.ffmpeg: parser.error('ffmpeg not found on PATH; pass --ffmpeg <path to ffmpeg.exe>')
    binary = fingerprint(); out = BASE/'measurements'/datetime.now(timezone.utc).strftime('visited-15-%Y%m%dT%H%M%SZ'); out.mkdir()
    print('writing',out,flush=True)
    ffmpeg = args.ffmpeg
    clip = subprocess.check_output([str(ffmpeg),'-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc2=s=320x180:r=12',
        '-t','6','-an','-threads','1','-c:v','libvpx','-b:v','180k','-f','webm','pipe:1'])
    for n in range(1,args.runs+1):
        result = {'run':n,'binary':binary,'os':platform.platform(),'hostPhysicalBytes':psutil.virtual_memory().total,
                  'roleColumns':['processCount','privateBytes','workingSetBytes'],'pidColumns':['pid','role','privateBytes','workingSetBytes']}
        try: run(n,n == args.soak_run,clip,result); result['status'] = 'ok'
        except Exception as e: result.update(status='failed',error=repr(e)); raise
        finally:
            # One key per line; keep raw per-PID records without hundreds of scalar-only lines.
            text = ',\n'.join('  '+json.dumps(k)+': '+json.dumps(v) for k,v in result.items())
            (out/f'run-{n}.json').write_text('{\n'+text+'\n}\n',encoding='utf-8')
