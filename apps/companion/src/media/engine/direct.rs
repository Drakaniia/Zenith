use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use super::super::http::{self, Client};
use super::super::mp4;
use super::super::ranged;
use super::super::ytdlp::PROTECTED_MSG;
use super::{JobControl, ProgressSink, TrackOut};

const DIRECT_RETRIES: usize = 5;
const RANGED_PARTS: u64 = 4;

enum RangedErr {
    Fatal(String),
    Fallback(String),
}

fn direct_backoff(attempt: usize) -> Duration {
    Duration::from_millis((500u64 << attempt.min(4)).min(8_000))
}

fn sleep_unless_halted(ctl: &JobControl, abort: Option<&AtomicBool>, dur: Duration) -> bool {
    let step = Duration::from_millis(100);
    let mut left = dur;
    while !left.is_zero() {
        if ctl.is_halted() || abort.is_some_and(|a| a.load(Ordering::Relaxed)) {
            return false;
        }
        let s = left.min(step);
        std::thread::sleep(s);
        left = left.saturating_sub(s);
    }
    !ctl.is_halted() && !abort.is_some_and(|a| a.load(Ordering::Relaxed))
}

pub(super) fn download_file(
    client: &Client,
    headers: &(dyn Fn(&str) -> Vec<(String, String)> + Sync),
    url: &str,
    work: &Path,
    part_path: &Path,
    ext: &str,
    ctl: &JobControl,
    sink: &ProgressSink,
) -> Result<TrackOut, String> {
    let mut resolved_ext = ext.to_string();
    let mut is_mp4 = matches!(ext, "mp4" | "m4a" | "m4v");
    let single_flag = work.join("single.flag");

    if !single_flag.exists() {
        let probe = client.get(url, headers, Some((0, Some(0))), false);
        if let Ok(r) = probe {
            if r.status == 206 {
                if let Some(total) = r.total {
                    if ranged::can_split(total) {
                        sink.total.store(total, Ordering::Relaxed);
                        match download_ranged_resumable(client, headers, url, total, work, part_path, ctl, sink) {
                            Ok(()) => {
                                apply_magic_ext(part_path, &mut resolved_ext, &mut is_mp4)?;
                                return Ok(TrackOut { path: part_path.to_path_buf(), ext: resolved_ext, mp4: is_mp4 });
                            }
                            Err(RangedErr::Fatal(e)) => return Err(e),
                            Err(RangedErr::Fallback(_)) => {
                                // Persist fallback so manual Resume continues single-stream instead of jumping back to stale chunks.
                                let _ = fs::write(&single_flag, b"1");
                                sink.downloaded.store(0, Ordering::Relaxed);
                                sink.total.store(total, Ordering::Relaxed);
                                sink.set_stage("Retrying with single connection...");
                            }
                        }
                    }
                }
            }
        }
    }

    download_single_resumable(client, headers, url, work, part_path, ctl, sink)?;
    apply_magic_ext(part_path, &mut resolved_ext, &mut is_mp4)?;
    Ok(TrackOut { path: part_path.to_path_buf(), ext: resolved_ext, mp4: is_mp4 })
}

