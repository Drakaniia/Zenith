//! Transient Win32 popup for the trusted UI. The renderer keeps its closures and only
//! receives a caller-local item ID. TPM_NONOTIFY prevents IDs becoming window commands.

use std::cell::Cell;
use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use windows::core::PCWSTR;
use windows::Win32::Foundation::{POINT, RECT};
use windows::Win32::Graphics::Gdi::ClientToScreen;
use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VK_CONTROL, VK_MENU, VK_SHIFT};
use windows::Win32::UI::WindowsAndMessaging::{
    AppendMenuW, CreatePopupMenu, DestroyMenu, GetClientRect, TrackPopupMenu, HMENU, MF_CHECKED,
    MF_GRAYED, MF_POPUP, MF_SEPARATOR, MF_STRING, TPM_NONOTIFY, TPM_RETURNCMD, TPM_RIGHTBUTTON,
};

use crate::app::command::CmdResult;
use crate::app::runtime::WindowHandle;

// include/internal/cef_app_win.h: required around TrackPopupMenu on the CEF UI thread.
// This Windows-only SDK export has no safe wrapper in cef-rs 156.
unsafe extern "C" {
    fn cef_set_osmodal_loop(active: i32);
}

const MAX_ITEMS: usize = 2048;
const MAX_DEPTH: usize = 16;

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct MenuItem {
    separator: bool,
    id: Option<u32>,
    label: String,
    hint: String,
    disabled: bool,
    checked: bool,
    children: Vec<MenuItem>,
}

#[derive(Serialize)]
pub(crate) struct Selection {
    id: u32,
    mods: Modifiers,
}

#[derive(Serialize)]
struct Modifiers {
    ctrl: bool,
    shift: bool,
    alt: bool,
    middle: bool,
}

pub(crate) fn validate(items: &[MenuItem]) -> CmdResult<()> {
    fn walk(items: &[MenuItem], depth: usize, remaining: &mut usize, ids: &mut HashSet<u32>) -> CmdResult<()> {
        if depth > MAX_DEPTH || items.len() > *remaining {
            return Err("popup menu exceeds native size or depth limit".into());
        }
        *remaining -= items.len();
        for item in items {
            if let Some(id) = item.id {
                if id == 0 || item.separator || !item.children.is_empty() || !ids.insert(id) {
                    return Err("popup menu requires unique nonzero IDs on leaf commands only".into());
                }
            }
            if !item.children.is_empty() {
                if item.separator { return Err("popup separator cannot own a submenu".into()); }
                walk(&item.children, depth + 1, remaining, ids)?;
            }
        }
        Ok(())
    }
    let mut remaining = MAX_ITEMS;
    walk(items, 1, &mut remaining, &mut HashSet::new())
}

// Win32 interprets '&' as a mnemonic and tab as the start of an accelerator. Escape
// literal bookmark/profile/tab names and keep the sole tab under the host's control.
fn caption(label: &str, hint: &str) -> Vec<u16> {
    fn literal(text: &mut String, value: &str) {
        for ch in value.chars() {
            if ch == '&' { text.push('&'); }
            text.push(if ch.is_control() { ' ' } else { ch });
        }
    }
    let mut text = String::new();
    literal(&mut text, label);
    if !hint.is_empty() {
        text.push('\t');
        literal(&mut text, hint);
    }
    text.encode_utf16().chain(Some(0)).collect()
}

struct OwnedMenu(HMENU);

impl Drop for OwnedMenu {
    fn drop(&mut self) {
        // DestroyMenu recursively releases attached submenus.
        unsafe { let _ = DestroyMenu(self.0); }
    }
}

fn build(items: &[MenuItem]) -> windows::core::Result<OwnedMenu> {
    let menu = OwnedMenu(unsafe { CreatePopupMenu()? });
    for item in items {
        if item.separator {
            unsafe { AppendMenuW(menu.0, MF_SEPARATOR, 0, PCWSTR::null())?; }
            continue;
        }
        let mut flags = MF_STRING;
        if item.disabled || (item.children.is_empty() && item.id.is_none()) { flags |= MF_GRAYED; }
        if item.checked { flags |= MF_CHECKED; }
        let text = caption(&item.label, &item.hint);
        if item.children.is_empty() {
            unsafe { AppendMenuW(menu.0, flags, item.id.unwrap_or_default() as usize, PCWSTR(text.as_ptr()))?; }
        } else {
            let child = build(&item.children)?;
            unsafe { AppendMenuW(menu.0, flags | MF_POPUP, child.0.0 as usize, PCWSTR(text.as_ptr()))?; }
            // Ownership transfers to parent only on successful append.
            std::mem::forget(child);
        }
    }
    Ok(menu)
}

fn physical(css: f64, scale: f64, extent: i32) -> CmdResult<i32> {
    if !css.is_finite() || !scale.is_finite() || scale <= 0.0 || extent <= 0 {
        return Err("invalid popup anchor".into());
    }
    Ok(((css * scale).round() as i32).clamp(0, extent - 1))
}

thread_local! {
    static POPUP_ACTIVE: Cell<bool> = const { Cell::new(false) };
}

