//! `yt-dlp` integration for sites without direct manifests: format/language probing, DRM check,
//! scoped self-deleting Netscape cookie jar export, live progress tracking, and cancellation.

use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Deserialize;

use super::naming::{quality_label, sanitize_stem};
use super::probe::{Choice, MediaItem};
use super::tools;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const PROBE_TIMEOUT: Duration = Duration::from_secs(35);
const MAX_JSON_BYTES: u64 = 16 << 20;
pub const PROTECTED_MSG: &str = "This video is DRM-protected and cannot be downloaded.";
const DEFAULT_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:136.0) Gecko/20100101 Firefox/136.0";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AudioFormat {
    M4a,
    Mp3,
    Opus,
}

impl AudioFormat {
    pub fn parse(raw: Option<&str>) -> Option<Self> {
        match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
            Some("m4a") => Some(Self::M4a),
            Some("mp3") => Some(Self::Mp3),
            Some("opus") => Some(Self::Opus),
            _ => None,
        }
    }

    pub fn ext(self) -> &'static str {
        match self {
            Self::M4a => "m4a",
            Self::Mp3 => "mp3",
            Self::Opus => "opus",
        }
    }
}

/// Temporary Netscape cookie file that removes itself when dropped.
pub struct TempCookieJar {
    path: PathBuf,
}

