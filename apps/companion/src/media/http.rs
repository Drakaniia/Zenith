//! Streaming HTTP(S) GET over WinHTTP for media downloads: custom headers (Referer, Origin,
//! cookies), byte ranges, HTTP/2, and stopping between reads. One `Client` (WinHTTP session) per
//! download job, so connections are pooled across a stream's segments.
//!
//! Redirects are followed here rather than by WinHTTP, so each hop gets its own headers (a
//! site's cookies never travel to the host it redirects to), passes the client's address policy,
//! and never downgrades from HTTPS to HTTP.

use std::ffi::c_void;
use std::io::Write;
use std::sync::OnceLock;

use url::Url;
use windows::core::{HSTRING, PCWSTR};
use windows::Win32::Networking::WinHttp::*;

#[derive(Debug, Clone, PartialEq)]
pub enum Error {
    /// The server answered with an error status.
    Status(u32),
    /// Connection, TLS, DNS, timeout or a truncated body.
    Network(String),
    /// Writing the data failed (disk full, access denied).
    Io(String),
    /// The caller asked to stop.
    Stopped,
    /// The address is not allowed (a public page pointing into the local network).
    Blocked,
}

impl Error {
    /// Worth another attempt after a short wait.
    pub fn retryable(&self) -> bool {
        match self {
            Error::Network(_) => true,
            Error::Status(s) => *s == 408 || *s == 425 || *s == 429 || *s >= 500,
            _ => false,
        }
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::Status(s @ (401 | 403)) => write!(f, "The server refused access (HTTP {s})"),
            Error::Status(404) | Error::Status(410) => write!(f, "The file is no longer available on the server"),
            Error::Status(s) => write!(f, "Server error (HTTP {s})"),
            Error::Network(e) if e.trim().is_empty() => write!(f, "Network error (unknown cause)"),
            Error::Network(e) => write!(f, "Network error: {e}"),
            Error::Io(e) => write!(f, "Could not write the file: {e}"),
            Error::Stopped => write!(f, "Stopped"),
            Error::Blocked => write!(f, "Blocked: this page's media points into your local network"),
        }
    }
}

struct Handle(*mut c_void);

// WinHTTP handles may be used from any thread; each request handle is only used by one at a time.
unsafe impl Send for Handle {}
unsafe impl Sync for Handle {}

impl Drop for Handle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                let _ = WinHttpCloseHandle(self.0);
            }
        }
    }
}

pub(crate) fn format_win_error(code: i32, raw_msg: &str) -> String {
    let hr = code as u32;
    let win32 = if hr & 0xFFFF_0000 == 0x8007_0000 { hr & 0xFFFF } else { hr };
    let msg = raw_msg.trim();
    if !msg.is_empty() {
        return format!("{msg} (code {win32})");
    }
    let desc = match win32 {
        12002 => "request timed out",
        12007 => "could not resolve server name",
        12017 => "operation canceled",
        12029 => "cannot connect to server",
        12030 => "connection with server was terminated abnormally",
        12031 => "connection with server was reset",
        12032 => "retry requested",
        12037 => "certificate date invalid",
        12038 => "certificate hostname mismatch",
        12044 => "client certificate required",
        12045 => "untrusted certificate authority",
        12150 => "requested header not found",
        12152 => "invalid or unrecognized response from server",
        12157 => "TLS/secure channel error",
        12175 => "secure connection failure",
        _ => "WinHTTP error",
    };
    format!("{desc} (code {win32})")
}

fn check(h: *mut c_void, what: &str) -> Result<Handle, Error> {
    if h.is_null() {
        let e = windows::core::Error::from_thread();
        Err(Error::Network(format!("{what} failed: {}", format_win_error(e.code().0, &e.message()))))
    } else {
        Ok(Handle(h))
    }
}

fn net(e: windows::core::Error) -> Error {
    Error::Network(format_win_error(e.code().0, &e.message()))
}

pub(crate) fn parse_content_range(header: &str) -> (Option<u64>, Option<u64>) {
    let rest = header.trim().strip_prefix("bytes").map(str::trim).unwrap_or(header.trim());
    let mut parts = rest.splitn(2, '/');
    let range_part = parts.next().unwrap_or("").trim();
    let total_part = parts.next().unwrap_or("").trim();
    let start = range_part.split('-').next().and_then(|s| s.trim().parse::<u64>().ok());
    let total = if total_part == "*" || total_part.is_empty() {
        None
    } else {
        total_part.parse::<u64>().ok()
    };
    (start, total)
}

