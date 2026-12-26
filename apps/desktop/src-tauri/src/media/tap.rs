//! CEF `ResponseFilter` manifest tapping: inspects HLS/DASH response bodies directly as CEF
//! streams them to the page, without re-fetching via a second HTTP client. Catches one-time
//! tokens, POST manifests, Cloudflare-protected CDNs, and obfuscated URLs/MIME types by magic bytes.

use std::sync::{Arc, Mutex};

use cef::*;

use super::detect::{self, Sniffed};
use super::hls::path_ext;
use super::sniff::{extract_request_headers, register_tapped_manifest};
use crate::host::cef_app::cef_str;
use crate::host::tab::TabShared;

const MAX_MANIFEST: usize = 16 << 20;
const MAGIC_PROBE_MAX: usize = 1024;

/// Non-manifest binary/static extensions we never want to attach a ResponseFilter to.
const SKIP_EXTS: [&str; 24] = [
    "png", "jpg", "jpeg", "webp", "gif", "svg", "ico", "avif", "woff", "woff2", "ttf", "otf",
    "js", "mjs", "css", "html", "htm", "wasm", "mp4", "m4s", "ts", "webm", "mp3", "m4a",
];

/// Sniffs HLS (`#EXTM3U`) or DASH (`<MPD`) from the beginning of a response body.
pub fn sniff_manifest_magic(bytes: &[u8]) -> Option<Sniffed> {
    let slice = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    let trimmed = slice.iter().position(|b| !b.is_ascii_whitespace()).map(|i| &slice[i..])?;
    if trimmed.starts_with(b"#EXTM3U") {
        return Some(Sniffed::Hls);
    }
    let head = &trimmed[..trimmed.len().min(MAGIC_PROBE_MAX)];
    if head.starts_with(b"<MPD") {
        return Some(Sniffed::Dash);
    }
    if head.starts_with(b"<?xml") || head.starts_with(b"<!--") {
        if head.windows(4).any(|w| w == b"<MPD") {
            return Some(Sniffed::Dash);
        }
    }
    None
}

/// Fast pre-filter deciding whether a response could be an HLS/DASH manifest worth tapping.
pub fn may_be_manifest(url: &str, content_type: &str, content_length: Option<u64>) -> Option<Option<Sniffed>> {
    if content_length.is_some_and(|n| n > MAX_MANIFEST as u64) {
        return None;
    }
    if let Some(kind @ (Sniffed::Hls | Sniffed::Dash)) = detect::classify(url, content_type, false, 200, content_length) {
        return Some(Some(kind));
    }
    let ct = detect::mime(content_type);
    let ext = path_ext(url);
    if SKIP_EXTS.contains(&ext.as_str()) {
        return None;
    }
    let plausible_ct = ct.is_empty()
        || ct == "text/plain"
        || ct == "application/octet-stream"
        || ct == "binary/octet-stream"
        || ct == "application/xml"
        || ct == "text/xml";
    plausible_ct.then_some(None)
}

struct TapState {
    shared: Arc<TabShared>,
    epoch: u64,
    uri: String,
    headers: Vec<(String, String)>,
    page: String,
    title: String,
    known_kind: Option<Sniffed>,
    buf: Vec<u8>,
    abandoned: bool,
    finished: bool,
}

impl TapState {
    fn feed(&mut self, bytes: &[u8]) {
        if self.abandoned || self.finished || bytes.is_empty() {
            return;
        }
        if self.buf.len() + bytes.len() > MAX_MANIFEST {
            self.abandoned = true;
            self.buf.clear();
            self.buf.shrink_to_fit();
            return;
        }
        self.buf.extend_from_slice(bytes);
        if self.known_kind.is_none() {
            if let Some(kind) = sniff_manifest_magic(&self.buf) {
                self.known_kind = Some(kind);
            } else if self.buf.len() >= MAGIC_PROBE_MAX {
                self.abandoned = true;
                self.buf.clear();
                self.buf.shrink_to_fit();
            }
        }
    }

    fn finish(&mut self) {
        if self.finished || self.abandoned {
            return;
        }
        self.finished = true;
        let kind = self.known_kind.or_else(|| sniff_manifest_magic(&self.buf));
        let Some(kind) = kind else {
            self.buf.clear();
            return;
        };
        let bytes = std::mem::take(&mut self.buf);
        if bytes.is_empty() {
            return;
        }
        register_tapped_manifest(
            self.shared.clone(),
            self.epoch,
            self.uri.clone(),
            kind,
            self.headers.clone(),
            self.page.clone(),
            self.title.clone(),
            bytes,
        );
    }
}

