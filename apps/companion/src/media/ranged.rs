//! Multi-connection ranged HTTP downloader for fast direct file downloads.

use std::fs::OpenOptions;
use std::os::windows::fs::FileExt;
use std::path::Path;
use std::sync::Mutex;

use crate::media::http::Client;

const MIN_SPLIT_BYTES: u64 = 1024 * 1024; // 1 MiB
const PARTS: u64 = 4;

pub fn can_split(total: u64) -> bool {
    total >= MIN_SPLIT_BYTES
}

pub fn split_ranges(total: u64, parts: u64) -> Vec<(u64, u64)> {
    let n = parts.max(1).min(total.max(1));
    let base = total / n;
    let rem = total % n;
    let mut out = Vec::with_capacity(n as usize);
    let mut cur = 0;
    for i in 0..n {
        let len = base + u64::from(i < rem);
        if len > 0 {
            out.push((cur, cur + len - 1));
            cur += len;
        }
    }
    out
}

pub fn download(
    client: &Client,
    url: &str,
    headers: &(dyn Fn(&str) -> Vec<(String, String)> + Sync),
    total: u64,
    dest: &Path,
) -> Result<(), String> {
    let file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(dest)
        .map_err(|e| e.to_string())?;
    file.set_len(total).map_err(|e| e.to_string())?;

    let ranges = split_ranges(total, PARTS);
    let first_err: Mutex<Option<String>> = Mutex::new(None);

    std::thread::scope(|s| {
        for (start, end) in ranges {
            let file_ref = &file;
            let err_ref = &first_err;
            s.spawn(move || {
                let res = (|| -> Result<(), String> {
                    let mut resp = client
                        .get(url, headers, Some((start, Some(end))), false)
                        .map_err(|e| e.to_string())?;
                    if resp.status != 206 {
                        return Err(format!("expected 206 Partial Content, got {}", resp.status));
                    }
                    let mut offset = start;
                    let mut buf = [0u8; 64 * 1024];
                    loop {
                        let n = resp.read(&mut buf).map_err(|e| e.to_string())?;
                        if n == 0 {
                            break;
                        }
                        let mut written = 0;
                        while written < n {
                            let w = file_ref
                                .seek_write(&buf[written..n], offset)
                                .map_err(|e| e.to_string())?;
                            written += w;
                            offset += w as u64;
                        }
                    }
                    if offset != end + 1 {
                        return Err(format!("short range read: ended at {offset}, expected {}", end + 1));
                    }
                    Ok(())
                })();
                if let Err(e) = res {
                    let mut guard = err_ref.lock().unwrap();
                    if guard.is_none() {
                        *guard = Some(e);
                    }
                }
            });
        }
    });

    if let Some(e) = first_err.into_inner().unwrap() {
        let _ = std::fs::remove_file(dest);
        return Err(e);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_evenly_without_gaps() {
        let r = split_ranges(10, 4);
        assert_eq!(r, vec![(0, 2), (3, 5), (6, 7), (8, 9)]);
    }
}
