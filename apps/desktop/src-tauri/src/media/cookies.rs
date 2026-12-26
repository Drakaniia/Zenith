//! Browser cookie access for media downloads: per-context `Cookie` headers for WinHTTP fallback
//! and scoped, short-lived Netscape cookie jars for `yt-dlp` (always wiped on drop).

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

use cef::*;

use crate::app::runtime::post_ui;
use crate::platform::urls::{host_of, site_of};

/// Microseconds between Windows/Chromium epoch (1601-01-01) and Unix epoch (1970-01-01).
const EPOCH_DIFF_SECS: i64 = 11_644_473_600;
const COOKIE_TIMEOUT: Duration = Duration::from_secs(3);
static NEXT_JAR: AtomicU64 = AtomicU64::new(1);

/// A temporary Netscape cookie jar file that deletes itself when dropped.
pub struct TempCookieJar {
    path: PathBuf,
}

impl TempCookieJar {
    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempCookieJar {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

/// Converts a CEF `Basetime` (microseconds since 1601-01-01 UTC) to Unix epoch seconds.
pub(crate) fn basetime_to_unix_secs(has_expires: i32, basetime_us: i64) -> i64 {
    if has_expires == 0 || basetime_us <= 0 {
        return 0;
    }
    let secs = basetime_us / 1_000_000 - EPOCH_DIFF_SECS;
    secs.max(0)
}

/// Companion auth/CDN domains needed when exporting cookies for a site to `yt-dlp`.
pub(crate) fn allowed_sites_for(target_url: &str) -> Vec<String> {
    let Some(host) = host_of(target_url) else {
        return Vec::new();
    };
    let site = site_of(&host.to_ascii_lowercase()).to_string();
    let mut sites = vec![site.clone()];
    let extras: &[&str] = match site.as_str() {
        "youtube.com" | "youtu.be" | "youtube-nocookie.com" => &["youtube.com", "google.com", "googlevideo.com"],
        "x.com" | "twitter.com" => &["x.com", "twitter.com", "twimg.com"],
        "instagram.com" | "facebook.com" | "fb.watch" => &["instagram.com", "facebook.com", "fbcdn.net"],
        "bilibili.com" | "b23.tv" => &["bilibili.com", "bilivideo.com"],
        "twitch.tv" => &["twitch.tv", "ttvnw.net"],
        "vimeo.com" => &["vimeo.com", "vimeocdn.com"],
        "tiktok.com" => &["tiktok.com", "tiktokcdn.com"],
        "reddit.com" | "redd.it" => &["reddit.com", "redd.it"],
        _ => &[],
    };
    for &extra in extras {
        if !sites.iter().any(|s| s == extra) {
            sites.push(extra.to_string());
        }
    }
    sites
}

pub(crate) fn cookie_matches_sites(cookie_domain: &str, allowed: &[String]) -> bool {
    let d = cookie_domain.trim().trim_start_matches('.').to_ascii_lowercase();
    if d.is_empty() {
        return false;
    }
    let csite = site_of(&d);
    allowed.iter().any(|s| csite.eq_ignore_ascii_case(s))
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct NetscapeCookie {
    pub domain: String,
    pub path: String,
    pub secure: bool,
    pub httponly: bool,
    pub expires_unix: i64,
    pub name: String,
    pub value: String,
}

pub(crate) fn format_netscape_jar(cookies: &[NetscapeCookie]) -> String {
    let mut out = String::from("# Netscape HTTP Cookie File\n");
    for c in cookies {
        if c.name.is_empty()
            || c.name.contains(['\t', '\r', '\n'])
            || c.value.contains(['\r', '\n'])
            || c.domain.contains(['\t', '\r', '\n'])
        {
            continue;
        }
        let include_subdomains = if c.domain.starts_with('.') { "TRUE" } else { "FALSE" };
        let secure = if c.secure { "TRUE" } else { "FALSE" };
        let path = if c.path.is_empty() { "/" } else { c.path.as_str() };
        let prefix = if c.httponly { "#HttpOnly_" } else { "" };
        out.push_str(&format!(
            "{prefix}{}\t{include_subdomains}\t{path}\t{secure}\t{}\t{}\t{}\n",
            c.domain, c.expires_unix, c.name, c.value
        ));
    }
    out
}

fn context_for(private: bool) -> Option<RequestContext> {
    if private {
        crate::host::with_host(|h| h.incognito_ctx.clone()).flatten()
    } else {
        request_context_get_global_context()
    }
}

struct HeaderDone {
    parts: Arc<Mutex<Vec<String>>>,
    tx: Mutex<Option<mpsc::Sender<Option<String>>>>,
}

impl HeaderDone {
    fn finish(&self) {
        if let Ok(mut tx) = self.tx.lock() {
            if let Some(sender) = tx.take() {
                let joined = self.parts.lock().ok().map(|p| p.join("; "));
                let _ = sender.send(joined);
            }
        }
    }
}

impl Drop for HeaderDone {
    fn drop(&mut self) {
        self.finish();
    }
}

wrap_cookie_visitor! {
    struct HeaderCookieVisitor {
        same_site: bool,
        done: Arc<HeaderDone>,
    }

    impl CookieVisitor {
        fn visit(
            &self,
            cookie: Option<&Cookie>,
            count: ::std::os::raw::c_int,
            total: ::std::os::raw::c_int,
            _delete_cookie: Option<&mut ::std::os::raw::c_int>,
        ) -> ::std::os::raw::c_int {
            if let Some(c) = cookie {
                let strict = c.same_site == CookieSameSite::STRICT_MODE;
                if !strict || self.same_site {
                    let name = c.name.to_string();
                    let value = c.value.to_string();
                    if !name.is_empty() {
                        if let Ok(mut parts) = self.done.parts.lock() {
                            if parts.len() < 300 {
                                parts.push(format!("{name}={value}"));
                            }
                        }
                    }
                }
            }
            if count + 1 >= total {
                self.done.finish();
            }
            1
        }
    }
}

/// Returns the `Cookie` header for `url` from the normal or incognito CEF `CookieManager`.
pub fn cookie_header_for(url: &str, page_site: &str, private: bool) -> Option<String> {
    let target = host_of(url).map(|h| site_of(&h.to_ascii_lowercase()).to_string())?;
    let same_site = !page_site.is_empty() && target == page_site;
    let (tx, rx) = mpsc::channel::<Option<String>>();
    let url = url.to_string();
    post_ui(move || {
        let done = Arc::new(HeaderDone {
            parts: Arc::new(Mutex::new(Vec::new())),
            tx: Mutex::new(Some(tx)),
        });
        let Some(ctx) = context_for(private) else { return };
        let Some(cm) = ctx.cookie_manager(None) else { return };
        let mut visitor = HeaderCookieVisitor::new(same_site, done);
        let _ = cm.visit_url_cookies(Some(&CefString::from(url.as_str())), 1, Some(&mut visitor));
    })
    .ok()?;
    rx.recv_timeout(COOKIE_TIMEOUT).ok().flatten().filter(|c| !c.is_empty())
}

struct JarDone {
    allowed: Vec<String>,
    cookies: Arc<Mutex<Vec<NetscapeCookie>>>,
    tx: Mutex<Option<mpsc::Sender<Vec<NetscapeCookie>>>>,
}

impl JarDone {
    fn finish(&self) {
        if let Ok(mut tx) = self.tx.lock() {
            if let Some(sender) = tx.take() {
                let list = self.cookies.lock().map(|c| c.clone()).unwrap_or_default();
                let _ = sender.send(list);
            }
        }
    }
}

impl Drop for JarDone {
    fn drop(&mut self) {
        self.finish();
    }
}

wrap_cookie_visitor! {
    struct JarCookieVisitor {
        done: Arc<JarDone>,
    }

    impl CookieVisitor {
        fn visit(
            &self,
            cookie: Option<&Cookie>,
            count: ::std::os::raw::c_int,
            total: ::std::os::raw::c_int,
            _delete_cookie: Option<&mut ::std::os::raw::c_int>,
        ) -> ::std::os::raw::c_int {
            if let Some(c) = cookie {
                let domain = c.domain.to_string();
                if cookie_matches_sites(&domain, &self.done.allowed) {
                    if let Ok(mut list) = self.done.cookies.lock() {
                        if list.len() < 800 {
                            list.push(NetscapeCookie {
                                domain,
                                path: c.path.to_string(),
                                secure: c.secure != 0,
                                httponly: c.httponly != 0,
                                expires_unix: basetime_to_unix_secs(c.has_expires, c.expires.val),
                                name: c.name.to_string(),
                                value: c.value.to_string(),
                            });
                        }
                    }
                }
            }
            if count + 1 >= total {
                self.done.finish();
            }
            1
        }
    }
}

/// Exports site-scoped cookies from the tab's CEF context to a temporary Netscape cookie jar.
pub fn export_netscape_jar(target_url: &str, private: bool) -> Option<TempCookieJar> {
    if crate::host::STARTED.get().is_none() {
        return None;
    }
    let allowed = allowed_sites_for(target_url);
    if allowed.is_empty() {
        return None;
    }
    let (tx, rx) = mpsc::channel::<Vec<NetscapeCookie>>();
    post_ui(move || {
        let done = Arc::new(JarDone {
            allowed,
            cookies: Arc::new(Mutex::new(Vec::new())),
            tx: Mutex::new(Some(tx)),
        });
        let Some(ctx) = context_for(private) else { return };
        let Some(cm) = ctx.cookie_manager(None) else { return };
        let mut visitor = JarCookieVisitor::new(done);
        let _ = cm.visit_all_cookies(Some(&mut visitor));
    })
    .ok()?;
    let cookies = rx.recv_timeout(COOKIE_TIMEOUT).ok()?;
    if cookies.is_empty() {
        return None;
    }
    let content = format_netscape_jar(&cookies);
    let dir = crate::host::paths().local.join("media-tmp");
    let _ = fs::create_dir_all(&dir);
    let id = NEXT_JAR.fetch_add(1, Ordering::Relaxed);
    let path = dir.join(format!("cookies-{}-{id}.txt", std::process::id()));
    fs::write(&path, content).ok()?;
    Some(TempCookieJar { path })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_cef_basetime_and_formats_netscape_jar() {
        // 2026-01-01T00:00:00Z = 1767225600 Unix secs
        let unix = 1_767_225_600i64;
        let cef_us = (unix + EPOCH_DIFF_SECS) * 1_000_000;
        assert_eq!(basetime_to_unix_secs(1, cef_us), unix);
        assert_eq!(basetime_to_unix_secs(0, cef_us), 0);

        let jar = format_netscape_jar(&[
            NetscapeCookie {
                domain: ".youtube.com".into(),
                path: "/".into(),
                secure: true,
                httponly: true,
                expires_unix: unix,
                name: "SAPISID".into(),
                value: "abc123".into(),
            },
            NetscapeCookie {
                domain: "example.com".into(),
                path: "/watch".into(),
                secure: false,
                httponly: false,
                expires_unix: 0,
                name: "sid".into(),
                value: "xyz".into(),
            },
        ]);
        assert!(jar.starts_with("# Netscape HTTP Cookie File\n"));
        assert!(jar.contains("#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t1767225600\tSAPISID\tabc123\n"));
        assert!(jar.contains("example.com\tFALSE\t/watch\tFALSE\t0\tsid\txyz\n"));
    }

    #[test]
    fn scopes_cookies_to_target_and_companion_domains_only() {
        let sites = allowed_sites_for("https://www.youtube.com/watch?v=1");
        assert!(cookie_matches_sites(".youtube.com", &sites));
        assert!(cookie_matches_sites(".google.com", &sites));
        assert!(!cookie_matches_sites(".github.com", &sites));
        assert!(!cookie_matches_sites(".bank.example", &sites));
    }
}
