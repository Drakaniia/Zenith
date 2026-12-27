use std::collections::{HashMap, VecDeque};
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use super::super::crypto;
use super::super::dash::SegRef;
use super::super::hls::{self, Playlist};
use super::super::http::Client;
use super::super::mp4;
use super::super::ytdlp::PROTECTED_MSG;
use super::{retry_http, JobControl, ProgressSink, SegItem, TrackOut, PARALLEL_SEGMENTS};

pub(super) fn fetch_hls_playlist(
    client: &Client,
    headers: &(dyn Fn(&str) -> Vec<(String, String)> + Sync),
    url: &str,
    ctl: &JobControl,
) -> Result<hls::MediaPlaylist, String> {
    let mut cur = url.to_string();
    for _ in 0..2 {
        if ctl.is_halted() {
            return Err(ctl.halt_reason().into());
        }
        let (text, final_url) = retry_http(ctl, || client.text(&cur, headers, 16 << 20))?;
        match hls::parse(&text, &final_url) {
            Ok(Playlist::Media(p)) if p.encrypted => return Err(PROTECTED_MSG.into()),
            Ok(Playlist::Media(p)) => return Ok(p),
            Ok(Playlist::Master(m)) if m.encrypted => return Err(PROTECTED_MSG.into()),
            Ok(Playlist::Master(m)) => {
                let best = m.variants.iter().max_by_key(|v| v.bandwidth).ok_or_else(|| "Empty HLS playlist".to_string())?;
                cur = best.uri.clone();
            }
            Err(e) => return Err(format!("Could not parse HLS playlist ({e})")),
        }
    }
    Err("Too many nested HLS playlists".into())
}

fn fetch_key(
    client: &Client,
    headers: &(dyn Fn(&str) -> Vec<(String, String)> + Sync),
    cache: &Mutex<HashMap<String, [u8; 16]>>,
    key: &hls::Key,
    ctl: &JobControl,
) -> Result<[u8; 16], String> {
    if let Some(k) = cache.lock().ok().and_then(|m| m.get(&key.uri).copied()) {
        return Ok(k);
    }
    let bytes = retry_http(ctl, || {
        let mut r = client.get(&key.uri, headers, None, false)?;
        r.bytes(1024)
    })?;
    if bytes.len() != 16 {
        return Err(format!("Invalid AES-128 key length ({})", bytes.len()));
    }
    let mut arr = [0u8; 16];
    arr.copy_from_slice(&bytes);
    if let Ok(mut m) = cache.lock() {
        m.insert(key.uri.clone(), arr);
    }
    Ok(arr)
}

fn fetch_one_segment(
    client: &Client,
    headers: &(dyn Fn(&str) -> Vec<(String, String)> + Sync),
    key_cache: &Mutex<HashMap<String, [u8; 16]>>,
    item: &SegItem,
    ctl: &JobControl,
) -> Result<Vec<u8>, String> {
    let range = item.seg.range.map(|(off, len)| (off, Some(off + len - 1)));
    let raw = retry_http(ctl, || {
        let mut r = client.get(&item.seg.url, headers, range, false)?;
        let mut buf = Vec::new();
        let skip = if range.is_some() && r.status != 206 { item.seg.range.unwrap().0 } else { 0 };
        let take = item.seg.range.map(|(_, l)| l);
        r.copy_to(&mut buf, skip, take, &|| ctl.is_halted(), &mut |_| {})?;
        Ok(buf)
    })?;
    if let Some(k) = &item.key {
        let key_bytes = fetch_key(client, headers, key_cache, k, ctl)?;
        let iv = k.iv.unwrap_or_else(|| crypto::sequence_iv(item.sequence));
        return crypto::decrypt_aes128_cbc(&key_bytes, &iv, &raw);
    }
    Ok(raw)
}

fn write_atomic_file(path: &Path, data: &[u8]) -> Result<(), String> {
    let tmp = path.with_extension("seg.tmp");
    fs::write(&tmp, data).map_err(|e| e.to_string())?;
    fs::rename(&tmp, path).map_err(|e| e.to_string())
}

