//! Borderless Win32 card window, DWM rounded corners, theme tracking, input and animation loop.

use std::ffi::c_void;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Instant;

use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Dwm::{
    DwmExtendFrameIntoClientArea, DwmSetWindowAttribute, DWMWA_BORDER_COLOR,
    DWMWA_USE_IMMERSIVE_DARK_MODE, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
};
use windows::Win32::Graphics::Gdi::{
    BeginPaint, EndPaint, GetMonitorInfoW, InvalidateRect, MonitorFromPoint, ScreenToClient,
    MONITORINFO, MONITOR_DEFAULTTOPRIMARY, PAINTSTRUCT,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
use windows::Win32::UI::Controls::{MARGINS, WM_MOUSELEAVE};
use windows::Win32::UI::HiDpi::{GetDpiForSystem, GetDpiForWindow};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    TrackMouseEvent, TME_LEAVE, TRACKMOUSEEVENT, VK_ESCAPE, VK_RETURN, VK_SPACE, VK_TAB,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetClientRect, GetMessageW,
    GetWindowLongPtrW, KillTimer, LoadCursorW, LoadIconW, PostQuitMessage, RegisterClassW,
    SetTimer, SetWindowLongPtrW, SetWindowPos, ShowWindow, TranslateMessage, CS_HREDRAW,
    CS_VREDRAW, GWLP_USERDATA, HTCAPTION, HTCLIENT, IDC_ARROW, MSG, SWP_NOACTIVATE, SWP_NOMOVE,
    SWP_NOZORDER, SW_SHOW, WM_APP, WM_CLOSE, WM_DESTROY, WM_DPICHANGED, WM_ERASEBKGND, WM_KEYDOWN,
    WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEMOVE, WM_NCHITTEST, WM_PAINT, WM_SETTINGCHANGE, WM_SIZE,
    WM_TIMER, WNDCLASSW, WS_CLIPCHILDREN, WS_EX_APPWINDOW, WS_POPUP, WS_SYSMENU,
};

use crate::render::Renderer;
use crate::theme::{
    FrameView, HitControl, Palette, CARD_HEIGHT_ERROR, CARD_HEIGHT_PROGRESS, CARD_WIDTH,
    CLOSE_RECT, ERROR_CLOSE_RECT, ERROR_RETRY_RECT,
};
use crate::worker::{spawn_worker, wait_for_cleanup, SharedState, UiSnapshot};

const WM_APP_STATE: u32 = WM_APP + 1;
const TIMER_ANIM: usize = 1;
const TIMER_MS: u32 = 16;

#[cfg(feature = "preview")]
const WINDOW_TITLE: &str = "Zenith Preview Setup";
#[cfg(not(feature = "preview"))]
const WINDOW_TITLE: &str = "Zenith Setup";

struct AppWindow {
    hwnd: HWND,
    renderer: Renderer,
    state: Arc<SharedState>,
    snap: UiSnapshot,
    dpi: f32,
    dark: bool,
    rounded_by_dwm: bool,
    started_at: Instant,
    display_progress: f32,
    hovered: HitControl,
    pressed: HitControl,
    focused: HitControl,
    tracking_mouse: bool,
    timer_running: bool,
    is_error_height: bool,
}

fn system_prefers_dark() -> bool {
    let mut value: u32 = 1;
    let mut size = std::mem::size_of::<u32>() as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            w!(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"),
            w!("AppsUseLightTheme"),
            RRF_RT_REG_DWORD,
            None,
            Some(&mut value as *mut u32 as *mut c_void),
            Some(&mut size),
        )
    };
    status.is_ok() && value == 0
}

fn apply_dwm_style(hwnd: HWND, dark: bool) -> bool {
    let dark_val: i32 = if dark { 1 } else { 0 };
    let _ = unsafe {
        DwmSetWindowAttribute(
            hwnd,
            DWMWA_USE_IMMERSIVE_DARK_MODE,
            &dark_val as *const i32 as *const c_void,
            std::mem::size_of::<i32>() as u32,
        )
    };

    // Extends a 1px glass margin so DWM paints the native drop shadow on WS_POPUP.
    let margins = MARGINS {
        cxLeftWidth: 0,
        cxRightWidth: 0,
        cyTopHeight: 1,
        cyBottomHeight: 0,
    };
    let _ = unsafe { DwmExtendFrameIntoClientArea(hwnd, &margins) };

    let pref = DWMWCP_ROUND.0;
    let rounded = unsafe {
        DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            &pref as *const i32 as *const c_void,
            std::mem::size_of::<i32>() as u32,
        )
        .is_ok()
    };
    if rounded {
        let border = Palette::for_theme(dark).border_colorref;
        let _ = unsafe {
            DwmSetWindowAttribute(
                hwnd,
                DWMWA_BORDER_COLOR,
                &border as *const u32 as *const c_void,
                std::mem::size_of::<u32>() as u32,
            )
        };
    }
    rounded
}

