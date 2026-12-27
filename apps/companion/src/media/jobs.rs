//! Concurrent download job manager with queue cap, pause/resume, persistent `downloads.json`
//! index, live progress/speed calculation, live HLS stop-and-save, retries, and safe file opening.

use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use super::engine::{self, DownloadPlan, JobControl, ProgressSink, CTL_CANCEL, CTL_PAUSE, CTL_STOP};

const INDEX_FILE: &str = "downloads.json";
const MAX_ACTIVE: usize = 2;
const MAX_HISTORY: usize = 60;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobSnapshot {
    pub id: String,
    pub title: String,
    pub url: String,
    pub quality: String,
    pub output_format: String,
    pub engine: String,
    pub is_live: bool,
    /// "queued" | "downloading" | "paused" | "completed" | "canceled" | "failed"
    pub status: String,
    pub stage: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub speed_bps: u64,
    pub percent: f32,
    pub recorded_secs: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub created_at: u64,
}

#[derive(Serialize, Deserialize)]
struct PersistedJob {
    snapshot: JobSnapshot,
    plan: DownloadPlan,
}

#[derive(Default, Serialize, Deserialize)]
struct PersistedIndex {
    seq: u64,
    jobs: Vec<PersistedJob>,
}

struct JobEntry {
    snapshot: JobSnapshot,
    plan: DownloadPlan,
    control: JobControl,
    downloaded: Arc<AtomicU64>,
    total: Arc<AtomicU64>,
    recorded_ms: Arc<AtomicU64>,
    stage: Arc<Mutex<String>>,
    last_bytes: u64,
    last_sample: Instant,
    last_emit: Instant,
}

type EventCallback = Arc<dyn Fn(JobSnapshot) + Send + Sync>;

struct Inner {
    jobs: HashMap<String, JobEntry>,
    order: Vec<String>,
    queue: VecDeque<String>,
    active: HashSet<String>,
}

pub struct JobManager {
    seq: AtomicU64,
    state_dir: Option<PathBuf>,
    inner: Mutex<Inner>,
    listener: Mutex<Option<EventCallback>>,
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn make_entry(snap: JobSnapshot, plan: DownloadPlan) -> JobEntry {
    let downloaded = Arc::new(AtomicU64::new(snap.downloaded_bytes));
    let total = Arc::new(AtomicU64::new(snap.total_bytes));
    let recorded_ms = Arc::new(AtomicU64::new(snap.recorded_secs * 1000));
    let stage = Arc::new(Mutex::new(snap.stage.clone()));
    let now = Instant::now();
    JobEntry {
        last_bytes: snap.downloaded_bytes,
        snapshot: snap,
        plan,
        control: JobControl::new(),
        downloaded,
        total,
        recorded_ms,
        stage,
        last_sample: now,
        last_emit: now,
    }
}

impl JobManager {
    pub fn new() -> Arc<Self> {
        Self::load(None)
    }

    pub fn load(state_dir: Option<PathBuf>) -> Arc<Self> {
        let mut inner = Inner {
            jobs: HashMap::new(),
            order: Vec::new(),
            queue: VecDeque::new(),
            active: HashSet::new(),
        };
        let mut next_seq = 1u64;

        if let Some(dir) = &state_dir {
            let _ = fs::create_dir_all(dir);
            let index_path = dir.join(INDEX_FILE);
            if let Ok(bytes) = fs::read(&index_path) {
                match serde_json::from_slice::<PersistedIndex>(&bytes) {
                    Ok(persisted) => {
                        next_seq = persisted.seq.max(1);
                        for mut item in persisted.jobs {
                            if matches!(item.snapshot.status.as_str(), "queued" | "downloading") {
                                item.snapshot.status = "paused".into();
                                item.snapshot.stage = "Paused".into();
                                item.snapshot.speed_bps = 0;
                            }
                            let id = item.snapshot.id.clone();
                            inner.order.push(id.clone());
                            inner.jobs.insert(id, make_entry(item.snapshot, item.plan));
                        }
                    }
                    Err(_) => {
                        // Keep corrupted index for recovery instead of silently overwriting.
                        let _ = fs::copy(&index_path, index_path.with_extension("json.bak"));
                    }
                }
            }
        }

        Arc::new(Self {
            seq: AtomicU64::new(next_seq),
            state_dir,
            inner: Mutex::new(inner),
            listener: Mutex::default(),
        })
    }