/// Removes characters that would let a value break out of its header line.
fn clean(v: &str) -> String {
    v.chars().filter(|c| *c != '\r' && *c != '\n' && *c != '\0').collect()
}

/// Decides which addresses a client may contact (checked on every redirect hop).
pub type Policy = Box<dyn Fn(&str) -> bool + Send + Sync>;

/// Request headers for an address (called per redirect hop, so cookies match each host).
pub type Headers<'a> = &'a dyn Fn(&str) -> Vec<(String, String)>;

const MAX_REDIRECTS: usize = 10;

enum Transport {
    WinHttp { session: Handle, http1_session: OnceLock<Handle>, user_agent: String },
}

pub struct Client {
    transport: Transport,
    allow: Policy,
}

enum Hop {
    Done(Response),
    Redirect(String),
}

enum Body {
    WinHttp { request: Handle, _connect: Handle },
}

pub struct Response {
    body: Body,
    pub status: u32,
    pub content_type: String,
    pub content_length: Option<u64>,
    /// Start byte from Content-Range for partial responses (206).
    pub content_range_start: Option<u64>,
    /// Size of the whole resource (from Content-Range for partial responses).
    pub total: Option<u64>,
    /// Address after redirects.
    pub final_url: String,
}

unsafe fn query_string(request: *mut c_void, info: u32) -> Option<String> {
    unsafe {
        let mut len = 0u32;
        let _ = WinHttpQueryHeaders(request, info, PCWSTR::null(), None, &mut len, std::ptr::null_mut());
        if len == 0 {
            return None;
        }
        let mut buf = vec![0u16; len as usize / 2 + 1];
        let mut len2 = (buf.len() * 2) as u32;
        WinHttpQueryHeaders(
            request,
            info,
            PCWSTR::null(),
            Some(buf.as_mut_ptr() as *mut c_void),
            &mut len2,
            std::ptr::null_mut(),
        )
        .ok()?;
        Some(String::from_utf16_lossy(&buf[..(len2 as usize / 2).min(buf.len())]))
    }
}

unsafe fn query_status(request: *mut c_void) -> Option<u32> {
    unsafe {
        let mut v: u32 = 0;
        let mut len = std::mem::size_of::<u32>() as u32;
        WinHttpQueryHeaders(
            request,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            PCWSTR::null(),
            Some(&mut v as *mut u32 as *mut c_void),
            &mut len,
            std::ptr::null_mut(),
        )
        .ok()?;
        Some(v)
    }
}

impl Client {
    /// A client that may contact any http(s) address (tests; the app always passes a policy).
    #[cfg(test)]
    pub fn new(user_agent: &str) -> Result<Client, Error> {
        Self::with_policy(user_agent, Box::new(|_| true))
    }

    fn open_session(user_agent: &str, enable_http2: bool) -> Result<Handle, Error> {
        unsafe {
            let session = check(
                WinHttpOpen(
                    &HSTRING::from(clean(user_agent)),
                    WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
                    PCWSTR::null(),
                    PCWSTR::null(),
                    0,
                ),
                "WinHttpOpen",
            )?;
            WinHttpSetTimeouts(session.0, 15_000, 15_000, 60_000, 60_000).map_err(net)?;
            if enable_http2 {
                // HTTP/2 where the server offers it; retries fall back to an HTTP/1.1 session.
                let _ = WinHttpSetOption(
                    Some(session.0),
                    WINHTTP_OPTION_ENABLE_HTTP_PROTOCOL,
                    Some(&WINHTTP_PROTOCOL_FLAG_HTTP2.to_ne_bytes()),
                );
            }
            Ok(session)
        }
    }

    pub fn with_policy(user_agent: &str, allow: Policy) -> Result<Client, Error> {
        let agent = if user_agent.trim().is_empty() {
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"
        } else {
            user_agent
        };
        let session = Self::open_session(agent, true)?;
        Ok(Client {
            transport: Transport::WinHttp {
                session,
                http1_session: OnceLock::new(),
                user_agent: agent.to_string(),
            },
            allow,
        })
    }

    /// Starts a GET request, following redirects. `range` is (first byte, last byte inclusive).
    /// Error statuses are returned as `Error::Status`.
    pub fn get(&self, url: &str, headers: Headers, range: Option<(u64, Option<u64>)>, decompress: bool) -> Result<Response, Error> {
        self.get_with_protocol(url, headers, range, decompress, true)
    }

