//! Page context menu via CEF `ContextMenuHandler`: "Download video/audio with Zenith…" and
//! Zenith's link actions (background tab, Glance, split view, incognito window), and the
//! unprivileged PDF viewer's local actions.

use std::cell::RefCell;
use std::sync::Arc;

use cef::*;

use super::{is_web, OpenRequest, TabShared};
use crate::host::cef_app::cef_str;
use crate::host::emit_tab;
use crate::pdf::context_menu as pdf_menu;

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