impl TempCookieJar {
    pub fn from_header(url: &str, cookie_header: Option<&str>) -> Option<Self> {
        let header = cookie_header?.trim();
        if header.is_empty() {
            return None;
        }
        let parsed = url::Url::parse(url).ok()?;
        let host = parsed.host_str()?;
        let secure = if parsed.scheme() == "https" { "TRUE" } else { "FALSE" };
        let mut rnd = [0u8; 8];
        let _ = getrandom::getrandom(&mut rnd);
        let path = std::env::temp_dir().join(format!("zenith-cookies-{:x}.txt", u64::from_ne_bytes(rnd)));
        let mut file = File::create(&path).ok()?;
        let _ = writeln!(file, "# Netscape HTTP Cookie File");
        let domain = if host.starts_with('.') { host.to_string() } else { format!(".{host}") };
        let mut count = 0usize;
        for pair in header.split(';') {
            let pair = pair.trim();
            let Some((name, value)) = pair.split_once('=') else { continue };
            let name = name.trim();
            let value = value.trim();
            if name.is_empty() || name.contains('\t') || name.contains('\n') || value.contains('\n') {
                continue;
            }
            // Domain, include_subdomains, path, secure, expires (0 = session), name, value.
            let _ = writeln!(file, "{domain}\tTRUE\t/\t{secure}\t0\t{name}\t{value}");
            count += 1;
        }
        if count == 0 {
            let _ = fs::remove_file(&path);
            return None;
        }
        Some(Self { path })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempCookieJar {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

#[derive(Deserialize, Debug, Default)]
#[serde(default)]
struct YtThumbnail {
    url: Option<String>,
    width: Option<u32>,
    preference: Option<i64>,
}

#[derive(Deserialize, Debug, Default)]
#[serde(default)]
struct YtInfo {
    title: String,
    duration: Option<f64>,
    is_live: Option<bool>,
    ext: Option<String>,
    webpage_url: Option<String>,
    thumbnail: Option<String>,
    thumbnails: Vec<YtThumbnail>,
    #[serde(alias = "_has_drm")]
    has_drm: Option<serde_json::Value>,
    formats: Vec<YtFormat>,
}

#[derive(Deserialize, Debug, Default)]
#[serde(default)]
struct YtFormat {
    format_id: String,
    ext: String,
    vcodec: Option<String>,
    acodec: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    fps: Option<f64>,
    tbr: Option<f64>,
    abr: Option<f64>,
    filesize: Option<u64>,
    filesize_approx: Option<u64>,
    language: Option<String>,
    has_drm: Option<serde_json::Value>,
}

fn is_drm(val: &Option<serde_json::Value>) -> bool {
    match val {
        Some(serde_json::Value::Bool(b)) => *b,
        Some(serde_json::Value::String(s)) => !s.is_empty() && !s.eq_ignore_ascii_case("false"),
        _ => false,
    }
}

fn has_codec(c: &Option<String>) -> bool {
    c.as_deref().is_some_and(|s| !s.is_empty() && !s.eq_ignore_ascii_case("none"))
}

fn pick_thumbnail(info: &YtInfo) -> Option<String> {
    let valid = |u: &str| {
        let s = u.trim();
        (s.starts_with("http://") || s.starts_with("https://")).then(|| s.to_string())
    };
    let list: Vec<(String, u32, i64)> = info
        .thumbnails
        .iter()
        .filter_map(|t| Some((valid(t.url.as_deref()?)?, t.width.unwrap_or(0), t.preference.unwrap_or(0))))
        .collect();
    list.iter()
        .filter(|(_, w, _)| (240..=640).contains(w))
        .max_by_key(|(_, w, p)| (*w, *p))
        .or_else(|| list.iter().filter(|(_, w, _)| *w > 640).min_by_key(|(_, w, _)| *w))
        .map(|(u, _, _)| u.clone())
        .or_else(|| info.thumbnail.as_deref().and_then(valid))
        .or_else(|| list.last().map(|(u, _, _)| u.clone()))
}

pub fn validate_public_url(raw: &str) -> Result<String, String> {
    let u = raw.trim();
    if u.is_empty() || u.len() > 4096 {
        return Err("Enter a valid http:// or https:// video address".into());
    }
    let parsed = url::Url::parse(u).map_err(|_| "Enter a valid http:// or https:// video address".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("Only http:// and https:// video links are supported".into());
    }
    Ok(parsed.to_string())
}

pub fn parse_probe_json(json: &str, url: &str) -> Result<MediaItem, String> {
    let info: YtInfo = serde_json::from_str(json).map_err(|e| format!("Could not read yt-dlp output: {e}"))?;
    let all_drm = is_drm(&info.has_drm)
        || (!info.formats.is_empty() && info.formats.iter().all(|f| is_drm(&f.has_drm)));

    let mut by_height: BTreeMap<u32, &YtFormat> = BTreeMap::new();
    let mut best_audio: Option<&YtFormat> = None;
    let mut audio_by_lang: BTreeMap<String, &YtFormat> = BTreeMap::new();
    let mut best_size: Option<u64> = None;

    for f in &info.formats {
        if is_drm(&f.has_drm) {
            continue;
        }
        let has_v = has_codec(&f.vcodec);
        let has_a = has_codec(&f.acodec);
        if has_v {
            if let Some(h) = f.height.filter(|h| *h > 0) {
                let score = (f.fps.unwrap_or(0.0) as u64, f.tbr.unwrap_or(0.0) as u64);
                let replace = by_height
                    .get(&h)
                    .map(|cur| score > (cur.fps.unwrap_or(0.0) as u64, cur.tbr.unwrap_or(0.0) as u64))
                    .unwrap_or(true);
                if replace {
                    by_height.insert(h, f);
                }
            }
        } else if has_a {
            let abr = f.abr.or(f.tbr).unwrap_or(0.0);
            if best_audio.is_none_or(|cur| abr > cur.abr.or(cur.tbr).unwrap_or(0.0)) {
                best_audio = Some(f);
            }
            if let Some(lang) = f.language.as_deref().map(str::trim).filter(|l| !l.is_empty() && *l != "und") {
                let key = lang.to_string();
                let replace = audio_by_lang
                    .get(&key)
                    .is_none_or(|cur| abr > cur.abr.or(cur.tbr).unwrap_or(0.0));
                if replace {
                    audio_by_lang.insert(key, f);
                }
            }
        }
    }

    let audio_tracks: Vec<Choice> = if audio_by_lang.len() > 1 {
        audio_by_lang
            .iter()
            .map(|(lang, f)| {
                let bw = f.abr.or(f.tbr).map(|k| (k * 1000.0) as u64).unwrap_or(0);
                Choice {
                    id: format!("yt:a:{lang}"),
                    label: lang.clone(),
                    height: None,
                    bandwidth: Some(bw).filter(|b| *b > 0),
                    size_bytes: f.filesize.or(f.filesize_approx),
                    audio_only: true,
                }
            })
            .collect()
    } else {
        Vec::new()
    };

    let mut variants: Vec<Choice> = Vec::new();
    let mut top_w = None;
    let mut top_h = None;
    for (&h, f) in by_height.iter().rev() {
        if top_h.is_none() {
            top_h = Some(h);
            top_w = f.width;
            best_size = f.filesize.or(f.filesize_approx);
        }
        let bw = f.tbr.map(|k| (k * 1000.0) as u64).unwrap_or(0);
        variants.push(Choice {
            id: format!("yt:h{h}"),
            label: quality_label(Some(h), bw, f.fps, false),
            height: Some(h),
            bandwidth: Some(bw).filter(|b| *b > 0),
            size_bytes: f.filesize.or(f.filesize_approx),
            audio_only: false,
        });
    }
    if variants.is_empty() && !all_drm {
        if let Some(a) = best_audio {
            let bw = a.abr.or(a.tbr).map(|k| (k * 1000.0) as u64).unwrap_or(0);
            variants.push(Choice {
                id: "yt:audio".into(),
                label: quality_label(None, bw, None, true),
                height: None,
                bandwidth: Some(bw).filter(|b| *b > 0),
                size_bytes: a.filesize.or(a.filesize_approx),
                audio_only: true,
            });
            best_size = a.filesize.or(a.filesize_approx);
        } else {
            variants.push(Choice {
                id: "yt:best".into(),
                label: "Best quality".into(),
                height: None,
                bandwidth: None,
                size_bytes: None,
                audio_only: false,
            });
        }
    }

    let audio_only = !variants.is_empty() && variants.iter().all(|v| v.audio_only);
    let live = info.is_live.unwrap_or(false);
    let thumbnail = if audio_only { None } else { pick_thumbnail(&info) };
    Ok(MediaItem {
        id: "ytdlp-1".into(),
        kind: "ytdlp".into(),
        url: info.webpage_url.filter(|u| !u.is_empty()).unwrap_or_else(|| url.to_string()),
        title: info.title.trim().to_string(),
        ext: if audio_only { "m4a".into() } else { info.ext.unwrap_or_else(|| "mp4".into()) },
        size_bytes: best_size,
        duration: info.duration.filter(|d| d.is_finite() && *d > 0.0),
        width: top_w,
        height: top_h,
        audio_only,
        is_live: live,
        protected: all_drm,
        note: if all_drm { PROTECTED_MSG.into() } else { String::new() },
        thumbnail,
        variants,
        audio_tracks,
        subtitles: Vec::new(),
    })
}

fn helper_command(
    ytdlp: &Path,
    ffmpeg: Option<&Path>,
    cookie_jar: Option<&Path>,
    referer: Option<&str>,
    user_agent: Option<&str>,
) -> Command {
    let mut cmd = Command::new(ytdlp);
    cmd.args(["--ignore-config", "--no-plugin-dirs", "--no-cache-dir", "--no-playlist", "--no-warnings"])
        .arg("--user-agent")
        .arg(user_agent.filter(|s| !s.trim().is_empty()).unwrap_or(DEFAULT_UA))
        .arg("--ffmpeg-location")
        .arg(ffmpeg.map(Path::to_owned).unwrap_or_else(|| ytdlp.join("ffmpeg.exe")));
    if let Some(jar) = cookie_jar {
        cmd.arg("--cookies").arg(jar);
    }
    if let Some(r) = referer.filter(|s| s.starts_with("http://") || s.starts_with("https://")) {
        cmd.args(["--add-header", &format!("Referer:{r}")]);
    }
    if let Some((rt, path)) = tools::find_js_runtime() {
        cmd.arg("--js-runtimes").arg(format!("{rt}:{}", path.display()));
    }
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    cmd
}

pub fn probe(
    ytdlp: &Path,
    ffmpeg: Option<&Path>,
    raw_url: &str,
    referer: Option<&str>,
    cookies: Option<&str>,
    user_agent: Option<&str>,
) -> Result<MediaItem, String> {
    let url = validate_public_url(raw_url)?;
    let jar = TempCookieJar::from_header(&url, cookies);
    let mut child = helper_command(ytdlp, ffmpeg, jar.as_ref().map(|j| j.path()), referer.or(Some(&url)), user_agent)
        .args(["--dump-single-json", "--skip-download", "--socket-timeout", "15", "--", &url])
        .spawn()
        .map_err(|e| format!("Could not start yt-dlp: {e}"))?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let out_reader = std::thread::spawn(move || {
        let mut buf = String::new();
        if let Some(mut s) = stdout {
            let _ = (&mut s).take(MAX_JSON_BYTES).read_to_string(&mut buf);
        }
        buf
    });
    let err_reader = std::thread::spawn(move || {
        let mut buf = String::new();
        if let Some(mut s) = stderr {
            let _ = (&mut s).take(32 * 1024).read_to_string(&mut buf);
        }
        buf
    });

    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if start.elapsed() > PROBE_TIMEOUT {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("yt-dlp timed out while inspecting this link".into());
                }
                std::thread::sleep(Duration::from_millis(60));
            }
            Err(e) => return Err(e.to_string()),
        }
    };
    let out = out_reader.join().unwrap_or_default();
    let err = err_reader.join().unwrap_or_default();
    if !status.success() {
        let msg = err
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("yt-dlp could not find a downloadable video on this link")
            .trim();
        if msg.to_ascii_lowercase().contains("drm") {
            return Err(PROTECTED_MSG.into());
        }
        return Err(msg.to_string());
    }
    parse_probe_json(&out, &url)
}

