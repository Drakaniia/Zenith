//! CEF IO thread: optional data saver, media observation and PDF handling.

use std::sync::atomic::Ordering;
use std::sync::Arc;

use cef::*;

use super::{is_web, TabShared};
use crate::host::cef_app::cef_str;
use crate::platform::urls::host_of;

/// Data saver drops images, video/audio and web fonts; documents, scripts and styles still load.
fn data_saver_blocks(on: bool, rtype: ResourceType) -> bool {
    on && (rtype == ResourceType::IMAGE || rtype == ResourceType::MEDIA || rtype == ResourceType::FONT_RESOURCE)
}

wrap_resource_request_handler! {
    pub(super) struct TabResourceRequestHandler {
        shared: Arc<TabShared>,
    }

    impl ResourceRequestHandler {
        fn on_before_resource_load(
            &self,
            _browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            request: Option<&mut Request>,
            _callback: Option<&mut Callback>,
        ) -> ReturnValue {
            let Some(request) = request else {
                return ReturnValue::CONTINUE;
            };
            let uri = cef_str(request.url());
            if !is_web(&uri) {
                return ReturnValue::CONTINUE;
            }
            self.shared.requests.fetch_add(1, Ordering::Relaxed);
            let rtype = request.resource_type();
            if rtype == ResourceType::MEDIA {
                if let Ok(mut media) = self.shared.media.lock() {
                    media.note_media_request(&uri);
                }
            }
            if data_saver_blocks(crate::host::data_saver_enabled(), rtype) {
                return ReturnValue::CANCEL;
            }
            ReturnValue::CONTINUE
        }

        fn on_resource_redirect(
            &self,
            _browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            request: Option<&mut Request>,
            _response: Option<&mut Response>,
            new_url: Option<&mut CefString>,
        ) {
            let (Some(req), Some(next)) = (request, new_url) else { return };
            let old = cef_str(req.url());
            let next_str = next.to_string();
            if !is_web(&next_str) {
                return;
            }
            if let Ok(mut media) = self.shared.media.lock() {
                if req.resource_type() == ResourceType::MEDIA || media.is_media_request(&old) {
                    media.note_media_request(&next_str);
                }
            }
        }

        fn on_resource_response(
            &self,
            browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            request: Option<&mut Request>,
            response: Option<&mut Response>,
        ) -> ::std::os::raw::c_int {
            let (Some(req), Some(resp)) = (request, response) else { return 0 };
            crate::media::sniff::on_cef_response(&self.shared, req, resp);
            if req.resource_type() == ResourceType::MAIN_FRAME && resp.status() < 400 && crate::pdf::is_pdf(&cef_str(resp.mime_type())) {
                open_in_pdf_viewer(browser.map(|b| b.clone()), req);
            }
            0
        }

        fn resource_response_filter(
            &self,
            _browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            request: Option<&mut Request>,
            response: Option<&mut Response>,
        ) -> Option<ResponseFilter> {
            let (Some(req), Some(resp)) = (request, response) else { return None };
            crate::media::tap::maybe_filter(&self.shared, req, resp)
        }
    }
}

/// Sends a main-frame PDF to Zenith's viewer instead of Chromium's. A local file opens where
/// it is; a web PDF shows the viewer's waiting page while CEF downloads the same address with
/// the page's cookies (see `crate::pdf`).
fn open_in_pdf_viewer(browser: Option<Browser>, req: &Request) {
    let (Some(browser), src) = (browser, cef_str(req.url())) else { return };
    let viewer = if let Some(path) = crate::pdf::file_path(&src) {
        crate::pdf::open(path.clone(), true, &src, &crate::pdf::file_name(&path))
    } else if src.starts_with("https://") || src.starts_with("http://") {
        let Some(waiting) = crate::pdf::request(&src) else { return };
        waiting
    } else {
        return;
    };
    crate::host::post(move || {
        if let Some(frame) = browser.main_frame() {
            frame.load_url(Some(&CefString::from(viewer.as_str())));
        }
        if !src.starts_with("file:") {
            if let Some(host) = browser.host() {
                host.start_download(Some(&CefString::from(src.as_str())));
            }
        }
    });
}

/// Unsolicited Chromium vendor background endpoints blocked when no user page browser owns the
/// request (Section 10.3). Ordinary user navigations in tabs are never affected.
fn is_unsolicited_vendor_bg(uri: &str) -> bool {
    let Some(host) = host_of(uri) else {
        return false;
    };
    let h = host.to_ascii_lowercase();
    matches!(
        h.as_str(),
        "update.googleapis.com"
            | "edgedl.me.gvt1.com"
            | "redirector.gvt1.com"
            | "chrome.cloudflare-dns.com"
            | "clients2.google.com"
            | "optimizationguide-pa.googleapis.com"
    ) || (h == "www.google.com" && uri.contains("/async/folae"))
}

wrap_resource_request_handler! {
    struct VendorRequestHandler;

    impl ResourceRequestHandler {
        fn on_before_resource_load(
            &self,
            _browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            request: Option<&mut Request>,
            _callback: Option<&mut Callback>,
        ) -> ReturnValue {
            let Some(request) = request else {
                return ReturnValue::CONTINUE;
            };
            let uri = cef_str(request.url());
            if !is_web(&uri) {
                return ReturnValue::CONTINUE;
            }
            if is_unsolicited_vendor_bg(&uri) {
                return ReturnValue::CANCEL;
            }
            ReturnValue::CONTINUE
        }
    }
}

wrap_request_context_handler! {
    struct ZenithRequestContextHandler;

    impl RequestContextHandler {
        fn resource_request_handler(
            &self,
            browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            request: Option<&mut Request>,
            _is_navigation: ::std::os::raw::c_int,
            _is_download: ::std::os::raw::c_int,
            _request_initiator: Option<&CefString>,
            _disable_default_handling: Option<&mut ::std::os::raw::c_int>,
        ) -> Option<ResourceRequestHandler> {
            // Only intercept requests not owned by a page browser (workers & Chromium bg tasks).
            if browser.is_some() {
                return None;
            }
            let uri = request.as_ref().map(|r| cef_str(r.url())).unwrap_or_default();
            if is_unsolicited_vendor_bg(&uri) {
                return Some(VendorRequestHandler::new());
            }
            None
        }
    }
}

pub fn create_request_context_handler() -> RequestContextHandler {
    ZenithRequestContextHandler::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn data_saver_blocks_only_heavy_subresources_when_on() {
        for rt in [ResourceType::IMAGE, ResourceType::MEDIA, ResourceType::FONT_RESOURCE] {
            assert!(data_saver_blocks(true, rt));
            assert!(!data_saver_blocks(false, rt));
        }
        for rt in [ResourceType::MAIN_FRAME, ResourceType::SUB_FRAME, ResourceType::SCRIPT, ResourceType::STYLESHEET, ResourceType::XHR] {
            assert!(!data_saver_blocks(true, rt));
        }
    }
}
