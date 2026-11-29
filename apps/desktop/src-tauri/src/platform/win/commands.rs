//! Commands for Windows integration: Zenith as the default browser, and memory use.

use super::popup_menu::{self, MenuItem, Selection};
use crate::app::command::{blocking, on_main, CmdResult};
use crate::app::runtime::{AppHandle, WindowHandle};
use crate::platform::win;

/// `win` comes from the authenticated chrome frame, never the command's arguments.
pub(crate) async fn chrome_popup_menu(
    app: AppHandle,
    win: WindowHandle,
    x: f64,
    y: f64,
    items: Vec<MenuItem>,
) -> CmdResult<Option<Selection>> {
    popup_menu::validate(&items)?;
    on_main(&app, move || {
        // The caller may have closed between IPC authorization and the posted UI task.
        if !AppHandle.get_window(win.label()).is_some_and(|w| w.hwnd() == win.hwnd()) || !win.is_focused() {
            return Ok(None);
        }
        popup_menu::show(&win, x, y, &items)
    })
    .await?
}

pub async fn default_browser_status() -> CmdResult<win::DefaultBrowserStatus> {
    blocking(win::default_browser_status).await
}

/// Registers Zenith with Windows and (by default) opens the Default apps page so the user can
/// pick it; Windows does not let apps make themselves the default silently.
pub async fn default_browser_register(open_settings: Option<bool>) -> CmdResult<()> {
    blocking(move || {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        win::register_browser(&exe)?;
        if open_settings.unwrap_or(true) {
            win::open_default_apps_settings()?;
        }
        Ok(())
    })
    .await?
}

pub async fn default_browser_unregister() -> CmdResult<()> {
    blocking(win::unregister_browser).await
}

pub async fn memory_stats() -> CmdResult<win::MemoryStats> {
    blocking(win::memory_stats).await
}

pub async fn system_memory_load() -> CmdResult<u32> {
    let load = win::system_memory_load();
    if load >= crate::host::tab::warm::MEMORY_PRESSURE_LOAD_PCT {
        let _ = crate::app::runtime::post_ui(move || crate::host::tab::release_if_pressured(load));
    }
    Ok(load)
}
