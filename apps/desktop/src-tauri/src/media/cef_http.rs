//! Streaming HTTP(S) GET over CEF's Chromium network stack (`CefURLRequest`).
//! Inherits Chromium's TLS/HTTP2/HTTP3 fingerprint, proxy config, Cloudflare clearance,
//! and exact per-context (normal or incognito) cookies. Redirects are stopped at each hop so
//! `media::http::Client` enforces the private-network policy and HTTPS downgrade checks.

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

use cef::sys::cef_urlrequest_flags_t;
use cef::*;

use super::http::Error;
use crate::app::runtime::post_ui;
use crate::host::cef_app::cef_str;

const HEAD_TIMEOUT: Duration = Duration::from_secs(30);
const READ_TIMEOUT: Duration = Duration::from_secs(45);

static NEXT_REQ_ID: AtomicU64 = AtomicU64::new(1);

thread_local! {
    /// Active `Urlrequest` handles pinned to the CEF UI thread (never sent across threads).
    static ACTIVE: RefCell<HashMap<u64, Urlrequest>> = RefCell::new(HashMap::new());
}

pub(super) struct CefHead {
    pub status: u32,
    pub location: Option<String>,
    pub content_type: String,
    pub content_length: Option<u64>,
    pub total: Option<u64>,
}

pub(super) struct CefBody {
    req_id: u64,
    done: Arc<AtomicBool>,
    rx: mpsc::Receiver<Result<Vec<u8>, Error>>,
    buf: Vec<u8>,
    off: usize,
    eof: bool,
}

impl CefBody {
    pub(super) fn read(&mut self, out: &mut [u8]) -> Result<usize, Error> {
        if out.is_empty() || self.eof {
            return Ok(0);
        }
        while self.off >= self.buf.len() {
            match self.rx.recv_timeout(READ_TIMEOUT) {
                Ok(Ok(chunk)) if chunk.is_empty() => {
                    self.eof = true;
                    return Ok(0);
                }
                Ok(Ok(chunk)) => {
                    self.buf = chunk;
                    self.off = 0;
                }
                Ok(Err(e)) => {
                    self.eof = true;
                    return Err(e);
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    self.eof = true;
                    return Ok(0);
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    self.eof = true;
                    return Err(Error::Network("Timed out waiting for response data".into()));
                }
            }
        }
        let n = (self.buf.len() - self.off).min(out.len());
        out[..n].copy_from_slice(&self.buf[self.off..self.off + n]);
        self.off += n;
        Ok(n)
    }
}

impl Drop for CefBody {
    fn drop(&mut self) {
        if !self.done.swap(true, Ordering::AcqRel) {
            let id = self.req_id;
            let _ = post_ui(move || {
                if let Some(req) = ACTIVE.with(|m| m.borrow_mut().remove(&id)) {
                    req.cancel();
                }
            });
        }
    }
}

struct Shared {
    req_id: u64,
    done: Arc<AtomicBool>,
    head_tx: Mutex<Option<mpsc::Sender<Result<CefHead, Error>>>>,
    data_tx: mpsc::Sender<Result<Vec<u8>, Error>>,
}

impl Shared {
    fn send_head_from(&self, req: &Urlrequest) {
        let Some(tx) = self.head_tx.lock().ok().and_then(|mut g| g.take()) else {
            return;
        };
        let Some(resp) = req.response() else {
            let _ = tx.send(Err(Error::Network("No HTTP response received".into())));
            return;
        };
        let status = resp.status().max(0) as u32;
        let location = {
            let l = cef_str(resp.header_by_name(Some(&CefString::from("location"))));
            (!l.trim().is_empty()).then_some(l)
        };
        let content_type = cef_str(resp.header_by_name(Some(&CefString::from("content-type"))));
        let content_length = cef_str(resp.header_by_name(Some(&CefString::from("content-length"))))
            .trim()
            .parse::<u64>()
            .ok();
        let total = if status == 206 {
            let cr = cef_str(resp.header_by_name(Some(&CefString::from("content-range"))));
            super::detect::content_range_total(&cr)
        } else {
            content_length
        };
        let _ = tx.send(Ok(CefHead { status, location, content_type, content_length, total }));
    }
}

wrap_urlrequest_client! {
    struct StreamClient {
        shared: Arc<Shared>,
    }

    impl UrlrequestClient {
        fn on_download_progress(&self, request: Option<&mut Urlrequest>, _current: i64, _total: i64) {
            if let Some(req) = request {
                self.shared.send_head_from(req);
            }
        }

        fn on_download_data(
            &self,
            request: Option<&mut Urlrequest>,
            data: *const u8,
            data_length: usize,
        ) {
            if let Some(req) = request.as_deref() {
                self.shared.send_head_from(req);
            }
            if !data.is_null() && data_length > 0 && !self.shared.done.load(Ordering::Acquire) {
                let bytes = unsafe { std::slice::from_raw_parts(data, data_length) }.to_vec();
                if self.shared.data_tx.send(Ok(bytes)).is_err() {
                    self.shared.done.store(true, Ordering::Release);
                    if let Some(req) = request {
                        req.cancel();
                    }
                }
            }
        }

        fn on_request_complete(&self, request: Option<&mut Urlrequest>) {
            let id = self.shared.req_id;
            ACTIVE.with(|m| {
                m.borrow_mut().remove(&id);
            });
            self.shared.done.store(true, Ordering::Release);
            let Some(req) = request else {
                if let Some(tx) = self.shared.head_tx.lock().ok().and_then(|mut g| g.take()) {
                    let _ = tx.send(Err(Error::Network("CEF request failed".into())));
                }
                let _ = self.shared.data_tx.send(Err(Error::Network("CEF request failed".into())));
                return;
            };
            let st = req.request_status();
            let resp_status = req.response().map(|r| r.status().max(0) as u32).unwrap_or(0);
            if st == UrlrequestStatus::SUCCESS || matches!(resp_status, 301 | 302 | 303 | 307 | 308) {
                self.shared.send_head_from(req);
                let _ = self.shared.data_tx.send(Ok(Vec::new()));
            } else if st == UrlrequestStatus::CANCELED {
                if let Some(tx) = self.shared.head_tx.lock().ok().and_then(|mut g| g.take()) {
                    let _ = tx.send(Err(Error::Stopped));
                }
                let _ = self.shared.data_tx.send(Err(Error::Stopped));
            } else {
                let err = Error::Network(format!("CEF network error ({:?})", req.request_error()));
                if let Some(tx) = self.shared.head_tx.lock().ok().and_then(|mut g| g.take()) {
                    let _ = tx.send(Err(err.clone()));
                }
                let _ = self.shared.data_tx.send(Err(err));
            }
        }
    }
}

