//! Video download thumbnails: validation, remote fetch with network policy, FFmpeg frame
//! extraction for saved video files, and a per-download disk/memory cache cleaned up on removal.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use base64::Engine as _;
use serde::Serialize;

/// Largest thumbnail image accepted from a remote server, FFmpeg, or disk cache.
pub const MAX_THUMB_BYTES: usize = 512 * 1024;
/// Largest `data:image/...` string accepted from a page scan (`~144 KiB` raw).
pub const MAX_DATA_URL_LEN: usize = 192 * 1024;
const MAX_MEM_ENTRIES: usize = 128;
const MAX_URL_CACHE_ENTRIES: usize = 64;
const FFMPEG_TIMEOUT: Duration = Duration::from_secs(6);

const VIDEO_EXTS: &[&str] = &[
    "mp4", "m4v", "webm", "mov", "mkv", "avi", "wmv", "flv", "ts", "ogv", "mpg", "mpeg", "3gp",
];

static MEMORY: LazyLock<Mutex<HashMap<i64, String>>> = LazyLock::new(Default::default);
static URL_CACHE: LazyLock<Mutex<HashMap<String, Option<String>>>> = LazyLock::new(Default::default);

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ThumbnailEvent {
    id: i64,
    thumbnail: String,
}

/// Identifies a safe raster image by its magic bytes. SVG is deliberately rejected.
pub fn raster_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("image/jpeg")
    } else if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        Some("image/png")
    } else if bytes.len() > 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else {
        None
    }
}

/// Encodes validated raster image bytes as a `data:` URL.
pub fn bytes_to_data_url(bytes: &[u8]) -> Option<String> {
    if bytes.is_empty() || bytes.len() > MAX_THUMB_BYTES {
        return None;
    }
    let mime = raster_mime(bytes)?;
    Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

/// Decodes a `data:image/{jpeg,png,webp,gif};base64,...` URL after validating its magic bytes.
pub fn decode_data_url(raw: &str) -> Option<Vec<u8>> {
    let s = raw.trim();
    if s.len() > MAX_DATA_URL_LEN {
        return None;
    }
    let rest = s.strip_prefix("data:")?;
    let (meta, payload) = rest.split_once(";base64,")?;
    if !matches!(meta, "image/jpeg" | "image/jpg" | "image/png" | "image/webp" | "image/gif") {
        return None;
    }
    let bytes = base64::engine::general_purpose::STANDARD.decode(payload.as_bytes()).ok()?;
    if bytes.is_empty() || bytes.len() > MAX_THUMB_BYTES {
        return None;
    }
    raster_mime(&bytes)?;
    Some(bytes)
}

/// Validates a thumbnail source from page scans, HTML, or `yt-dlp`: accepts either a safe raster
/// `data:` URL or an `http(s)` URL. Rejects SVG, `javascript:`, `file:`, and oversized strings.
pub fn sanitize_source(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    if s.starts_with("data:") {
        let bytes = decode_data_url(s)?;
        return bytes_to_data_url(&bytes);
    }
    if s.len() > 4096 || s.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return None;
    }
    let parsed = url::Url::parse(s).ok()?;
    matches!(parsed.scheme(), "http" | "https").then(|| parsed.to_string())
}

/// True when a download's MIME type or file extension identifies a video file.
pub fn is_video_file(path: &str, mime: &str) -> bool {
    let m = mime.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    if m.starts_with("video/") {
        return true;
    }
    if m.starts_with("audio/") || m.starts_with("image/") {
        return false;
    }
    Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| VIDEO_EXTS.iter().any(|v| v.eq_ignore_ascii_case(ext)))
}

