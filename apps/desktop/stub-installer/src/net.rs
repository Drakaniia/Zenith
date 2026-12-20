//! HTTPS download over WinHTTP (system proxy aware), with a size cap and cancellation.

use std::ffi::c_void;
use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};

use windows::core::{w, HSTRING};
use windows::Win32::Networking::WinHttp::{
    WinHttpCloseHandle, WinHttpConnect, WinHttpOpen, WinHttpOpenRequest, WinHttpQueryDataAvailable,
    WinHttpQueryHeaders, WinHttpReadData, WinHttpReceiveResponse, WinHttpSendRequest,
    WinHttpSetTimeouts, WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_FLAG_SECURE,
    WINHTTP_QUERY_CONTENT_LENGTH, WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_QUERY_STATUS_CODE,
};

fn parse_https_url(raw: &str) -> Result<(String, u16, String), String> {
    let rest = raw
        .strip_prefix("https://")
        .ok_or_else(|| format!("Only HTTPS URLs are allowed: {raw}"))?;
    let (authority, path) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, "/"),
    };
    if authority.is_empty() {
        return Err(format!("Missing host in URL: {raw}"));
    }
    let (host, port) = match authority.rsplit_once(':') {
        Some((h, p)) if !h.is_empty() => {
            let port: u16 = p.parse().map_err(|_| format!("Invalid port in URL: {raw}"))?;
            (h.to_string(), port)
        }
        _ => (authority.to_string(), 443),
    };
    Ok((host, port, path.to_string()))
}

struct WinHttpHandle(*mut c_void);
impl Drop for WinHttpHandle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                let _ = WinHttpCloseHandle(self.0);
            }
        }
    }
}

pub(crate) fn http_download<W: Write>(
    url: &str,
    max_bytes: u64,
    cancelled: &AtomicBool,
    mut sink: W,
    mut on_progress: impl FnMut(u64, Option<u64>),
) -> Result<(), String> {
    let (host, port, path) = parse_https_url(url)?;
    let session = WinHttpHandle(unsafe {
        WinHttpOpen(
            w!("ZenithSetup/1.0"),
            WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
            None,
            None,
            0,
        )
    });
    if session.0.is_null() {
        return Err("Failed to initialize Windows HTTP session.".into());
    }
    unsafe {
        let _ = WinHttpSetTimeouts(session.0, 15_000, 15_000, 30_000, 60_000);
    }

    let connect = WinHttpHandle(unsafe {
        WinHttpConnect(session.0, &HSTRING::from(host.as_str()), port, 0)
    });
    if connect.0.is_null() {
        return Err(format!("Failed to connect to {host}."));
    }

    let request = WinHttpHandle(unsafe {
        WinHttpOpenRequest(
            connect.0,
            w!("GET"),
            &HSTRING::from(path.as_str()),
            None,
            None,
            std::ptr::null(),
            WINHTTP_FLAG_SECURE,
        )
    });
    if request.0.is_null() {
        return Err("Failed to open HTTP request.".into());
    }

    unsafe {
        WinHttpSendRequest(request.0, None, None, 0, 0, 0)
            .map_err(|e| format!("Network request failed: {e}"))?;
        WinHttpReceiveResponse(request.0, std::ptr::null_mut())
            .map_err(|e| format!("No response from server: {e}"))?;
    }

    let mut status: u32 = 0;
    let mut status_len = std::mem::size_of::<u32>() as u32;
    unsafe {
        WinHttpQueryHeaders(
            request.0,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            None,
            Some(&mut status as *mut u32 as *mut c_void),
            &mut status_len,
            std::ptr::null_mut(),
        )
        .map_err(|e| format!("Failed to read HTTP status: {e}"))?;
    }
    if !(200..=299).contains(&status) {
        return Err(format!("Server returned HTTP {status}."));
    }

    let mut content_len: u32 = 0;
    let mut cl_len = std::mem::size_of::<u32>() as u32;
    let total = unsafe {
        if WinHttpQueryHeaders(
            request.0,
            WINHTTP_QUERY_CONTENT_LENGTH | WINHTTP_QUERY_FLAG_NUMBER,
            None,
            Some(&mut content_len as *mut u32 as *mut c_void),
            &mut cl_len,
            std::ptr::null_mut(),
        )
        .is_ok()
            && content_len > 0
        {
            Some(content_len as u64)
        } else {
            None
        }
    };

    let mut downloaded: u64 = 0;
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        if cancelled.load(Ordering::Relaxed) {
            return Err("Cancelled by user.".into());
        }
        let mut available: u32 = 0;
        unsafe {
            WinHttpQueryDataAvailable(request.0, &mut available)
                .map_err(|e| format!("Download interrupted: {e}"))?;
        }
        if available == 0 {
            break;
        }
        let to_read = (available as usize).min(buf.len());
        let mut read: u32 = 0;
        unsafe {
            WinHttpReadData(
                request.0,
                buf.as_mut_ptr() as *mut c_void,
                to_read as u32,
                &mut read,
            )
            .map_err(|e| format!("Download read failed: {e}"))?;
        }
        if read == 0 {
            break;
        }
        downloaded += read as u64;
        if downloaded > max_bytes {
            return Err("Downloaded file exceeds maximum allowed size.".into());
        }
        sink.write_all(&buf[..read as usize])
            .map_err(|e| format!("Failed writing temporary file: {e}"))?;
        on_progress(downloaded, total);
    }
    sink.flush().map_err(|e| format!("Failed flushing temporary file: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_https_urls_and_rejects_http() {
        assert_eq!(
            parse_https_url("https://github.com/Drakaniia/Zenith/releases/latest/download/latest.json").unwrap(),
            ("github.com".into(), 443, "/Drakaniia/Zenith/releases/latest/download/latest.json".into())
        );
        assert_eq!(
            parse_https_url("https://example.com:8443/pkg.exe?a=1").unwrap(),
            ("example.com".into(), 8443, "/pkg.exe?a=1".into())
        );
        assert!(parse_https_url("http://github.com/foo").is_err());
    }
}