wrap_response_filter! {
    struct ManifestTapFilter {
        state: Arc<Mutex<TapState>>,
    }

    impl ResponseFilter {
        fn init_filter(&self) -> ::std::os::raw::c_int {
            1
        }

        fn filter(
            &self,
            data_in: Option<&mut Vec<u8>>,
            data_in_read: Option<&mut usize>,
            data_out: Option<&mut Vec<u8>>,
            data_out_written: Option<&mut usize>,
        ) -> ResponseFilterStatus {
            let Some(din) = data_in else {
                if let Some(r) = data_in_read {
                    *r = 0;
                }
                if let Some(w) = data_out_written {
                    *w = 0;
                }
                if let Ok(mut st) = self.state.lock() {
                    st.finish();
                }
                return ResponseFilterStatus::DONE;
            };
            let Some(dout) = data_out else {
                return ResponseFilterStatus::ERROR;
            };
            let n = din.len().min(dout.len());
            dout[..n].copy_from_slice(&din[..n]);
            if let Some(r) = data_in_read {
                *r = n;
            }
            if let Some(w) = data_out_written {
                *w = n;
            }
            if n > 0 {
                if let Ok(mut st) = self.state.lock() {
                    st.feed(&din[..n]);
                }
            }
            ResponseFilterStatus::NEED_MORE_DATA
        }
    }
}

/// Called from `TabResourceRequestHandler::resource_response_filter` on the CEF IO thread.
pub fn maybe_filter(shared: &Arc<TabShared>, req: &mut Request, resp: &mut Response) -> Option<ResponseFilter> {
    let status = resp.status();
    if !(200..300).contains(&status) {
        return None;
    }
    let uri = cef_str(req.url());
    if !uri.starts_with("http://") && !uri.starts_with("https://") {
        return None;
    }
    let content_type = cef_str(resp.header_by_name(Some(&CefString::from("content-type"))));
    let content_length = cef_str(resp.header_by_name(Some(&CefString::from("content-length"))))
        .trim()
        .parse::<u64>()
        .ok();
    let known_kind = may_be_manifest(&uri, &content_type, content_length)?;
    let epoch = {
        let Ok(media) = shared.media.lock() else { return None };
        if !media.wants_manifest(&uri) {
            return None;
        }
        media.epoch
    };
    let headers = extract_request_headers(req);
    let page = {
        let u = shared.url();
        if u.is_empty() { shared.nav_uri() } else { u }
    };
    let title = shared.title();
    let state = Arc::new(Mutex::new(TapState {
        shared: shared.clone(),
        epoch,
        uri,
        headers,
        page,
        title,
        known_kind,
        buf: Vec::new(),
        abandoned: false,
        finished: false,
    }));
    Some(ManifestTapFilter::new(state))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sniffs_hls_and_dash_magic_bytes_even_with_bom_and_xml_header() {
        assert_eq!(sniff_manifest_magic(b"#EXTM3U\n#EXT-X-VERSION:3\n"), Some(Sniffed::Hls));
        assert_eq!(sniff_manifest_magic(b"\xEF\xBB\xBF  #EXTM3U\n"), Some(Sniffed::Hls));
        assert_eq!(sniff_manifest_magic(b"<MPD type=\"static\">"), Some(Sniffed::Dash));
        assert_eq!(
            sniff_manifest_magic(b"<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<MPD xmlns=\"urn:mpeg:dash:schema:mpd:2011\">"),
            Some(Sniffed::Dash)
        );
        assert_eq!(sniff_manifest_magic(b"{\"video\":true}"), None);
        assert_eq!(sniff_manifest_magic(b"<html><body>hi</body></html>"), None);
    }

    #[test]
    fn prefilter_accepts_obfuscated_text_and_rejects_static_assets() {
        assert_eq!(may_be_manifest("https://cdn.example/stream?tok=1", "text/plain", Some(4096)), Some(None));
        assert_eq!(may_be_manifest("https://cdn.example/stream", "application/octet-stream", None), Some(None));
        assert_eq!(may_be_manifest("https://cdn.example/master.m3u8", "application/vnd.apple.mpegurl", None), Some(Some(Sniffed::Hls)));
        assert_eq!(may_be_manifest("https://cdn.example/photo.png", "image/png", Some(2048)), None);
        assert_eq!(may_be_manifest("https://cdn.example/app.js", "text/plain", Some(2048)), None);
        assert_eq!(may_be_manifest("https://cdn.example/huge", "application/octet-stream", Some(50 << 20)), None);
    }
}