    pub fn set_listener(&self, cb: EventCallback) {
        if let Ok(mut g) = self.listener.lock() {
            *g = Some(cb);
        }
    }

    fn emit(&self, snap: JobSnapshot) {
        let cb = self.listener.lock().ok().and_then(|g| g.clone());
        if let Some(f) = cb {
            f(snap);
        }
    }

    fn staging_for(&self, id: &str) -> Option<PathBuf> {
        self.state_dir.as_ref().map(|d| d.join("partial").join(id))
    }

    fn persist_locked(&self, inner: &Inner) {
        let Some(dir) = &self.state_dir else { return };
        let jobs: Vec<PersistedJob> = inner
            .order
            .iter()
            .filter_map(|id| {
                let entry = inner.jobs.get(id)?;
                Some(PersistedJob { snapshot: entry.snapshot.clone(), plan: entry.plan.clone() })
            })
            .collect();
        let data = PersistedIndex { seq: self.seq.load(Ordering::Relaxed), jobs };
        if let Ok(json) = serde_json::to_vec_pretty(&data) {
            let _ = fs::create_dir_all(dir);
            let path = dir.join(INDEX_FILE);
            let tmp = path.with_extension("json.tmp");
            if fs::write(&tmp, json).is_ok() {
                let _ = fs::rename(&tmp, &path);
            }
        }
    }

    fn cleanup_staging(&self, plan: &DownloadPlan) {
        if let Some(dir) = &plan.staging_dir {
            let _ = fs::remove_dir_all(dir);
        }
    }

    pub fn start(
        self: &Arc<Self>,
        mut plan: DownloadPlan,
        quality_label: String,
        engine_label: String,
        is_live: bool,
    ) -> JobSnapshot {
        let id = format!("j{}", self.seq.fetch_add(1, Ordering::Relaxed));
        if plan.staging_dir.is_none() {
            plan.staging_dir = self.staging_for(&id);
        }
        let fmt = plan.output_format.clone().unwrap_or_else(|| "video".into());
        let snap = JobSnapshot {
            id: id.clone(),
            title: if plan.title.trim().is_empty() { "Video".into() } else { plan.title.clone() },
            url: plan.url.clone(),
            quality: if quality_label.is_empty() { "Best".into() } else { quality_label },
            output_format: fmt,
            engine: engine_label,
            is_live,
            status: "queued".into(),
            stage: "Queued".into(),
            downloaded_bytes: 0,
            total_bytes: 0,
            speed_bps: 0,
            percent: 0.0,
            recorded_secs: 0,
            output_path: None,
            note: None,
            error: None,
            created_at: now_ms(),
        };

        let mut inner = self.inner.lock().unwrap();
        inner.jobs.insert(id.clone(), make_entry(snap.clone(), plan));
        inner.order.insert(0, id.clone());
        inner.queue.push_back(id);
        if inner.order.len() > MAX_HISTORY {
            if let Some(old_id) = inner.order.pop() {
                if !inner.active.contains(&old_id) {
                    inner.queue.retain(|q| q != &old_id);
                    if let Some(removed) = inner.jobs.remove(&old_id) {
                        self.cleanup_staging(&removed.plan);
                    }
                } else {
                    inner.order.push(old_id);
                }
            }
        }
        self.persist_locked(&inner);
        drop(inner);

        self.emit(snap.clone());
        self.pump();
        self.get_snapshot(&snap.id).unwrap_or(snap)
    }

