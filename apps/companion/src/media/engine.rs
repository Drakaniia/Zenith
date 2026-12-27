//! Native download execution engine: HLS VOD & live recording (with AES-128 decryption),
//! DASH segment/single-file download, ranged direct downloads, native MP4/fMP4 merging,
//! and FFmpeg remux / audio extraction (M4A, MP3, Opus).

use std::collections::{HashMap, VecDeque};
use std::ffi::OsStr;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::crypto;
use super::dash::{self, SegRef, Segments};
use super::hls::{self, Playlist};
use super::http::{self, Client};
use super::mp4;
use super::naming::sanitize_stem;
use super::probe::{self, CachedSpec};
use super::ranged;
use super::subtitles::{self, SavedSubtitle, SubtitleInput};
use super::tools;
use super::ytdlp::{self, AudioFormat, PROTECTED_MSG};

const DEFAULT_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:136.0) Gecko/20100101 Firefox/136.0";
const RETRIES: usize = 3;
const PARALLEL_SEGMENTS: usize = 4;

pub const CTL_RUN: u8 = 0;
pub const CTL_STOP: u8 = 1; // Stop live recording and save captured data
pub const CTL_CANCEL: u8 = 2;
pub const CTL_PAUSE: u8 = 3;

#[derive(Clone)]
pub struct JobControl {
    pub state: Arc<AtomicU8>,
}

impl JobControl {
    pub fn new() -> Self {
        Self { state: Arc::new(AtomicU8::new(CTL_RUN)) }
    }

    pub fn get(&self) -> u8 {
        self.state.load(Ordering::Relaxed)
    }

    pub fn is_canceled(&self) -> bool {
        self.get() == CTL_CANCEL
    }

    pub fn is_paused(&self) -> bool {
        self.get() == CTL_PAUSE
    }

    pub fn is_halted(&self) -> bool {
        matches!(self.get(), CTL_CANCEL | CTL_PAUSE)
    }

    pub fn should_stop_live(&self) -> bool {
        self.get() != CTL_RUN
    }

    fn halt_reason(&self) -> &'static str {
        if self.is_paused() { "paused" } else { "canceled" }
    }
}

#[derive(Clone)]
pub struct ProgressSink {
    pub downloaded: Arc<AtomicU64>,
    pub total: Arc<AtomicU64>,
    pub recorded_ms: Arc<AtomicU64>,
    pub stage: Arc<Mutex<String>>,
    pub on_tick: Arc<dyn Fn() + Send + Sync>,
}

impl ProgressSink {
    pub fn set_stage(&self, s: &str) {
        let changed = match self.stage.lock() {
            Ok(mut g) if *g != s => {
                *g = s.to_string();
                true
            }
            _ => false,
        };
        if changed {
            (self.on_tick)();
        }
    }

    pub fn add_bytes(&self, n: u64) {
        self.downloaded.fetch_add(n, Ordering::Relaxed);
        (self.on_tick)();
    }

    pub fn set_totals(&self, done: u64, total: u64) {
        self.downloaded.store(done, Ordering::Relaxed);
        if total > 0 {
            self.total.store(total, Ordering::Relaxed);
        }
        (self.on_tick)();
    }
}

#[derive(Clone)]
pub enum TrackSource {
    Hls(String),
    Segments { init: Option<SegRef>, media: Vec<SegRef>, ext: String },
    File { url: String, ext: String },
}

struct TrackOut {
    path: PathBuf,
    ext: String,
    mp4: bool,
}

#[derive(Clone)]
struct SegItem {
    seg: SegRef,
    key: Option<hls::Key>,
    sequence: u64,
}

struct WorkDir {
    path: PathBuf,
    cleanup_always: bool,
    keep_on_exit: bool,
}

impl WorkDir {
    fn create(staging_dir: Option<&Path>) -> Result<Self, String> {
        if let Some(dir) = staging_dir {
            fs::create_dir_all(dir).map_err(|e| e.to_string())?;
            return Ok(Self { path: dir.to_path_buf(), cleanup_always: false, keep_on_exit: true });
        }
        let mut rnd = [0u8; 8];
        let _ = getrandom::getrandom(&mut rnd);
        let dir = std::env::temp_dir().join(format!("zenith-dl-{:x}", u64::from_ne_bytes(rnd)));
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        Ok(Self { path: dir, cleanup_always: true, keep_on_exit: false })
    }

    fn path(&self) -> &Path {
        &self.path
    }

    fn finish(mut self) {
        self.keep_on_exit = false;
    }
}