impl AppWindow {
    fn scale(&self, dip: f32) -> i32 {
        (dip * self.dpi / 96.0).round() as i32
    }

    fn card_height(&self) -> f32 {
        if self.snap.error.is_some() {
            CARD_HEIGHT_ERROR
        } else {
            CARD_HEIGHT_PROGRESS
        }
    }

    fn sync_height(&mut self) {
        let want_error = self.snap.error.is_some();
        if want_error == self.is_error_height {
            return;
        }
        self.is_error_height = want_error;
        let w = self.scale(CARD_WIDTH);
        let h = self.scale(self.card_height());
        unsafe {
            let _ = SetWindowPos(self.hwnd, None, 0, 0, w, h, SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
        }
    }

    fn set_timer_active(&mut self, active: bool) {
        if active == self.timer_running {
            return;
        }
        self.timer_running = active;
        unsafe {
            if active {
                let _ = SetTimer(Some(self.hwnd), TIMER_ANIM, TIMER_MS, None);
            } else {
                let _ = KillTimer(Some(self.hwnd), TIMER_ANIM);
            }
        }
    }

    fn hit_test(&self, px: i32, py: i32) -> HitControl {
        let x = px as f32 * 96.0 / self.dpi;
        let y = py as f32 * 96.0 / self.dpi;
        if CLOSE_RECT.contains(x, y) {
            return HitControl::Close;
        }
        if self.snap.error.is_some() {
            if ERROR_RETRY_RECT.contains(x, y) {
                return HitControl::Retry;
            }
            if ERROR_CLOSE_RECT.contains(x, y) {
                return HitControl::ErrorClose;
            }
        }
        HitControl::None
    }

    fn invalidate(&self) {
        unsafe {
            let _ = InvalidateRect(Some(self.hwnd), None, false);
        }
    }

    fn request_close(&self) {
        if self.snap.error.is_none() && !self.snap.cancellable {
            return;
        }
        self.state.cancelled.store(true, Ordering::Relaxed);
        unsafe {
            let _ = DestroyWindow(self.hwnd);
        }
    }

    fn retry(&mut self) {
        self.state.cancelled.store(true, Ordering::Relaxed);
        let new_state = SharedState::new(self.hwnd, WM_APP_STATE);
        self.state = Arc::clone(&new_state);
        self.snap = UiSnapshot::default();
        self.display_progress = 0.0;
        self.hovered = HitControl::None;
        self.pressed = HitControl::None;
        self.focused = HitControl::None;
        self.started_at = Instant::now();
        self.sync_height();
        self.set_timer_active(true);
        self.invalidate();
        spawn_worker(new_state);
    }

    fn on_state_changed(&mut self) {
        self.snap = self.state.snapshot();
        if self.snap.done {
            self.set_timer_active(false);
            unsafe {
                let _ = DestroyWindow(self.hwnd);
            }
            return;
        }
        if self.snap.error.is_some() {
            self.set_timer_active(false);
            self.focused = HitControl::Retry;
            self.pressed = HitControl::None;
        } else {
            self.set_timer_active(true);
        }
        self.sync_height();
        self.invalidate();
    }

    fn on_tick(&mut self) {
        if self.snap.error.is_some() {
            self.set_timer_active(false);
            return;
        }
        if let Some(permille) = self.snap.progress_permille {
            let target = permille as f32 / 1000.0;
            let diff = target - self.display_progress;
            if diff.abs() < 0.002 {
                self.display_progress = target;
            } else {
                self.display_progress += diff * 0.22;
            }
        }
        self.invalidate();
    }

    fn activate(&mut self, ctrl: HitControl) {
        match ctrl {
            HitControl::Close | HitControl::ErrorClose => self.request_close(),
            HitControl::Retry => self.retry(),
            HitControl::None => {}
        }
    }

    fn paint(&mut self) {
        let mut ps = PAINTSTRUCT::default();
        unsafe {
            let _ = BeginPaint(self.hwnd, &mut ps);
            let mut rc = RECT::default();
            let _ = GetClientRect(self.hwnd, &mut rc);
            let view = FrameView {
                dark: self.dark,
                rounded_by_dwm: self.rounded_by_dwm,
                dpi: self.dpi,
                elapsed_s: self.started_at.elapsed().as_secs_f32(),
                status: &self.snap.status_text,
                detail: &self.snap.detail_text,
                progress: self.snap.progress_permille.map(|_| self.display_progress),
                cancellable: self.snap.cancellable,
                error: self.snap.error.as_deref(),
                hovered: self.hovered,
                pressed: self.pressed,
                focused: self.focused,
            };
            self.renderer.render(self.hwnd, rc, &view);
            let _ = EndPaint(self.hwnd, &ps);
        }
    }
}

unsafe extern "system" fn wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut AppWindow;
    if ptr.is_null() {
        return DefWindowProcW(hwnd, msg, wparam, lparam);
    }
    let app = &mut *ptr;