pub fn format_selector(variant: Option<&str>, audio: Option<&str>, has_ffmpeg: bool) -> String {
    let lang = audio
        .and_then(|a| a.strip_prefix("yt:a:"))
        .filter(|l| !l.is_empty() && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'));
    let audio_sel = match lang {
        Some(l) => format!("bestaudio[language={l}]/bestaudio"),
        None => "bestaudio".to_string(),
    };
    if let Some(v) = variant {
        if v == "yt:audio" {
            return match lang {
                Some(l) => format!("bestaudio[language={l}][ext=m4a]/bestaudio[language={l}]/bestaudio[ext=m4a]/bestaudio"),
                None => "bestaudio[ext=m4a]/bestaudio".into(),
            };
        }
        if let Some(h) = v.strip_prefix("yt:h").and_then(|n| n.parse::<u32>().ok()) {
            return if has_ffmpeg {
                format!("bestvideo[height<={h}]+{audio_sel}/best[height<={h}]/best")
            } else {
                format!("best[height<={h}]/best")
            };
        }
    }
    if has_ffmpeg {
        format!("bestvideo+{audio_sel}/best")
    } else {
        "best".into()
    }
}

/// Parses `ZENITH|<downloaded>|<total>|<estimate>|<speed>` progress lines.
pub fn parse_progress_line(line: &str) -> Option<(u64, u64, u64)> {
    let rest = line.strip_prefix("ZENITH|")?;
    let mut parts = rest.split('|');
    let downloaded: u64 = parts.next()?.trim().parse().ok()?;
    let total_raw = parts.next().and_then(|s| s.trim().parse::<u64>().ok());
    let est_raw = parts.next().and_then(|s| s.trim().parse::<u64>().ok());
    let speed = parts
        .next()
        .and_then(|s| s.trim().parse::<f64>().ok())
        .filter(|v| v.is_finite() && *v >= 0.0)
        .map(|v| v as u64)
        .unwrap_or(0);
    Some((downloaded, total_raw.or(est_raw).unwrap_or(0), speed))
}

#[allow(clippy::too_many_arguments)]
pub fn run_download(
    ytdlp: &Path,
    ffmpeg: Option<&Path>,
    dir: &Path,
    url: &str,
    title_hint: Option<&str>,
    referer: Option<&str>,
    cookies: Option<&str>,
    user_agent: Option<&str>,
    variant: Option<&str>,
    audio: Option<&str>,
    audio_format: Option<AudioFormat>,
    cancelled: &dyn Fn() -> bool,
    on_progress: &dyn Fn(u64, u64, u64, &str),
) -> Result<(PathBuf, String), String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let jar = TempCookieJar::from_header(url, cookies);
    let selector = format_selector(variant, audio, ffmpeg.is_some());
    let mut cmd = helper_command(ytdlp, ffmpeg, jar.as_ref().map(|j| j.path()), referer.or(Some(url)), user_agent);
    let template = match title_hint.map(str::trim).filter(|s| !s.is_empty()) {
        Some(t) => format!("{}.%(ext)s", sanitize_stem(t)),
        None => "%(title).120B.%(ext)s".to_string(),
    };
    cmd.args([
        "-N", "4",
        "--newline",
        "--no-overwrites",
        "--progress",
        "--progress-template",
        "download:ZENITH|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s",
        "--print",
        "after_move:ZENITH_FILE:%(filepath)s",
        "-o",
        &template,
    ])
    .arg("-P")
    .arg(dir);

    if let Some(fmt) = audio_format {
        if ffmpeg.is_some() {
            cmd.args(["-x", "--audio-format", fmt.ext(), "--audio-quality", "0"]);
        } else {
            cmd.args(["-f", "bestaudio[ext=m4a]/bestaudio"]);
        }
    } else {
        cmd.args(["-f", &selector]);
        if ffmpeg.is_some() {
            cmd.args(["--merge-output-format", "mp4"]);
        }
    }
    cmd.args(["--", url]);

    on_progress(0, 0, 0, "Starting yt-dlp...");
    let mut child = cmd.spawn().map_err(|e| format!("Could not start yt-dlp: {e}"))?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let err_reader = std::thread::spawn(move || {
        let mut text = String::new();
        if let Some(mut s) = stderr {
            let _ = (&mut s).take(32 * 1024).read_to_string(&mut text);
        }
        text
    });

    let final_path = Arc::new(Mutex::new(None::<PathBuf>));
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    let out_reader = std::thread::spawn(move || {
        if let Some(s) = stdout {
            for line in BufReader::new(s).lines().map_while(Result::ok) {
                let _ = tx.send(line);
            }
        }
    });

    let mut last_done = 0u64;
    let mut last_total = 0u64;
    loop {
        while let Ok(line) = rx.try_recv() {
            let trimmed = line.trim();
            if let Some((done, total, speed)) = parse_progress_line(trimmed) {
                last_done = done;
                if total > 0 {
                    last_total = total;
                }
                on_progress(last_done, last_total, speed, "Downloading");
            } else if let Some(path) = trimmed.strip_prefix("ZENITH_FILE:") {
                let p = PathBuf::from(path.trim());
                if !p.as_os_str().is_empty() {
                    if let Ok(mut g) = final_path.lock() {
                        *g = Some(p);
                    }
                }
            } else if trimmed.starts_with("[Merger]") {
                on_progress(last_done, last_total, 0, "Merging audio and video...");
            } else if trimmed.starts_with("[ExtractAudio]") {
                on_progress(last_done, last_total, 0, "Extracting audio...");
            }
        }

        if cancelled() {
            let _ = child.kill();
            let _ = child.wait();
            return Err("canceled".into());
        }

        match child.try_wait() {
            Ok(Some(status)) => {
                let _ = out_reader.join();
                while let Ok(line) = rx.try_recv() {
                    if let Some(path) = line.trim().strip_prefix("ZENITH_FILE:") {
                        let p = PathBuf::from(path.trim());
                        if !p.as_os_str().is_empty() {
                            if let Ok(mut g) = final_path.lock() {
                                *g = Some(p);
                            }
                        }
                    }
                }
                let err = err_reader.join().unwrap_or_default();
                if !status.success() {
                    let msg = err
                        .lines()
                        .rev()
                        .find(|l| !l.trim().is_empty())
                        .unwrap_or("yt-dlp download failed")
                        .trim();
                    return Err(msg.to_string());
                }
                let file = final_path
                    .lock()
                    .ok()
                    .and_then(|g| g.clone())
                    .filter(|p| p.is_file())
                    .ok_or_else(|| "yt-dlp finished without reporting an output file".to_string())?;
                let note = if audio_format.is_some() && ffmpeg.is_none() {
                    "Saved original audio (install FFmpeg to convert formats).".into()
                } else {
                    String::new()
                };
                return Ok((file, note));
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(75)),
            Err(e) => return Err(e.to_string()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ytdlp_json_and_drm() {
        let json = r#"{
            "title": "Demo Clip",
            "duration": 90.0,
            "webpage_url": "https://example.com/watch?v=1",
            "formats": [
                {"format_id": "137", "ext": "mp4", "vcodec": "avc1", "acodec": "none", "width": 1920, "height": 1080, "fps": 60, "tbr": 4200.0, "filesize": 50000000},
                {"format_id": "136", "ext": "mp4", "vcodec": "avc1", "acodec": "none", "width": 1280, "height": 720, "fps": 30, "tbr": 1800.0},
                {"format_id": "140", "ext": "m4a", "vcodec": "none", "acodec": "mp4a", "abr": 128.0, "language": "en"},
                {"format_id": "141", "ext": "m4a", "vcodec": "none", "acodec": "mp4a", "abr": 128.0, "language": "es"}
            ]
        }"#;
        let item = parse_probe_json(json, "https://example.com/watch?v=1").unwrap();
        assert_eq!(item.title, "Demo Clip");
        assert_eq!(item.variants.len(), 2);
        assert_eq!(item.variants[0].id, "yt:h1080");
        assert_eq!(item.audio_tracks.len(), 2);
        assert!(!item.protected);

        let drm = parse_probe_json(r#"{"title":"Locked","_has_drm":true,"formats":[]}"#, "https://example.com/drm").unwrap();
        assert!(drm.protected);
    }

    #[test]
    fn progress_and_format_selectors_work() {
        assert_eq!(parse_progress_line("ZENITH|1024|4096|NA|512.5"), Some((1024, 4096, 512)));
        assert_eq!(parse_progress_line("ZENITH|512|NA|2048|NA"), Some((512, 2048, 0)));
        assert_eq!(format_selector(Some("yt:h1080"), Some("yt:a:es"), true), "bestvideo[height<=1080]+bestaudio[language=es]/bestaudio/best[height<=1080]/best");
        assert_eq!(format_selector(Some("yt:h720"), None, false), "best[height<=720]/best");
    }

    #[test]
    fn cookie_jar_creates_and_cleans_up() {
        let path = {
            let jar = TempCookieJar::from_header("https://example.com/v", Some("sid=abc123; pref=dark")).unwrap();
            let content = fs::read_to_string(jar.path()).unwrap();
            assert!(content.contains(".example.com\tTRUE\t/\tTRUE\t0\tsid\tabc123"));
            jar.path().to_path_buf()
        };
        assert!(!path.exists());
    }
}