struct ModalLoopGuard;
impl ModalLoopGuard {
    fn enter() -> CmdResult<Self> {
        if POPUP_ACTIVE.replace(true) {
            return Err("popup menu already active".into());
        }
        unsafe { cef_set_osmodal_loop(1) };
        Ok(Self)
    }
}
impl Drop for ModalLoopGuard {
    fn drop(&mut self) {
        unsafe { cef_set_osmodal_loop(0) };
        POPUP_ACTIVE.set(false);
    }
}

pub(crate) fn show(win: &WindowHandle, x: f64, y: f64, items: &[MenuItem]) -> CmdResult<Option<Selection>> {
    if items.is_empty() { return Ok(None); }
    let hwnd = win.hwnd();
    let mut client = RECT::default();
    unsafe { GetClientRect(hwnd, &mut client) }.map_err(|e| e.to_string())?;
    let scale = win.scale_factor();
    let mut pt = POINT {
        x: physical(x, scale, client.right)?,
        y: physical(y, scale, client.bottom)?,
    };
    unsafe { ClientToScreen(hwnd, &mut pt).ok() }.map_err(|e| e.to_string())?;
    let menu = build(items).map_err(|e| e.to_string())?;
    // This pumps a nested Windows message loop. No host registry borrow or lock may span it,
    // and a re-entrant call must not toggle CEF's OS modal-loop flag while the outer menu runs.
    let _modal = ModalLoopGuard::enter()?;
    unsafe {
        let id = TrackPopupMenu(menu.0, TPM_RETURNCMD | TPM_NONOTIFY | TPM_RIGHTBUTTON,
            pt.x, pt.y, None, hwnd, None).0 as u32;
        // With TPM_RETURNCMD Win32 does not distinguish cancel from a tracking error.
        // Do not reopen a fallback menu after Escape or an outside click.
        if id == 0 { return Ok(None); }
        Ok(Some(Selection { id, mods: Modifiers {
            ctrl: GetKeyState(VK_CONTROL.0 as i32) < 0,
            shift: GetKeyState(VK_SHIFT.0 as i32) < 0,
            alt: GetKeyState(VK_MENU.0 as i32) < 0,
            middle: false, // Standard system menus activate on left/right click or keyboard.
        } }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use windows::Win32::UI::WindowsAndMessaging::{GetMenuItemCount, GetMenuItemID, GetMenuState, GetSubMenu, IsMenu, MF_BYPOSITION};

    #[test]
    fn native_tree_preserves_order_and_owns_submenus() {
        let items = serde_json::from_value::<Vec<MenuItem>>(json!([
            {"label":"Heading"}, {"separator":true},
            {"label":"Folder", "children":[{"label":"A&B", "id":7, "checked":true}, {"label":"Busy", "id":8, "disabled":true}]}
        ])).unwrap();
        validate(&items).unwrap();
        let menu = build(&items).unwrap();
        unsafe {
            assert_eq!(GetMenuItemCount(Some(menu.0)), 3);
            assert_ne!(GetMenuState(menu.0, 0, MF_BYPOSITION) & MF_GRAYED.0, 0);
            assert_ne!(GetMenuState(menu.0, 1, MF_BYPOSITION) & MF_SEPARATOR.0, 0);
            let child = GetSubMenu(menu.0, 2);
            assert_eq!(GetMenuItemID(child, 0), 7);
            assert_ne!(GetMenuState(child, 0, MF_BYPOSITION) & MF_CHECKED.0, 0);
            assert_ne!(GetMenuState(child, 1, MF_BYPOSITION) & MF_GRAYED.0, 0);
            drop(menu);
            assert!(!IsMenu(child).as_bool());
        }
    }

    #[test]
    fn arbitrary_labels_and_hints_are_literal_utf16() {
        let text = caption("猫 & 🐈\t\0", "X&Y\r");
        assert_eq!(String::from_utf16(&text).unwrap(), "猫 && 🐈  \tX&&Y \0");
    }

    #[test]
    fn ids_are_unique_nonzero_and_leaf_only() {
        for wire in [json!([{"id":0}]), json!([{"id":1, "separator":true}]),
            json!([{"id":1, "children":[{"id":2}]}]), json!([{"id":1},{"children":[{"id":1}]}]),
            json!([{"separator":true,"children":[{"id":1}]}])] {
            assert!(validate(&serde_json::from_value::<Vec<MenuItem>>(wire).unwrap()).is_err());
        }
    }

    #[test]
    fn caps_include_non_actionable_items_and_submenus() {
        let mut items: Vec<_> = (0..MAX_ITEMS).map(|_| MenuItem::default()).collect();
        assert!(validate(&items).is_ok());
        items.push(MenuItem::default());
        assert!(validate(&items).is_err());
        let mut items = vec![MenuItem::default()];
        for _ in 1..MAX_DEPTH { items = vec![MenuItem { children: items, ..Default::default() }]; }
        assert!(validate(&items).is_ok());
        assert!(validate(&[MenuItem { children: items, ..Default::default() }]).is_err());
    }

    #[test]
    fn css_anchor_rounds_at_monitor_scale_and_stays_in_client() {
        assert_eq!(physical(20.5, 1.5, 500).unwrap(), 31);
        assert_eq!(physical(-1.0, 2.0, 50).unwrap(), 0);
        assert_eq!(physical(26.0, 2.0, 50).unwrap(), 49);
        assert!(physical(f64::NAN, 1.0, 50).is_err());
    }
}