/// Fetches a remote `http(s)` thumbnail image, respecting Zenith's private-network policy and
/// validating raster magic bytes.
pub fn fetch_bytes(url: &str, referer: Option<&str>, private: bool) -> Option<Vec<u8>> {
    let clean = sanitize_source(url)?;
    if clean.starts_with("data:") {
        return decode_data_url(&clean);
    }
    let policy_origin = referer.filter(|r| !r.is_empty()).unwrap_or(&clean);
    let policy = if referer.is_some_and(|r| !r.is_empty()) {
        crate::media::job::network_policy(policy_origin)
    } else {
        // Without a page context, never contact loopback or private network hosts.
        Box::new(|u: &str| !crate::platform::urls::host_of(u).is_some_and(crate::media::detect::is_private_host))
    };
    let ua = crate::media::sniff::default_user_agent();
    let client = crate::media::http::Client::cef_with_policy(&ua, private, policy).ok()?;
    let ref_owned = referer.filter(|r| !r.is_empty()).map(str::to_string);
    let headers = move |_: &str| match &ref_owned {
        Some(r) => vec![("Referer".into(), r.clone())],
        None => Vec::new(),
    };
    let mut resp = client.get(&clean, &headers, None, false).ok()?;
    if !(200..300).contains(&resp.status) {
        return None;
    }
    let bytes = resp.bytes(MAX_THUMB_BYTES).ok()?;
    raster_mime(&bytes)?;
    Some(bytes)
}

/// Resolves a thumbnail source (`data:` or `http(s)`) into a safe `data:image/...` URL.
pub fn resolve_data_url(source: &str, referer: Option<&str>, private: bool) -> Option<String> {
    let clean = sanitize_source(source)?;
    if clean.starts_with("data:") {
        return Some(clean);
    }
    if !private {
        if let Ok(cache) = URL_CACHE.lock() {
            if let Some(cached) = cache.get(&clean) {
                return cached.clone();
            }
        }
    }
    let resolved = fetch_bytes(&clean, referer, private).and_then(|b| bytes_to_data_url(&b));
    if !private {
        if let Ok(mut cache) = URL_CACHE.lock() {
            if cache.len() >= MAX_URL_CACHE_ENTRIES {
                cache.clear();
            }
            cache.insert(clean, resolved.clone());
        }
    }
    resolved
}

fn run_ffmpeg_frame(ffmpeg: &Path, video_path: &Path, seek: &str) -> Option<Vec<u8>> {
    use std::os::windows::process::CommandExt as _;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let mut child = Command::new(ffmpeg)
        .args(["-v", "error", "-nostdin", "-ss", seek, "-i"])
        .arg(video_path)
        .args([
            "-frames:v",
            "1",
            "-vf",
            "scale='min(256,iw)':-2",
            "-q:v",
            "5",
            "-f",
            "image2pipe",
            "-vcodec",
            "mjpeg",
            "pipe:1",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.take((MAX_THUMB_BYTES + 1) as u64).read_to_end(&mut buf);
        buf
    });
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(st)) => {
                let bytes = reader.join().ok()?;
                if !st.success() || bytes.is_empty() || bytes.len() > MAX_THUMB_BYTES {
                    return None;
                }
                raster_mime(&bytes)?;
                return Some(bytes);
            }
            Ok(None) => {
                if start.elapsed() > FFMPEG_TIMEOUT {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                std::thread::sleep(Duration::from_millis(40));
            }
            Err(_) => return None,
        }
    }
}

/// Extracts one small JPEG frame from a completed local video file via FFmpeg.
pub fn extract_video_frame(video_path: &Path) -> Option<Vec<u8>> {
    if !video_path.is_file() {
        return None;
    }
    let ffmpeg = crate::media::tools::find_ffmpeg()?;
    run_ffmpeg_frame(&ffmpeg, video_path, "1").or_else(|| run_ffmpeg_frame(&ffmpeg, video_path, "0"))
}

fn thumb_path(dir: &Path, id: i64) -> PathBuf {
    dir.join(format!("{id}.img"))
}

fn cache_dir() -> PathBuf {
    crate::host::paths().download_thumbs()
}

fn remember_mem(id: i64, data_url: String) {
    if let Ok(mut map) = MEMORY.lock() {
        if map.len() >= MAX_MEM_ENTRIES && !map.contains_key(&id) {
            if let Some(&oldest) = map.keys().min() {
                map.remove(&oldest);
            }
        }
        map.insert(id, data_url);
    }
}

