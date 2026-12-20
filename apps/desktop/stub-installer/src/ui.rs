//! The install flow: shared worker/dialog state, the worker thread and the TaskDialog callback.

use std::fs::{self, File};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
use windows::Win32::UI::Controls::{
    TASKDIALOG_NOTIFICATIONS, TDE_CONTENT, TDE_MAIN_INSTRUCTION, TDM_CLICK_BUTTON,
    TDM_ENABLE_BUTTON, TDM_SET_ELEMENT_TEXT, TDM_SET_MARQUEE_PROGRESS_BAR,
    TDM_SET_PROGRESS_BAR_MARQUEE, TDM_SET_PROGRESS_BAR_POS, TDM_SET_PROGRESS_BAR_RANGE,
    TDN_BUTTON_CLICKED, TDN_CREATED, TDN_TIMER,
};
use windows::Win32::UI::WindowsAndMessaging::{SendMessageW, IDCANCEL, IDOK};

use crate::feed::{feed_endpoint, parse_feed_json, verify_signature};
use crate::net::http_download;

const MAX_FEED_BYTES: u64 = 512 * 1024;
const MAX_PACKAGE_BYTES: u64 = 512 * 1024 * 1024;

#[derive(Clone)]
pub(crate) struct UiSnapshot {
    generation: u64,
    main_text: String,
    content_text: String,
    progress_permille: Option<u16>,
    cancellable: bool,
    done: bool,
    pub(crate) error: Option<String>,
}

pub(crate) struct SharedState {
    pub(crate) ui: Mutex<UiSnapshot>,
    pub(crate) cancelled: AtomicBool,
    cancellable: AtomicBool,
    pub(crate) has_temp_file: AtomicBool,
    pub(crate) cleanup_done: AtomicBool,
    last_seen_gen: Mutex<u64>,
    is_marquee: Mutex<bool>,
    cancel_disabled: Mutex<bool>,
}

impl SharedState {
    pub(crate) fn new() -> Arc<Self> {
        Arc::new(Self {
            ui: Mutex::new(UiSnapshot {
                generation: 1,
                main_text: "Installing Zenith".into(),
                content_text: "Checking for the latest version...".into(),
                progress_permille: None,
                cancellable: true,
                done: false,
                error: None,
            }),
            cancelled: AtomicBool::new(false),
            cancellable: AtomicBool::new(true),
            has_temp_file: AtomicBool::new(false),
            cleanup_done: AtomicBool::new(false),
            last_seen_gen: Mutex::new(0),
            is_marquee: Mutex::new(true),
            cancel_disabled: Mutex::new(false),
        })
    }

    fn update(&self, main: impl Into<String>, content: impl Into<String>, progress: Option<u16>) {
        if let Ok(mut ui) = self.ui.lock() {
            ui.generation += 1;
            ui.main_text = main.into();
            ui.content_text = content.into();
            ui.progress_permille = progress;
        }
    }

    fn disable_cancel(&self) {
        self.cancellable.store(false, Ordering::Relaxed);
        if let Ok(mut ui) = self.ui.lock() {
            ui.generation += 1;
            ui.cancellable = false;
        }
    }

    fn finish(&self) {
        if let Ok(mut ui) = self.ui.lock() {
            ui.generation += 1;
            ui.done = true;
        }
    }

    fn fail(&self, err: String) {
        if let Ok(mut ui) = self.ui.lock() {
            ui.generation += 1;
            ui.error = Some(err);
        }
    }
}

