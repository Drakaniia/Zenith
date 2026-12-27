//! Page context menu via CEF `ContextMenuHandler`: "Download video/audio with Zenith…" and
//! Zenith's link actions (background tab, Glance, split view, incognito window), and the
//! unprivileged PDF viewer's local actions.

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use cef::sys::cef_event_flags_t;
use cef::*;
use serde::Serialize;
use windows::Win32::Foundation::{HWND, POINT};
use windows::Win32::Graphics::Gdi::{ClientToScreen, ScreenToClient};
use windows::Win32::UI::HiDpi::GetDpiForWindow;

use super::{is_web, OpenRequest, TabShared};
use crate::host::cef_app::cef_str;
use crate::host::{emit_tab, emit_to_window, with_host};
use crate::pdf::context_menu as pdf_menu;

const MAX_MENU_ITEMS: usize = 512;
const MAX_MENU_DEPTH: usize = 16;
static NEXT_REQUEST_ID: AtomicU64 = AtomicU64::new(1);

struct PendingPageMenu {
    request_id: u64,
    callback: RunContextMenuCallback,
}

// CEF context menu callbacks live on the UI thread; keep them thread-local so no raw pointer crosses threads.
thread_local! {
    static PENDING_MENUS: RefCell<HashMap<String, PendingPageMenu>> = RefCell::new(HashMap::new());
}

