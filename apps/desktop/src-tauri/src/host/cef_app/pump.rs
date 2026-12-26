//! The hidden message-only window that drives CEF's external message pump (Win32 loop).

use std::cell::Cell;
use std::sync::atomic::{AtomicIsize, Ordering};

use windows::core::w;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::*;

static PUMP_HWND: AtomicIsize = AtomicIsize::new(0);

const WM_CEF_WORK: u32 = WM_APP + 1;
const WM_CEF_TIMER: u32 = WM_APP + 2;
const WM_CEF_QUIT: u32 = WM_APP + 3;
const PUMP_TIMER_ID: usize = 1;
const MAX_PUMP_DELAY_MS: u32 = 33;
const QUITTING_PUMP_DELAY_MS: u32 = 8;

fn pump_cap_ms() -> u32 {
    if crate::app::is_quitting() {
        QUITTING_PUMP_DELAY_MS
    } else {
        MAX_PUMP_DELAY_MS
    }
}

thread_local! {
    static IN_WORK: Cell<bool> = const { Cell::new(false) };
    static PENDING_WORK: Cell<bool> = const { Cell::new(false) };
}

fn do_pump_work(hwnd: HWND) {
    if IN_WORK.get() {
        PENDING_WORK.set(true);
        return;
    }
    IN_WORK.set(true);
    // CEF can return without scheduling another callback while the first window is hidden.
    // Keep a fallback deadline. An explicit CEF request can still wake us sooner.
    unsafe {
        let _ = SetTimer(Some(hwnd), PUMP_TIMER_ID, pump_cap_ms(), None);
    }
    cef::do_message_loop_work();
    IN_WORK.set(false);
    if PENDING_WORK.replace(false) {
        unsafe {
            let _ = PostMessageW(Some(hwnd), WM_CEF_WORK, WPARAM(0), LPARAM(0));
        }
    }
}

unsafe extern "system" fn pump_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_CEF_WORK => {
            let _ = KillTimer(Some(hwnd), PUMP_TIMER_ID);
            do_pump_work(hwnd);
            LRESULT(0)
        }
        WM_CEF_TIMER => {
            let _ = SetTimer(Some(hwnd), PUMP_TIMER_ID, wparam.0 as u32, None);
            LRESULT(0)
        }
        WM_TIMER if wparam.0 == PUMP_TIMER_ID => {
            let _ = KillTimer(Some(hwnd), PUMP_TIMER_ID);
            do_pump_work(hwnd);
            LRESULT(0)
        }
        WM_CEF_QUIT => {
            PostQuitMessage(0);
            LRESULT(0)
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

/// Creates the hidden message-only window that drives CEF's external message pump.
pub fn init_message_pump() -> Result<(), String> {
    unsafe {
        let hinstance = GetModuleHandleW(None).map_err(|e| format!("GetModuleHandleW: {e}"))?;
        let wc = WNDCLASSW {
            lpfnWndProc: Some(pump_wnd_proc),
            hInstance: hinstance.into(),
            lpszClassName: w!("ZenithCefPump"),
            ..Default::default()
        };
        RegisterClassW(&wc);
        let hwnd = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            w!("ZenithCefPump"),
            w!(""),
            WINDOW_STYLE(0),
            0,
            0,
            0,
            0,
            Some(HWND_MESSAGE),
            None,
            Some(hinstance.into()),
            None,
        )
        .map_err(|e| format!("CreateWindowExW pump: {e}"))?;
        PUMP_HWND.store(hwnd.0 as isize, Ordering::Release);
    }
    Ok(())
}

pub fn run_message_pump() {
    schedule_work(0);
    let mut msg = MSG::default();
    unsafe {
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}

pub fn quit_message_pump() {
    let raw = PUMP_HWND.load(Ordering::Acquire);
    if raw != 0 {
        unsafe {
            let _ = PostMessageW(Some(HWND(raw as *mut _)), WM_CEF_QUIT, WPARAM(0), LPARAM(0));
        }
    }
}

pub fn destroy_message_pump() {
    let raw = PUMP_HWND.swap(0, Ordering::AcqRel);
    if raw != 0 {
        unsafe {
            let _ = DestroyWindow(HWND(raw as *mut _));
        }
    }
}

/// Asks the pump window to run CEF work now (`delay_ms <= 0`) or after a short timer.
pub fn schedule_work(delay_ms: i64) {
    let raw = PUMP_HWND.load(Ordering::Acquire);
    if raw == 0 {
        return;
    }
    let hwnd = HWND(raw as *mut _);
    unsafe {
        if delay_ms <= 0 {
            let _ = PostMessageW(Some(hwnd), WM_CEF_WORK, WPARAM(0), LPARAM(0));
        } else {
            let ms = delay_ms.clamp(1, i64::from(pump_cap_ms())) as usize;
            let _ = PostMessageW(Some(hwnd), WM_CEF_TIMER, WPARAM(ms), LPARAM(0));
        }
    }
}
