//! Native download execution engine: HLS VOD & live recording (with AES-128 decryption),
//! DASH segment/single-file download, ranged direct downloads, native MP4/fMP4 merging,
//! and FFmpeg remux / audio extraction (M4A, MP3, Opus).

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::dash::{self, SegRef, Segments};
use super::hls;
use super::http::{self, Client};
use super::naming::sanitize_stem;
use super::probe::{self, CachedSpec};
use super::subtitles::{self, SubtitleInput};
use super::tools;
use super::ytdlp::{self, AudioFormat, PROTECTED_MSG};

const DEFAULT_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:136.0) Gecko/20100101 Firefox/136.0";

mod direct;
mod finalize;
mod segments;
#[cfg(test)]
mod tests;

use direct::download_file;
use finalize::finalize_outputs;
use segments::{download_segments, fetch_hls_playlist, record_live_hls};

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
            &plan.subtitles,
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
                    &plan.subtitles,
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
        for name in ["t0", "t1", "subs", "video.part", "track0.part", "track1.part", "single.flag"] {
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