fn save_bytes_in(dir: &Path, id: i64, bytes: &[u8], private: bool) -> Option<String> {
    let data_url = bytes_to_data_url(bytes)?;
    remember_mem(id, data_url.clone());
    if !private {
        let _ = crate::storage::write_atomic(&thumb_path(dir, id), bytes);
    }
    Some(data_url)
}

fn emit_thumb(id: i64, thumbnail: String) {
    crate::host::emit("download-thumbnail", ThumbnailEvent { id, thumbnail });
}

/// Seeds a download's thumbnail from a `MediaItem`'s thumbnail (`data:` or `http(s)`) when the
/// download starts. Remote fetches run off-thread and emit `download-thumbnail` when ready.
pub fn seed_from_source(id: i64, source: Option<String>, referer: Option<String>, private: bool) {
    let Some(clean) = source.as_deref().and_then(sanitize_source) else { return };
    if clean.starts_with("data:") {
        if let Some(bytes) = decode_data_url(&clean) {
            if let Some(url) = save_bytes_in(&cache_dir(), id, &bytes, private) {
                emit_thumb(id, url);
            }
        }
        return;
    }
    std::thread::Builder::new()
        .name(format!("zenith-thumb-{id}"))
        .spawn(move || {
            if let Some(bytes) = fetch_bytes(&clean, referer.as_deref(), private) {
                if let Some(url) = save_bytes_in(&cache_dir(), id, &bytes, private) {
                    emit_thumb(id, url);
                }
            }
        })
        .ok();
}

/// Returns true if a thumbnail is already cached in memory or on disk.
pub fn has_cached(id: i64, private: bool) -> bool {
    if MEMORY.lock().ok().is_some_and(|m| m.contains_key(&id)) {
        return true;
    }
    !private && thumb_path(&cache_dir(), id).is_file()
}

/// When a video download finishes without a cached thumbnail, extracts a real frame via FFmpeg
/// on a background thread and notifies the UI.
pub fn ensure_completed_video(id: i64, path: String, mime: String, private: bool) {
    if !is_video_file(&path, &mime) || has_cached(id, private) {
        return;
    }
    std::thread::Builder::new()
        .name(format!("zenith-vthumb-{id}"))
        .spawn(move || {
            if let Some(bytes) = extract_video_frame(Path::new(&path)) {
                if let Some(url) = save_bytes_in(&cache_dir(), id, &bytes, private) {
                    emit_thumb(id, url);
                }
            }
        })
        .ok();
}

/// Reads a download's cached thumbnail (memory -> disk), or extracts one from a completed local
/// video file if FFmpeg is available.
pub fn get_or_extract(id: i64, path: Option<&str>, mime: Option<&str>, private: bool) -> Option<String> {
    if let Ok(map) = MEMORY.lock() {
        if let Some(url) = map.get(&id) {
            return Some(url.clone());
        }
    }
    let dir = cache_dir();
    if !private {
        if let Ok(bytes) = fs::read(thumb_path(&dir, id)) {
            if let Some(url) = bytes_to_data_url(&bytes) {
                remember_mem(id, url.clone());
                return Some(url);
            }
        }
    }
    let path = path?;
    let mime = mime.unwrap_or("");
    if !is_video_file(path, mime) {
        return None;
    }
    let bytes = extract_video_frame(Path::new(path))?;
    save_bytes_in(&dir, id, &bytes, private)
}

/// Copies a cached thumbnail from a failed/canceled download to its replacement in `download_again`.
pub fn copy_for_retry(old_id: i64, new_id: i64) {
    if let Ok(mut map) = MEMORY.lock() {
        if let Some(v) = map.get(&old_id).cloned() {
            map.insert(new_id, v);
        }
    }
    let dir = cache_dir();
    let src = thumb_path(&dir, old_id);
    if src.is_file() {
        let _ = fs::copy(&src, thumb_path(&dir, new_id));
    }
}