    /// Same as `get`, allowing retries to force a dedicated HTTP/1.1 session.
    pub fn get_with_protocol(
        &self,
        url: &str,
        headers: Headers,
        range: Option<(u64, Option<u64>)>,
        decompress: bool,
        enable_http2: bool,
    ) -> Result<Response, Error> {
        let mut current = url.to_string();
        for _ in 0..=MAX_REDIRECTS {
            if !(self.allow)(&current) {
                return Err(Error::Blocked);
            }
            match self.request(&current, &headers(&current), range, decompress, enable_http2)? {
                Hop::Done(mut r) => {
                    r.final_url = current;
                    return Ok(r);
                }
                Hop::Redirect(location) => {
                    let next = Url::parse(&current)
                        .and_then(|base| base.join(location.trim()))
                        .map_err(|e| Error::Network(format!("bad redirect: {e}")))?;
                    if current.starts_with("https:") && next.scheme() != "https" {
                        return Err(Error::Network("the server redirected to an insecure address".into()));
                    }
                    current = next.to_string();
                }
            }
        }
        Err(Error::Network("too many redirects".into()))
    }

    /// One request without following redirects.
    fn request(
        &self,
        url: &str,
        headers: &[(String, String)],
        range: Option<(u64, Option<u64>)>,
        decompress: bool,
        enable_http2: bool,
    ) -> Result<Hop, Error> {
        let Transport::WinHttp { session, http1_session, user_agent } = &self.transport;
        let active_session = if enable_http2 {
            session
        } else {
            match http1_session.get() {
                Some(h) => h,
                None => {
                    let h = Self::open_session(user_agent, false)?;
                    let _ = http1_session.set(h);
                    http1_session.get().unwrap()
                }
            }
        };
        let u = Url::parse(url).map_err(|e| Error::Network(format!("bad address: {e}")))?;
        let secure = match u.scheme() {
            "https" => true,
            "http" => false,
            other => return Err(Error::Network(format!("unsupported scheme {other}"))),
        };
        let host = u.host_str().ok_or_else(|| Error::Network("missing host".into()))?.to_string();
        let port = u.port_or_known_default().unwrap_or(if secure { 443 } else { 80 });
        let mut object = u.path().to_string();
        if let Some(q) = u.query() {
            object.push('?');
            object.push_str(q);
        }
        unsafe {
            let connect = check(WinHttpConnect(active_session.0, &HSTRING::from(host.as_str()), port, 0), "WinHttpConnect")?;
            let flags = if secure { WINHTTP_FLAG_SECURE } else { WINHTTP_OPEN_REQUEST_FLAGS(0) };
            let request = check(
                WinHttpOpenRequest(
                    connect.0,
                    &HSTRING::from("GET"),
                    &HSTRING::from(object.as_str()),
                    PCWSTR::null(),
                    PCWSTR::null(),
                    std::ptr::null(),
                    flags,
                ),
                "WinHttpOpenRequest",
            )?;
            // Cookies come from the browser profile (passed in `headers`), never from WinHTTP, and
            // redirects are followed by `get` so every hop gets headers of its own.
            let disabled: u32 = WINHTTP_DISABLE_COOKIES | WINHTTP_DISABLE_REDIRECTS;
            WinHttpSetOption(Some(request.0), WINHTTP_OPTION_DISABLE_FEATURE, Some(&disabled.to_ne_bytes())).map_err(net)?;
            if decompress {
                let d: u32 = WINHTTP_DECOMPRESSION_FLAG_GZIP | WINHTTP_DECOMPRESSION_FLAG_DEFLATE;
                let _ = WinHttpSetOption(Some(request.0), WINHTTP_OPTION_DECOMPRESSION, Some(&d.to_ne_bytes()));
            }
            let mut lines = String::from("Accept: */*\r\n");
            if !decompress && range.is_some() {
                // Keep ranged byte offsets aligned with what the server actually serves.
                lines.push_str("Accept-Encoding: identity\r\n");
            }
            for (k, v) in headers {
                let (k, v) = (clean(k), clean(v));
                if !k.is_empty() && !v.is_empty() {
                    lines.push_str(&format!("{k}: {v}\r\n"));
                }
            }
            match range {
                Some((start, Some(end))) => lines.push_str(&format!("Range: bytes={start}-{end}\r\n")),
                Some((start, None)) => lines.push_str(&format!("Range: bytes={start}-\r\n")),
                None => {}
            }
            let wide: Vec<u16> = lines.encode_utf16().collect();
            WinHttpAddRequestHeaders(request.0, &wide, WINHTTP_ADDREQ_FLAG_ADD | WINHTTP_ADDREQ_FLAG_REPLACE).map_err(net)?;
            WinHttpSendRequest(request.0, None, None, 0, 0, 0).map_err(net)?;
            WinHttpReceiveResponse(request.0, std::ptr::null_mut()).map_err(net)?;

            let status = query_status(request.0).unwrap_or(0);
            if matches!(status, 301 | 302 | 303 | 307 | 308) {
                return match query_string(request.0, WINHTTP_QUERY_LOCATION).filter(|l| !l.trim().is_empty()) {
                    Some(location) => Ok(Hop::Redirect(location)),
                    None => Err(Error::Status(status)),
                };
            }
            if !(200..300).contains(&status) {
                return Err(Error::Status(status));
            }
            // Parsed from text: lengths above 4 GB do not fit the 32-bit numeric query.
            let content_type = query_string(request.0, WINHTTP_QUERY_CONTENT_TYPE).unwrap_or_default();
            let content_length =
                query_string(request.0, WINHTTP_QUERY_CONTENT_LENGTH).and_then(|v| v.trim().parse::<u64>().ok());
            let (content_range_start, total) = if status == 206 {
                query_string(request.0, WINHTTP_QUERY_CONTENT_RANGE)
                    .map(|r| parse_content_range(&r))
                    .unwrap_or((None, None))
            } else {
                (None, content_length)
            };
            Ok(Hop::Done(Response {
                final_url: String::new(),
                body: Body::WinHttp { request, _connect: connect },
                status,
                content_type,
                content_length,
                content_range_start,
                total,
            }))
        }
    }