pub(crate) fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn run_install_worker(state: Arc<SharedState>) {
    let result = (|| -> Result<(), String> {
        state.update("Installing Zenith", "Checking for the latest version...", None);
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
            let main_msg = format!("Downloading Zenith {version}...");
            state.update(&main_msg, "Connecting to download server...", Some(0));

            let mut last_key = (u16::MAX, u64::MAX);
            http_download(
                &plat.url,
                MAX_PACKAGE_BYTES,
                &state.cancelled,
                file,
                |done, total| {
                    let done_mb = done as f64 / (1024.0 * 1024.0);
                    let (permille, content) = match total {
                        Some(t) if t > 0 => {
                            let p = ((done.saturating_mul(1000)) / t).min(1000) as u16;
                            let total_mb = t as f64 / (1024.0 * 1024.0);
                            (Some(p), format!("{done_mb:.1} MB of {total_mb:.1} MB"))
                        }
                        _ => (None, format!("{done_mb:.1} MB downloaded")),
                    };
                    let key = (permille.unwrap_or(0) / 5, done / (256 * 1024));
                    if key != last_key {
                        last_key = key;
                        state.update(&main_msg, content, permille);
                    }
                },
            )?;

            state.update(
                format!("Verifying Zenith {version}..."),
                "Checking cryptographic signature...",
                None,
            );
            verify_signature(&tmp_path, &plat.signature)?;

            if state.cancelled.load(Ordering::Relaxed) {
                return Err("Cancelled by user.".into());
            }
            state.disable_cancel();
            state.update(
                format!("Installing Zenith {version}..."),
                "Setting up Zenith on your computer...",
                None,
            );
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

pub(crate) unsafe extern "system" fn td_callback(
    hwnd: HWND,
    msg: TASKDIALOG_NOTIFICATIONS,
    wparam: WPARAM,
    _lparam: LPARAM,
    lp_ref_data: isize,
) -> windows::core::HRESULT {
    let state = &*(lp_ref_data as *const SharedState);
    if msg == TDN_CREATED {
        let _ = SendMessageW(
            hwnd,
            TDM_SET_PROGRESS_BAR_MARQUEE.0 as u32,
            Some(WPARAM(1)),
            Some(LPARAM(30)),
        );
        let ptr = lp_ref_data as *const SharedState;
        Arc::increment_strong_count(ptr);
        let worker_state = Arc::from_raw(ptr);
        thread::spawn(move || run_install_worker(worker_state));
    } else if msg == TDN_BUTTON_CLICKED {
        if wparam.0 as i32 == IDCANCEL.0 {
            if !state.cancellable.load(Ordering::Relaxed) {
                return windows::core::HRESULT(1); // S_FALSE: keep dialog open while NSIS installs
            }
            state.cancelled.store(true, Ordering::Relaxed);
        }
    } else if msg == TDN_TIMER {
        let snapshot = state.ui.lock().ok().map(|u| u.clone());
        if let Some(ui) = snapshot {
            let mut last = state.last_seen_gen.lock().unwrap();
            if ui.generation != *last {
                *last = ui.generation;
                if ui.done || ui.error.is_some() {
                    let _ = SendMessageW(
                        hwnd,
                        TDM_CLICK_BUTTON.0 as u32,
                        Some(WPARAM(IDOK.0 as usize)),
                        Some(LPARAM(0)),
                    );
                    return windows::core::HRESULT(0);
                }
                if !ui.cancellable {
                    let mut disabled = state.cancel_disabled.lock().unwrap();
                    if !*disabled {
                        *disabled = true;
                        let _ = SendMessageW(
                            hwnd,
                            TDM_ENABLE_BUTTON.0 as u32,
                            Some(WPARAM(IDCANCEL.0 as usize)),
                            Some(LPARAM(0)),
                        );
                    }
                }
                let main_w = to_wide(&ui.main_text);
                let content_w = to_wide(&ui.content_text);
                let _ = SendMessageW(
                    hwnd,
                    TDM_SET_ELEMENT_TEXT.0 as u32,
                    Some(WPARAM(TDE_MAIN_INSTRUCTION.0 as usize)),
                    Some(LPARAM(main_w.as_ptr() as isize)),
                );
                let _ = SendMessageW(
                    hwnd,
                    TDM_SET_ELEMENT_TEXT.0 as u32,
                    Some(WPARAM(TDE_CONTENT.0 as usize)),
                    Some(LPARAM(content_w.as_ptr() as isize)),
                );
                let mut marquee = state.is_marquee.lock().unwrap();
                match ui.progress_permille {
                    Some(pos) => {
                        if *marquee {
                            *marquee = false;
                            let _ = SendMessageW(
                                hwnd,
                                TDM_SET_MARQUEE_PROGRESS_BAR.0 as u32,
                                Some(WPARAM(0)),
                                Some(LPARAM(0)),
                            );
                            let range = ((1000u32) << 16) as isize;
                            let _ = SendMessageW(
                                hwnd,
                                TDM_SET_PROGRESS_BAR_RANGE.0 as u32,
                                Some(WPARAM(0)),
                                Some(LPARAM(range)),
                            );
                        }
                        let _ = SendMessageW(
                            hwnd,
                            TDM_SET_PROGRESS_BAR_POS.0 as u32,
                            Some(WPARAM(pos as usize)),
                            Some(LPARAM(0)),
                        );
                    }
                    None => {
                        if !*marquee {
                            *marquee = true;
                            let _ = SendMessageW(
                                hwnd,
                                TDM_SET_MARQUEE_PROGRESS_BAR.0 as u32,
                                Some(WPARAM(1)),
                                Some(LPARAM(0)),
                            );
                            let _ = SendMessageW(
                                hwnd,
                                TDM_SET_PROGRESS_BAR_MARQUEE.0 as u32,
                                Some(WPARAM(1)),
                                Some(LPARAM(30)),
                            );
                        }
                    }
                }
            }
        }
    }
    windows::core::HRESULT(0)
}
