//! Native tab menu for the PDF viewer. CEF supplies the context snapshot and calls back with
//! the same params on command selection; no document token, URL or selection goes into JS.

use cef::sys::cef_context_menu_type_flags_t as Flags;
use cef::*;

use crate::host::cef_app::cef_str;

struct Command(i32, &'static str, &'static str); // CEF id, native label, viewer event detail

const PAGES: &[Command] = &[
    Command(26520, "Previous page", "previous-page"),
    Command(26521, "Next page", "next-page"),
    Command(26525, "Show/hide pages", "toggle-pages"),
];
const ZOOM: &[Command] = &[
    Command(26523, "Zoom in", "zoom-in"),
    Command(26522, "Zoom out", "zoom-out"),
    Command(26524, "Fit to width", "fit-width"),
];
const TOOLS_MENU: i32 = 26534; // submenu header only; never dispatched
const TOOLS: &[Command] = &[
    Command(26526, "Select", "tool-select"),
    Command(26527, "Text", "tool-text"),
    Command(26528, "Draw", "tool-draw"),
    Command(26529, "Highlight", "tool-highlight"),
    Command(26530, "Sign…", "sign"),
];
const EDIT: &[Command] = &[
    Command(26531, "Undo", "undo"),
    Command(26532, "Save", "save"),
    Command(26533, "Save as…", "save-as"),
];

fn command(id: i32) -> Option<&'static Command> {
    [PAGES, ZOOM, TOOLS, EDIT].into_iter().flatten().find(|c| c.0 == id)
}

// CEF gives us canonical URL specs. Only the entry page serves pdf.html (not /doc, /save,
// /assets, etc.). Compare the *full* snapshot as well so a menu from PDF A can't act on PDF B.
fn viewer_page(url: &str) -> bool {
    url.split(['?', '#']).next() == Some(super::VIEWER_URL)
}

fn same_page(url: &str, page_url: &str, frame_url: &str) -> bool {
    // CEF documents frame_url as the subframe URL; it may be empty for a main-frame click.
    url == page_url && (frame_url.is_empty() || frame_url == url)
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
enum Surface {
    Page,
    Canvas,
}

fn surface(flags: Flags, media: ContextMenuMediaType, unfiltered_link: bool, custom_menu: bool) -> Option<Surface> {
    let contextual = Flags::CM_TYPEFLAG_EDITABLE | Flags::CM_TYPEFLAG_SELECTION | Flags::CM_TYPEFLAG_LINK;
    if flags.0 & contextual.0 != 0 || unfiltered_link || custom_menu {
        return None;
    }
    match media {
        ContextMenuMediaType::CANVAS => Some(Surface::Canvas),
        ContextMenuMediaType::NONE if flags.0 & Flags::CM_TYPEFLAG_MEDIA.0 == 0 => Some(Surface::Page),
        _ => None,
    }
}

// CEF can fall back to the current main frame when the frame that opened the menu has
// disappeared. Remember its identity, not a CEF reference, for this one native menu.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ViewerTarget {
    frame_id: String,
    url: String,
}

fn viewer_target(browser: Option<&Browser>, frame: &Frame, params: &ContextMenuParams) -> Option<ViewerTarget> {
    if frame.is_valid() == 0 || frame.is_main() == 0 {
        return None;
    }
    let url = cef_str(frame.url());
    if !viewer_page(&url) || !same_page(&url, &cef_str(params.page_url()), &cef_str(params.frame_url())) {
        return None;
    }
    let main = browser?.main_frame()?;
    let id = cef_str(frame.identifier());
    if main.is_valid() == 0 || id.is_empty() || id != cef_str(main.identifier()) {
        return None;
    }
    Some(ViewerTarget { frame_id: id, url })
}

fn add_items(model: &MenuModel, items: &[Command]) {
    for &Command(id, label, _) in items {
        model.add_item(id, Some(&CefString::from(label)));
    }
}

pub(crate) fn populate(
    browser: Option<&Browser>, frame: Option<&Frame>, params: &ContextMenuParams, model: &MenuModel,
) -> Option<ViewerTarget> {
    let target = viewer_target(browser, frame?, params)?;
    let surface = surface(
        params.type_flags().into(), params.media_type(),
        !cef_str(params.unfiltered_link_url()).is_empty(), params.is_custom_menu() != 0,
    )?;
    // The rendered page may be hit as a canvas instead of as PDF.js's text layer. Keep CEF's
    // copy/save-image commands in that case; replace the generic page menu only on a plain hit.
    if surface == Surface::Page {
        model.clear();
    } else if model.count() > 0 {
        model.add_separator();
    }
    add_items(model, ZOOM);
    model.add_separator();
    add_items(model, PAGES);
    model.add_separator();
    if let Some(tools) = model.add_sub_menu(TOOLS_MENU, Some(&CefString::from("PDF tools"))) {
        add_items(&tools, TOOLS);
    }
    add_items(model, EDIT);
    Some(target)
}

