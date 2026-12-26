//! Media download jobs. Each job runs on its own thread: it resolves the stream (HLS playlists,
//! DASH segment lists, plain files), downloads segments in parallel, appends them in order,
//! merges separate audio and video, and reports progress into the regular downloads list.
//!
//! The engine (`Job`, `Ctx`) has no dependency on the browser; the runner at the bottom connects
//! it to the downloads UI, the cookie store and the settings.

mod fetch;
pub(crate) mod output;
mod ranged;
mod record;
mod state;
#[cfg(test)]
mod tests;
mod track;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use super::dash::SegRef;
use super::http::{self, Client};

pub use fetch::{Ctx, Env, Halt};
pub use state::{Control, Progress, CANCEL, PAUSE, RUN, STOP};
use record::record;
use state::{complete, publish, settle, snapshot, update, Running, JOBS};
use track::{download, Track};

pub const PROTECTED: &str = "This video is DRM-protected, so it can't be saved";
const RETRIES: u32 = 5;
const PARALLEL: usize = 6;
/// Fast mode: connections per file, and stream segments fetched at once.
pub const FAST_CONNECTIONS: usize = 8;
/// Smaller files are not worth splitting (nor taking over from the browser).
pub const FAST_MIN_BYTES: u64 = 4 << 20;
/// Consecutive playlist or segment failures after which a live recording counts as ended.
const LIVE_FAILURES: u32 = 6;

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

// ---------------------------------------------------------------------------------------------
// What to download

#[derive(Clone, Debug, PartialEq)]
pub enum Source {
    /// An HLS media playlist (re-read while recording a live stream).
    Hls(String),
    /// Explicit segments (DASH SegmentTemplate/SegmentList).
    Segments { init: Option<SegRef>, media: Vec<SegRef>, ext: String },
    /// One whole file (progressive media, DASH SegmentBase).
    File { url: String, ext: String },
    /// A file a page downloaded (taken over by fast mode): saved as served, with no media checks
    /// or conversion.
    Download { url: String, ext: String },
}

/// Requested audio-only output format.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AudioFormat {
    M4a,
    Opus,
    Mp3,
}