fn download_single_resumable(
    client: &Client,
    headers: &(dyn Fn(&str) -> Vec<(String, String)> + Sync),
    url: &str,
    work: &Path,
    part_path: &Path,
    ctl: &JobControl,
    sink: &ProgressSink,
) -> Result<(), String> {
    let resume_path = work.join("video.part");
    let mut cleared_ranged = false;

    for attempt in 0..=DIRECT_RETRIES {
        if ctl.is_halted() {
            return Err(ctl.halt_reason().into());
        }
        let enable_http2 = attempt == 0;
        let have = fs::metadata(&resume_path).map(|m| m.len()).unwrap_or(0);
        let range = (have > 0).then_some((have, None));
        let mut resp = match client.get_with_protocol(url, headers, range, false, enable_http2) {
            Ok(r) => r,
            Err(http::Error::Stopped) => return Err(ctl.halt_reason().into()),
            Err(e) if e.retryable() && attempt < DIRECT_RETRIES => {
                sink.set_stage(&format!("Reconnecting (attempt {}/{DIRECT_RETRIES})...", attempt + 1));
                if !sleep_unless_halted(ctl, None, direct_backoff(attempt)) {
                    return Err(ctl.halt_reason().into());
                }
                continue;
            }
            Err(e) => return Err(e.to_string()),
        };

        if !cleared_ranged {
            for idx in 0..RANGED_PARTS {
                let _ = fs::remove_file(work.join(format!("part-{idx}.bin")));
            }
            cleared_ranged = true;
        }

        let append = have > 0 && resp.status == 206 && resp.content_range_start.is_none_or(|s| s == have);
        let initial = if append { have } else { 0 };
        if let Some(total) = resp.total.or_else(|| resp.content_length.map(|l| l + initial)) {
            sink.total.store(total, Ordering::Relaxed);
        }
        sink.downloaded.store(initial, Ordering::Relaxed);
        if attempt > 0 {
            sink.set_stage("Downloading");
        }

        let mut file = OpenOptions::new()
            .create(true)
            .write(true)
            .append(append)
            .truncate(!append)
            .open(&resume_path)
            .map_err(|e| e.to_string())?;
        let copy_res = resp.copy_to(&mut file, 0, None, &|| ctl.is_halted(), &mut |n| sink.add_bytes(n));
        let _ = file.flush();
        drop(file);
        match copy_res {
            Ok(_) => {
                if fs::rename(&resume_path, part_path).is_err() {
                    fs::copy(&resume_path, part_path).map_err(|e| e.to_string())?;
                    let _ = fs::remove_file(&resume_path);
                }
                return Ok(());
            }
            Err(http::Error::Stopped) => return Err(ctl.halt_reason().into()),
            Err(e) if e.retryable() && attempt < DIRECT_RETRIES => {
                let on_disk = fs::metadata(&resume_path).map(|m| m.len()).unwrap_or(initial);
                sink.downloaded.store(on_disk, Ordering::Relaxed);
                sink.set_stage(&format!("Reconnecting (attempt {}/{DIRECT_RETRIES})...", attempt + 1));
                if !sleep_unless_halted(ctl, None, direct_backoff(attempt)) {
                    return Err(ctl.halt_reason().into());
                }
            }
            Err(e) => return Err(e.to_string()),
        }
    }
    Err("Network error: exhausted retries".into())
}

pub(super) fn sniff_direct_ext(head: &[u8]) -> Option<&'static str> {
    if head.get(4..8) == Some(b"ftyp") {
        Some("mp4")
    } else if head.starts_with(b"\x1a\x45\xdf\xa3") {
        if head.windows(4).any(|part| part == b"webm") { Some("webm") } else { Some("mkv") }
    } else {
        None
    }
}