pub(crate) fn handle(
    opened_on: Option<ViewerTarget>, browser: Option<&Browser>, frame: Option<&Frame>,
    params: &ContextMenuParams, id: i32,
) -> bool {
    let Some(Command(_, _, detail)) = command(id) else { return false };
    let (Some(opened_on), Some(frame)) = (opened_on, frame) else { return true };
    if viewer_target(browser, frame, params).as_ref() == Some(&opened_on) {
        // Check again at execution in the renderer. Only compile-time allowlisted strings are
        // substituted. Never look up an active tab, call host IPC, or evaluate a page argument.
        let js = format!(
            "if (window === window.top && location.href.split(/[?#]/, 1)[0] === '{}') \
             window.dispatchEvent(new CustomEvent('zenith-pdf-command', {{detail:'{detail}'}}));",
            super::VIEWER_URL,
        );
        frame.execute_java_script(Some(&CefString::from(js.as_str())), None, 0);
    }
    true // consume even if navigation has invalidated this custom command
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_exact_viewer_entry_page_qualifies() {
        for url in ["zenith://pdf/", "zenith://pdf/?t=abc&name=a.pdf#page=2", "zenith://pdf/#page=2"] {
            assert!(viewer_page(url), "{url}");
        }
        for url in [
            "https://pdf/", "https://example.test/?src=zenith://pdf/", "blob:zenith://pdf/uuid",
            "zenith://app/", "zenith://pdf.example/", "zenith://pdf@evil/", "zenith://user@pdf/",
            "zenith://pdf:80/", "zenith://pdf/doc/token", "zenith://pdf/save/token",
            "zenith://pdf/assets/viewer.js", "zenith://pdf/pdf.html", "zenith://pdf//", "",
        ] {
            assert!(!viewer_page(url), "{url}");
        }
    }

    #[test]
    fn menu_snapshot_must_still_match_including_document_query() {
        let a = "zenith://pdf/?t=a";
        let b = "zenith://pdf/?t=b";
        assert!(same_page(a, a, ""));
        assert!(same_page(a, a, a));
        assert!(!same_page(b, a, ""));
        assert!(!same_page(b, b, a));
        assert!(!same_page(b, a, b));
        assert!(!same_page(a, "", ""));
    }

    #[test]
    fn contextual_targets_keep_their_own_menu() {
        use ContextMenuMediaType as M;
        let page = Flags::CM_TYPEFLAG_PAGE;
        let canvas = page | Flags::CM_TYPEFLAG_MEDIA;
        assert_eq!(surface(page, M::NONE, false, false), Some(Surface::Page));
        assert_eq!(surface(canvas, M::CANVAS, false, false), Some(Surface::Canvas));
        for contextual in [Flags::CM_TYPEFLAG_EDITABLE, Flags::CM_TYPEFLAG_LINK, Flags::CM_TYPEFLAG_SELECTION] {
            assert_eq!(surface(page | contextual, M::NONE, false, false), None);
            assert_eq!(surface(canvas | contextual, M::CANVAS, false, false), None);
        }
        for media in [M::IMAGE, M::AUDIO, M::VIDEO] {
            assert_eq!(surface(canvas, media, false, false), None);
        }
        assert_eq!(surface(page, M::NONE, true, false), None);
        assert_eq!(surface(page, M::NONE, false, true), None);
    }

    #[test]
    fn command_ids_select_only_the_fixed_viewer_vocabulary() {
        let expected = [
            "previous-page", "next-page", "zoom-out", "zoom-in", "fit-width", "toggle-pages", "tool-select",
            "tool-text", "tool-draw", "tool-highlight", "sign", "undo", "save", "save-as",
        ];
        assert_eq!([PAGES, ZOOM, TOOLS, EDIT].into_iter().flatten().count(), expected.len());
        for (id, detail) in (26520..).zip(expected) {
            assert_eq!(command(id).map(|c| c.2), Some(detail));
        }
        for other in [0, 26500, 26506, 26519, TOOLS_MENU, 50154, i32::MAX] {
            assert!(command(other).is_none());
        }
    }
}
