//! Resolves external media helpers (`ffmpeg.exe`, `yt-dlp.exe`) and optional JS runtimes
//! for `yt-dlp`, plus a cancellable `run_ffmpeg` runner without spawning a console window.

use std::collections::HashMap;
use std::ffi::OsStr;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime};

use serde::Deserialize;
use sha2::{Digest, Sha256};

use super::http;

const MEDIA_TOOLS_MANIFEST: &str = include_str!("../../../desktop/scripts/media-tools/windows-x64.json");
const MAX_TOOL_BYTES: u64 = 512 * 1024 * 1024;

#[derive(Deserialize)]
struct Manifest {
    artifacts: Vec<Artifact>,
    notices: HashMap<String, Vec<String>>,
}

#[derive(Deserialize)]
struct Artifact {
    url: String,
    sha256: String,
    #[serde(rename = "installAs")]
    install_as: Option<String>,
    members: Option<Vec<ArchiveMember>>,
}

#[derive(Deserialize)]
struct ArchiveMember {
    name: String,
    sha256: String,
    #[serde(rename = "installAs")]
    install_as: String,
}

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

fn sha256_file(path: &Path) -> Result<String, String> {
    let mut f = File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize().iter().map(|b| format!("{b:02X}")).collect())
}

fn download_verified(
    client: &http::Client,
    url: &str,
    expected_sha256: &str,
    dest: &Path,
    label: &str,
    progress: &dyn Fn(&str),
) -> Result<(), String> {
    let headers = |_: &str| Vec::new();
    let mut resp = client.get(url, &headers, None, false).map_err(|e| e.to_string())?;
    if let Some(len) = resp.content_length {
        if len > MAX_TOOL_BYTES {
            return Err(format!("{label} exceeded maximum allowed size"));
        }
    }
    let mut file = File::create(dest).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    let mut done = 0u64;
    let mut last_bucket = 999u64;
    loop {
        let n = resp.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        done = done.saturating_add(n as u64);
        if done > MAX_TOOL_BYTES {
            return Err(format!("{label} exceeded maximum allowed size"));
        }
        hasher.update(&buf[..n]);
        file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        if let Some(total) = resp.content_length.filter(|&t| t > 0) {
            let bucket = (done.saturating_mul(100) / total) / 10;
            if bucket != last_bucket {
                last_bucket = bucket;
                progress(&format!("Downloading {label} ({}%)…", (bucket * 10).min(100)));
            }
        }
    }
    if let Some(total) = resp.content_length {
        if done < total {
            return Err(format!("Download of {label} was truncated"));
        }
    }
    let actual: String = hasher.finalize().iter().map(|b| format!("{b:02X}")).collect();
    if !actual.eq_ignore_ascii_case(expected_sha256) {
        return Err(format!("SHA256 mismatch for {label}"));
    }
    Ok(())
}

#[cfg(windows)]
fn extract_zip_member(zip_path: &Path, member_name: &str, dest: &Path) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    // Pass paths through env vars so PowerShell never interpolates untrusted strings as code.
    let mut cmd = Command::new("powershell.exe");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Add-Type -AssemblyName System.IO.Compression.FileSystem; $a = [IO.Compression.ZipFile]::OpenRead($env:Z_ZIP); try { $e = $a.GetEntry($env:Z_ENTRY); if (-not $e) { exit 2 }; [IO.Compression.ZipFileExtensions]::ExtractToFile($e, $env:Z_DEST, $true) } finally { $a.Dispose() }",
    ])
    .env("Z_ZIP", zip_path)
    .env("Z_ENTRY", member_name)
    .env("Z_DEST", dest)
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null())
    .creation_flags(CREATE_NO_WINDOW);
    let st = cmd.status().map_err(|e| format!("Failed to extract archive: {e}"))?;
    if !st.success() {
        return Err(format!("Failed to extract {member_name} from archive"));
    }
    Ok(())
}