    /// Fetches a small text document (playlist, manifest).
    pub fn text(&self, url: &str, headers: Headers, max: usize) -> Result<(String, String), Error> {
        let mut r = self.get(url, headers, None, true)?;
        let body = r.bytes(max)?;
        Ok((String::from_utf8_lossy(&body).into_owned(), r.final_url.clone()))
    }
}

impl Response {
    /// Reads the next chunk; 0 at the end of the body.
    pub fn read(&mut self, buf: &mut [u8]) -> Result<usize, Error> {
        match &mut self.body {
            Body::WinHttp { request, .. } => {
                let mut read = 0u32;
                unsafe { WinHttpReadData(request.0, buf.as_mut_ptr() as *mut c_void, buf.len() as u32, &mut read) }
                    .map_err(net)?;
                Ok(read as usize)
            }
        }
    }

    /// The whole body, refusing anything larger than `max`.
    pub fn bytes(&mut self, max: usize) -> Result<Vec<u8>, Error> {
        let mut out = Vec::new();
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            let n = self.read(&mut buf)?;
            if n == 0 {
                break;
            }
            out.extend_from_slice(&buf[..n]);
            if out.len() > max {
                return Err(Error::Network("the response is too large".into()));
            }
        }
        Ok(out)
    }

    /// Streams the body into `out`, skipping the first `skip` bytes and stopping after `take`
    /// bytes (for servers that ignore a range request). Checks `stop` between reads and reports
    /// every written chunk to `progress`. Returns the number of bytes written.
    pub fn copy_to(
        &mut self,
        out: &mut dyn Write,
        mut skip: u64,
        take: Option<u64>,
        stop: &dyn Fn() -> bool,
        progress: &mut dyn FnMut(u64),
    ) -> Result<u64, Error> {
        let mut buf = vec![0u8; 256 * 1024];
        let mut written = 0u64;
        let mut seen = 0u64;
        loop {
            if stop() {
                return Err(Error::Stopped);
            }
            if take.is_some_and(|t| written >= t) {
                break;
            }
            let n = self.read(&mut buf)?;
            if n == 0 {
                break;
            }
            seen += n as u64;
            let mut chunk = &buf[..n];
            if skip > 0 {
                let s = skip.min(chunk.len() as u64) as usize;
                chunk = &chunk[s..];
                skip -= s as u64;
            }
            if let Some(t) = take {
                let left = (t - written).min(chunk.len() as u64) as usize;
                chunk = &chunk[..left];
            }
            if !chunk.is_empty() {
                out.write_all(chunk).map_err(|e| Error::Io(e.to_string()))?;
                written += chunk.len() as u64;
                progress(chunk.len() as u64);
            }
        }
        if take.is_none() {
            if let Some(len) = self.content_length {
                if seen < len {
                    return Err(Error::Network("the connection closed before the download finished".into()));
                }
            }
        } else if take.is_some_and(|t| written < t) {
            return Err(Error::Network("the server sent less data than expected".into()));
        }
        Ok(written)
    }
}
