use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::path::Path;
use std::process::Command;
use std::sync::atomic::Ordering;
use std::time::Instant;

use serde::{Deserialize, Serialize};

use super::super::engine::DownloadPlan;
use super::{make_entry, Inner, JobEntry, JobSnapshot};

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