impl AudioFormat {
    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "m4a" | "aac" => Some(Self::M4a),
            "opus" => Some(Self::Opus),
            "mp3" => Some(Self::Mp3),
            _ => None,
        }
    }

    pub fn ext(self) -> &'static str {
        match self {
            Self::M4a => "m4a",
            Self::Opus => "opus",
            Self::Mp3 => "mp3",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Plan {
    pub main: Source,
    /// Separate audio played together with `main`.
    pub audio: Option<Source>,
    /// Record until stopped instead of downloading a fixed list.
    pub live: bool,
}

/// Files produced by a finished job: the first is the main result.
#[derive(Debug, Clone, PartialEq)]
pub struct Output {
    pub files: Vec<PathBuf>,
    pub note: String,
}

pub struct Job {
    pub plan: Plan,
    tracks: Vec<Track>,
    audio_format: Option<AudioFormat>,
    source_is_audio: bool,
}

impl Job {
    pub fn new(plan: Plan, work: &Path) -> Job {
        let mut tracks = vec![Track::new(0, plan.main.clone(), work)];
        if let Some(a) = &plan.audio {
            tracks.push(Track::new(1, a.clone(), work));
        }
        Job { plan, tracks, audio_format: None, source_is_audio: false }
    }

    pub fn with_audio_format(mut self, fmt: Option<AudioFormat>, source_is_audio: bool) -> Self {
        self.audio_format = fmt;
        self.source_is_audio = source_is_audio;
        self
    }

    /// Downloads (or records) every track. Can be called again after `Paused`/`Failed` to
    /// continue where it stopped.
    pub fn run(&mut self, ctx: &Ctx) -> Result<(), Halt> {
        ctx.abort.store(false, Ordering::Relaxed);
        let live = self.plan.live;
        let results: Vec<Result<(), Halt>> = std::thread::scope(|s| {
            let handles: Vec<_> = self
                .tracks
                .iter_mut()
                .map(|t| {
                    s.spawn(move || {
                        let r = if live { record(ctx, t) } else { download(ctx, t) };
                        match &r {
                            Ok(()) => {
                                t.complete = true;
                                // One live track ended (the broadcast is over, or Stop): end
                                // the other one too.
                                if live {
                                    ctx.control.set_if(RUN, STOP);
                                }
                            }
                            Err(Halt::Failed(_)) => ctx.abort.store(true, Ordering::Relaxed),
                            Err(_) => {}
                        }
                        r
                    })
                })
                .collect();
            handles.into_iter().map(|h| h.join().unwrap_or_else(|_| Err(Halt::Failed("internal error".into())))).collect()
        });
        let mut failed: Option<String> = None;
        let mut paused = false;
        for r in results {
            match r {
                Err(Halt::Canceled) => return Err(Halt::Canceled),
                Err(Halt::Failed(m)) => {
                    if failed.as_deref().is_none_or(str::is_empty) {
                        failed = Some(m);
                    }
                }
                // Stop only applies to live recordings, whose tracks end with Ok; anything else
                // stopped this way just waits like a pause.
                Err(Halt::Paused) | Err(Halt::Stopped) => paused = true,
                Ok(()) => {}
            }
        }
        if let Some(m) = failed {
            return Err(Halt::Failed(if m.is_empty() { "The download failed".into() } else { m }));
        }
        if paused {
            return Err(Halt::Paused);
        }
        Ok(())
    }

}

// ---------------------------------------------------------------------------------------------
// Runner: connects jobs to the downloads list

use crate::host::downloads::DownloadEvent;
use crate::downloads::DownloadRecord;
use crate::storage::now_ms;

/// Everything needed to start a job.
#[derive(Debug)]
pub struct Request {
    pub tab: String,
    /// File name without extension (already sanitised).
    pub stem: String,
    /// Extension used for the provisional name shown while downloading.
    pub ext: String,
    pub mime: String,
    /// Address shown in the downloads list.
    pub source_url: String,
    pub page_url: String,
    pub headers: Vec<(String, String)>,
    pub user_agent: String,
    pub plan: Plan,
    /// When set, produce an audio-only file in this format (native when already matching, else FFmpeg).
    pub audio_format: Option<AudioFormat>,
    /// True when `plan.main` is already an audio-only stream/file.
    pub source_is_audio: bool,
    /// True when started from a private/incognito tab (routes CEF requests & cookies through incognito context).
    pub private: bool,
}

/// The default downloads folder, or the one chosen in settings.
pub fn download_dir() -> PathBuf {
    crate::host::config()
        .download_dir
        .filter(|d| d.is_dir())
        .or_else(|| crate::host::app().download_dir())
        .unwrap_or_else(|| crate::host::paths().local.join("Downloads"))
}

/// FFmpeg selected by the media helper settings, when enabled and available.
pub fn find_ffmpeg() -> Option<PathBuf> {
    super::tools::find_ffmpeg()
}

struct HostEnv {
    page_site: String,
    private: bool,
}

/// Which addresses a download from `page_url` may contact: a public page may not point Zenith
/// into the local network (checked again on every redirect).
pub fn network_policy(page_url: &str) -> http::Policy {
    let page_private = crate::platform::urls::host_of(page_url).is_some_and(super::detect::is_private_host);
    Box::new(move |url: &str| page_private || !crate::platform::urls::host_of(url).is_some_and(super::detect::is_private_host))
}

impl Env for HostEnv {
    fn cookies(&self, url: &str) -> Option<String> {
        super::sniff::cookie_header_for(url, &self.page_site, self.private)
    }
    fn ffmpeg(&self) -> Option<PathBuf> {
        find_ffmpeg()
    }
}

fn work_root() -> PathBuf {
    crate::host::paths().local.join("media-tmp")
}

/// Removes partial data left behind by a previous session (jobs do not survive a restart).
pub fn cleanup_temp() {
    let _ = fs::remove_dir_all(work_root());
}

/// Starts a media job and returns its download id.
pub fn start(req: Request) -> Result<i64, String> {
    launch(req, download_dir(), "media", None)
}

/// Starts a page download taken over by fast mode: saved in `dir`, listed as an ordinary file.
pub fn start_download(req: Request, dir: PathBuf, origin: Option<crate::host::downloads::Origin>) -> Result<i64, String> {
    launch(req, dir, "file", origin)
}

/// Runs an external tool job (e.g. `yt-dlp`) inside Zenith's downloads list with progress & cancel.
pub fn start_external<F>(
    tab: String,
    source_url: String,
    provisional_path: PathBuf,
    mime: String,
    live: bool,
    worker: F,
) -> Result<i64, String>
where
    F: FnOnce(Arc<Control>, Arc<Progress>) -> Result<Output, Halt> + Send + 'static,
{
    let id = crate::host::downloads::next_id();
    let control = Arc::new(Control::default());
    let progress = Arc::new(Progress::default());
    let record = DownloadRecord {
        id,
        url: source_url.clone(),
        path: provisional_path.display().to_string(),
        mime,
        total: 0,
        received: 0,
        state: "progress".into(),
        started: now_ms(),
        ended: None,
    };
    lock(&JOBS).insert(
        id,
        Running {
            record,
            tab,
            control: control.clone(),
            progress: progress.clone(),
            live,
            paused: false,
            reason: String::new(),
            note: String::new(),
            last_emit: Instant::now(),
            resumable: false,
            persisted: String::new(),
            kind: "media",
            origin: None,
        },
    );
    publish(id, true);
    std::thread::Builder::new()
        .name(format!("zenith-ext-media-{id}"))
        .spawn(move || {
            let done = Arc::new(AtomicBool::new(false));
            {
                let done = done.clone();
                std::thread::spawn(move || {
                    while !done.load(Ordering::Relaxed) {
                        std::thread::sleep(Duration::from_millis(400));
                        publish(id, false);
                    }
                });
            }
            let res = worker(control, progress);
            done.store(true, Ordering::Relaxed);
            match res {
                Ok(out) => {
                    for f in &out.files {
                        output::mark_of_the_web(f, &source_url, &source_url);
                    }
                    let size = out.files.first().and_then(|f| fs::metadata(f).ok()).map(|m| m.len()).unwrap_or(0) as i64;
                    settle(id, "completed", "", false, |j| {
                        j.record.path = out.files.first().map(|f| f.display().to_string()).unwrap_or_default();
                        j.record.received = size;
                        j.record.total = size;
                        j.note = out.note;
                    });
                }
                Err(Halt::Canceled) => settle(id, "canceled", "", false, |_| {}),
                Err(Halt::Failed(reason)) => settle(id, "interrupted", &reason, false, |_| {}),
                Err(_) => settle(id, "canceled", "", false, |_| {}),
            }
        })
        .map_err(|e| {
            lock(&JOBS).remove(&id);
            e.to_string()
        })?;
    Ok(id)
}

fn launch(req: Request, dir: PathBuf, kind: &'static str, origin: Option<crate::host::downloads::Origin>) -> Result<i64, String> {
    let id = crate::host::downloads::next_id();
    let control = Arc::new(Control::default());
    let progress = Arc::new(Progress::default());
    let dot = if req.ext.is_empty() { "" } else { "." };
    let record = DownloadRecord {
        id,
        url: req.source_url.clone(),
        path: dir.join(format!("{}{dot}{}", req.stem, req.ext)).display().to_string(),
        mime: req.mime.clone(),
        total: 0,
        received: 0,
        state: "progress".into(),
        started: now_ms(),
        ended: None,
    };
    lock(&JOBS).insert(
        id,
        Running {
            record,
            tab: req.tab.clone(),
            control: control.clone(),
            progress: progress.clone(),
            live: req.plan.live,
            paused: false,
            reason: String::new(),
            note: String::new(),
            last_emit: Instant::now(),
            resumable: true,
            persisted: String::new(),
            kind,
            origin,
        },
    );
    publish(id, true);
    std::thread::Builder::new()
        .name(format!("zenith-media-{id}"))
        .spawn(move || run(id, req, dir, control, progress))
        .map_err(|e| {
            lock(&JOBS).remove(&id);
            e.to_string()
        })?;
    Ok(id)
}

/// A live recording that failed, then was stopped: save what was recorded.
fn save_recording(id: i64, req: &Request, job: &Job, ctx: &Ctx, dir: &Path) {
    match job.finish(ctx, dir, &req.stem) {
        Ok(out) => complete(id, req, out),
        Err(Halt::Failed(reason)) => settle(id, "interrupted", &reason, false, |_| {}),
        Err(_) => settle(id, "canceled", "", false, |_| {}),
    }
}

fn run(id: i64, req: Request, dir: PathBuf, control: Arc<Control>, progress: Arc<Progress>) {
    let work = work_root().join(id.to_string());
    let _ = fs::create_dir_all(&work);
    let site = crate::platform::urls::host_of(&req.page_url).map(crate::platform::urls::site_of).unwrap_or("").to_string();
    let env = HostEnv { page_site: site, private: req.private };
    let done = Arc::new(AtomicBool::new(false));
    {
        let done = done.clone();
        std::thread::spawn(move || {
            while !done.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(400));
                publish(id, false);
            }
        });
    }
    let client = match Client::cef_with_policy(&req.user_agent, req.private, network_policy(&req.page_url)) {
        Ok(c) => c,
        Err(e) => {
            done.store(true, Ordering::Relaxed);
            settle(id, "interrupted", &e.to_string(), false, |_| {});
            return;
        }
    };
    let mut ctx = Ctx::new(&client, &req.headers, &env, &control, &progress, &work);
    if crate::host::config().fast_download {
        ctx.parallel = FAST_CONNECTIONS;
        ctx.connections = FAST_CONNECTIONS;
        // Streams are boosted right away; a whole file only once it is really split.
        let stream = |s: &Source| matches!(s, Source::Hls(_) | Source::Segments { .. });
        if stream(&req.plan.main) || req.plan.audio.as_ref().is_some_and(stream) {
            progress.fast.store(true, Ordering::Relaxed);
        }
    }
    let mut job = Job::new(req.plan.clone(), &work).with_audio_format(req.audio_format, req.source_is_audio);
    loop {
        let result = job.run(&ctx).and_then(|()| job.finish(&ctx, &dir, &req.stem));
        match result {
            Ok(out) => {
                complete(id, &req, out);
                break;
            }
            Err(Halt::Canceled) => {
                settle(id, "canceled", "", false, |_| {});
                break;
            }
            Err(Halt::Paused) | Err(Halt::Stopped) => {
                update(id, |j| j.paused = true);
                publish(id, true);
                let next = control.wait_resume();
                update(id, |j| j.paused = false);
                if next == CANCEL {
                    settle(id, "canceled", "", false, |_| {});
                    break;
                }
                // Stop only means something to a live recording (its next run finishes it).
                if next == STOP && !job.plan.live {
                    control.set(RUN);
                }
                publish(id, true);
            }
            Err(Halt::Failed(reason)) => {
                if reason == PROTECTED {
                    settle(id, "interrupted", &reason, false, |_| {});
                    break;
                }
                // Claim the wait before showing the failure, so a Cancel or Stop that already
                // arrived is not overwritten.
                if !control.set_if(RUN, PAUSE) && control.get() != PAUSE {
                    match control.get() {
                        STOP if job.plan.live => save_recording(id, &req, &job, &ctx, &dir),
                        _ => settle(id, "canceled", "", false, |_| {}),
                    }
                    break;
                }
                settle(id, "interrupted", &reason, true, |_| {});
                match control.wait_resume() {
                    RUN => {
                        update(id, |j| {
                            j.record.state = "progress".into();
                            j.record.ended = None;
                            j.reason.clear();
                        });
                        publish(id, true);
                    }
                    STOP if job.plan.live => {
                        save_recording(id, &req, &job, &ctx, &dir);
                        break;
                    }
                    _ => {
                        // Removed from the list (or canceled).
                        settle(id, "canceled", "", false, |_| {});
                        break;
                    }
                }
            }
        }
    }
    done.store(true, Ordering::Relaxed);
    let _ = fs::remove_dir_all(&work);
}