fn is_false(b: &bool) -> bool {
    !*b
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PageMenuItem {
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hint: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    separator: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    disabled: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    checked: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    children: Option<Vec<PageMenuItem>>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PageMenuPayload {
    request_id: u64,
    x: f64,
    y: f64,
    items: Vec<PageMenuItem>,
}

fn strip_mnemonic(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '&' {
            if let Some(&next) = chars.peek() {
                out.push(next);
                chars.next();
            }
        } else {
            out.push(ch);
        }
    }
    out
}

fn format_accelerator(key_code: i32, shift: bool, ctrl: bool, alt: bool) -> Option<String> {
    if key_code <= 0 {
        return None;
    }
    let key = match key_code {
        8 => "Backspace".to_string(),
        13 => "Enter".to_string(),
        27 => "Esc".to_string(),
        46 => "Del".to_string(),
        48..=57 => ((key_code as u8) as char).to_string(),
        65..=90 => ((key_code as u8) as char).to_string(),
        112..=123 => format!("F{}", key_code - 111),
        187 => "+".to_string(),
        188 => ",".to_string(),
        189 => "-".to_string(),
        190 => ".".to_string(),
        191 => "/".to_string(),
        _ => return None,
    };
    let mut parts = Vec::new();
    if ctrl { parts.push("Ctrl"); }
    if shift { parts.push("Shift"); }
    if alt { parts.push("Alt"); }
    parts.push(&key);
    Some(parts.join("+"))
}

fn snapshot_model(model: &MenuModel, depth: usize, remaining: &mut usize) -> Vec<PageMenuItem> {
    if depth > MAX_MENU_DEPTH || *remaining == 0 {
        return Vec::new();
    }
    let count = model.count();
    let mut items = Vec::with_capacity(count.min(*remaining));
    for i in 0..count {
        if *remaining == 0 {
            break;
        }
        if model.is_visible_at(i) == 0 {
            continue;
        }
        let kind = model.type_at(i);
        if kind == MenuItemType::SEPARATOR {
            if items.last().is_some_and(|it: &PageMenuItem| !it.separator) {
                items.push(PageMenuItem {
                    id: None,
                    label: None,
                    hint: None,
                    separator: true,
                    disabled: false,
                    checked: false,
                    children: None,
                });
                *remaining -= 1;
            }
            continue;
        }
        *remaining -= 1;
        let label = strip_mnemonic(&cef_str(model.label_at(i)));
        let enabled = model.is_enabled_at(i) != 0;
        let checked = matches!(kind, MenuItemType::CHECK | MenuItemType::RADIO) && model.is_checked_at(i) != 0;
        let (mut key, mut shift, mut ctrl, mut alt) = (0, 0, 0, 0);
        let hint = (model.accelerator_at(i, Some(&mut key), Some(&mut shift), Some(&mut ctrl), Some(&mut alt)) != 0)
            .then(|| format_accelerator(key, shift != 0, ctrl != 0, alt != 0))
            .flatten();
        if kind == MenuItemType::SUBMENU {
            let children = model
                .sub_menu_at(i)
                .map(|sub| snapshot_model(&sub, depth + 1, remaining))
                .unwrap_or_default();
            items.push(PageMenuItem {
                id: None,
                label: Some(label),
                hint,
                separator: false,
                disabled: !enabled || children.is_empty(),
                checked: false,
                children: Some(children),
            });
        } else {
            items.push(PageMenuItem {
                id: Some(model.command_id_at(i)),
                label: Some(label),
                hint,
                separator: false,
                disabled: !enabled,
                checked,
                children: None,
            });
        }
    }
    while items.last().is_some_and(|it| it.separator) {
        items.pop();
    }
    items
}

fn menu_coords(shared: &TabShared, tab_x: i32, tab_y: i32) -> (f64, f64) {
    let window = shared.window();
    let container = HWND(shared.container_hwnd.load(Ordering::Acquire) as *mut _);
    let win_hwnd = with_host(|h| h.wins.get(&window).map(|w| w.hwnd)).flatten();
    let Some(win_hwnd) = win_hwnd else {
        return (tab_x as f64, tab_y as f64);
    };
    let dpi = unsafe { GetDpiForWindow(win_hwnd) };
    let scale = if dpi > 0 { dpi as f64 / 96.0 } else { 1.0 };
    if container.is_invalid() {
        return (tab_x as f64, tab_y as f64);
    }
    let mut origin = POINT { x: 0, y: 0 };
    unsafe {
        let _ = ClientToScreen(container, &mut origin);
        let _ = ScreenToClient(win_hwnd, &mut origin);
    }
    (origin.x as f64 / scale + tab_x as f64, origin.y as f64 / scale + tab_y as f64)
}

pub fn respond(window: &str, request_id: u64, command_id: Option<i32>, ctrl: bool, shift: bool, alt: bool) {
    let pending = PENDING_MENUS.with(|m| {
        let mut map = m.borrow_mut();
        if map.get(window).is_some_and(|p| p.request_id == request_id) {
            map.remove(window)
        } else {
            None
        }
    });
    let Some(pending) = pending else { return };
    if let Some(id) = command_id {
        let mut raw = 0u32;
        if shift { raw |= cef_event_flags_t::EVENTFLAG_SHIFT_DOWN.0 as u32; }
        if ctrl { raw |= cef_event_flags_t::EVENTFLAG_CONTROL_DOWN.0 as u32; }
        if alt { raw |= cef_event_flags_t::EVENTFLAG_ALT_DOWN.0 as u32; }
        pending.callback.cont(id, EventFlags::from(cef_event_flags_t(raw as i32)));
    } else {
        pending.callback.cancel();
    }
}

const CMD_DOWNLOAD_MEDIA: i32 = 26500;
const CMD_LINK_BACKGROUND: i32 = 26501;
const CMD_LINK_GLANCE: i32 = 26502;
const CMD_LINK_SPLIT: i32 = 26503;
const CMD_LINK_INCOGNITO: i32 = 26504;
const CMD_INSPECT_ELEMENT: i32 = 26505;
const CMD_SEARCH_GLANCE: i32 = 26506;
const CMD_TRANSLATE_SELECTION: i32 = 26507;
const CMD_SEARCH_TAB: i32 = 26508;
/// Chromium's built-in `IDC_CONTENT_CONTEXT_INSPECTELEMENT` command ID, intercepted so it opens
/// Zenith's docked DevTools instead of a detached popup.
const IDC_INSPECT_ELEMENT: i32 = 50154;

wrap_context_menu_handler! {
    pub(super) struct TabContextMenuHandler {
        shared: Arc<TabShared>,
        pdf_target: RefCell<Option<pdf_menu::ViewerTarget>>,
    }

    impl ContextMenuHandler {
        fn on_before_context_menu(
            &self,
            browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            params: Option<&mut ContextMenuParams>,
            model: Option<&mut MenuModel>,
        ) {
            let (Some(params), Some(model)) = (params, model) else { return };
            self.pdf_target.replace(pdf_menu::populate(browser.as_deref(), frame.as_deref(), params, model));
            let mtype = params.media_type();
            if mtype == ContextMenuMediaType::VIDEO || mtype == ContextMenuMediaType::AUDIO {
                let label = if mtype == ContextMenuMediaType::VIDEO {
                    "Download video with Zenith…"
                } else {
                    "Download audio with Zenith…"
                };
                model.insert_item_at(0, CMD_DOWNLOAD_MEDIA, Some(&CefString::from(label)));
                model.insert_separator_at(1);
            }

            let link = cef_str(params.link_url());
            if is_web(&link) {
                let mut idx = 0usize;
                for (cmd, label) in [
                    (CMD_LINK_BACKGROUND, "Open link in new tab"),
                    (CMD_LINK_GLANCE, "Open link in Glance"),
                    (CMD_LINK_SPLIT, "Open link in split view"),
                    (CMD_LINK_INCOGNITO, "Open link in incognito window"),
                ] {
                    model.insert_item_at(idx, cmd, Some(&CefString::from(label)));
                    idx += 1;
                }
                model.insert_separator_at(idx);
            }

            let sel = cef_str(params.selection_text()).trim().to_string();
            if !sel.is_empty() {
                let preview: String = sel.chars().take(28).collect();
                let suffix = if sel.chars().count() > 28 { "…" } else { "" };
                let label = format!("Search “{preview}{suffix}” in Glance");
                model.insert_item_at(0, CMD_SEARCH_GLANCE, Some(&CefString::from(label.as_str())));
                model.insert_item_at(1, CMD_SEARCH_TAB, Some(&CefString::from("Search selection in new tab")));
                if sel.chars().count() <= 5000 {
                    model.insert_item_at(2, CMD_TRANSLATE_SELECTION, Some(&CefString::from("Translate selection with Google")));
                    model.insert_separator_at(3);
                } else {
                    model.insert_separator_at(2);
                }
            }

            if model.index_of(IDC_INSPECT_ELEMENT) < 0 && model.index_of(CMD_INSPECT_ELEMENT) < 0 {
                if model.count() > 0 {
                    model.add_separator();
                }
                model.add_item(CMD_INSPECT_ELEMENT, Some(&CefString::from("Inspect")));
            }
        }

        fn run_context_menu(
            &self,
            _browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            params: Option<&mut ContextMenuParams>,
            model: Option<&mut MenuModel>,
            callback: Option<&mut RunContextMenuCallback>,
        ) -> ::std::os::raw::c_int {
            let (Some(params), Some(model), Some(callback)) = (params, model, callback) else { return 0 };
            let mut remaining = MAX_MENU_ITEMS;
            let items = snapshot_model(model, 1, &mut remaining);
            if items.is_empty() {
                callback.cancel();
                return 1;
            }
            let window = self.shared.window();
            let request_id = NEXT_REQUEST_ID.fetch_add(1, Ordering::Relaxed);
            PENDING_MENUS.with(|m| {
                if let Some(prev) = m.borrow_mut().insert(
                    window.clone(),
                    PendingPageMenu { request_id, callback: callback.clone() },
                ) {
                    prev.callback.cancel();
                }
            });
            let (x, y) = menu_coords(&self.shared, params.xcoord(), params.ycoord());
            emit_to_window(&window, "page-context-menu", PageMenuPayload { request_id, x, y, items });
            1
        }

        fn on_context_menu_dismissed(&self, _browser: Option<&mut Browser>, _frame: Option<&mut Frame>) {
            let window = self.shared.window();
            if let Some(prev) = PENDING_MENUS.with(|m| m.borrow_mut().remove(&window)) {
                prev.callback.cancel();
            }
        }

        fn on_context_menu_command(
            &self,
            browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            params: Option<&mut ContextMenuParams>,
            command_id: ::std::os::raw::c_int,
            _event_flags: EventFlags,
        ) -> ::std::os::raw::c_int {
            let Some(params) = params else { return 0 };
            if pdf_menu::handle(self.pdf_target.take(), browser.as_deref(), frame.as_deref(), params, command_id) {
                return 1;
            }
            let id = self.shared.id();
            match command_id {
                CMD_DOWNLOAD_MEDIA => {
                    let src = cef_str(params.source_url());
                    crate::media::sniff::request_panel(&id, &src);
                    1
                }
                CMD_LINK_BACKGROUND | CMD_LINK_GLANCE | CMD_LINK_SPLIT | CMD_LINK_INCOGNITO => {
                    let link = cef_str(params.link_url());
                    if !is_web(&link) {
                        return 0;
                    }
                    if command_id == CMD_LINK_INCOGNITO {
                        crate::incognito::open_window(vec![link]);
                        return 1;
                    }
                    let kind = match command_id {
                        CMD_LINK_GLANCE => "glance",
                        CMD_LINK_SPLIT => "split",
                        _ => "background",
                    };
                    emit_tab(
                        &id,
                        "tab-open-request",
                        OpenRequest {
                            url: link,
                            opener_id: Some(id.clone()),
                            kind: kind.into(),
                            origin: None,
                        },
                    );
                    1
                }
                CMD_SEARCH_GLANCE | CMD_SEARCH_TAB | CMD_TRANSLATE_SELECTION => {
                    let sel = cef_str(params.selection_text()).trim().to_string();
                    if sel.is_empty() || (command_id == CMD_TRANSLATE_SELECTION && sel.chars().count() > 5000) {
                        return 0;
                    }
                    emit_tab(
                        &id,
                        "tab-open-request",
                        OpenRequest {
                            url: sel,
                            opener_id: Some(id.clone()),
                            kind: match command_id {
                                CMD_TRANSLATE_SELECTION => "translate-selection",
                                CMD_SEARCH_TAB => "tab-search",
                                _ => "glance-search",
                            }.into(),
                            origin: None,
                        },
                    );
                    1
                }
                CMD_INSPECT_ELEMENT | IDC_INSPECT_ELEMENT => {
                    let pt = Point { x: params.xcoord(), y: params.ycoord() };
                    let _ = crate::host::open_tab_devtools(&id, Some(pt), true);
                    1
                }
                _ => 0,
            }
        }
    }
}