/// Starts a single CEF HTTP GET (stopping on redirects so the caller validates each hop).
pub(super) fn request(
    url: &str,
    user_agent: &str,
    private: bool,
    headers: &[(String, String)],
    range: Option<(u64, Option<u64>)>,
) -> Result<(CefHead, CefBody), Error> {
    let req_id = NEXT_REQ_ID.fetch_add(1, Ordering::Relaxed);
    let done = Arc::new(AtomicBool::new(false));
    let (head_tx, head_rx) = mpsc::channel::<Result<CefHead, Error>>();
    let (data_tx, data_rx) = mpsc::channel::<Result<Vec<u8>, Error>>();
    let shared = Arc::new(Shared {
        req_id,
        done: done.clone(),
        head_tx: Mutex::new(Some(head_tx)),
        data_tx,
    });

    let url = url.to_string();
    let ua = user_agent.to_string();
    let headers: Vec<(String, String)> = headers.to_vec();
    let shared_ui = shared.clone();
    post_ui(move || {
        let mut ctx = if private {
            crate::host::with_host(|h| h.incognito_ctx.clone()).flatten()
        } else {
            request_context_get_global_context()
        };
        if ctx.is_none() {
            if let Some(tx) = shared_ui.head_tx.lock().ok().and_then(|mut g| g.take()) {
                let msg = if private { "Private browsing session ended" } else { "Browser network context unavailable" };
                let _ = tx.send(Err(Error::Network(msg.into())));
            }
            return;
        }
        let Some(mut req) = request_create() else {
            if let Some(tx) = shared_ui.head_tx.lock().ok().and_then(|mut g| g.take()) {
                let _ = tx.send(Err(Error::Network("request_create failed".into())));
            }
            return;
        };
        req.set_url(Some(&CefString::from(url.as_str())));
        req.set_method(Some(&CefString::from("GET")));
        let flags = cef_urlrequest_flags_t::UR_FLAG_SKIP_CACHE.0
            | cef_urlrequest_flags_t::UR_FLAG_ALLOW_STORED_CREDENTIALS.0
            | cef_urlrequest_flags_t::UR_FLAG_STOP_ON_REDIRECT.0;
        req.set_flags(flags as i32);

        let mut map = CefStringMultimap::new();
        map.append("Accept", "*/*");
        if !ua.trim().is_empty() {
            map.append("User-Agent", ua.trim());
        }
        for (k, v) in &headers {
            let k_trim = k.trim();
            let v_trim = v.trim();
            if k_trim.is_empty() || v_trim.is_empty() {
                continue;
            }
            if k_trim.eq_ignore_ascii_case("referer") {
                req.set_referrer(Some(&CefString::from(v_trim)), ReferrerPolicy::default());
            } else if k_trim.eq_ignore_ascii_case("cookie")
                || k_trim.eq_ignore_ascii_case("host")
                || k_trim.eq_ignore_ascii_case("content-length")
                || k_trim.eq_ignore_ascii_case("range")
                || k_trim.eq_ignore_ascii_case("user-agent")
            {
                continue;
            } else {
                map.append(k_trim, v_trim);
            }
        }
        match range {
            Some((start, Some(end))) => {
                map.append("Range", &format!("bytes={start}-{end}"));
            }
            Some((start, None)) => {
                map.append("Range", &format!("bytes={start}-"));
            }
            None => {}
        }
        req.set_header_map(Some(&mut map));

        let mut client = StreamClient::new(shared_ui.clone());
        match urlrequest_create(Some(&mut req), Some(&mut client), ctx.as_mut()) {
            Some(urlreq) => {
                ACTIVE.with(|m| {
                    m.borrow_mut().insert(req_id, urlreq);
                });
            }
            None => {
                if let Some(tx) = shared_ui.head_tx.lock().ok().and_then(|mut g| g.take()) {
                    let _ = tx.send(Err(Error::Network("urlrequest_create failed".into())));
                }
            }
        }
    })
    .map_err(|_| Error::Network("Browser UI thread unavailable".into()))?;

    let head = match head_rx.recv_timeout(HEAD_TIMEOUT) {
        Ok(Ok(h)) => h,
        Ok(Err(e)) => return Err(e),
        Err(_) => {
            if !done.swap(true, Ordering::AcqRel) {
                let _ = post_ui(move || {
                    if let Some(req) = ACTIVE.with(|m| m.borrow_mut().remove(&req_id)) {
                        req.cancel();
                    }
                });
            }
            return Err(Error::Network("Timed out waiting for server response".into()));
        }
    };
    let body = CefBody { req_id, done, rx: data_rx, buf: Vec::new(), off: 0, eof: false };
    Ok((head, body))
}