/// True when `id` is a media job (as opposed to a WebView2 download).
pub fn owns(id: i64) -> bool {
    lock(&JOBS).contains_key(&id)
}

/// pause / resume / cancel / stop from the downloads UI.
pub fn action(id: i64, action: &str) -> Result<(), String> {
    let (control, live) = {
        let jobs = lock(&JOBS);
        let j = jobs.get(&id).ok_or("download is not active")?;
        (j.control.clone(), j.live)
    };
    match action {
        // A live recording cannot pause (the stream moves on); it can only stop.
        "pause" if live => return Err("A live recording can't be paused; stop it to keep what was recorded".into()),
        "pause" => control.set(PAUSE),
        "resume" => control.set(RUN),
        "cancel" => control.set(CANCEL),
        "stop" if live => control.set(STOP),
        other => return Err(format!("unknown download action {other}")),
    }
    publish(id, true);
    Ok(())
}

/// Snapshots of every job still in memory.
pub fn active() -> Vec<DownloadEvent> {
    lock(&JOBS).values_mut().map(snapshot).collect()
}

/// Forgets a job the user removed from the list (stops it if it is waiting for a retry).
pub fn forget(id: Option<i64>) {
    let mut jobs = lock(&JOBS);
    let ids: Vec<i64> = match id {
        Some(id) => vec![id],
        None => jobs.iter().filter(|(_, j)| j.record.state != "progress").map(|(k, _)| *k).collect(),
    };
    for id in ids {
        let removable = jobs.get(&id).is_some_and(|j| j.record.state != "progress");
        if removable {
            if let Some(j) = jobs.remove(&id) {
                j.control.set(CANCEL);
            }
        }
    }
}
