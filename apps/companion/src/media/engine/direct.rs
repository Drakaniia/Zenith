use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use super::super::http::{self, Client};
use super::super::mp4;
use super::super::ranged;
use super::super::ytdlp::PROTECTED_MSG;
use super::{retry_http, JobControl, ProgressSink, TrackOut};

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
    let probe = client.get(url, headers, Some((0, Some(0))), false);
    if let Ok(r) = probe {
        if r.status == 206 {
            if let Some(total) = r.total {
                if ranged::can_split(total) {
                    sink.total.store(total, Ordering::Relaxed);
                    download_ranged_resumable(client, headers, url, total, work, part_path, ctl, sink)?;
                    apply_magic_ext(part_path, &mut resolved_ext, &mut is_mp4)?;
                    return Ok(TrackOut { path: part_path.to_path_buf(), ext: resolved_ext, mp4: is_mp4 });
                }
            }
        }
    }

    let resume_path = work.join("video.part");
    let have = fs::metadata(&resume_path).map(|m| m.len()).unwrap_or(0);
    let range = (have > 0).then_some((have, None));
    let mut resp = retry_http(ctl, || client.get(url, headers, range, false))?;
    let append = have > 0 && resp.status == 206;
    let initial = if append { have } else { 0 };
    if let Some(total) = resp.total.or_else(|| resp.content_length.map(|l| l + initial)) {
        sink.total.store(total, Ordering::Relaxed);
    }
    if initial > 0 {
        sink.downloaded.store(initial, Ordering::Relaxed);
    }
    let mut file = OpenOptions::new()
        .create(true)
        .write(true)
        .append(append)
        .truncate(!append)
        .open(&resume_path)
        .map_err(|e| e.to_string())?;
    resp.copy_to(&mut file, 0, None, &|| ctl.is_halted(), &mut |n| sink.add_bytes(n))
        .map_err(|e| if matches!(e, http::Error::Stopped) { ctl.halt_reason().into() } else { e.to_string() })?;
    file.flush().map_err(|e| e.to_string())?;
    if fs::rename(&resume_path, part_path).is_err() {
        fs::copy(&resume_path, part_path).map_err(|e| e.to_string())?;
        let _ = fs::remove_file(&resume_path);
    }
    apply_magic_ext(part_path, &mut resolved_ext, &mut is_mp4)?;
    Ok(TrackOut { path: part_path.to_path_buf(), ext: resolved_ext, mp4: is_mp4 })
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
) -> Result<(), String> {
    let ranges = ranged::split_ranges(total, 4);
    let first_err: Mutex<Option<String>> = Mutex::new(None);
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
                let (req_start, append) = if have > 0 && have < expected { (start + have, true) } else { (start, false) };
                if append {
                    sink.add_bytes(have);
                }
                let res = (|| -> Result<(), String> {
                    let mut resp = client.get(url, headers, Some((req_start, Some(end))), false).map_err(|e| e.to_string())?;
                    if resp.status != 206 {
                        return Err(format!("expected 206, got {}", resp.status));
                    }
                    let mut file = OpenOptions::new()
                        .create(true)
                        .write(true)
                        .append(append)
                        .truncate(!append)
                        .open(&part)
                        .map_err(|e| e.to_string())?;
                    let mut written_total = if append { have } else { 0 };
                    let mut buf = [0u8; 64 * 1024];
                    loop {
                        if ctl.is_halted() || abort_ref.load(Ordering::Relaxed) {
                            return Err(ctl.halt_reason().into());
                        }
                        let n = resp.read(&mut buf).map_err(|e| e.to_string())?;
                        if n == 0 {
                            break;
                        }
                        file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
                        written_total += n as u64;
                        sink.add_bytes(n as u64);
                    }
                    if written_total != expected {
                        return Err("Truncated ranged response".into());
                    }
                    Ok(())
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
        return Err(ctl.halt_reason().into());
    }
    if let Some(e) = first_err.into_inner().unwrap() {
        return Err(e);
    }
    let mut out = File::create(dest).map_err(|e| e.to_string())?;
    for idx in 0..ranges.len() {
        let part = work.join(format!("part-{idx}.bin"));
        let mut src = File::open(&part).map_err(|e| e.to_string())?;
        io::copy(&mut src, &mut out).map_err(|e| e.to_string())?;
    }
    out.flush().map_err(|e| e.to_string())?;
    Ok(())
}