fn remove_in(dir: &Path, id: Option<i64>, keep_ids: &[i64]) {
    let keep: HashSet<i64> = keep_ids.iter().copied().collect();
    if let Ok(mut map) = MEMORY.lock() {
        match id {
            Some(id) => {
                map.remove(&id);
            }
            None => map.retain(|k, _| keep.contains(k)),
        }
    }
    match id {
        Some(id) => {
            let _ = fs::remove_file(thumb_path(dir, id));
        }
        None => {
            if let Ok(entries) = fs::read_dir(dir) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    if p.extension().and_then(|e| e.to_str()) != Some("img") {
                        continue;
                    }
                    let stem_id = p.file_stem().and_then(|s| s.to_str()).and_then(|s| s.parse::<i64>().ok());
                    if stem_id.is_none_or(|n| !keep.contains(&n)) {
                        let _ = fs::remove_file(&p);
                    }
                }
            }
        }
    }
}

/// Removes cached thumbnails when downloads are deleted or the list is cleared.
pub fn remove(id: Option<i64>, keep_ids: &[i64]) {
    remove_in(&cache_dir(), id, keep_ids);
}

#[cfg(test)]
mod tests {
    use super::*;

    const TINY_PNG: &[u8] = &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0];
    const TINY_JPEG: &[u8] = &[0xFF, 0xD8, 0xFF, 0xE0, 0, 16, b'J', b'F', b'I', b'F'];

    #[test]
    fn validates_raster_images_and_rejects_svg_and_bad_schemes() {
        let png_url = bytes_to_data_url(TINY_PNG).unwrap();
        assert!(png_url.starts_with("data:image/png;base64,"));
        assert_eq!(decode_data_url(&png_url).as_deref(), Some(TINY_PNG));
        assert_eq!(sanitize_source(&png_url).as_deref(), Some(png_url.as_str()));

        assert_eq!(
            sanitize_source("https://i.ytimg.com/vi/abc/hqdefault.jpg").as_deref(),
            Some("https://i.ytimg.com/vi/abc/hqdefault.jpg")
        );
        assert!(sanitize_source("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=").is_none());
        assert!(sanitize_source("data:image/png;base64,PGh0bWw+").is_none());
        assert!(sanitize_source("javascript:alert(1)").is_none());
        assert!(sanitize_source("file:///C:/secret.png").is_none());
        assert!(sanitize_source("blob:https://example.com/123").is_none());
        assert!(bytes_to_data_url(b"<svg onload=alert(1)></svg>").is_none());
    }

    #[test]
    fn identifies_video_downloads_by_mime_or_extension() {
        assert!(is_video_file("C:\\d\\clip.mp4", ""));
        assert!(is_video_file("C:\\d\\movie.MKV", "application/octet-stream"));
        assert!(is_video_file("C:\\d\\stream", "video/webm; codecs=vp9"));
        assert!(!is_video_file("C:\\d\\song.mp3", "audio/mpeg"));
        assert!(!is_video_file("C:\\d\\clip.mp4", "audio/mp4"));
        assert!(!is_video_file("C:\\d\\photo.jpg", "image/jpeg"));
        assert!(!is_video_file("C:\\d\\archive.zip", "application/zip"));
    }

    #[test]
    fn disk_cache_saves_and_cleans_up_removed_ids() {
        let dir = std::env::temp_dir().join(format!("zenith-thumb-test-{}", crate::storage::now_ms()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        assert!(save_bytes_in(&dir, 900_001, TINY_JPEG, false).is_some());
        assert!(save_bytes_in(&dir, 900_002, TINY_PNG, false).is_some());
        assert!(save_bytes_in(&dir, 900_003, TINY_JPEG, true).is_some());
        assert!(thumb_path(&dir, 900_001).is_file());
        assert!(thumb_path(&dir, 900_002).is_file());
        assert!(!thumb_path(&dir, 900_003).exists(), "private downloads stay off disk");

        remove_in(&dir, Some(900_001), &[]);
        assert!(!thumb_path(&dir, 900_001).exists());
        assert!(thumb_path(&dir, 900_002).is_file());

        // Clear all except still-running id 900_002.
        remove_in(&dir, None, &[900_002]);
        assert!(thumb_path(&dir, 900_002).is_file());

        // Clear everything.
        remove_in(&dir, None, &[]);
        assert!(!thumb_path(&dir, 900_002).exists());

        let _ = fs::remove_dir_all(&dir);
    }
}
