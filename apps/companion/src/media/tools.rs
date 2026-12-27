//! Resolves external media helpers (`ffmpeg.exe`, `yt-dlp.exe`) and optional JS runtimes
//! for `yt-dlp`, plus a cancellable `run_ffmpeg` runner without spawning a console window.

use std::collections::HashMap;
use std::ffi::OsStr;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn resolve_candidates(exe: &str) -> Vec<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(cur) = std::env::current_exe() {
        if let Some(dir) = cur.parent() {
            candidates.push(dir.join("media-tools").join(exe));
            candidates.push(dir.join(exe));
        }
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let base = PathBuf::from(local).join("Zenith");
        candidates.push(base.join("media-tools").join(exe));
        candidates.push(base.join("tools").join(exe));
    }
    if let Some(path_env) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_env).filter(|d| !d.as_os_str().is_empty()) {
            candidates.push(dir.join(exe));
        }
    }
    candidates
        .into_iter()
        .filter_map(|p| {
            let abs = std::path::absolute(p).ok()?;
            abs.is_file().then_some(abs)
        })
        .collect()
}

fn resolve_exe(exe: &str) -> Option<PathBuf> {
    resolve_candidates(exe).into_iter().next()
}

fn is_runnable(exe: &Path, version_flag: &str) -> bool {
    let mtime = std::fs::metadata(exe).and_then(|m| m.modified()).ok();
    static CACHE: LazyLock<Mutex<HashMap<(PathBuf, String), (Option<SystemTime>, bool)>>> =
        LazyLock::new(Mutex::default);
    let key = (exe.to_path_buf(), version_flag.to_string());
    if let Ok(map) = CACHE.lock() {
        if let Some(&(cached_mtime, ok)) = map.get(&key) {
            if cached_mtime == mtime {
                return ok;
            }
        }
    }

    let mut cmd = Command::new(exe);
    cmd.arg(version_flag)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let ok = match cmd.spawn() {
        Ok(mut child) => {
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                match child.try_wait() {
                    Ok(Some(st)) => break st.success(),
                    Ok(None) if Instant::now() < deadline => {
                        std::thread::sleep(Duration::from_millis(25));
                    }
                    _ => {
                        let _ = child.kill();
                        let _ = child.wait();
                        break false;
                    }
                }
            }
        }
        Err(_) => false,
    };

    if let Ok(mut map) = CACHE.lock() {
        map.insert(key, (mtime, ok));
    }
    ok
}

pub fn find_ffmpeg() -> Option<PathBuf> {
    resolve_candidates("ffmpeg.exe").into_iter().find(|p| is_runnable(p, "-version"))
}

pub fn find_ytdlp() -> Option<PathBuf> {
    resolve_candidates("yt-dlp.exe").into_iter().find(|p| is_runnable(p, "--version"))
}

/// Finds a local JS runtime (`deno`, `node`, `bun`, `quickjs`) for `yt-dlp` EJS solving.
pub fn find_js_runtime() -> Option<(&'static str, PathBuf)> {
    const CANDIDATES: [(&str, &str); 4] = [
        ("deno", "deno.exe"),
        ("node", "node.exe"),
        ("bun", "bun.exe"),
        ("quickjs", "qjs.exe"),
    ];
    for (name, exe) in CANDIDATES {
        if let Some(p) = resolve_exe(exe) {
            return Some((name, p));
        }
    }
    None
}

/// Runs FFmpeg silently and kills it promptly if `cancelled()` becomes true.
pub fn run_ffmpeg(ffmpeg: &Path, args: &[&OsStr], cancelled: &dyn Fn() -> bool) -> Result<(), String> {
    let mut cmd = Command::new(ffmpeg);
    cmd.args(["-hide_banner", "-nostdin", "-loglevel", "error", "-y"])
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd.spawn().map_err(|e| format!("Failed to launch FFmpeg: {e}"))?;
    let stderr = child.stderr.take();
    let err_thread = std::thread::spawn(move || {
        let mut s = String::new();
        if let Some(mut pipe) = stderr {
            let _ = (&mut pipe).take(32 * 1024).read_to_string(&mut s);
        }
        s
    });

    loop {
        if cancelled() {
            let _ = child.kill();
            let _ = child.wait();
            return Err("canceled".into());
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                let err = err_thread.join().unwrap_or_default();
                if status.success() {
                    return Ok(());
                }
                let msg = err
                    .lines()
                    .rev()
                    .find(|l| !l.trim().is_empty())
                    .unwrap_or("FFmpeg exited with an error")
                    .trim();
                return Err(msg.to_string());
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(60)),
            Err(e) => return Err(e.to_string()),
        }
    }
}

/// Builds `-protocol_whitelist file -f <demuxer> -i <path>` so FFmpeg treats parts strictly as
/// local media files and never follows network URLs embedded in a hostile segment.
pub fn ffmpeg_input<'a>(path: &'a Path, ext: &str, mp4: bool) -> Vec<&'a OsStr> {
    let demuxer = if mp4 {
        "mov"
    } else {
        match ext {
            "ts" => "mpegts",
            "mp4" | "m4a" | "m4v" | "mov" => "mov",
            "webm" | "weba" | "mkv" => "matroska",
            "aac" => "aac",
            "mp3" => "mp3",
            "ogg" | "oga" | "opus" => "ogg",
            _ => "",
        }
    };
    let mut args = vec![OsStr::new("-protocol_whitelist"), OsStr::new("file")];
    if !demuxer.is_empty() {
        args.extend([OsStr::new("-f"), OsStr::new(demuxer)]);
    }
    args.extend([OsStr::new("-i"), path.as_os_str()]);
    args
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn is_runnable_rejects_broken_or_missing_binary() {
        let dir = std::env::temp_dir().join(format!("zenith-tools-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let missing = dir.join("nope.exe");
        assert!(!is_runnable(&missing, "--version"));

        // Non-executable bytes fail to spawn and must report false.
        let fake = dir.join("broken.exe");
        std::fs::write(&fake, b"not an executable").unwrap();
        assert!(!is_runnable(&fake, "--version"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
