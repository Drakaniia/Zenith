//! Zenith comprehensive media engine: HLS, DASH, fMP4 muxer, AES-128 crypto, WinHTTP client,
//! ranged downloader, `yt-dlp` integration, FFmpeg remux/audio extraction, and live job queue.

#![allow(dead_code)]

pub mod crypto;
pub mod dash;
pub mod engine;
pub mod hls;
pub mod http;
pub mod jobs;
pub mod mp4;
pub mod naming;
pub mod probe;
pub mod ranged;
pub mod subtitles;
pub mod tools;
pub mod ytdlp;

use std::path::PathBuf;
use serde::Serialize;

#[derive(Debug, Serialize)]
pub struct ProbeVariant {
    pub url: String,
    pub label: String,
    pub bandwidth: u64,
}

#[derive(Debug, Serialize)]
pub struct ProbeReport {
    pub kind: &'static str,
    pub final_url: String,
    pub variants: Vec<ProbeVariant>,
}

/// Legacy manifest probe helper (kept for backwards compatibility with older callers).
pub fn probe_manifest(url: &str, referer: Option<&str>) -> Result<ProbeReport, String> {
    let client = http::Client::with_policy("Mozilla/5.0 (Windows NT 10.0; Win64; x64)", Box::new(|_| true))
        .map_err(|e| e.to_string())?;
    let ref_owned = referer.map(str::to_string);
    let headers = move |_: &str| -> Vec<(String, String)> {
        ref_owned.as_ref().map(|r| vec![("Referer".into(), r.clone())]).unwrap_or_default()
    };
    let (body, final_url) = client.text(url, &headers, 4 * 1024 * 1024).map_err(|e| e.to_string())?;
    let trimmed = body.trim_start();
    if trimmed.starts_with("#EXTM3U") {
        let parsed = hls::parse(&body, &final_url).map_err(|e| e.to_string())?;
        let variants = match parsed {
            hls::Playlist::Master(m) => m
                .variants
                .into_iter()
                .map(|v| {
                    let label = naming::quality_label(
                        v.resolution.map(|(_, h)| h),
                        v.bandwidth,
                        v.frame_rate,
                        v.audio_only(),
                    );
                    ProbeVariant { url: v.uri, label, bandwidth: v.bandwidth }
                })
                .collect(),
            hls::Playlist::Media(_) => vec![ProbeVariant { url: final_url.clone(), label: "Stream".into(), bandwidth: 0 }],
        };
        return Ok(ProbeReport { kind: "hls", final_url, variants });
    }
    if trimmed.starts_with("<MPD") || trimmed.contains("<MPD") {
        let mpd = dash::parse(&body, &final_url).map_err(|e| e.to_string())?;
        let variants = mpd
            .representations
            .into_iter()
            .filter(|r| matches!(r.kind, dash::Kind::Video))
            .map(|r| {
                let label = naming::quality_label(r.height, r.bandwidth, r.frame_rate, false);
                ProbeVariant { url: final_url.clone(), label, bandwidth: r.bandwidth }
            })
            .collect();
        return Ok(ProbeReport { kind: "dash", final_url, variants });
    }
    Ok(ProbeReport {
        kind: "direct",
        final_url: final_url.clone(),
        variants: vec![ProbeVariant { url: final_url, label: "Direct".into(), bandwidth: 0 }],
    })
}

fn safe_filename(raw: &str) -> String {
    match raw.rsplit_once('.') {
        Some((stem, ext)) if !ext.is_empty() && ext.len() <= 8 && ext.chars().all(|c| c.is_ascii_alphanumeric()) => {
            format!("{}.{ext}", naming::sanitize_stem(stem))
        }
        _ => naming::sanitize_stem(raw),
    }
}

/// Downloads a direct file using Zenith's multi-connection ranged HTTP downloader when supported.
pub fn fast_download(url: &str, referer: Option<&str>, dir: PathBuf, filename: Option<&str>) -> Result<PathBuf, String> {
    let client = http::Client::with_policy("Mozilla/5.0 (Windows NT 10.0; Win64; x64)", Box::new(|_| true))
        .map_err(|e| e.to_string())?;
    let ref_owned = referer.map(str::to_string);
    let headers = move |_: &str| -> Vec<(String, String)> {
        ref_owned.as_ref().map(|r| vec![("Referer".into(), r.clone())]).unwrap_or_default()
    };
    let name = filename
        .filter(|s| !s.trim().is_empty())
        .map(safe_filename)
        .unwrap_or_else(|| {
            url.split('?')
                .next()
                .and_then(|p| p.rsplit('/').next())
                .filter(|s| !s.is_empty())
                .map(safe_filename)
                .unwrap_or_else(|| "download.bin".into())
        });
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dest = dir.join(name);
    let probe = client.get(url, &headers, Some((0, Some(0))), false).map_err(|e| e.to_string())?;
    if probe.status == 206 {
        if let Some(total) = probe.total {
            if ranged::can_split(total) {
                ranged::download(&client, url, &headers, total, &dest)?;
                return Ok(dest);
            }
        }
    }
    let mut resp = client.get(url, &headers, None, false).map_err(|e| e.to_string())?;
    let mut file = std::fs::File::create(&dest).map_err(|e| e.to_string())?;
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = resp.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        std::io::Write::write_all(&mut file, &buf[..n]).map_err(|e| e.to_string())?;
    }
    Ok(dest)
}