/// Downloads and SHA256-verifies pinned `yt-dlp.exe`, `ffmpeg.exe`, and license notices into
/// `%LOCALAPPDATA%\Zenith\media-tools\`.
pub fn install_media_tools(progress: &dyn Fn(&str)) -> Result<(bool, bool), String> {
    #[cfg(not(windows))]
    {
        let _ = progress;
        return Err("On-demand media tool installation is only supported on Windows".into());
    }
    #[cfg(windows)]
    {
        let manifest: Manifest = serde_json::from_str(MEDIA_TOOLS_MANIFEST)
            .map_err(|e| format!("Invalid media-tools manifest: {e}"))?;
        let local = std::env::var_os("LOCALAPPDATA")
            .ok_or_else(|| "LOCALAPPDATA is not set".to_string())?;
        let target = PathBuf::from(local).join("Zenith").join("media-tools");
        let work = target.with_extension(format!("{}.tmp", std::process::id()));
        let old = target.with_extension(format!("{}.old", std::process::id()));
        let _ = fs::remove_dir_all(&work);
        let _ = fs::remove_dir_all(&old);
        fs::create_dir_all(work.join("notices")).map_err(|e| e.to_string())?;

        let result = (|| -> Result<(), String> {
            let client = http::Client::with_policy(
                "Zenith",
                Box::new(|u| u.starts_with("https://")),
            )
            .map_err(|e| e.to_string())?;

            for (idx, artifact) in manifest.artifacts.iter().enumerate() {
                if !artifact.url.starts_with("https://") {
                    return Err("Refusing non-HTTPS media tool URL".into());
                }
                let label = artifact
                    .install_as
                    .as_deref()
                    .or_else(|| artifact.url.rsplit('/').next())
                    .unwrap_or("media tool");
                if let Some(members) = &artifact.members {
                    let archive = work.join(format!("artifact-{idx}.zip"));
                    progress(&format!("Downloading {label}…"));
                    download_verified(&client, &artifact.url, &artifact.sha256, &archive, label, progress)?;
                    progress(&format!("Extracting {label}…"));
                    for m in members {
                        let dest = work.join(&m.install_as);
                        extract_zip_member(&archive, &m.name, &dest)?;
                        let actual = sha256_file(&dest)?;
                        if !actual.eq_ignore_ascii_case(&m.sha256) {
                            return Err(format!("SHA256 mismatch for {}", m.name));
                        }
                    }
                    let _ = fs::remove_file(&archive);
                } else if let Some(install_as) = &artifact.install_as {
                    let dest = work.join(install_as);
                    if let Some(parent) = dest.parent() {
                        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                    }
                    progress(&format!("Downloading {label}…"));
                    download_verified(&client, &artifact.url, &artifact.sha256, &dest, label, progress)?;
                }
            }

            for (name, lines) in &manifest.notices {
                fs::write(work.join("notices").join(name), lines.join("\n") + "\n")
                    .map_err(|e| e.to_string())?;
            }

            if target.exists() {
                fs::rename(&target, &old).map_err(|e| e.to_string())?;
            }
            if let Err(e) = fs::rename(&work, &target) {
                if old.exists() && !target.exists() {
                    let _ = fs::rename(&old, &target);
                }
                return Err(e.to_string());
            }
            let _ = fs::remove_dir_all(&old);
            Ok(())
        })();

        if result.is_err() {
            let _ = fs::remove_dir_all(&work);
        }
        result?;
        Ok((find_ytdlp().is_some(), find_ffmpeg().is_some()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_manifest_has_https_urls_and_sha256() {
        let m: Manifest = serde_json::from_str(MEDIA_TOOLS_MANIFEST).unwrap();
        assert!(!m.artifacts.is_empty());
        for a in &m.artifacts {
            assert!(a.url.starts_with("https://"));
            assert_eq!(a.sha256.len(), 64);
            assert!(a.sha256.bytes().all(|b| b.is_ascii_hexdigit()));
            if let Some(members) = &a.members {
                for mem in members {
                    assert_eq!(mem.sha256.len(), 64);
                    assert!(!mem.install_as.contains(".."));
                }
            }
        }
    }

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