#[allow(clippy::too_many_arguments)]
pub(super) fn download_segments(
    client: &Client,
    headers: &(dyn Fn(&str) -> Vec<(String, String)> + Sync),
    key_cache: &Mutex<HashMap<String, [u8; 16]>>,
    work: &Path,
    track_idx: usize,
    init: Option<&SegItem>,
    segs: &[SegItem],
    part_path: &Path,
    ext: &str,
    ctl: &JobControl,
    sink: &ProgressSink,
) -> Result<TrackOut, String> {
    let seg_dir = work.join(format!("t{track_idx}"));
    fs::create_dir_all(&seg_dir).map_err(|e| e.to_string())?;
    let mut is_mp4 = matches!(ext, "mp4" | "m4a" | "m4v");
    let strip_ts = !is_mp4 && ext == "ts";

    let mut init_bytes: Option<Vec<u8>> = None;
    if let Some(init_seg) = init {
        let data = fetch_one_segment(client, headers, key_cache, init_seg, ctl)?;
        if mp4::is_protected(&data) {
            return Err(PROTECTED_MSG.into());
        }
        if mp4::looks_like_mp4(&data) {
            is_mp4 = true;
        }
        sink.add_bytes(data.len() as u64);
        init_bytes = Some(data);
    }

    let n = segs.len();
    if n == 0 {
        let mut out = File::create(part_path).map_err(|e| e.to_string())?;
        if let Some(data) = init_bytes {
            out.write_all(&data).map_err(|e| e.to_string())?;
        }
        return Ok(TrackOut { path: part_path.to_path_buf(), ext: ext.into(), mp4: is_mp4 });
    }

    let next = AtomicUsize::new(0);
    let done_count = AtomicUsize::new(0);
    let abort = AtomicBool::new(false);
    let first_err: Mutex<Option<String>> = Mutex::new(None);
    let workers = PARALLEL_SEGMENTS.min(n);

    std::thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| {
                loop {
                    if ctl.is_halted() || abort.load(Ordering::Relaxed) {
                        break;
                    }
                    let i = next.fetch_add(1, Ordering::SeqCst);
                    if i >= n {
                        break;
                    }
                    let seg_path = seg_dir.join(format!("{i:06}.seg"));
                    let res = match fs::metadata(&seg_path) {
                        Ok(meta) if meta.len() > 0 => {
                            sink.add_bytes(meta.len());
                            Ok(())
                        }
                        _ => fetch_one_segment(client, headers, key_cache, &segs[i], ctl).and_then(|bytes| {
                            let payload = if strip_ts && !is_mp4 { hls::ts_payload(&bytes) } else { &bytes[..] };
                            write_atomic_file(&seg_path, payload)?;
                            sink.add_bytes(payload.len() as u64);
                            Ok(())
                        }),
                    };
                    match res {
                        Ok(()) => {
                            let done_segs = done_count.fetch_add(1, Ordering::Relaxed) as u64 + 1;
                            let done_bytes = sink.downloaded.load(Ordering::Relaxed);
                            let est_total = done_bytes.saturating_mul(n as u64) / done_segs;
                            sink.total.store(est_total.max(done_bytes), Ordering::Relaxed);
                        }
                        Err(e) => {
                            abort.store(true, Ordering::Relaxed);
                            let mut g = first_err.lock().unwrap();
                            if g.is_none() {
                                *g = Some(e);
                            }
                            break;
                        }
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

    let mut out = File::create(part_path).map_err(|e| e.to_string())?;
    if let Some(data) = init_bytes {
        out.write_all(&data).map_err(|e| e.to_string())?;
    }
    for i in 0..n {
        let seg_path = seg_dir.join(format!("{i:06}.seg"));
        let mut src = File::open(&seg_path).map_err(|e| e.to_string())?;
        io::copy(&mut src, &mut out).map_err(|e| e.to_string())?;
    }
    out.flush().map_err(|e| e.to_string())?;
    Ok(TrackOut { path: part_path.to_path_buf(), ext: ext.into(), mp4: is_mp4 })
}

#[allow(clippy::too_many_arguments)]
pub(super) fn record_live_hls(
    client: &Client,
    headers: &(dyn Fn(&str) -> Vec<(String, String)> + Sync),
    key_cache: &Mutex<HashMap<String, [u8; 16]>>,
    _work: &Path,
    _track_idx: usize,
    url: &str,
    initial: hls::MediaPlaylist,
    part_path: &Path,
    ctl: &JobControl,
    sink: &ProgressSink,
) -> Result<TrackOut, String> {
    let mut out = File::create(part_path).map_err(|e| e.to_string())?;
    let mut ext = initial.container().to_string();
    let mut is_mp4 = initial.init.is_some() || ext == "mp4";
    let mut init_done = false;
    let mut last_seq: Option<u64> = None;
    let mut recent: VecDeque<String> = VecDeque::new();
    let mut appended = 0usize;
    let mut failures = 0u32;
    let mut current_pl = Some(initial);

    loop {
        if ctl.is_canceled() {
            return Err("canceled".into());
        }
        if ctl.should_stop_live() {
            break;
        }
        let pl = match current_pl.take() {
            Some(p) => p,
            None => match fetch_hls_playlist(client, headers, url, ctl) {
                Ok(p) => {
                    failures = 0;
                    p
                }
                Err(e) if e == PROTECTED_MSG || e == "canceled" => return Err(e),
                Err(e) => {
                    failures += 1;
                    if failures >= 5 {
                        if appended > 0 { break; } else { return Err(e); }
                    }
                    std::thread::sleep(Duration::from_secs(2));
                    continue;
                }
            },
        };

        if !init_done {
            ext = pl.container().to_string();
            is_mp4 = pl.init.is_some() || ext == "mp4";
            if let Some(init) = &pl.init {
                let item = SegItem {
                    seg: SegRef { url: init.uri.clone(), range: init.range },
                    key: init.key.clone(),
                    sequence: pl.media_sequence,
                };
                let data = fetch_one_segment(client, headers, key_cache, &item, ctl)?;
                if mp4::is_protected(&data) {
                    return Err(PROTECTED_MSG.into());
                }
                if mp4::looks_like_mp4(&data) {
                    is_mp4 = true;
                }
                out.write_all(&data).map_err(|e| e.to_string())?;
                sink.add_bytes(data.len() as u64);
            }
            init_done = true;
        }

        let newest = pl.segments.last().map(|s| s.sequence);
        let fresh: Vec<&hls::Segment> = match last_seq {
            None if pl.ended => pl.segments.iter().collect(),
            None => pl.segments.iter().skip(pl.segments.len().saturating_sub(3)).collect(),
            Some(last) if newest.is_some_and(|n| n < last) => {
                pl.segments.iter().filter(|s| !recent.contains(&s.uri)).collect()
            }
            Some(last) => pl.segments.iter().filter(|s| s.sequence > last).collect(),
        };

        for seg in fresh {
            if ctl.should_stop_live() {
                break;
            }
            let item = SegItem {
                seg: SegRef { url: seg.uri.clone(), range: seg.range },
                key: seg.key.clone(),
                sequence: seg.sequence,
            };
            match fetch_one_segment(client, headers, key_cache, &item, ctl) {
                Ok(data) => {
                    out.write_all(&data).map_err(|e| e.to_string())?;
                    sink.add_bytes(data.len() as u64);
                    sink.recorded_ms.fetch_add((seg.duration.max(0.0) * 1000.0) as u64, Ordering::Relaxed);
                    appended += 1;
                    failures = 0;
                    last_seq = Some(seg.sequence);
                    recent.push_back(seg.uri.clone());
                    if recent.len() > 64 {
                        recent.pop_front();
                    }
                }
                Err(e) if e == "canceled" => return Err(e),
                Err(e) => {
                    failures += 1;
                    if failures >= 5 {
                        if appended > 0 {
                            out.flush().map_err(|err| err.to_string())?;
                            return Ok(TrackOut { path: part_path.to_path_buf(), ext, mp4: is_mp4 });
                        }
                        return Err(e);
                    }
                }
            }
        }
        let _ = out.flush();
        if pl.ended || ctl.should_stop_live() {
            break;
        }
        let wait_ms = ((pl.target_duration / 2.0).clamp(1.0, 6.0) * 1000.0) as u64;
        let until = Instant::now() + Duration::from_millis(wait_ms);
        while Instant::now() < until {
            if ctl.should_stop_live() {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    out.flush().map_err(|e| e.to_string())?;
    if appended == 0 {
        return Err("Nothing was recorded before stopping".into());
    }
    Ok(TrackOut { path: part_path.to_path_buf(), ext, mp4: is_mp4 })
}
