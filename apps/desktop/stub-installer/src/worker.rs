//! Background install worker and shared UI snapshot state.

use std::fs::{self, File};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
use windows::Win32::UI::WindowsAndMessaging::PostMessageW;

use crate::feed::{feed_endpoint, parse_feed_json, verify_signature};
use crate::net::http_download;

const MAX_FEED_BYTES: u64 = 512 * 1024;
const MAX_PACKAGE_BYTES: u64 = 512 * 1024 * 1024;

#[cfg(feature = "preview")]
pub(crate) const APP_TITLE: &str = "Zenith Preview";
#[cfg(not(feature = "preview"))]
pub(crate) const APP_TITLE: &str = "Zenith";

#[derive(Clone)]
pub(crate) struct UiSnapshot {
    pub(crate) status_text: String,
    pub(crate) detail_text: String,
    pub(crate) progress_permille: Option<u16>,
    pub(crate) cancellable: bool,
    pub(crate) done: bool,
    pub(crate) error: Option<String>,
}

impl Default for UiSnapshot {
    fn default() -> Self {
        Self {
            status_text: "Checking for updates...".into(),
            detail_text: String::new(),
            progress_permille: None,
            cancellable: true,
            done: false,
            error: None,
        }
    }
}

pub(crate) struct SharedState {
    pub(crate) ui: Mutex<UiSnapshot>,
    pub(crate) cancelled: AtomicBool,
    pub(crate) cancellable: AtomicBool,
    pub(crate) has_temp_file: AtomicBool,
    pub(crate) cleanup_done: AtomicBool,
    notify_hwnd: isize,
    notify_msg: u32,
}

impl SharedState {
    pub(crate) fn new(hwnd: HWND, notify_msg: u32) -> Arc<Self> {
        Arc::new(Self {
            ui: Mutex::new(UiSnapshot::default()),
            cancelled: AtomicBool::new(false),
            cancellable: AtomicBool::new(true),
            has_temp_file: AtomicBool::new(false),
            cleanup_done: AtomicBool::new(false),
            notify_hwnd: hwnd.0 as isize,
            notify_msg,
        })
    }

    pub(crate) fn snapshot(&self) -> UiSnapshot {
        self.ui
            .lock()
            .map(|u| u.clone())
            .unwrap_or_default()
    }

    fn wake(&self) {
        if self.notify_hwnd != 0 {
            let hwnd = HWND(self.notify_hwnd as *mut _);
            unsafe {
                let _ = PostMessageW(Some(hwnd), self.notify_msg, WPARAM(0), LPARAM(0));
            }
        }
    }

    fn update(
        &self,
        status: impl Into<String>,
        detail: impl Into<String>,
        progress: Option<u16>,
    ) {
        if let Ok(mut ui) = self.ui.lock() {
            ui.status_text = status.into();
            ui.detail_text = detail.into();
            ui.progress_permille = progress;
        }
        self.wake();
    }

    fn disable_cancel(&self) {
        self.cancellable.store(false, Ordering::Relaxed);
        if let Ok(mut ui) = self.ui.lock() {
            ui.cancellable = false;
        }
        self.wake();
    }

    fn finish(&self) {
        if let Ok(mut ui) = self.ui.lock() {
            ui.done = true;
            ui.progress_permille = Some(1000);
        }
        self.wake();
    }

    fn fail(&self, err: String) {
        if let Ok(mut ui) = self.ui.lock() {
            ui.error = Some(err);
        }
        self.wake();
    }
}

pub(crate) fn spawn_worker(state: Arc<SharedState>) {
    thread::spawn(move || run_install_worker(state));
}

pub(crate) fn wait_for_cleanup(state: &SharedState) {
    if state.has_temp_file.load(Ordering::Relaxed) {
        for _ in 0..40 {
            if state.cleanup_done.load(Ordering::Relaxed) {
                break;
            }
            thread::sleep(std::time::Duration::from_millis(50));
        }
    }
}

fn run_install_worker(state: Arc<SharedState>) {
    let result = (|| -> Result<(), String> {
        state.update("Checking for updates...", "", None);
        let mut feed_bytes = Vec::new();
        http_download(
            feed_endpoint(),
            MAX_FEED_BYTES,
            &state.cancelled,
            &mut feed_bytes,
            |_, _| {},
        )?;
        let (version, plat) = parse_feed_json(&feed_bytes)?;

        let tmp_path: PathBuf = std::env::temp_dir().join(format!(
            "zenith-setup-{}-{}.exe",
            std::process::id(),
            version.replace(|c: char| !c.is_ascii_alphanumeric() && c != '.', "_")
        ));

        let dl_result = (|| -> Result<(), String> {
            let file = File::create(&tmp_path)
                .map_err(|e| format!("Could not create temporary file: {e}"))?;
            state.has_temp_file.store(true, Ordering::Relaxed);
            let status_msg = format!("Downloading {APP_TITLE} {version}...");
            state.update(&status_msg, "Connecting...", Some(0));

            let mut last_key = (u16::MAX, u64::MAX);
            http_download(
                &plat.url,
                MAX_PACKAGE_BYTES,
                &state.cancelled,
                file,
                |done, total| {
                    let done_mb = done as f64 / (1024.0 * 1024.0);
                    let (permille, detail) = match total {
                        Some(t) if t > 0 => {
                            let p = ((done.saturating_mul(1000)) / t).min(1000) as u16;
                            let total_mb = t as f64 / (1024.0 * 1024.0);
                            (Some(p), format!("{done_mb:.1} / {total_mb:.1} MB"))
                        }
                        _ => (None, format!("{done_mb:.1} MB")),
                    };
                    let key = (permille.unwrap_or(0) / 5, done / (256 * 1024));
                    if key != last_key {
                        last_key = key;
                        state.update(&status_msg, detail, permille);
                    }
                },
            )?;

            state.update("Verifying signature...", "", None);
            verify_signature(&tmp_path, &plat.signature)?;

            if state.cancelled.load(Ordering::Relaxed) {
                return Err("Cancelled by user.".into());
            }
            state.disable_cancel();
            state.update(format!("Installing {APP_TITLE}..."), "", None);
            let status = std::process::Command::new(&tmp_path)
                .arg("/S")
                .status()
                .map_err(|e| format!("Failed to launch installer: {e}"))?;
            if !status.success() {
                return Err(format!("Installer exited with status {status}."));
            }
            Ok(())
        })();

        let _ = fs::remove_file(&tmp_path);
        state.cleanup_done.store(true, Ordering::Relaxed);
        dl_result
    })();

    match result {
        Ok(()) => state.finish(),
        Err(e) => {
            if !state.cancelled.load(Ordering::Relaxed) {
                state.fail(e);
            }
        }
    }
}