fn apply_magic_ext(path: &Path, ext: &mut String, is_mp4: &mut bool) -> Result<(), String> {
    if let Ok(f) = File::open(path) {
        let mut head = Vec::new();
        let _ = f.take(2 << 20).read_to_end(&mut head);
        if mp4::is_protected(&head) {
            return Err(PROTECTED_MSG.into());
        }
        if mp4::looks_like_mp4(&head) {
            *is_mp4 = true;
        }
        if matches!(ext.as_str(), "" | "bin" | "mp4" | "webm" | "mkv") {
            if let Some(detected) = sniff_direct_ext(&head[..head.len().min(4096)]) {
                *ext = detected.to_string();
                if detected == "mp4" {
                    *is_mp4 = true;
                }
            }
        }
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn download_ranged_resumable(
    client: &Client,
    headers: &(dyn Fn(&str) -> Vec<(String, String)> + Sync),
    url: &str,
    total: u64,
    work: &Path,
    dest: &Path,
    ctl: &JobControl,
    sink: &ProgressSink,
) -> Result<(), RangedErr> {
    let ranges = ranged::split_ranges(total, RANGED_PARTS);
    let first_err: Mutex<Option<RangedErr>> = Mutex::new(None);
    let abort = AtomicBool::new(false);

    std::thread::scope(|s| {
        for (idx, (start, end)) in ranges.iter().copied().enumerate() {
            let err_ref = &first_err;
            let abort_ref = &abort;
            let part = work.join(format!("part-{idx}.bin"));
            s.spawn(move || {
                let expected = end - start + 1;
                let have = fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
                if have == expected {
                    sink.add_bytes(have);
                    return;
                }
                let mut written_total = if have < expected { have } else { 0 };
                if written_total > 0 {
                    sink.add_bytes(written_total);
                }

                let res = (|| -> Result<(), RangedErr> {
                    for attempt in 0..=DIRECT_RETRIES {
                        if ctl.is_halted() || abort_ref.load(Ordering::Relaxed) {
                            return Err(RangedErr::Fatal(ctl.halt_reason().into()));
                        }
                        let enable_http2 = attempt == 0;
                        let req_start = start + written_total;
                        let mut resp = match client.get_with_protocol(
                            url,
                            headers,
                            Some((req_start, Some(end))),
                            false,
                            enable_http2,
                        ) {
                            Ok(r) => r,
                            Err(http::Error::Stopped) => return Err(RangedErr::Fatal(ctl.halt_reason().into())),
                            Err(e @ http::Error::Blocked) => return Err(RangedErr::Fatal(e.to_string())),
                            Err(e @ (http::Error::Status(404) | http::Error::Status(410))) => {
                                return Err(RangedErr::Fatal(e.to_string()));
                            }
                            Err(e) if e.retryable() && attempt < DIRECT_RETRIES => {
                                sink.set_stage(&format!("Reconnecting (attempt {}/{DIRECT_RETRIES})...", attempt + 1));
                                if !sleep_unless_halted(ctl, Some(abort_ref), direct_backoff(attempt)) {
                                    return Err(RangedErr::Fatal(ctl.halt_reason().into()));
                                }
                                continue;
                            }
                            Err(e) => return Err(RangedErr::Fallback(e.to_string())),
                        };

                        if resp.status != 206 {
                            return Err(RangedErr::Fallback(format!("expected 206, got {}", resp.status)));
                        }
                        if let Some(rs) = resp.content_range_start {
                            if rs != req_start {
                                return Err(RangedErr::Fallback(format!(
                                    "unexpected Content-Range start {rs}, expected {req_start}"
                                )));
                            }
                        }

                        let append = written_total > 0;
                        let mut file = OpenOptions::new()
                            .create(true)
                            .write(true)
                            .append(append)
                            .truncate(!append)
                            .open(&part)
                            .map_err(|e| RangedErr::Fatal(e.to_string()))?;

                        if attempt > 0 {
                            sink.set_stage("Downloading");
                        }

                        let mut buf = [0u8; 64 * 1024];
                        let read_err: Option<http::Error> = loop {
                            if ctl.is_halted() || abort_ref.load(Ordering::Relaxed) {
                                break Some(http::Error::Stopped);
                            }
                            if written_total >= expected {
                                break None;
                            }
                            match resp.read(&mut buf) {
                                Ok(0) => {
                                    if written_total < expected {
                                        break Some(http::Error::Network("truncated ranged response".into()));
                                    }
                                    break None;
                                }
                                Ok(n) => {
                                    let take = ((expected - written_total) as usize).min(n);
                                    if let Err(e) = file.write_all(&buf[..take]) {
                                        let _ = file.flush();
                                        return Err(RangedErr::Fatal(e.to_string()));
                                    }
                                    written_total += take as u64;
                                    sink.add_bytes(take as u64);
                                }
                                Err(e) => break Some(e),
                            }
                        };
                        let _ = file.flush();

                        match read_err {
                            None => return Ok(()),
                            Some(http::Error::Stopped) => return Err(RangedErr::Fatal(ctl.halt_reason().into())),
                            Some(e) if e.retryable() && attempt < DIRECT_RETRIES => {
                                sink.set_stage(&format!("Reconnecting (attempt {}/{DIRECT_RETRIES})...", attempt + 1));
                                if !sleep_unless_halted(ctl, Some(abort_ref), direct_backoff(attempt)) {
                                    return Err(RangedErr::Fatal(ctl.halt_reason().into()));
                                }
                            }
                            Some(e) => return Err(RangedErr::Fallback(e.to_string())),
                        }
                    }
                    Err(RangedErr::Fallback("ranged download exhausted retries".into()))
                })();
                if let Err(e) = res {
                    abort_ref.store(true, Ordering::Relaxed);
                    let mut g = err_ref.lock().unwrap();
                    if g.is_none() {
                        *g = Some(e);
                    }
                }
            });
        }
    });
    if ctl.is_halted() {
        return Err(RangedErr::Fatal(ctl.halt_reason().into()));
    }
    if let Some(e) = first_err.into_inner().unwrap() {
        return Err(e);
    }
    let mut out = File::create(dest).map_err(|e| RangedErr::Fatal(e.to_string()))?;
    for idx in 0..ranges.len() {
        let part = work.join(format!("part-{idx}.bin"));
        let mut src = File::open(&part).map_err(|e| RangedErr::Fatal(e.to_string()))?;
        io::copy(&mut src, &mut out).map_err(|e| RangedErr::Fatal(e.to_string()))?;
    }
    out.flush().map_err(|e| RangedErr::Fatal(e.to_string()))?;
    Ok(())
}
