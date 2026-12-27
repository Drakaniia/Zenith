use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Instant;

use serde::{Deserialize, Serialize};

use super::super::engine::DownloadPlan;
use super::{make_entry, Inner, JobEntry, JobManager, JobSnapshot};

pub(super) const INDEX_FILE: &str = "downloads.json";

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

pub(super) fn load_persisted(state_dir: Option<&Path>) -> (u64, Inner) {
    let mut inner = Inner {
        jobs: HashMap::new(),
        order: Vec::new(),
        queue: VecDeque::new(),
        active: HashSet::new(),
    };
    let mut next_seq = 1u64;
    if let Some(dir) = state_dir {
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
                    let _ = fs::copy(&index_path, index_path.with_extension("json.bak"));
                }
            }
        }
    }
    (next_seq, inner)
}

pub(super) fn persist_index(dir: &Path, seq: u64, inner: &Inner) {
    let jobs: Vec<PersistedJob> = inner
        .order
        .iter()
        .filter_map(|id| {
            let entry = inner.jobs.get(id)?;
            Some(PersistedJob { snapshot: entry.snapshot.clone(), plan: entry.plan.clone() })
        })
        .collect();
    let data = PersistedIndex { seq, jobs };
    if let Ok(json) = serde_json::to_vec_pretty(&data) {
        let _ = fs::create_dir_all(dir);
        let path = dir.join(INDEX_FILE);
        let tmp = path.with_extension("json.tmp");
        if fs::write(&tmp, json).is_ok() {
            let _ = fs::rename(&tmp, &path);
        }
    }
}

pub(super) fn sync_metrics(entry: &mut JobEntry) {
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

pub(super) fn open_in_shell(path: &Path, reveal: bool) -> Result<(), String> {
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

/// Moves a file to the Windows Recycle Bin (recoverable) using `SHFileOperationW`.
#[cfg(windows)]
pub(super) fn trash_file(path: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::UI::Shell::{
        SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FO_DELETE,
        SHFILEOPSTRUCTW,
    };

    if !path.exists() {
        return Ok(());
    }
    let mut wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    wide.push(0);
    wide.push(0); // SHFileOperationW requires double-null terminated pFrom list.
    let mut op = SHFILEOPSTRUCTW {
        wFunc: FO_DELETE,
        pFrom: PCWSTR(wide.as_ptr()),
        fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT).0 as u16,
        ..Default::default()
    };
    let rc = unsafe { SHFileOperationW(&mut op) };
    if rc != 0 {
        return Err(format!("Failed moving file to Recycle Bin (code {rc})"));
    }
    Ok(())
}

#[cfg(not(windows))]
pub(super) fn trash_file(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Ok(());
    }
    fs::remove_file(path).map_err(|e| format!("Failed deleting file: {e}"))
}

impl JobManager {
    /// Moves a tracked job's downloaded file to the Recycle Bin and removes the job from history.
    pub fn delete_file(&self, id: &str) -> Result<(), String> {
        let (output_path, plan) = {
            let mut inner = self.inner.lock().unwrap();
            let entry = inner.jobs.get(id).ok_or_else(|| "Job not found".to_string())?;
            if entry.snapshot.status == "downloading" {
                return Err("Pause or cancel the active download before deleting it".into());
            }
            let out = entry.snapshot.output_path.clone();
            inner.queue.retain(|q| q != id);
            let plan = inner.jobs.remove(id).map(|e| e.plan);
            inner.order.retain(|x| x != id);
            self.persist_locked(&inner);
            (out, plan)
        };
        if let Some(p) = plan {
            self.cleanup_staging(&p);
        }
        if let Some(raw) = output_path {
            trash_file(Path::new(&raw))?;
        }
        Ok(())
    }

    pub fn pause_all(&self) {
        let ids: Vec<String> = {
            let inner = self.inner.lock().unwrap();
            inner
                .jobs
                .iter()
                .filter(|(_, e)| !e.snapshot.is_live && matches!(e.snapshot.status.as_str(), "downloading" | "queued"))
                .map(|(id, _)| id.clone())
                .collect()
        };
        for id in ids {
            let _ = self.pause(&id);
        }
    }

    pub fn resume_all(self: &Arc<Self>) {
        let ids: Vec<String> = {
            let inner = self.inner.lock().unwrap();
            inner
                .order
                .iter()
                .filter(|id| inner.jobs.get(*id).is_some_and(|e| e.snapshot.status == "paused"))
                .cloned()
                .collect()
        };
        for id in ids {
            let _ = self.resume(&id);
        }
    }

    pub fn clear_completed(&self) {
        let mut plans = Vec::new();
        {
            let mut inner = self.inner.lock().unwrap();
            let to_remove: Vec<String> = inner
                .order
                .iter()
                .filter(|id| {
                    inner.jobs.get(*id).is_some_and(|e| {
                        matches!(e.snapshot.status.as_str(), "completed" | "canceled" | "failed")
                    })
                })
                .cloned()
                .collect();
            for id in &to_remove {
                inner.queue.retain(|q| q != id);
                if let Some(e) = inner.jobs.remove(id) {
                    plans.push(e.plan);
                }
            }
            inner.order.retain(|id| !to_remove.contains(id));
            self.persist_locked(&inner);
        }
        for p in plans {
            self.cleanup_staging(&p);
        }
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
