#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]


mod feed;
mod net;
mod ui;

use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::thread;

use windows::core::PCWSTR;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Controls::{
    TaskDialogIndirect, TASKDIALOGCONFIG, TASKDIALOGCONFIG_0, TDCBF_CANCEL_BUTTON,
    TDCBF_RETRY_BUTTON, TDF_CALLBACK_TIMER, TDF_SHOW_MARQUEE_PROGRESS_BAR, TDF_SHOW_PROGRESS_BAR,
    TD_ERROR_ICON,
};
use windows::Win32::UI::WindowsAndMessaging::{IDCANCEL, IDRETRY};

use ui::{td_callback, to_wide, SharedState};

#[cfg(feature = "preview")]
const APP_TITLE: &str = "Zenith Preview Setup";
#[cfg(not(feature = "preview"))]
const APP_TITLE: &str = "Zenith Setup";

fn show_error_dialog(err: &str) -> bool {
    let title_w = to_wide(APP_TITLE);
    let main_w = to_wide("Unable to install Zenith");
    let content_w = to_wide(err);
    let hinst = unsafe { GetModuleHandleW(None).unwrap_or_default() };
    let cfg = TASKDIALOGCONFIG {
        cbSize: std::mem::size_of::<TASKDIALOGCONFIG>() as u32,
        hInstance: hinst.into(),
        dwCommonButtons: TDCBF_RETRY_BUTTON | TDCBF_CANCEL_BUTTON,
        pszWindowTitle: PCWSTR(title_w.as_ptr()),
        Anonymous1: TASKDIALOGCONFIG_0 {
            pszMainIcon: TD_ERROR_ICON,
        },
        pszMainInstruction: PCWSTR(main_w.as_ptr()),
        pszContent: PCWSTR(content_w.as_ptr()),
        ..Default::default()
    };
    let mut btn = 0i32;
    let _ = unsafe { TaskDialogIndirect(&cfg, Some(&mut btn), None, None) };
    btn == IDRETRY.0
}

fn main() {
    loop {
        let state = SharedState::new();
        let state_ptr = Arc::into_raw(Arc::clone(&state));
        let title_w = to_wide(APP_TITLE);
        let main_w = to_wide("Installing Zenith");
        let content_w = to_wide("Checking for the latest version...");
        let hinst = unsafe { GetModuleHandleW(None).unwrap_or_default() };
        let cfg = TASKDIALOGCONFIG {
            cbSize: std::mem::size_of::<TASKDIALOGCONFIG>() as u32,
            hInstance: hinst.into(),
            dwFlags: TDF_SHOW_PROGRESS_BAR | TDF_SHOW_MARQUEE_PROGRESS_BAR | TDF_CALLBACK_TIMER,
            dwCommonButtons: TDCBF_CANCEL_BUTTON,
            pszWindowTitle: PCWSTR(title_w.as_ptr()),
            Anonymous1: TASKDIALOGCONFIG_0 {
                pszMainIcon: PCWSTR(1usize as *const u16),
            },
            pszMainInstruction: PCWSTR(main_w.as_ptr()),
            pszContent: PCWSTR(content_w.as_ptr()),
            pfCallback: Some(td_callback),
            lpCallbackData: state_ptr as isize,
            ..Default::default()
        };

        let mut btn = 0i32;
        let _ = unsafe { TaskDialogIndirect(&cfg, Some(&mut btn), None, None) };
        unsafe { drop(Arc::from_raw(state_ptr)) };

        if state.cancelled.load(Ordering::Relaxed) || btn == IDCANCEL.0 {
            if state.has_temp_file.load(Ordering::Relaxed) {
                for _ in 0..40 {
                    if state.cleanup_done.load(Ordering::Relaxed) {
                        break;
                    }
                    thread::sleep(std::time::Duration::from_millis(50));
                }
            }
            break;
        }
        let err = state.ui.lock().ok().and_then(|u| u.error.clone());
        match err {
            Some(msg) if show_error_dialog(&msg) => continue,
            _ => break,
        }
    }
}