impl Drop for WorkDir {
    fn drop(&mut self) {
        if self.cleanup_always || !self.keep_on_exit {
            let _ = fs::remove_dir_all(&self.path);
        }
    }
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct DownloadPlan {
    pub url: String,
    pub probe_id: Option<String>,
    pub variant_id: Option<String>,
    pub audio_id: Option<String>,
    pub output_format: Option<String>,
    pub title: String,
    pub referer: Option<String>,
    #[serde(skip_serializing)]
    pub cookies: Option<String>,
    pub user_agent: Option<String>,
    pub output_dir: PathBuf,
    pub force_ytdlp: bool,
    #[serde(default)]
    pub subtitles: Vec<SubtitleInput>,
    #[serde(default)]
    pub staging_dir: Option<PathBuf>,
}

pub struct DownloadOutcome {
    pub output_path: PathBuf,
    pub note: String,
    pub is_live: bool,
}

fn unique_dest(dir: &Path, stem: &str, ext: &str) -> Result<PathBuf, String> {
    fs::create_dir_all(dir).map_err(|e| format!("Cannot create download folder: {e}"))?;
    let clean = sanitize_stem(stem);
    let clean_ext = ext.trim_start_matches('.').to_ascii_lowercase();
    let clean_ext = if clean_ext.is_empty() { "mp4" } else { clean_ext.as_str() };
    for n in 0u32..1000 {
        let name = if n == 0 {
            format!("{clean}.{clean_ext}")
        } else {
            format!("{clean} ({n}).{clean_ext}")
        };
        let p = dir.join(name);
        if !p.exists() {
            return Ok(p);
        }
    }
    Err("Too many files with the same name in download folder".into())
}

fn move_into_place(src: &Path, dir: &Path, stem: &str, ext: &str) -> Result<PathBuf, String> {
    let dest = unique_dest(dir, stem, ext)?;
    if fs::rename(src, &dest).is_err() {
        fs::copy(src, &dest).map_err(|e| format!("Failed saving file: {e}"))?;
        let _ = fs::remove_file(src);
    }
    Ok(dest)
}

fn resolve_tracks(spec: &CachedSpec, variant_id: Option<&str>, audio_id: Option<&str>) -> Result<(Vec<TrackSource>, bool, bool), String> {
    match spec {
        CachedSpec::HlsMaster { master, .. } => {
            if master.encrypted {
                return Err(PROTECTED_MSG.into());
            }
            let idx = variant_id
                .and_then(|id| id.strip_prefix('v'))
                .and_then(|s| s.parse::<usize>().ok())
                .filter(|&i| i < master.variants.len())
                .unwrap_or_else(|| {
                    master
                        .variants
                        .iter()
                        .enumerate()
                        .max_by_key(|(_, v)| (!v.audio_only(), v.resolution.map(|r| r.1).unwrap_or(0), v.bandwidth))
                        .map(|(i, _)| i)
                        .unwrap_or(0)
                });
            let v = master.variants.get(idx).ok_or_else(|| "Playlist has no variants".to_string())?;
            let mut tracks = vec![TrackSource::Hls(v.uri.clone())];
            if !v.audio_only() {
                let picked_audio = audio_id
                    .and_then(|id| id.strip_prefix('a'))
                    .and_then(|s| s.parse::<usize>().ok())
                    .and_then(|i| master.renditions.get(i))
                    .and_then(|r| r.uri.as_deref())
                    .or_else(|| master.default_audio(v).and_then(|r| r.uri.as_deref()));
                if let Some(a_uri) = picked_audio {
                    tracks.push(TrackSource::Hls(a_uri.to_string()));
                }
            }
            Ok((tracks, v.audio_only(), false))
        }
        CachedSpec::HlsMedia { final_url, playlist, .. } => {
            if playlist.encrypted {
                return Err(PROTECTED_MSG.into());
            }
            let audio_only = matches!(playlist.container(), "aac" | "mp3");
            Ok((vec![TrackSource::Hls(final_url.clone())], audio_only, playlist.live()))
        }
        CachedSpec::Dash { mpd, .. } => {
            if mpd.dynamic {
                return Err("Live DASH streams cannot be recorded.".into());
            }
            let reps = &mpd.representations;
            let idx = variant_id
                .and_then(|id| id.strip_prefix('r'))
                .and_then(|s| s.parse::<usize>().ok())
                .filter(|&i| i < reps.len() && !reps[i].protected)
                .or_else(|| {
                    reps.iter()
                        .enumerate()
                        .filter(|(_, r)| r.kind == dash::Kind::Video && !r.protected)
                        .max_by_key(|(_, r)| (r.height.unwrap_or(0), r.bandwidth))
                        .map(|(i, _)| i)
                })
                .ok_or_else(|| "No downloadable DASH stream found".to_string())?;
            let main_rep = &reps[idx];
            let rep_to_source = |r: &dash::Representation| -> TrackSource {
                match &r.segments {
                    Segments::Single(u) => TrackSource::File { url: u.clone(), ext: r.container().into() },
                    Segments::List { init, media } => TrackSource::Segments {
                        init: init.clone(),
                        media: media.clone(),
                        ext: r.container().into(),
                    },
                }
            };
            let mut tracks = vec![rep_to_source(main_rep)];
            let audio_only = main_rep.kind == dash::Kind::Audio;
            if !audio_only {
                let aud_idx = audio_id
                    .and_then(|id| id.strip_prefix('r'))
                    .and_then(|s| s.parse::<usize>().ok())
                    .filter(|&i| i < reps.len() && reps[i].kind == dash::Kind::Audio && !reps[i].protected)
                    .or_else(|| {
                        reps.iter()
                            .enumerate()
                            .filter(|(_, r)| r.kind == dash::Kind::Audio && !r.protected)
                            .max_by_key(|(_, r)| r.bandwidth)
                            .map(|(i, _)| i)
                    });
                if let Some(ai) = aud_idx {
                    tracks.push(rep_to_source(&reps[ai]));
                }
            }
            Ok((tracks, audio_only, false))
        }
        CachedSpec::Direct { final_url, item } => {
            Ok((vec![TrackSource::File { url: final_url.clone(), ext: item.ext.clone() }], item.audio_only, false))
        }
        CachedSpec::Ytdlp { .. } => Err("ytdlp".into()),
    }
}

/// Executes a complete download plan (native HLS/DASH/Direct or `yt-dlp`) and returns the saved path.
pub fn execute_plan(plan: &DownloadPlan, ctl: &JobControl, sink: &ProgressSink) -> Result<DownloadOutcome, String> {
    let audio_fmt = AudioFormat::parse(plan.output_format.as_deref());
    let ffmpeg = tools::find_ffmpeg();

    let cached = plan.probe_id.as_deref().and_then(probe::get_cached);
    let use_ytdlp = plan.force_ytdlp
        || matches!(cached, Some(CachedSpec::Ytdlp { .. }))
        || plan.variant_id.as_deref().is_some_and(|v| v.starts_with("yt:"));

    if use_ytdlp {
        let yt = tools::find_ytdlp().ok_or_else(|| "yt-dlp is not installed on this machine.".to_string())?;
        let (path, note) = ytdlp::run_download(
            &yt,
            ffmpeg.as_deref(),
            &plan.output_dir,
            &plan.url,
            Some(&plan.title),
            plan.referer.as_deref(),
            plan.cookies.as_deref(),
            plan.user_agent.as_deref(),
            plan.variant_id.as_deref(),
            plan.audio_id.as_deref(),
            audio_fmt,
            &|| ctl.is_halted(),
            &|done, total, _speed, stage| {
                sink.set_stage(stage);
                sink.set_totals(done, total);
            },
        )?;
        return Ok(DownloadOutcome { output_path: path, note, is_live: false });
    }

    // Ensure we have a native spec; if none cached, probe natively now.
    let spec = match cached {
        Some(s) => s,
        None => {
            sink.set_stage("Inspecting stream...");
            let res = probe::probe_url(
                &plan.url,
                Some(&plan.title),
                plan.referer.as_deref(),
                plan.cookies.as_deref(),
                plan.user_agent.as_deref(),
                false,
            )?;
            if res.engine == "ytdlp" {
                let yt = tools::find_ytdlp().ok_or_else(|| "yt-dlp is not installed.".to_string())?;
                let (path, note) = ytdlp::run_download(
                    &yt,
                    ffmpeg.as_deref(),
                    &plan.output_dir,
                    &plan.url,
                    Some(&plan.title),
                    plan.referer.as_deref(),
                    plan.cookies.as_deref(),
                    plan.user_agent.as_deref(),
                    plan.variant_id.as_deref(),
                    plan.audio_id.as_deref(),
                    audio_fmt,
                    &|| ctl.is_halted(),
                    &|done, total, _speed, stage| {
                        sink.set_stage(stage);
                        sink.set_totals(done, total);
                    },
                )?;
                return Ok(DownloadOutcome { output_path: path, note, is_live: false });
            }
            probe::get_cached(&res.probe_id).ok_or_else(|| {
                if !res.hint.is_empty() { res.hint } else { "No downloadable stream found.".into() }
            })?
        }
    };

    let (mut tracks, mut source_is_audio, mut is_live) =
        resolve_tracks(&spec, plan.variant_id.as_deref(), plan.audio_id.as_deref())?;

    // If user chose audio-only output and we have a dedicated audio track, download only the audio track!
    if audio_fmt.is_some() && tracks.len() == 2 {
        tracks.remove(0);
        source_is_audio = true;
    }

    let work = WorkDir::create(plan.staging_dir.as_deref())?;
    let ua = plan.user_agent.as_deref().filter(|s| !s.trim().is_empty()).unwrap_or(DEFAULT_UA);
    let client = Client::with_policy(ua, Box::new(|_| true)).map_err(|e| e.to_string())?;
    let hdrs = probe::build_headers(plan.referer.as_deref(), plan.cookies.as_deref());
    let hfn = move |_: &str| hdrs.clone();
    let key_cache: Mutex<HashMap<String, [u8; 16]>> = Mutex::default();

    // Clear stale partial chunks only if the requested quality/format changed.
    let sig = format!(
        "{}|{}|{}|{}",
        plan.url,
        plan.variant_id.as_deref().unwrap_or(""),
        plan.audio_id.as_deref().unwrap_or(""),
        plan.output_format.as_deref().unwrap_or("")
    );
    let sig_path = work.path().join("sig.txt");
    if fs::read_to_string(&sig_path).ok().as_deref() != Some(sig.as_str()) {
        for name in ["t0", "t1", "subs", "video.part", "track0.part", "track1.part"] {
            let p = work.path().join(name);
            if p.is_dir() {
                let _ = fs::remove_dir_all(&p);
            } else {
                let _ = fs::remove_file(&p);
            }
        }
        let _ = fs::write(&sig_path, &sig);
    }

    sink.set_totals(0, 0);
    sink.set_stage("Downloading");
    let mut outputs: Vec<TrackOut> = Vec::with_capacity(tracks.len());

    // Download tracks (video + optional audio).
    for (idx, src) in tracks.into_iter().enumerate() {
        if ctl.is_halted() {
            return Err(ctl.halt_reason().into());
        }
        let part_path = work.path().join(format!("track{idx}.part"));
        let out = match src {
            TrackSource::File { url, ext } => {
                download_file(&client, &hfn, &url, work.path(), &part_path, &ext, ctl, sink)?
            }
            TrackSource::Segments { init, media, ext } => {
                let init_item = init.map(|seg| SegItem { seg, key: None, sequence: 0 });
                let seg_items: Vec<SegItem> = media
                    .into_iter()
                    .enumerate()
                    .map(|(i, seg)| SegItem { seg, key: None, sequence: i as u64 })
                    .collect();
                download_segments(&client, &hfn, &key_cache, work.path(), idx, init_item.as_ref(), &seg_items, &part_path, &ext, ctl, sink)?
            }
            TrackSource::Hls(url) => {
                let pl = fetch_hls_playlist(&client, &hfn, &url, ctl)?;
                if pl.live() {
                    is_live = true;
                    sink.set_stage("Recording live stream");
                    record_live_hls(&client, &hfn, &key_cache, work.path(), idx, &url, pl, &part_path, ctl, sink)?
                } else {
                    let ext = pl.container().to_string();
                    let init_item = pl.init.as_ref().map(|i| SegItem {
                        seg: SegRef { url: i.uri.clone(), range: i.range },
                        key: i.key.clone(),
                        sequence: pl.media_sequence,
                    });
                    let seg_items: Vec<SegItem> = pl
                        .segments
                        .iter()
                        .map(|s| SegItem {
                            seg: SegRef { url: s.uri.clone(), range: s.range },
                            key: s.key.clone(),
                            sequence: s.sequence,
                        })
                        .collect();
                    let mut tr = download_segments(&client, &hfn, &key_cache, work.path(), idx, init_item.as_ref(), &seg_items, &part_path, &ext, ctl, sink)?;
                    if pl.init.is_some() {
                        tr.mp4 = true;
                    }
                    tr
                }
            }
        };
        outputs.push(out);
    }

    if ctl.is_halted() {
        return Err(ctl.halt_reason().into());
    }

    let subs = if audio_fmt.is_none() && !plan.subtitles.is_empty() {
        sink.set_stage("Fetching subtitles...");
        subtitles::fetch_subtitles(&client, &hfn, &plan.subtitles, &work.path().join("subs"))
    } else {
        Vec::new()
    };

    let (final_path, note) = finalize_outputs(
        work.path(),
        &plan.output_dir,
        &plan.title,
        outputs,
        &subs,
        audio_fmt,
        source_is_audio,
        ffmpeg.as_deref(),
        ctl,
        sink,
    )?;

    work.finish();
    Ok(DownloadOutcome { output_path: final_path, note, is_live })
}

fn fetch_hls_playlist(
    client: &Client,
    headers: &(dyn Fn(&str) -> Vec<(String, String)> + Sync),
    url: &str,
    ctl: &JobControl,
) -> Result<hls::MediaPlaylist, String> {
    let mut cur = url.to_string();
    for _ in 0..2 {
        if ctl.is_halted() {
            return Err(ctl.halt_reason().into());
        }
        let (text, final_url) = retry_http(ctl, || client.text(&cur, headers, 16 << 20))?;
        match hls::parse(&text, &final_url) {
            Ok(Playlist::Media(p)) if p.encrypted => return Err(PROTECTED_MSG.into()),
            Ok(Playlist::Media(p)) => return Ok(p),
            Ok(Playlist::Master(m)) if m.encrypted => return Err(PROTECTED_MSG.into()),
            Ok(Playlist::Master(m)) => {
                let best = m.variants.iter().max_by_key(|v| v.bandwidth).ok_or_else(|| "Empty HLS playlist".to_string())?;
                cur = best.uri.clone();
            }
            Err(e) => return Err(format!("Could not parse HLS playlist ({e})")),
        }
    }
    Err("Too many nested HLS playlists".into())
}

fn fetch_key(
    client: &Client,
    headers: &(dyn Fn(&str) -> Vec<(String, String)> + Sync),
    cache: &Mutex<HashMap<String, [u8; 16]>>,
    key: &hls::Key,
    ctl: &JobControl,
) -> Result<[u8; 16], String> {
    if let Some(k) = cache.lock().ok().and_then(|m| m.get(&key.uri).copied()) {
        return Ok(k);
    }
    let bytes = retry_http(ctl, || {
        let mut r = client.get(&key.uri, headers, None, false)?;
        r.bytes(1024)
    })?;
    if bytes.len() != 16 {
        return Err(format!("Invalid AES-128 key length ({})", bytes.len()));
    }
    let mut arr = [0u8; 16];
    arr.copy_from_slice(&bytes);
    if let Ok(mut m) = cache.lock() {
        m.insert(key.uri.clone(), arr);
    }
    Ok(arr)
}

fn fetch_one_segment(
    client: &Client,
    headers: &(dyn Fn(&str) -> Vec<(String, String)> + Sync),
    key_cache: &Mutex<HashMap<String, [u8; 16]>>,
    item: &SegItem,
    ctl: &JobControl,
) -> Result<Vec<u8>, String> {
    let range = item.seg.range.map(|(off, len)| (off, Some(off + len - 1)));
    let raw = retry_http(ctl, || {
        let mut r = client.get(&item.seg.url, headers, range, false)?;
        let mut buf = Vec::new();
        let skip = if range.is_some() && r.status != 206 { item.seg.range.unwrap().0 } else { 0 };
        let take = item.seg.range.map(|(_, l)| l);
        r.copy_to(&mut buf, skip, take, &|| ctl.is_halted(), &mut |_| {})?;
        Ok(buf)
    })?;
    if let Some(k) = &item.key {
        let key_bytes = fetch_key(client, headers, key_cache, k, ctl)?;
        let iv = k.iv.unwrap_or_else(|| crypto::sequence_iv(item.sequence));
        return crypto::decrypt_aes128_cbc(&key_bytes, &iv, &raw);
    }
    Ok(raw)
}

fn write_atomic_file(path: &Path, data: &[u8]) -> Result<(), String> {
    let tmp = path.with_extension("seg.tmp");
    fs::write(&tmp, data).map_err(|e| e.to_string())?;
    fs::rename(&tmp, path).map_err(|e| e.to_string())
}

#[allow(clippy::too_many_arguments)]
fn download_segments(
    client: &Client,
    headers: &(dyn Fn(&str) -> Vec<(String, String)> + Sync),
    key_cache: &Mutex<HashMap<String, [u8; 16]>>,
    work: &Path,
    track_idx: usize,
    init: Option<&SegItem>,
    segs: &[SegItem],
    part_path: &Path,
    ext: &str,
    ctl: &JobControl,
    sink: &ProgressSink,
) -> Result<TrackOut, String> {
    let seg_dir = work.join(format!("t{track_idx}"));
    fs::create_dir_all(&seg_dir).map_err(|e| e.to_string())?;
    let mut is_mp4 = matches!(ext, "mp4" | "m4a" | "m4v");
    let strip_ts = !is_mp4 && ext == "ts";

    let mut init_bytes: Option<Vec<u8>> = None;
    if let Some(init_seg) = init {
        let data = fetch_one_segment(client, headers, key_cache, init_seg, ctl)?;
        if mp4::is_protected(&data) {
            return Err(PROTECTED_MSG.into());
        }
        if mp4::looks_like_mp4(&data) {
            is_mp4 = true;
        }
        sink.add_bytes(data.len() as u64);
        init_bytes = Some(data);
    }

    let n = segs.len();
    if n == 0 {
        let mut out = File::create(part_path).map_err(|e| e.to_string())?;
        if let Some(data) = init_bytes {
            out.write_all(&data).map_err(|e| e.to_string())?;
        }
        return Ok(TrackOut { path: part_path.to_path_buf(), ext: ext.into(), mp4: is_mp4 });
    }

    let next = AtomicUsize::new(0);
    let done_count = AtomicUsize::new(0);
    let abort = AtomicBool::new(false);
    let first_err: Mutex<Option<String>> = Mutex::new(None);
    let workers = PARALLEL_SEGMENTS.min(n);

    std::thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| {
                loop {
                    if ctl.is_halted() || abort.load(Ordering::Relaxed) {
                        break;
                    }
                    let i = next.fetch_add(1, Ordering::SeqCst);
                    if i >= n {
                        break;
                    }
                    let seg_path = seg_dir.join(format!("{i:06}.seg"));
                    let res = match fs::metadata(&seg_path) {
                        Ok(meta) if meta.len() > 0 => {
                            sink.add_bytes(meta.len());
                            Ok(())
                        }
                        _ => fetch_one_segment(client, headers, key_cache, &segs[i], ctl).and_then(|bytes| {
                            let payload = if strip_ts && !is_mp4 { hls::ts_payload(&bytes) } else { &bytes[..] };
                            write_atomic_file(&seg_path, payload)?;
                            sink.add_bytes(payload.len() as u64);
                            Ok(())
                        }),
                    };
                    match res {
                        Ok(()) => {
                            let done_segs = done_count.fetch_add(1, Ordering::Relaxed) as u64 + 1;
                            let done_bytes = sink.downloaded.load(Ordering::Relaxed);
                            let est_total = done_bytes.saturating_mul(n as u64) / done_segs;
                            sink.total.store(est_total.max(done_bytes), Ordering::Relaxed);
                        }
                        Err(e) => {
                            abort.store(true, Ordering::Relaxed);
                            let mut g = first_err.lock().unwrap();
                            if g.is_none() {
                                *g = Some(e);
                            }
                            break;
                        }
                    }
                }
            });
        }
    });

    if ctl.is_halted() {
        return Err(ctl.halt_reason().into());
    }
    if let Some(e) = first_err.into_inner().unwrap() {
        return Err(e);
    }

    let mut out = File::create(part_path).map_err(|e| e.to_string())?;
    if let Some(data) = init_bytes {
        out.write_all(&data).map_err(|e| e.to_string())?;
    }
    for i in 0..n {
        let seg_path = seg_dir.join(format!("{i:06}.seg"));
        let mut src = File::open(&seg_path).map_err(|e| e.to_string())?;
        io::copy(&mut src, &mut out).map_err(|e| e.to_string())?;
    }
    out.flush().map_err(|e| e.to_string())?;
    Ok(TrackOut { path: part_path.to_path_buf(), ext: ext.into(), mp4: is_mp4 })
}