    fn get_snapshot(&self, id: &str) -> Option<JobSnapshot> {
        let inner = self.inner.lock().ok()?;
        inner.jobs.get(id).map(|e| e.snapshot.clone())
    }

    /// Starts queued jobs up to `MAX_ACTIVE` concurrent workers.
    fn pump(self: &Arc<Self>) {
        let mut to_spawn = Vec::new();
        {
            let mut inner = self.inner.lock().unwrap();
            while inner.active.len() < MAX_ACTIVE {
                let Some(next_id) = inner.queue.pop_front() else { break };
                let Some(entry) = inner.jobs.get_mut(&next_id) else { continue };
                if entry.snapshot.status != "queued" {
                    continue;
                }
                entry.control = JobControl::new();
                entry.snapshot.status = "downloading".into();
                entry.snapshot.stage = "Starting...".into();
                entry.snapshot.error = None;
                entry.last_bytes = entry.downloaded.load(Ordering::Relaxed);
                entry.last_sample = Instant::now();
                entry.last_emit = Instant::now();
                let snap = entry.snapshot.clone();
                let args = (
                    next_id.clone(),
                    entry.plan.clone(),
                    entry.control.clone(),
                    entry.downloaded.clone(),
                    entry.total.clone(),
                    entry.recorded_ms.clone(),
                    entry.stage.clone(),
                    snap,
                );
                inner.active.insert(next_id);
                to_spawn.push(args);
            }
            if !to_spawn.is_empty() {
                self.persist_locked(&inner);
            }
        }

        for (id, plan, ctl, downloaded, total, recorded_ms, stage, snap) in to_spawn {
            self.emit(snap);
            self.spawn_worker(id, plan, ctl, downloaded, total, recorded_ms, stage);
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn spawn_worker(
        self: &Arc<Self>,
        id: String,
        plan: DownloadPlan,
        ctl: JobControl,
        downloaded: Arc<AtomicU64>,
        total: Arc<AtomicU64>,
        recorded_ms: Arc<AtomicU64>,
        stage: Arc<Mutex<String>>,
    ) {
        let mgr = Arc::clone(self);
        let tick_mgr = Arc::clone(self);
        let tick_id = id.clone();

        let sink = ProgressSink {
            downloaded,
            total,
            recorded_ms,
            stage,
            on_tick: Arc::new(move || {
                tick_mgr.refresh_and_maybe_emit(&tick_id, false);
            }),
        };

        std::thread::spawn(move || {
            let res = engine::execute_plan(&plan, &ctl, &sink);
            let mut should_clean = false;
            let final_snap = {
                let mut inner = mgr.inner.lock().unwrap();
                inner.active.remove(&id);
                let snap = if let Some(entry) = inner.jobs.get_mut(&id) {
                    sync_metrics(entry);
                    entry.snapshot.speed_bps = 0;
                    match res {
                        Ok(out) => {
                            entry.snapshot.status = "completed".into();
                            entry.snapshot.stage = "Completed".into();
                            entry.snapshot.percent = 100.0;
                            entry.snapshot.is_live = out.is_live;
                            entry.snapshot.output_path = Some(out.output_path.display().to_string());
                            entry.snapshot.note = (!out.note.is_empty()).then_some(out.note);
                            entry.snapshot.error = None;
                            should_clean = true;
                        }
                        Err(e) if e == "paused" || ctl.is_paused() => {
                            entry.snapshot.status = "paused".into();
                            entry.snapshot.stage = "Paused".into();
                            entry.snapshot.error = None;
                        }
                        Err(e) if e == "canceled" || ctl.is_canceled() => {
                            entry.snapshot.status = "canceled".into();
                            entry.snapshot.stage = "Canceled".into();
                            entry.snapshot.error = None;
                            should_clean = true;
                        }
                        Err(e) => {
                            entry.snapshot.status = "failed".into();
                            entry.snapshot.stage = "Failed".into();
                            entry.snapshot.error = Some(e);
                        }
                    }
                    Some(entry.snapshot.clone())
                } else {
                    should_clean = true;
                    None
                };
                mgr.persist_locked(&inner);
                snap
            };
            if should_clean {
                mgr.cleanup_staging(&plan);
            }
            if let Some(s) = final_snap {
                mgr.emit(s);
            }
            mgr.pump();
        });
    }

    fn refresh_and_maybe_emit(&self, id: &str, force: bool) {
        let maybe_snap = {
            let mut inner = self.inner.lock().unwrap();
            let Some(entry) = inner.jobs.get_mut(id) else { return };
            if entry.snapshot.status != "downloading" {
                return;
            }
            let stage_changed = entry
                .stage
                .lock()
                .ok()
                .map(|s| *s != entry.snapshot.stage)
                .unwrap_or(false);
            if !force && !stage_changed && entry.last_emit.elapsed().as_millis() < 250 {
                return;
            }
            sync_metrics(entry);
            entry.last_emit = Instant::now();
            Some(entry.snapshot.clone())
        };
        if let Some(snap) = maybe_snap {
            self.emit(snap);
        }
    }

    pub fn list(&self) -> Vec<JobSnapshot> {
        let mut inner = self.inner.lock().unwrap();
        let order = inner.order.clone();
        order
            .iter()
            .filter_map(|id| {
                let entry = inner.jobs.get_mut(id)?;
                if entry.snapshot.status == "downloading" {
                    sync_metrics(entry);
                }
                Some(entry.snapshot.clone())
            })
            .collect()
    }

    pub fn pause(&self, id: &str) -> Result<JobSnapshot, String> {
        let snap = {
            let mut inner = self.inner.lock().unwrap();
            let (snap, was_queued) = {
                let entry = inner.jobs.get_mut(id).ok_or_else(|| "Job not found".to_string())?;
                if entry.snapshot.is_live {
                    return Err("Live recordings cannot be paused; use Stop & Save.".into());
                }
                let was_queued = match entry.snapshot.status.as_str() {
                    "downloading" => {
                        entry.control.state.store(CTL_PAUSE, Ordering::Relaxed);
                        entry.snapshot.stage = "Pausing...".into();
                        false
                    }
                    "queued" => {
                        entry.snapshot.status = "paused".into();
                        entry.snapshot.stage = "Paused".into();
                        entry.snapshot.speed_bps = 0;
                        true
                    }
                    _ => return Ok(entry.snapshot.clone()),
                };
                (entry.snapshot.clone(), was_queued)
            };
            if was_queued {
                inner.queue.retain(|q| q != id);
            }
            self.persist_locked(&inner);
            snap
        };
        self.emit(snap.clone());
        Ok(snap)
    }

    pub fn resume(self: &Arc<Self>, id: &str) -> Result<JobSnapshot, String> {
        let snap = {
            let mut inner = self.inner.lock().unwrap();
            let snap = {
                let entry = inner.jobs.get_mut(id).ok_or_else(|| "Job not found".to_string())?;
                if !matches!(entry.snapshot.status.as_str(), "paused" | "failed" | "canceled") {
                    return Ok(entry.snapshot.clone());
                }
                entry.snapshot.status = "queued".into();
                entry.snapshot.stage = "Queued".into();
                entry.snapshot.error = None;
                entry.snapshot.clone()
            };
            if !inner.queue.iter().any(|q| q == id) {
                inner.queue.push_back(id.to_string());
            }
            self.persist_locked(&inner);
            snap
        };
        self.emit(snap.clone());
        self.pump();
        Ok(self.get_snapshot(id).unwrap_or(snap))
    }

    pub fn cancel(&self, id: &str) -> Result<JobSnapshot, String> {
        let (snap, cleanup_plan) = {
            let mut inner = self.inner.lock().unwrap();
            let (snap, cleanup_plan, was_queued) = {
                let entry = inner.jobs.get_mut(id).ok_or_else(|| "Job not found".to_string())?;
                let mut cleanup_plan = None;
                let mut was_queued = false;
                if entry.snapshot.status == "queued" {
                    entry.snapshot.status = "canceled".into();
                    entry.snapshot.stage = "Canceled".into();
                    entry.snapshot.speed_bps = 0;
                    was_queued = true;
                    cleanup_plan = Some(entry.plan.clone());
                } else {
                    entry.control.state.store(CTL_CANCEL, Ordering::Relaxed);
                    if entry.snapshot.status == "downloading" {
                        entry.snapshot.stage = "Canceling...".into();
                    } else if entry.snapshot.status == "paused" {
                        entry.snapshot.status = "canceled".into();
                        entry.snapshot.stage = "Canceled".into();
                        cleanup_plan = Some(entry.plan.clone());
                    }
                }
                (entry.snapshot.clone(), cleanup_plan, was_queued)
            };
            if was_queued {
                inner.queue.retain(|q| q != id);
            }
            self.persist_locked(&inner);
            (snap, cleanup_plan)
        };
        if let Some(plan) = cleanup_plan {
            self.cleanup_staging(&plan);
        }
        self.emit(snap.clone());
        Ok(snap)
    }

    pub fn stop_recording(&self, id: &str) -> Result<JobSnapshot, String> {
        let snap = {
            let mut inner = self.inner.lock().unwrap();
            let entry = inner.jobs.get_mut(id).ok_or_else(|| "Job not found".to_string())?;
            if entry.snapshot.status == "downloading" {
                entry.control.state.store(CTL_STOP, Ordering::Relaxed);
                entry.snapshot.stage = "Finalizing recording...".into();
            }
            entry.snapshot.clone()
        };
        self.emit(snap.clone());
        Ok(snap)
    }

    pub fn retry(self: &Arc<Self>, id: &str) -> Result<JobSnapshot, String> {
        let (mut plan, quality, engine_name, is_live) = {
            let inner = self.inner.lock().unwrap();
            let entry = inner.jobs.get(id).ok_or_else(|| "Job not found".to_string())?;
            if entry.snapshot.status == "downloading" {
                return Err("Job is already running".into());
            }
            (
                entry.plan.clone(),
                entry.snapshot.quality.clone(),
                entry.snapshot.engine.clone(),
                entry.snapshot.is_live,
            )
        };
        plan.staging_dir = None;
        Ok(self.start(plan, quality, engine_name, is_live))
    }

    pub fn remove(&self, id: &str) -> Result<(), String> {
        let plan = {
            let mut inner = self.inner.lock().unwrap();
            if let Some(entry) = inner.jobs.get(id) {
                if entry.snapshot.status == "downloading" {
                    return Err("Pause or cancel the active download before removing it".into());
                }
            }
            inner.queue.retain(|q| q != id);
            let plan = inner.jobs.remove(id).map(|e| e.plan);
            inner.order.retain(|x| x != id);
            self.persist_locked(&inner);
            plan
        };
        if let Some(p) = plan {
            self.cleanup_staging(&p);
        }
        Ok(())
    }

    /// Opens a completed download file or reveals it in Explorer. Only allows paths that belong to
    /// a known job's `output_path` so untrusted callers cannot launch arbitrary executables.
    pub fn open_output(&self, raw_path: &str, reveal: bool) -> Result<(), String> {
        let allowed = {
            let inner = self.inner.lock().unwrap();
            inner
                .jobs
                .values()
                .filter_map(|e| e.snapshot.output_path.as_deref())
                .any(|p| p.eq_ignore_ascii_case(raw_path))
        };
        if !allowed {
            return Err("Only files downloaded in this session can be opened".into());
        }
        let path = Path::new(raw_path);
        if !path.exists() {
            return Err("Downloaded file no longer exists on disk".into());
        }
        open_in_shell(path, reveal)
    }

    pub fn open_dir(dir: &PathBuf) -> Result<(), String> {
        let _ = fs::create_dir_all(dir);
        open_in_shell(dir, false)
    }
}

fn sync_metrics(entry: &mut JobEntry) {
    let dl = entry.downloaded.load(Ordering::Relaxed);
    let tot = entry.total.load(Ordering::Relaxed);
    let rec = entry.recorded_ms.load(Ordering::Relaxed) / 1000;
    let elapsed = entry.last_sample.elapsed().as_secs_f64();
    if elapsed >= 0.4 {
        let delta = dl.saturating_sub(entry.last_bytes);
        entry.snapshot.speed_bps = (delta as f64 / elapsed) as u64;
        entry.last_bytes = dl;
        entry.last_sample = Instant::now();
    }
    entry.snapshot.downloaded_bytes = dl;
    entry.snapshot.total_bytes = tot;
    entry.snapshot.recorded_secs = rec;
    entry.snapshot.percent = if tot > 0 {
        ((dl as f64 / tot as f64) * 100.0).clamp(0.0, 99.9) as f32
    } else {
        0.0
    };
    if let Ok(st) = entry.stage.lock() {
        entry.snapshot.stage = st.clone();
    }
}

fn open_in_shell(path: &Path, reveal: bool) -> Result<(), String> {
    if reveal {
        Command::new("explorer.exe")
            .arg(format!("/select,{}", path.display()))
            .spawn()
            .map_err(|e| format!("Failed to open Explorer: {e}"))?;
    } else {
        Command::new("explorer.exe")
            .arg(path)
            .spawn()
            .map_err(|e| format!("Failed to open path: {e}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_output_rejects_untracked_paths() {
        let mgr = JobManager::new();
        assert!(mgr.open_output("C:\\Windows\\System32\\calc.exe", false).is_err());
    }

    #[test]
    fn persists_and_resets_interrupted_jobs_to_paused() {
        let mut rnd = [0u8; 8];
        let _ = getrandom::getrandom(&mut rnd);
        let dir = std::env::temp_dir().join(format!("zenith-jobs-test-{:x}", u64::from_ne_bytes(rnd)));
        fs::create_dir_all(&dir).unwrap();
        let snap = JobSnapshot {
            id: "j9".into(),
            title: "Demo".into(),
            url: "https://example.com/v.mp4".into(),
            quality: "720p".into(),
            output_format: "video".into(),
            engine: "native".into(),
            is_live: false,
            status: "downloading".into(),
            stage: "Downloading".into(),
            downloaded_bytes: 512,
            total_bytes: 1024,
            speed_bps: 100,
            percent: 50.0,
            recorded_secs: 0,
            output_path: None,
            note: None,
            error: None,
            created_at: 1,
        };
        let plan = DownloadPlan {
            url: "https://example.com/v.mp4".into(),
            probe_id: None,
            variant_id: None,
            audio_id: None,
            output_format: None,
            title: "Demo".into(),
            referer: None,
            cookies: Some("secret=1".into()),
            user_agent: None,
            output_dir: dir.clone(),
            force_ytdlp: false,
            subtitles: Vec::new(),
            staging_dir: Some(dir.join("partial").join("j9")),
        };
        let mgr = JobManager::load(Some(dir.clone()));
        {
            let mut inner = mgr.inner.lock().unwrap();
            inner.order.push("j9".into());
            inner.jobs.insert("j9".into(), make_entry(snap, plan));
            mgr.persist_locked(&inner);
        }
        let raw = fs::read_to_string(dir.join(INDEX_FILE)).unwrap();
        assert!(!raw.contains("secret=1"), "cookies must not be persisted to disk");

        let reloaded = JobManager::load(Some(dir.clone()));
        let list = reloaded.list();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].status, "paused");
        assert_eq!(list[0].speed_bps, 0);
        let _ = fs::remove_dir_all(&dir);
    }
}
