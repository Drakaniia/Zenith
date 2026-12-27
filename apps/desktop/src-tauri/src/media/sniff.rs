//! CEF side of media detection: watches each tab's HTTP responses on the IO thread, fetches
//! and parses HLS/DASH manifests off-thread, scans pages via DevTools `Runtime.evaluate`, and
//! queries CEF's `CookieManager` for authenticated media downloads.

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use cef::*;
use serde::{Deserialize, Serialize};

use super::detect::{self, Sniffed};
use super::{dash, hls, Found, Scan};
use crate::app::runtime::{post_ui, post_ui_delayed};
use crate::host::cef_app::cef_str;
use crate::host::tab::TabShared;
use crate::host::{cdp_call, config, emit_tab, eval_js, with_host};
use crate::platform::urls::{host_of, site_of};

pub use super::cookies::cookie_header_for;

const MAX_MANIFEST: usize = 16 << 20;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct MediaChanged {
    tab_id: String,
    count: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MediaAnchor {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub dpr: f64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct MediaRequest {
    tab_id: String,
    hint: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    anchor: Option<MediaAnchor>,
}

pub fn notify(shared: &TabShared) {
    if shared.is_warm() {
        return;
    }
    let id = shared.id();
    let count = shared.media.lock().map(|m| m.count()).unwrap_or(0);
    emit_tab(&id, "media-changed", MediaChanged { tab_id: id.clone(), count });
}

pub fn request_panel(tab_id: &str, hint: &str) {
    let hint = if hint.len() > 4096 { String::new() } else { hint.to_string() };
    emit_tab(tab_id, "media-request", MediaRequest { tab_id: tab_id.to_string(), hint, anchor: None });
}

#[derive(Deserialize)]
struct ButtonSignal {
    #[serde(default)]
    src: String,
    #[serde(default)]
    x: f64,
    #[serde(default)]
    y: f64,
    #[serde(default)]
    w: f64,
    #[serde(default)]
    h: f64,
    #[serde(default)]
    dpr: f64,
}

/// Decodes the `_zenith_media` payload from the in-page hover button (with video rect anchor),
/// falling back to a plain hint URL.
pub fn parse_button_signal(uri: &str) -> (String, Option<MediaAnchor>) {
    if let Some(frag) = uri.strip_prefix("https://zenith.invalid/#") {
        if frag.len() <= 8192 {
            if let Some(decoded) = percent_decode(frag) {
                if let Ok(sig) = serde_json::from_str::<ButtonSignal>(&decoded) {
                    let hint = if sig.src.len() <= 4096 { sig.src } else { String::new() };
                    let anchor = (sig.w > 0.0 && sig.h > 0.0 && sig.dpr > 0.0 && sig.x.is_finite() && sig.y.is_finite())
                        .then_some(MediaAnchor { x: sig.x, y: sig.y, w: sig.w, h: sig.h, dpr: sig.dpr });
                    return (hint, anchor);
                }
            }
        }
        return (String::new(), None);
    }
    let hint = if uri.len() > 4096 { String::new() } else { uri.to_string() };
    (hint, None)
}

fn percent_decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hi = (*b.get(i + 1)? as char).to_digit(16)?;
            let lo = (*b.get(i + 2)? as char).to_digit(16)?;
            out.push(((hi << 4) | lo) as u8);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

pub fn request_from_button(tab_id: &str, uri: &str) {
    let (hint, anchor) = parse_button_signal(uri);
    emit_tab(tab_id, "media-request", MediaRequest { tab_id: tab_id.to_string(), hint, anchor });
}

pub fn default_user_agent() -> String {
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36".into()
}

pub fn button_allowed_for_url(url: &str) -> bool {
    let cfg = config();
    if !cfg.media_button {
        return false;
    }
    let Some(host) = host_of(url) else {
        return true;
    };
    let h = host.trim_start_matches("www.").to_ascii_lowercase();
    !cfg.media_disabled_sites
        .iter()
        .any(|s| s.trim().trim_start_matches("www.").eq_ignore_ascii_case(&h))
}

/// Apply changes to open players, including those inside cross-origin frames.
pub fn apply_button_setting() {
    let tabs: Vec<(Browser, String)> = with_host(|h| {
        h.tabs
            .values()
            .filter_map(|t| Some((t.browser.clone()?, t.shared.url())))
            .collect()
    })
    .unwrap_or_default();
    for (browser, url) in tabs {
        let enabled = button_allowed_for_url(&url);
        let mut ids = CefStringList::new();
        browser.frame_identifiers(Some(&mut ids));
        for id in ids {
            if let Some(mut frame) = browser.frame_by_identifier(Some(&CefString::from(id.as_str()))) {
                update_frame_button(&mut frame, enabled);
            }
        }
    }
}

/// With the default settings, no button script runs in a newly loaded document.
pub fn sync_frame_button(frame: &mut Frame, page_url: &str) {
    if button_allowed_for_url(page_url) {
        update_frame_button(frame, true);
    }
}

fn update_frame_button(frame: &mut Frame, enabled: bool) {
    if !crate::host::tab::is_web(&cef_str(frame.url())) {
        return;
    }
    let js = if enabled { detect::BUTTON_SCRIPT } else { "window.__zenithRemoveMediaButton?.()" };
    frame.execute_java_script(
        Some(&CefString::from(js)),
        Some(&CefString::from("zenith://internal/media-btn.js")),
        1,
    );
}

/// Extracts replayable request headers (Referer, Origin, User-Agent, Authorization, Accept,
/// and custom X-* auth/session headers), skipping hop-by-hop and browser-managed headers.
pub(crate) fn extract_request_headers(req: &Request) -> Vec<(String, String)> {
    let mut map = CefStringMultimap::new();
    req.header_map(Some(&mut map));
    let mut headers = Vec::new();
    for (k, vals) in map {
        let Some(v) = vals.into_iter().find(|s| !s.trim().is_empty()) else { continue };
        let kl = k.to_ascii_lowercase();
        let keep = matches!(kl.as_str(), "referer" | "origin" | "user-agent" | "authorization" | "accept")
            || (kl.starts_with("x-") && !kl.starts_with("x-chrome-"));
        if keep && headers.len() < 16 {
            headers.push((k, v));
        }
    }
    if !headers.iter().any(|(k, _)| k.eq_ignore_ascii_case("referer")) {
        let r = cef_str(req.referrer_url());
        if !r.is_empty() {
            headers.push(("Referer".into(), r));
        }
    }
    headers
}

#[derive(Clone)]
struct PendingManifest {
    tab: String,
    epoch: u64,
    uri: String,
    kind: Sniffed,
    by: &'static str,
    headers: Vec<(String, String)>,
    page: String,
    title: String,
    private: bool,
}

enum Parsed {
    Hls(hls::DetectedPlaylist),
    Dash(dash::Mpd),
}

fn parse_manifest(kind: Sniffed, text: &str, base: &str) -> Option<Parsed> {
    match kind {
        Sniffed::Hls => hls::parse_for_detection(text, base).ok().map(Parsed::Hls),
        Sniffed::Dash => dash::parse(text, base).ok().map(Parsed::Dash),
        Sniffed::File => None,
    }
}

fn register(p: &PendingManifest, parsed: Option<Parsed>) {
    let Some(shared) = with_host(|h| h.tabs.get(&p.tab).map(|t| t.shared.clone())).flatten() else {
        return;
    };
    let changed = {
        let Ok(mut media) = shared.media.lock() else { return };
        if media.epoch != p.epoch {
            return;
        }
        media.pending.remove(&p.uri);
        let found = Found { by: p.by, headers: p.headers.clone(), page_url: &p.page, title: &p.title };
        match parsed {
            Some(Parsed::Hls(pl)) => media.add_hls(&p.uri, pl, found),
            Some(Parsed::Dash(mpd)) => media.add_dash(&p.uri, mpd, found),
            None => false,
        }
    };
    if changed {
        notify(&shared);
    }
}

/// Parses a manifest body tapped directly from CEF's `ResponseFilter` without re-fetching.
#[allow(clippy::too_many_arguments)]
pub(crate) fn register_tapped_manifest(
    shared: Arc<TabShared>,
    epoch: u64,
    uri: String,
    kind: Sniffed,
    headers: Vec<(String, String)>,
    page: String,
    title: String,
    bytes: Vec<u8>,
) {
    let p = PendingManifest {
        tab: shared.id(),
        epoch,
        uri,
        kind,
        by: "network",
        headers,
        page,
        title,
        private: shared.private,
    };
    std::thread::spawn(move || {
        let text = String::from_utf8_lossy(&bytes);
        let parsed = parse_manifest(p.kind, &text, &p.uri);
        if parsed.is_some() {
            let _ = post_ui(move || register(&p, parsed));
        }
    });
}

fn fetch_manifest(p: PendingManifest) {
    std::thread::spawn(move || {
        let ua = p
            .headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case("user-agent"))
            .map(|(_, v)| v.clone())
            .filter(|v| !v.is_empty())
            .unwrap_or_else(default_user_agent);
        let site = host_of(&p.page)
            .map(|h| site_of(&h.to_ascii_lowercase()).to_string())
            .unwrap_or_default();
        let base: Vec<(String, String)> = p
            .headers
            .iter()
            .filter(|(k, _)| !k.eq_ignore_ascii_case("user-agent"))
            .cloned()
            .collect();
        let with_cookies = p.by == "network";
        let private = p.private;
        let policy = super::job::network_policy(&p.page);
        let client = super::http::Client::cef_with_policy(&ua, private, policy);
        let parsed = client
            .and_then(|c| {
                let is_cef = c.is_cef();
                let headers = |url: &str| {
                    let mut h = base.clone();
                    if with_cookies && !is_cef {
                        if let Some(c) = cookie_header_for(url, &site, private) {
                            h.push(("Cookie".into(), c));
                        }
                    }
                    h
                };
                c.text(&p.uri, &headers, MAX_MANIFEST)
            })
            .ok()
            .and_then(|(text, final_url)| parse_manifest(p.kind, &text, &final_url));
        let _ = post_ui(move || register(&p, parsed));
    });
}

/// Called from CEF `ResourceRequestHandler::on_resource_response` on the IO thread.
/// Direct files are registered immediately; HLS/DASH manifests are tapped inline by
/// `media::tap::maybe_filter` in `resource_response_filter` without re-fetching.
pub fn on_cef_response(shared: &Arc<TabShared>, req: &mut Request, resp: &mut Response) {
    let status = resp.status();
    if !(200..300).contains(&status) {
        return;
    }
    let uri = cef_str(req.url());
    if !uri.starts_with("http://") && !uri.starts_with("https://") {
        return;
    }
    let content_type = cef_str(resp.header_by_name(Some(&CefString::from("content-type"))));
    let content_length = cef_str(resp.header_by_name(Some(&CefString::from("content-length"))))
        .parse::<u64>()
        .ok();
    let content_range = cef_str(resp.header_by_name(Some(&CefString::from("content-range"))));
    let total = detect::content_range_total(&content_range).or(content_length);

    let kind = {
        let Ok(media) = shared.media.lock() else { return };
        let mc = media.is_media_request(&uri);
        match detect::classify(&uri, &content_type, mc, status as u16, total) {
            Some(k) => k,
            None => return,
        }
    };
    if kind != Sniffed::File {
        return;
    }

    let headers = extract_request_headers(req);
    let page = {
        let u = shared.url();
        if u.is_empty() { shared.nav_uri() } else { u }
    };
    let title = shared.title();
    let changed = shared
        .media
        .lock()
        .map(|mut m| {
            let found = Found { by: "network", headers, page_url: &page, title: &title };
            m.add_file(&uri, &content_type, total, found)
        })
        .unwrap_or(false);
    if changed {
        notify(shared);
    }
}

// ---------------------------------------------------------------------------------------------
// Page scan

type ScanDone = Box<dyn FnOnce()>;

thread_local! {
    static PENDING_SCANS: RefCell<HashMap<u64, ScanDone>> = RefCell::new(HashMap::new());
}
static NEXT_SCAN: AtomicU64 = AtomicU64::new(1);

fn finish_scan(token: u64) {
    if let Some(done) = PENDING_SCANS.with(|p| p.borrow_mut().remove(&token)) {
        done();
    }
}

fn collect_subframes(tree: &serde_json::Value, out: &mut Vec<String>) {
    if let Some(children) = tree.get("childFrames").and_then(|c| c.as_array()) {
        for child in children {
            if out.len() >= 12 {
                return;
            }
            if let Some(id) = child.get("frame").and_then(|f| f.get("id")).and_then(|v| v.as_str()) {
                let url = child.get("frame").and_then(|f| f.get("url")).and_then(|v| v.as_str()).unwrap_or("");
                if url.starts_with("http://") || url.starts_with("https://") {
                    out.push(id.to_string());
                }
            }
            collect_subframes(child, out);
        }
    }
}

fn apply_merged_scan(shared: &Arc<TabShared>, epoch: u64, scan: &Scan) {
    let page = shared.url();
    let title = shared.title();
    let page_private = host_of(&page).is_some_and(detect::is_private_host);
    let (changed, fetch) = {
        match shared.media.lock() {
            Ok(mut media) if media.epoch == epoch => {
                let (changed, mut fetch) = media.apply_scan(scan, &page, &title);
                fetch.retain(|(url, _)| page_private || !host_of(url).is_some_and(detect::is_private_host));
                fetch.retain(|(url, _)| media.begin_manifest(url));
                (changed, fetch)
            }
            _ => (false, Vec::new()),
        }
    };
    for (uri, kind) in fetch {
        fetch_manifest(PendingManifest {
            tab: shared.id(),
            epoch,
            uri,
            kind,
            by: "page",
            headers: vec![("Referer".into(), page.clone())],
            page: page.clone(),
            title: title.clone(),
            private: shared.private,
        });
    }
    if changed {
        notify(shared);
    }
}

pub fn scan(tab_id: &str, done: impl FnOnce() + 'static) {
    let tab = with_host(|h| {
        let t = h.tabs.get(tab_id)?;
        Some((t.browser.clone()?, t.shared.clone()))
    })
    .flatten();
    let Some((browser, shared)) = tab else {
        done();
        return;
    };
    let token = NEXT_SCAN.fetch_add(1, Ordering::Relaxed);
    PENDING_SCANS.with(|p| p.borrow_mut().insert(token, Box::new(done)));
    post_ui_delayed(1800, move || finish_scan(token));

    let epoch = shared.media.lock().map(|m| m.epoch).unwrap_or(0);
    let acc = Arc::new(std::sync::Mutex::new((Scan::default(), 1usize)));
    let finish_one = {
        let shared = shared.clone();
        let acc = acc.clone();
        move |part: Scan| {
            let done_now = if let Ok(mut g) = acc.lock() {
                if g.0.title.is_empty() && !part.title.is_empty() {
                    g.0.title = part.title;
                }
                if g.0.url.is_empty() && !part.url.is_empty() {
                    g.0.url = part.url;
                }
                if !part.thumbnail.is_empty()
                    && (g.0.thumbnail.is_empty() || (part.thumbnail.starts_with("data:") && !g.0.thumbnail.starts_with("data:")))
                {
                    g.0.thumbnail = part.thumbnail;
                }
                g.0.blobs = g.0.blobs.saturating_add(part.blobs);
                g.0.drm = g.0.drm.saturating_add(part.drm);
                for it in part.items {
                    if g.0.items.len() < 60 && !g.0.items.iter().any(|x| x.url == it.url) {
                        g.0.items.push(it);
                    }
                }
                g.1 = g.1.saturating_sub(1);
                g.1 == 0
            } else {
                true
            };
            if done_now {
                if let Ok(g) = acc.lock() {
                    apply_merged_scan(&shared, epoch, &g.0);
                }
                finish_scan(token);
            }
        }
    };

    let b_sub = browser.clone();
    let acc_sub = acc.clone();
    let sh_sub = shared.clone();
    cdp_call(&browser, "Page.getFrameTree", "{}", move |res| {
        let mut subframes = Vec::new();
        if let Ok(json) = res {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&json) {
                if let Some(ft) = v.get("frameTree") {
                    collect_subframes(ft, &mut subframes);
                }
            }
        }
        if !subframes.is_empty() {
            if let Ok(mut g) = acc_sub.lock() {
                g.1 += subframes.len();
            }
        }
        for fid in subframes {
            let b_eval = b_sub.clone();
            let acc_f = acc_sub.clone();
            let sh_f = sh_sub.clone();
            let params = serde_json::json!({ "frameId": fid, "worldName": "zenith_scan" }).to_string();
            cdp_call(&b_sub, "Page.createIsolatedWorld", &params, move |wres| {
                let ctx_id = wres
                    .ok()
                    .and_then(|j| serde_json::from_str::<serde_json::Value>(&j).ok())
                    .and_then(|v| v.get("executionContextId").and_then(|c| c.as_i64()));
                let Some(ctx_id) = ctx_id else {
                    let done_now = acc_f.lock().map(|mut g| { g.1 = g.1.saturating_sub(1); g.1 == 0 }).unwrap_or(true);
                    if done_now {
                        if let Ok(g) = acc_f.lock() { apply_merged_scan(&sh_f, epoch, &g.0); }
                        finish_scan(token);
                    }
                    return;
                };
                let eval_params = serde_json::json!({
                    "expression": detect::SCAN_SCRIPT,
                    "contextId": ctx_id,
                    "returnByValue": true,
                })
                .to_string();
                cdp_call(&b_eval, "Runtime.evaluate", &eval_params, move |eres| {
                    let part: Scan = eres
                        .ok()
                        .and_then(|j| serde_json::from_str::<serde_json::Value>(&j).ok())
                        .and_then(|v| v.get("result").and_then(|r| r.get("value")).cloned())
                        .and_then(|v| serde_json::from_value(v).ok())
                        .unwrap_or_default();
                    let done_now = if let Ok(mut g) = acc_f.lock() {
                        if !part.thumbnail.is_empty()
                            && (g.0.thumbnail.is_empty() || (part.thumbnail.starts_with("data:") && !g.0.thumbnail.starts_with("data:")))
                        {
                            g.0.thumbnail = part.thumbnail;
                        }
                        g.0.blobs = g.0.blobs.saturating_add(part.blobs);
                        g.0.drm = g.0.drm.saturating_add(part.drm);
                        for it in part.items {
                            if g.0.items.len() < 60 && !g.0.items.iter().any(|x| x.url == it.url) {
                                g.0.items.push(it);
                            }
                        }
                        g.1 = g.1.saturating_sub(1);
                        g.1 == 0
                    } else {
                        true
                    };
                    if done_now {
                        if let Ok(g) = acc_f.lock() { apply_merged_scan(&sh_f, epoch, &g.0); }
                        finish_scan(token);
                    }
                });
            });
        }
        eval_js(&b_sub, detect::SCAN_SCRIPT, false, false, move |res| {
            let scan: Scan = res
                .ok()
                .and_then(|v| serde_json::from_value(v).ok())
                .unwrap_or_default();
            finish_one(scan);
        });
    });
}

pub fn cookie_header(url: &str, page_site: &str) -> Option<String> {
    cookie_header_for(url, page_site, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_button_signal_with_anchor_and_plain_url() {
        let (h1, a1) = parse_button_signal("https://cdn.example/v.mp4");
        assert_eq!(h1, "https://cdn.example/v.mp4");
        assert_eq!(a1, None);

        let uri = "https://zenith.invalid/#%7B%22src%22%3A%22https%3A%2F%2Fa.test%2Fv.mp4%22%2C%22x%22%3A10%2C%22y%22%3A20%2C%22w%22%3A640%2C%22h%22%3A360%2C%22dpr%22%3A1.5%7D";
        let (h2, a2) = parse_button_signal(uri);
        assert_eq!(h2, "https://a.test/v.mp4");
        assert_eq!(a2, Some(MediaAnchor { x: 10.0, y: 20.0, w: 640.0, h: 360.0, dpr: 1.5 }));
    }
}