#[allow(clippy::too_many_arguments)]
fn record_live_hls(
    client: &Client,
    headers: &(dyn Fn(&str) -> Vec<(String, String)> + Sync),
    key_cache: &Mutex<HashMap<String, [u8; 16]>>,
    _work: &Path,
    _track_idx: usize,
    url: &str,
    initial: hls::MediaPlaylist,
    part_path: &Path,
    ctl: &JobControl,
    sink: &ProgressSink,
) -> Result<TrackOut, String> {
    let mut out = File::create(part_path).map_err(|e| e.to_string())?;
    let mut ext = initial.container().to_string();
    let mut is_mp4 = initial.init.is_some() || ext == "mp4";
    let mut init_done = false;
    let mut last_seq: Option<u64> = None;
    let mut recent: VecDeque<String> = VecDeque::new();
    let mut appended = 0usize;
    let mut failures = 0u32;
    let mut current_pl = Some(initial);

    loop {
        if ctl.is_canceled() {
            return Err("canceled".into());
        }
        if ctl.should_stop_live() {
            break;
        }
        let pl = match current_pl.take() {
            Some(p) => p,
            None => match fetch_hls_playlist(client, headers, url, ctl) {
                Ok(p) => {
                    failures = 0;
                    p
                }
                Err(e) if e == PROTECTED_MSG || e == "canceled" => return Err(e),
                Err(e) => {
                    failures += 1;
                    if failures >= 5 {
                        if appended > 0 { break; } else { return Err(e); }
                    }
                    std::thread::sleep(Duration::from_secs(2));
                    continue;
                }
            },
        };

        if !init_done {
            ext = pl.container().to_string();
            is_mp4 = pl.init.is_some() || ext == "mp4";
            if let Some(init) = &pl.init {
                let item = SegItem {
                    seg: SegRef { url: init.uri.clone(), range: init.range },
                    key: init.key.clone(),
                    sequence: pl.media_sequence,
                };
                let data = fetch_one_segment(client, headers, key_cache, &item, ctl)?;
                if mp4::is_protected(&data) {
                    return Err(PROTECTED_MSG.into());
                }
                if mp4::looks_like_mp4(&data) {
                    is_mp4 = true;
                }
                out.write_all(&data).map_err(|e| e.to_string())?;
                sink.add_bytes(data.len() as u64);
            }
            init_done = true;
        }

        let newest = pl.segments.last().map(|s| s.sequence);
        let fresh: Vec<&hls::Segment> = match last_seq {
            None if pl.ended => pl.segments.iter().collect(),
            None => pl.segments.iter().skip(pl.segments.len().saturating_sub(3)).collect(),
            Some(last) if newest.is_some_and(|n| n < last) => {
                pl.segments.iter().filter(|s| !recent.contains(&s.uri)).collect()
            }
            Some(last) => pl.segments.iter().filter(|s| s.sequence > last).collect(),
        };

        for seg in fresh {
            if ctl.should_stop_live() {
                break;
            }
            let item = SegItem {
                seg: SegRef { url: seg.uri.clone(), range: seg.range },
                key: seg.key.clone(),
                sequence: seg.sequence,
            };
            match fetch_one_segment(client, headers, key_cache, &item, ctl) {
                Ok(data) => {
                    out.write_all(&data).map_err(|e| e.to_string())?;
                    sink.add_bytes(data.len() as u64);
                    sink.recorded_ms.fetch_add((seg.duration.max(0.0) * 1000.0) as u64, Ordering::Relaxed);
                    appended += 1;
                    failures = 0;
                    last_seq = Some(seg.sequence);
                    recent.push_back(seg.uri.clone());
                    if recent.len() > 64 {
                        recent.pop_front();
                    }
                }
                Err(e) if e == "canceled" => return Err(e),
                Err(e) => {
                    failures += 1;
                    if failures >= 5 {
                        if appended > 0 {
                            out.flush().map_err(|err| err.to_string())?;
                            return Ok(TrackOut { path: part_path.to_path_buf(), ext, mp4: is_mp4 });
                        }
                        return Err(e);
                    }
                }
            }
        }
        let _ = out.flush();
        if pl.ended || ctl.should_stop_live() {
            break;
        }
        let wait_ms = ((pl.target_duration / 2.0).clamp(1.0, 6.0) * 1000.0) as u64;
        let until = Instant::now() + Duration::from_millis(wait_ms);
        while Instant::now() < until {
            if ctl.should_stop_live() {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    out.flush().map_err(|e| e.to_string())?;
    if appended == 0 {
        return Err("Nothing was recorded before stopping".into());
    }
    Ok(TrackOut { path: part_path.to_path_buf(), ext, mp4: is_mp4 })
}

fn download_file(
    client: &Client,
    headers: &(dyn Fn(&str) -> Vec<(String, String)> + Sync),
    url: &str,
    work: &Path,
    part_path: &Path,
    ext: &str,
    ctl: &JobControl,
    sink: &ProgressSink,
) -> Result<TrackOut, String> {
    let mut resolved_ext = ext.to_string();
    let mut is_mp4 = matches!(ext, "mp4" | "m4a" | "m4v");
    let probe = client.get(url, headers, Some((0, Some(0))), false);
    if let Ok(r) = probe {
        if r.status == 206 {
            if let Some(total) = r.total {
                if ranged::can_split(total) {
                    sink.total.store(total, Ordering::Relaxed);
                    download_ranged_resumable(client, headers, url, total, work, part_path, ctl, sink)?;
                    apply_magic_ext(part_path, &mut resolved_ext, &mut is_mp4)?;
                    return Ok(TrackOut { path: part_path.to_path_buf(), ext: resolved_ext, mp4: is_mp4 });
                }
            }
        }
    }

    let resume_path = work.join("video.part");
    let have = fs::metadata(&resume_path).map(|m| m.len()).unwrap_or(0);
    let range = (have > 0).then_some((have, None));
    let mut resp = retry_http(ctl, || client.get(url, headers, range, false))?;
    let append = have > 0 && resp.status == 206;
    let initial = if append { have } else { 0 };
    if let Some(total) = resp.total.or_else(|| resp.content_length.map(|l| l + initial)) {
        sink.total.store(total, Ordering::Relaxed);
    }
    if initial > 0 {
        sink.downloaded.store(initial, Ordering::Relaxed);
    }
    let mut file = OpenOptions::new()
        .create(true)
        .write(true)
        .append(append)
        .truncate(!append)
        .open(&resume_path)
        .map_err(|e| e.to_string())?;
    resp.copy_to(&mut file, 0, None, &|| ctl.is_halted(), &mut |n| sink.add_bytes(n))
        .map_err(|e| if matches!(e, http::Error::Stopped) { ctl.halt_reason().into() } else { e.to_string() })?;
    file.flush().map_err(|e| e.to_string())?;
    if fs::rename(&resume_path, part_path).is_err() {
        fs::copy(&resume_path, part_path).map_err(|e| e.to_string())?;
        let _ = fs::remove_file(&resume_path);
    }
    apply_magic_ext(part_path, &mut resolved_ext, &mut is_mp4)?;
    Ok(TrackOut { path: part_path.to_path_buf(), ext: resolved_ext, mp4: is_mp4 })
}

fn sniff_direct_ext(head: &[u8]) -> Option<&'static str> {
    if head.get(4..8) == Some(b"ftyp") {
        Some("mp4")
    } else if head.starts_with(b"\x1a\x45\xdf\xa3") {
        if head.windows(4).any(|part| part == b"webm") { Some("webm") } else { Some("mkv") }
    } else {
        None
    }
}

fn apply_magic_ext(path: &Path, ext: &mut String, is_mp4: &mut bool) -> Result<(), String> {
    if let Ok(f) = File::open(path) {
        let mut head = Vec::new();
        let _ = f.take(2 << 20).read_to_end(&mut head);
        if mp4::is_protected(&head) {
            return Err(PROTECTED_MSG.into());
        }
        if mp4::looks_like_mp4(&head) {
            *is_mp4 = true;
        }
        if matches!(ext.as_str(), "" | "bin" | "mp4" | "webm" | "mkv") {
            if let Some(detected) = sniff_direct_ext(&head[..head.len().min(4096)]) {
                *ext = detected.to_string();
                if detected == "mp4" {
                    *is_mp4 = true;
                }
            }
        }
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn download_ranged_resumable(
    client: &Client,
    headers: &(dyn Fn(&str) -> Vec<(String, String)> + Sync),
    url: &str,
    total: u64,
    work: &Path,
    dest: &Path,
    ctl: &JobControl,
    sink: &ProgressSink,
) -> Result<(), String> {
    let ranges = ranged::split_ranges(total, 4);
    let first_err: Mutex<Option<String>> = Mutex::new(None);
    let abort = AtomicBool::new(false);

    std::thread::scope(|s| {
        for (idx, (start, end)) in ranges.iter().copied().enumerate() {
            let err_ref = &first_err;
            let abort_ref = &abort;
            let part = work.join(format!("part-{idx}.bin"));
            s.spawn(move || {
                let expected = end - start + 1;
                let have = fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
                if have == expected {
                    sink.add_bytes(have);
                    return;
                }
                let (req_start, append) = if have > 0 && have < expected { (start + have, true) } else { (start, false) };
                if append {
                    sink.add_bytes(have);
                }
                let res = (|| -> Result<(), String> {
                    let mut resp = client.get(url, headers, Some((req_start, Some(end))), false).map_err(|e| e.to_string())?;
                    if resp.status != 206 {
                        return Err(format!("expected 206, got {}", resp.status));
                    }
                    let mut file = OpenOptions::new()
                        .create(true)
                        .write(true)
                        .append(append)
                        .truncate(!append)
                        .open(&part)
                        .map_err(|e| e.to_string())?;
                    let mut written_total = if append { have } else { 0 };
                    let mut buf = [0u8; 64 * 1024];
                    loop {
                        if ctl.is_halted() || abort_ref.load(Ordering::Relaxed) {
                            return Err(ctl.halt_reason().into());
                        }
                        let n = resp.read(&mut buf).map_err(|e| e.to_string())?;
                        if n == 0 {
                            break;
                        }
                        file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
                        written_total += n as u64;
                        sink.add_bytes(n as u64);
                    }
                    if written_total != expected {
                        return Err("Truncated ranged response".into());
                    }
                    Ok(())
                })();
                if let Err(e) = res {
                    abort_ref.store(true, Ordering::Relaxed);
                    let mut g = err_ref.lock().unwrap();
                    if g.is_none() {
                        *g = Some(e);
                    }
                }
            });
        }
    });
    if ctl.is_halted() {
        return Err(ctl.halt_reason().into());
    }
    if let Some(e) = first_err.into_inner().unwrap() {
        return Err(e);
    }
    let mut out = File::create(dest).map_err(|e| e.to_string())?;
    for idx in 0..ranges.len() {
        let part = work.join(format!("part-{idx}.bin"));
        let mut src = File::open(&part).map_err(|e| e.to_string())?;
        io::copy(&mut src, &mut out).map_err(|e| e.to_string())?;
    }
    out.flush().map_err(|e| e.to_string())?;
    Ok(())
}

fn finalize_sub_note(video_path: &Path, subs: &[SavedSubtitle], embedded: bool, base_note: String) -> String {
    if subs.is_empty() {
        return base_note;
    }
    let sub_note = if embedded {
        format!("Embedded {} subtitle track(s).", subs.len())
    } else {
        let count = subtitles::write_sidecars(video_path, subs);
        if count > 0 {
            format!("Saved {count} subtitle sidecar file(s).")
        } else {
            String::new()
        }
    };
    if base_note.is_empty() {
        sub_note
    } else if sub_note.is_empty() {
        base_note
    } else {
        format!("{base_note} {sub_note}")
    }
}

fn run_remux_mp4_with_subs(
    ff: &Path,
    main: &TrackOut,
    audio: Option<&TrackOut>,
    subs: &[SavedSubtitle],
    out: &Path,
    cancelled: &dyn Fn() -> bool,
) -> Result<bool, String> {
    let build_and_run = |with_subs: bool| -> Result<(), String> {
        let mut owned = Vec::<String>::new();
        let mut args: Vec<&OsStr> = Vec::new();
        args.extend(tools::ffmpeg_input(&main.path, &main.ext, main.mp4));
        if let Some(a) = audio {
            args.extend(tools::ffmpeg_input(&a.path, &a.ext, a.mp4));
        }
        if with_subs {
            let sub_base = if audio.is_some() { 2 } else { 1 };
            // Add subtitle inputs BEFORE map flags.
            for sub in subs {
                args.push(OsStr::new("-i"));
                args.push(sub.path.as_os_str());
            }
            if audio.is_some() {
                args.extend([OsStr::new("-map"), OsStr::new("0:v:0"), OsStr::new("-map"), OsStr::new("1:a:0")]);
            } else {
                args.extend([OsStr::new("-map"), OsStr::new("0:v?"), OsStr::new("-map"), OsStr::new("0:a?")]);
            }
            for (idx, sub) in subs.iter().enumerate() {
                owned.push(format!("{}:0", sub_base + idx));
                owned.push(format!("-metadata:s:s:{idx}"));
                owned.push(format!("language={}", sub.lang));
                if !sub.label.trim().is_empty() {
                    owned.push(format!("-metadata:s:s:{idx}"));
                    owned.push(format!("title={}", sub.label.trim()));
                }
                owned.push(format!("-disposition:s:{idx}"));
                owned.push(if sub.default { "default".into() } else { "0".into() });
            }
            let mut cursor = 0usize;
            for sub in subs {
                args.push(OsStr::new("-map"));
                args.push(OsStr::new(owned[cursor].as_str()));
                cursor += 1;
                args.push(OsStr::new(owned[cursor].as_str()));
                args.push(OsStr::new(owned[cursor + 1].as_str()));
                cursor += 2;
                if !sub.label.trim().is_empty() {
                    args.push(OsStr::new(owned[cursor].as_str()));
                    args.push(OsStr::new(owned[cursor + 1].as_str()));
                    cursor += 2;
                }
                args.push(OsStr::new(owned[cursor].as_str()));
                args.push(OsStr::new(owned[cursor + 1].as_str()));
                cursor += 2;
            }
            args.extend([
                OsStr::new("-c:v"), OsStr::new("copy"),
                OsStr::new("-c:a"), OsStr::new("copy"),
                OsStr::new("-c:s"), OsStr::new("mov_text"),
                OsStr::new("-movflags"), OsStr::new("+faststart"),
                out.as_os_str(),
            ]);
        } else {
            if audio.is_some() {
                args.extend([OsStr::new("-map"), OsStr::new("0:v:0"), OsStr::new("-map"), OsStr::new("1:a:0")]);
            } else {
                args.extend([OsStr::new("-map"), OsStr::new("0:v?"), OsStr::new("-map"), OsStr::new("0:a?")]);
            }
            args.extend([
                OsStr::new("-c"), OsStr::new("copy"),
                OsStr::new("-movflags"), OsStr::new("+faststart"),
                out.as_os_str(),
            ]);
        }
        tools::run_ffmpeg(ff, &args, cancelled)
    };
    if !subs.is_empty() && build_and_run(true).is_ok() {
        return Ok(true);
    }
    let _ = fs::remove_file(out);
    build_and_run(false)?;
    Ok(false)
}

#[allow(clippy::too_many_arguments)]
fn finalize_outputs(
    work: &Path,
    dir: &Path,
    stem: &str,
    outputs: Vec<TrackOut>,
    subs: &[SavedSubtitle],
    audio_fmt: Option<AudioFormat>,
    source_is_audio: bool,
    ffmpeg: Option<&Path>,
    ctl: &JobControl,
    sink: &ProgressSink,
) -> Result<(PathBuf, String), String> {
    let main = outputs.first().ok_or_else(|| "Nothing was downloaded".to_string())?;
    let cancelled = || ctl.is_halted();

    if let Some(fmt) = audio_fmt {
        let ext = fmt.ext();
        let matches_native = source_is_audio
            && match fmt {
                AudioFormat::M4a => main.ext == "m4a" || (main.mp4 && matches!(main.ext.as_str(), "mp4" | "m4a" | "aac")),
                AudioFormat::Opus => main.ext == "opus",
                AudioFormat::Mp3 => main.ext == "mp3",
            };
        if matches_native {
            let p = move_into_place(&main.path, dir, stem, ext)?;
            return Ok((p, String::new()));
        }
        if let Some(ff) = ffmpeg {
            sink.set_stage(&format!("Extracting {} audio...", ext.to_ascii_uppercase()));
            let out = work.join(format!("audio.{ext}"));
            let run_ext = |codec: &[&str]| -> Result<(), String> {
                let mut args = tools::ffmpeg_input(&main.path, &main.ext, main.mp4);
                args.push(OsStr::new("-vn"));
                for a in codec {
                    args.push(OsStr::new(a));
                }
                args.push(out.as_os_str());
                tools::run_ffmpeg(ff, &args, &cancelled)
            };
            let res = match fmt {
                AudioFormat::M4a => run_ext(&["-c:a", "copy", "-movflags", "+faststart"])
                    .or_else(|_| run_ext(&["-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"])),
                AudioFormat::Opus => run_ext(&["-c:a", "libopus", "-b:a", "128k"]),
                AudioFormat::Mp3 => run_ext(&["-c:a", "libmp3lame", "-q:a", "2"]),
            };
            res?;
            let p = move_into_place(&out, dir, stem, ext)?;
            return Ok((p, String::new()));
        }
        if source_is_audio {
            let native_ext = if main.mp4 { "m4a" } else { main.ext.as_str() };
            let p = move_into_place(&main.path, dir, stem, native_ext)?;
            return Ok((p, format!("Saved as .{native_ext} (install FFmpeg to convert to .{ext}).")));
        }
        return Err("Audio extraction requires FFmpeg (add ffmpeg.exe to PATH or Zenith tools folder).".into());
    }

    if let Some(audio) = outputs.get(1) {
        sink.set_stage("Merging audio and video...");
        let is_webm = |e: &str| matches!(e, "webm" | "weba" | "opus" | "ogg");
        // Try FFmpeg mov_text embed directly when subtitles are requested for MP4.
        if !subs.is_empty() && !is_webm(&main.ext) && !is_webm(&audio.ext) {
            if let Some(ff) = ffmpeg {
                let merged = work.join("merged.mp4");
                if let Ok(embedded) = run_remux_mp4_with_subs(ff, main, Some(audio), subs, &merged, &cancelled) {
                    let p = move_into_place(&merged, dir, stem, "mp4")?;
                    let note = finalize_sub_note(&p, subs, embedded, String::new());
                    return Ok((p, note));
                }
            }
        }
        if main.mp4 && audio.mp4 {
            let merged = work.join("merged.mp4");
            match mp4::merge(&main.path, &audio.path, &merged, &cancelled) {
                Ok(()) => {
                    let p = move_into_place(&merged, dir, stem, "mp4")?;
                    let note = finalize_sub_note(&p, subs, false, String::new());
                    return Ok((p, note));
                }
                Err(e) if e.contains("DRM") => return Err(PROTECTED_MSG.into()),
                Err(_) if cancelled() => return Err(ctl.halt_reason().into()),
                Err(_) => {}
            }
        }
        if let Some(ff) = ffmpeg {
            let ext = if is_webm(&main.ext) && is_webm(&audio.ext) {
                "webm"
            } else if is_webm(&main.ext) || is_webm(&audio.ext) {
                "mkv"
            } else {
                "mp4"
            };
            let merged = work.join(format!("merged.{ext}"));
            let res = if ext == "mp4" {
                run_remux_mp4_with_subs(ff, main, Some(audio), subs, &merged, &cancelled)
            } else {
                let mut args = tools::ffmpeg_input(&main.path, &main.ext, main.mp4);
                args.extend(tools::ffmpeg_input(&audio.path, &audio.ext, audio.mp4));
                args.extend([
                    OsStr::new("-map"), OsStr::new("0:v:0"),
                    OsStr::new("-map"), OsStr::new("1:a:0"),
                    OsStr::new("-c"), OsStr::new("copy"),
                    merged.as_os_str(),
                ]);
                tools::run_ffmpeg(ff, &args, &cancelled).map(|()| false)
            };
            if let Ok(embedded) = res {
                let p = move_into_place(&merged, dir, stem, ext)?;
                let note = finalize_sub_note(&p, subs, embedded, String::new());
                return Ok((p, note));
            }
        }
        // Fallback: save both video and audio separately so user never loses downloaded data.
        let v = move_into_place(&main.path, dir, stem, &main.ext)?;
        let a_ext = if audio.mp4 { "m4a" } else { audio.ext.as_str() };
        let _ = move_into_place(&audio.path, dir, &format!("{stem} (audio)"), a_ext);
        let note = finalize_sub_note(&v, subs, false, "Saved video and audio as separate files (install FFmpeg to mux).".into());
        return Ok((v, note));
    }

    if main.ext == "ts" && !main.mp4 {
        if let Some(ff) = ffmpeg {
            sink.set_stage("Converting to MP4...");
            let out = work.join("converted.mp4");
            if let Ok(embedded) = run_remux_mp4_with_subs(ff, main, None, subs, &out, &cancelled) {
                let p = move_into_place(&out, dir, stem, "mp4")?;
                let note = finalize_sub_note(&p, subs, embedded, String::new());
                return Ok((p, note));
            }
        }
    }

    if !subs.is_empty() && matches!(main.ext.as_str(), "mp4" | "m4v" | "mov" | "mkv") {
        if let Some(ff) = ffmpeg {
            sink.set_stage("Embedding subtitles...");
            let out = work.join("with_subs.mp4");
            if let Ok(true) = run_remux_mp4_with_subs(ff, main, None, subs, &out, &cancelled) {
                let p = move_into_place(&out, dir, stem, "mp4")?;
                let note = finalize_sub_note(&p, subs, true, String::new());
                return Ok((p, note));
            }
        }
    }

    let p = move_into_place(&main.path, dir, stem, &main.ext)?;
    let note = finalize_sub_note(&p, subs, false, String::new());
    Ok((p, note))
}

fn retry_http<T>(ctl: &JobControl, mut f: impl FnMut() -> Result<T, http::Error>) -> Result<T, String> {
    for attempt in 0..=RETRIES {
        if ctl.is_halted() {
            return Err(ctl.halt_reason().into());
        }
        match f() {
            Ok(v) => return Ok(v),
            Err(http::Error::Stopped) => return Err(ctl.halt_reason().into()),
            Err(e) if e.retryable() && attempt < RETRIES => {
                let wait = Duration::from_millis(300 * (1u64 << attempt));
                std::thread::sleep(wait);
            }
            Err(e) => return Err(e.to_string()),
        }
    }
    Err("Request failed".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;

    fn start_test_server(routes: Vec<(String, String, Vec<u8>)>) -> (String, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let routes = routes.clone();
                std::thread::spawn(move || {
                    let mut reader = BufReader::new(&stream);
                    let mut req_line = String::new();
                    if reader.read_line(&mut req_line).is_err() {
                        return;
                    }
                    let path = req_line.split_whitespace().nth(1).unwrap_or("/");
                    let mut s = stream;
                    if let Some((_, ct, body)) = routes.iter().find(|(p, _, _)| p == path) {
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: {ct}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            body.len()
                        );
                        let _ = s.write_all(resp.as_bytes());
                        let _ = s.write_all(body);
                    } else {
                        let _ = s.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                    }
                });
            }
        });
        (format!("http://{addr}"), handle)
    }

    #[test]
    fn probes_and_downloads_aes128_hls_stream() {
        let key: [u8; 16] = *b"0123456789abcdef";
        let iv = crypto::sequence_iv(0);
        let plain0 = b"TS_SEGMENT_ZERO_PAYLOAD_1234567890";
        let plain1 = b"TS_SEGMENT_ONE_PAYLOAD_ABCDEFGHIJK";
        let enc0 = crypto::encrypt_aes128_cbc(&key, &iv, plain0);
        let enc1 = crypto::encrypt_aes128_cbc(&key, &crypto::sequence_iv(1), plain1);

        let master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720\nmedia.m3u8\n";
        let media = "#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\n#EXTINF:4.0,\nseg0.ts\n#EXTINF:4.0,\nseg1.ts\n#EXT-X-ENDLIST\n";

        let (base, _srv) = start_test_server(vec![
            ("/master.m3u8".into(), "application/vnd.apple.mpegurl".into(), master.as_bytes().to_vec()),
            ("/media.m3u8".into(), "application/vnd.apple.mpegurl".into(), media.as_bytes().to_vec()),
            ("/key.bin".into(), "application/octet-stream".into(), key.to_vec()),
            ("/seg0.ts".into(), "video/mp2t".into(), enc0),
            ("/seg1.ts".into(), "video/mp2t".into(), enc1),
        ]);

        let url = format!("{base}/master.m3u8");
        let probed = probe::probe_url(&url, Some("Test HLS"), None, None, None, false).unwrap();
        assert_eq!(probed.engine, "native");
        assert_eq!(probed.items.len(), 1);
        assert_eq!(probed.items[0].variants.len(), 1);
        assert!(probed.items[0].variants[0].label.contains("720p"));

        let out_dir = WorkDir::create(None).unwrap();
        let plan = DownloadPlan {
            url,
            probe_id: Some(probed.probe_id),
            variant_id: Some(probed.items[0].variants[0].id.clone()),
            audio_id: None,
            output_format: None,
            title: "Test HLS".into(),
            referer: None,
            cookies: None,
            user_agent: None,
            output_dir: out_dir.path().to_path_buf(),
            force_ytdlp: false,
            subtitles: Vec::new(),
            staging_dir: None,
        };
        let ctl = JobControl::new();
        let sink = ProgressSink {
            downloaded: Arc::new(AtomicU64::new(0)),
            total: Arc::new(AtomicU64::new(0)),
            recorded_ms: Arc::new(AtomicU64::new(0)),
            stage: Arc::new(Mutex::new(String::new())),
            on_tick: Arc::new(|| {}),
        };
        let outcome = execute_plan(&plan, &ctl, &sink).unwrap();
        assert!(outcome.output_path.is_file());
        // If FFmpeg isn't installed (or raw .ts kept), decrypted bytes match exactly; if FFmpeg ran on synthetic bytes it falls back to .ts.
        let saved = fs::read(&outcome.output_path).unwrap();
        let mut expected = Vec::new();
        expected.extend_from_slice(plain0);
        expected.extend_from_slice(plain1);
        assert_eq!(saved, expected);
    }

    #[test]
    fn sniffs_mp4_and_webm_magic_bytes() {
        assert_eq!(sniff_direct_ext(b"\x00\x00\x00\x18ftypisom"), Some("mp4"));
        assert_eq!(sniff_direct_ext(b"\x1a\x45\xdf\xa3\x01\x00webm"), Some("webm"));
        assert_eq!(sniff_direct_ext(b"\x1a\x45\xdf\xa3\x01\x00matroska"), Some("mkv"));
        assert_eq!(sniff_direct_ext(b"<html>nope"), None);
    }

    #[test]
    fn pause_and_resume_reuses_partial_direct_file() {
        let payload = vec![b'Z'; 1024];
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let p_clone = payload.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let data = p_clone.clone();
                std::thread::spawn(move || {
                    let mut reader = BufReader::new(&stream);
                    let mut headers = String::new();
                    loop {
                        let mut line = String::new();
                        if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                            break;
                        }
                        headers.push_str(&line);
                    }
                    let range_start = headers
                        .lines()
                        .find_map(|l| l.to_ascii_lowercase().strip_prefix("range: bytes=").map(|s| s.to_string()))
                        .and_then(|s| s.split('-').next()?.trim().parse::<usize>().ok());
                    let mut s = stream;
                    if let Some(start) = range_start {
                        let end = data.len() - 1;
                        let body = &data[start..];
                        let resp = format!(
                            "HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nContent-Range: bytes {start}-{end}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            data.len(),
                            body.len()
                        );
                        let _ = s.write_all(resp.as_bytes());
                        let _ = s.write_all(body);
                    } else {
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            data.len()
                        );
                        let _ = s.write_all(resp.as_bytes());
                        let _ = s.write_all(&data);
                    }
                });
            }
        });

        let staging = WorkDir::create(None).unwrap();
        let out_dir = WorkDir::create(None).unwrap();
        // Pre-seed 400 bytes in video.part as if paused mid-download.
        fs::write(staging.path().join("video.part"), &payload[..400]).unwrap();
        let url = format!("http://{addr}/clip.bin");
        let sig = format!("{url}|||");
        fs::write(staging.path().join("sig.txt"), sig).unwrap();
        let client = Client::new("test").unwrap();
        let ctl = JobControl::new();
        let sink = ProgressSink {
            downloaded: Arc::new(AtomicU64::new(0)),
            total: Arc::new(AtomicU64::new(0)),
            recorded_ms: Arc::new(AtomicU64::new(0)),
            stage: Arc::new(Mutex::new(String::new())),
            on_tick: Arc::new(|| {}),
        };
        let dest = out_dir.path().join("track0.part");
        let hfn = |_: &str| Vec::new();
        let out = download_file(&client, &hfn, &url, staging.path(), &dest, "bin", &ctl, &sink).unwrap();
        assert_eq!(fs::read(&out.path).unwrap(), payload);
        assert_eq!(sink.downloaded.load(Ordering::Relaxed), payload.len() as u64);
    }
}