    match msg {
        WM_ERASEBKGND => LRESULT(1),
        WM_PAINT => {
            app.paint();
            LRESULT(0)
        }
        WM_SIZE => {
            let w = (lparam.0 & 0xFFFF) as u32;
            let h = ((lparam.0 >> 16) & 0xFFFF) as u32;
            app.renderer.resize(w, h, app.dpi);
            LRESULT(0)
        }
        WM_TIMER => {
            if wparam.0 == TIMER_ANIM {
                app.on_tick();
            }
            LRESULT(0)
        }
        WM_APP_STATE => {
            app.on_state_changed();
            LRESULT(0)
        }
        WM_NCHITTEST => {
            let mut pt = POINT {
                x: (lparam.0 & 0xFFFF) as i16 as i32,
                y: ((lparam.0 >> 16) & 0xFFFF) as i16 as i32,
            };
            let _ = ScreenToClient(hwnd, &mut pt);
            let hit = app.hit_test(pt.x, pt.y);
            if hit != HitControl::None {
                LRESULT(HTCLIENT as isize)
            } else {
                LRESULT(HTCAPTION as isize)
            }
        }
        WM_MOUSEMOVE => {
            if !app.tracking_mouse {
                let mut tme = TRACKMOUSEEVENT {
                    cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
                    dwFlags: TME_LEAVE,
                    hwndTrack: hwnd,
                    dwHoverTime: 0,
                };
                if TrackMouseEvent(&mut tme).is_ok() {
                    app.tracking_mouse = true;
                }
            }
            let x = (lparam.0 & 0xFFFF) as i16 as i32;
            let y = ((lparam.0 >> 16) & 0xFFFF) as i16 as i32;
            let hit = app.hit_test(x, y);
            if hit != app.hovered {
                app.hovered = hit;
                app.invalidate();
            }
            LRESULT(0)
        }
        WM_MOUSELEAVE => {
            app.tracking_mouse = false;
            if app.hovered != HitControl::None || app.pressed != HitControl::None {
                app.hovered = HitControl::None;
                app.pressed = HitControl::None;
                app.invalidate();
            }
            LRESULT(0)
        }
        WM_LBUTTONDOWN => {
            let x = (lparam.0 & 0xFFFF) as i16 as i32;
            let y = ((lparam.0 >> 16) & 0xFFFF) as i16 as i32;
            let hit = app.hit_test(x, y);
            if hit != HitControl::None {
                app.pressed = hit;
                app.invalidate();
            }
            LRESULT(0)
        }
        WM_LBUTTONUP => {
            let x = (lparam.0 & 0xFFFF) as i16 as i32;
            let y = ((lparam.0 >> 16) & 0xFFFF) as i16 as i32;
            let hit = app.hit_test(x, y);
            let prev = app.pressed;
            app.pressed = HitControl::None;
            app.invalidate();
            if prev != HitControl::None && prev == hit {
                app.activate(hit);
            }
            LRESULT(0)
        }
        WM_KEYDOWN => {
            let vk = wparam.0 as u16;
            if vk == VK_ESCAPE.0 {
                app.request_close();
            } else if app.snap.error.is_some() {
                if vk == VK_TAB.0 {
                    app.focused = if app.focused == HitControl::Retry {
                        HitControl::ErrorClose
                    } else {
                        HitControl::Retry
                    };
                    app.invalidate();
                } else if vk == VK_RETURN.0 || vk == VK_SPACE.0 {
                    app.activate(app.focused);
                }
            }
            LRESULT(0)
        }
        WM_SETTINGCHANGE => {
            let dark = system_prefers_dark();
            if dark != app.dark {
                app.dark = dark;
                app.rounded_by_dwm = apply_dwm_style(hwnd, dark);
                app.invalidate();
            }
            LRESULT(0)
        }
        WM_DPICHANGED => {
            let dpi = (wparam.0 & 0xFFFF) as f32;
            if dpi > 0.0 {
                app.dpi = dpi;
                let suggested = &*(lparam.0 as *const RECT);
                let w = app.scale(CARD_WIDTH);
                let h = app.scale(app.card_height());
                let _ = SetWindowPos(
                    hwnd,
                    None,
                    suggested.left,
                    suggested.top,
                    w,
                    h,
                    SWP_NOZORDER | SWP_NOACTIVATE,
                );
                app.renderer.resize(w as u32, h as u32, dpi);
                app.invalidate();
            }
            LRESULT(0)
        }
        WM_CLOSE => {
            app.request_close();
            LRESULT(0)
        }
        WM_DESTROY => {
            app.set_timer_active(false);
            let cleanup_state = Arc::clone(&app.state);
            wait_for_cleanup(&cleanup_state);
            PostQuitMessage(0);
            LRESULT(0)
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

fn center_on_primary(width: i32, height: i32) -> (i32, i32) {
    let mut mi = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    unsafe {
        let mon = MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY);
        if GetMonitorInfoW(mon, &mut mi).as_bool() {
            let wa = mi.rcWork;
            let x = wa.left + ((wa.right - wa.left) - width) / 2;
            let y = wa.top + ((wa.bottom - wa.top) - height) / 2;
            return (x, y);
        }
    }
    (100, 100)
}

fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

pub(crate) fn run() {
    let Ok(renderer) = Renderer::new() else {
        return;
    };

    unsafe {
        let hinst = GetModuleHandleW(None).unwrap_or_default();
        let class_name = w!("ZenithStubInstallerWindow");
        let title_w = to_wide(WINDOW_TITLE);
        let icon = LoadIconW(Some(hinst.into()), PCWSTR(1usize as *const u16)).unwrap_or_default();
        let cursor = LoadCursorW(None, IDC_ARROW).unwrap_or_default();

        let wc = WNDCLASSW {
            style: CS_HREDRAW | CS_VREDRAW,
            lpfnWndProc: Some(wnd_proc),
            hInstance: hinst.into(),
            hIcon: icon,
            hCursor: cursor,
            lpszClassName: class_name,
            ..Default::default()
        };
        RegisterClassW(&wc);

        let sys_dpi = GetDpiForSystem().max(96) as f32;
        let width = (CARD_WIDTH * sys_dpi / 96.0).round() as i32;
        let height = (CARD_HEIGHT_PROGRESS * sys_dpi / 96.0).round() as i32;
        let (x, y) = center_on_primary(width, height);

        let hwnd = match CreateWindowExW(
            WS_EX_APPWINDOW,
            class_name,
            PCWSTR(title_w.as_ptr()),
            WS_POPUP | WS_CLIPCHILDREN | WS_SYSMENU,
            x,
            y,
            width,
            height,
            None,
            None,
            Some(hinst.into()),
            None,
        ) {
            Ok(h) => h,
            Err(_) => return,
        };

        let dpi = GetDpiForWindow(hwnd).max(96) as f32;
        let dark = system_prefers_dark();
        let rounded_by_dwm = apply_dwm_style(hwnd, dark);

        let state = SharedState::new(hwnd, WM_APP_STATE);
        let mut app = Box::new(AppWindow {
            hwnd,
            renderer,
            state: Arc::clone(&state),
            snap: UiSnapshot::default(),
            dpi,
            dark,
            rounded_by_dwm,
            started_at: Instant::now(),
            display_progress: 0.0,
            hovered: HitControl::None,
            pressed: HitControl::None,
            focused: HitControl::None,
            tracking_mouse: false,
            timer_running: false,
            is_error_height: false,
        });
        app.set_timer_active(true);

        // If window DPI differs from system DPI, resize once before showing.
        if (dpi - sys_dpi).abs() > 0.5 {
            let w = app.scale(CARD_WIDTH);
            let h = app.scale(CARD_HEIGHT_PROGRESS);
            let (nx, ny) = center_on_primary(w, h);
            let _ = SetWindowPos(hwnd, None, nx, ny, w, h, SWP_NOZORDER | SWP_NOACTIVATE);
            app.renderer.resize(w as u32, h as u32, dpi);
        }

        let app_ptr = Box::into_raw(app);
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, app_ptr as isize);

        let _ = ShowWindow(hwnd, SW_SHOW);
        spawn_worker(state);

        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }

        SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
        drop(Box::from_raw(app_ptr));
    }
}
