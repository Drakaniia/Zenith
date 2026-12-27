//! `yt-dlp` integration for sites without direct manifests: format/language probing, DRM check,
//! scoped self-deleting Netscape cookie jar export, live progress tracking, and cancellation.

use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::naming::sanitize_stem;
use super::probe::MediaItem;
use super::subtitles::SubtitleInput;
use super::tools;

mod parse;
#[cfg(test)]
mod tests;

#[cfg(test)]
pub use parse::parse_probe_json;
pub use parse::{is_playlist_url, parse_probe_items, validate_public_url};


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


fn helper_command(
    ytdlp: &Path,
    ffmpeg: Option<&Path>,
    cookie_jar: Option<&Path>,
    referer: Option<&str>,
    user_agent: Option<&str>,
    allow_playlist: bool,
) -> Command {
    let mut cmd = Command::new(ytdlp);
    cmd.args(["--ignore-config", "--no-plugin-dirs", "--no-cache-dir", "--no-warnings"]);
    if !allow_playlist {
        cmd.arg("--no-playlist");
    }
    cmd.arg("--user-agent")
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

pub fn probe_items(
    ytdlp: &Path,
    ffmpeg: Option<&Path>,
    raw_url: &str,
    referer: Option<&str>,
    cookies: Option<&str>,
    user_agent: Option<&str>,
) -> Result<(Vec<MediaItem>, Option<String>), String> {
    let url = validate_public_url(raw_url)?;
    let playlist = is_playlist_url(&url);
    let jar = TempCookieJar::from_header(&url, cookies);
    let mut cmd = helper_command(
        ytdlp,
        ffmpeg,
        jar.as_ref().map(|j| j.path()),
        referer.or(Some(&url)),
        user_agent,
        playlist,
    );
    if playlist {
        cmd.args(["--flat-playlist", "--playlist-end", "50"]);
    }
    let mut child = cmd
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
    parse_probe_items(&out, &url)
}

pub fn merge_container_for(variant: Option<&str>) -> &'static str {
    if let Some(v) = variant {
        if let Some((_, ext)) = v.strip_prefix("yt:h").and_then(|s| s.split_once(':')) {
            return match ext {
                "webm" => "webm",
                "mkv" => "mkv",
                _ => "mp4",
            };
        }
    }
    "mp4"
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
        if let Some(rest) = v.strip_prefix("yt:h") {
            let (h_str, ext_opt) = rest.split_once(':').map_or((rest, None), |(h, e)| (h, Some(e)));
            if let Ok(h) = h_str.parse::<u32>() {
                if !has_ffmpeg {
                    return match ext_opt {
                        Some(ext @ ("mp4" | "webm")) => format!("best[height<={h}][ext={ext}]/best[height<={h}]/best"),
                        _ => format!("best[height<={h}]/best"),
                    };
                }
                return match ext_opt {
                    Some("mp4") => format!(
                        "bestvideo[height<={h}][ext=mp4]+{audio_sel}/bestvideo[height<={h}]+{audio_sel}/best[height<={h}]/best"
                    ),
                    Some("webm") => format!(
                        "bestvideo[height<={h}][ext=webm]+{audio_sel}/bestvideo[height<={h}]+{audio_sel}/best[height<={h}]/best"
                    ),
                    _ => format!("bestvideo[height<={h}]+{audio_sel}/best[height<={h}]/best"),
                };
            }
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
    subtitles: &[SubtitleInput],
    cancelled: &dyn Fn() -> bool,
    on_progress: &dyn Fn(u64, u64, u64, &str),
) -> Result<(PathBuf, String), String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let jar = TempCookieJar::from_header(url, cookies);
    let selector = format_selector(variant, audio, ffmpeg.is_some());
    let mut cmd = helper_command(ytdlp, ffmpeg, jar.as_ref().map(|j| j.path()), referer.or(Some(url)), user_agent, false);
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
            cmd.args(["--merge-output-format", merge_container_for(variant)]);
        }
        let sub_langs: Vec<String> = subtitles
            .iter()
            .filter_map(|s| s.lang.as_deref())
            .map(str::trim)
            .filter(|l| !l.is_empty() && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
            .map(String::from)
            .collect();
        if !sub_langs.is_empty() {
            cmd.args(["--write-subs", "--sub-langs", &sub_langs.join(",")]);
            if ffmpeg.is_some() {
                cmd.arg("--embed-subs");
            }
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
