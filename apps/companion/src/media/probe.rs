//! Unified URL prober for HLS manifests, DASH MPDs, direct progressive media files,
//! HTML pages containing `<video>` / stream URLs, and `yt-dlp` site fallback.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};

use serde::Serialize;

use super::dash::{self, Mpd};
use super::hls::{self, Master, MediaPlaylist, Playlist};
use super::http;
use super::naming::{format_bitrate, quality_label, stem_from_url};
use super::tools;
use super::ytdlp::{self, PROTECTED_MSG};

const DEFAULT_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:136.0) Gecko/20100101 Firefox/136.0";
const MAX_CACHE: usize = 32;

#[derive(Debug, Clone, Serialize)]
pub struct Choice {
    pub id: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fps: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ext: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bandwidth: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<u64>,
    pub audio_only: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct SubtitleChoice {
    pub url: String,
    pub lang: String,
    pub label: String,
    pub default: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct MediaItem {
    pub id: String,
    /// "hls" | "dash" | "direct" | "ytdlp"
    pub kind: String,
    pub url: String,
    pub title: String,
    pub ext: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    pub audio_only: bool,
    pub is_live: bool,
    pub protected: bool,
    pub note: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumbnail: Option<String>,
    pub variants: Vec<Choice>,
    pub audio_tracks: Vec<Choice>,
    #[serde(default)]
    pub subtitles: Vec<SubtitleChoice>,
}

#[derive(Debug, Clone, Serialize)]
pub struct UrlProbeResult {
    pub probe_id: String,
    /// "native" | "ytdlp" | "none"
    pub engine: &'static str,
    pub items: Vec<MediaItem>,
    pub ffmpeg: bool,
    pub ytdlp: bool,
    pub hint: String,
    #[serde(default)]
    pub is_playlist: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub playlist_title: Option<String>,
}

#[derive(Clone)]
pub enum CachedSpec {
    HlsMaster {
        final_url: String,
        master: Master,
        item: MediaItem,
    },
    HlsMedia {
        final_url: String,
        playlist: MediaPlaylist,
        item: MediaItem,
    },
    Dash {
        final_url: String,
        mpd: Mpd,
        item: MediaItem,
    },
    Direct {
        final_url: String,
        item: MediaItem,
    },
    Ytdlp {
        item: MediaItem,
    },
}

static PROBE_SEQ: AtomicU64 = AtomicU64::new(1);
static PROBE_CACHE: LazyLock<Mutex<HashMap<String, CachedSpec>>> = LazyLock::new(Mutex::default);

pub fn get_cached(probe_id: &str) -> Option<CachedSpec> {
    PROBE_CACHE.lock().ok()?.get(probe_id).cloned()
}

fn store_cache(spec: CachedSpec) -> String {
    let id = format!("p{}", PROBE_SEQ.fetch_add(1, Ordering::Relaxed));
    if let Ok(mut map) = PROBE_CACHE.lock() {
        if map.len() >= MAX_CACHE {
            if let Some(oldest) = map.keys().min().cloned() {
                map.remove(&oldest);
            }
        }
        map.insert(id.clone(), spec);
    }
    id
}

fn hls_master_choices(m: &Master) -> (Vec<Choice>, Vec<Choice>, Option<(u32, u32)>) {
    let mut seen = HashSet::new();
    let mut variants: Vec<(usize, &hls::Variant)> = m
        .variants
        .iter()
        .enumerate()
        .filter(|(_, v)| seen.insert((v.resolution, v.bandwidth, v.audio_only())))
        .collect();
    variants.sort_by(|(_, a), (_, b)| {
        a.audio_only()
            .cmp(&b.audio_only())
            .then(b.resolution.map(|r| r.1).cmp(&a.resolution.map(|r| r.1)))
            .then(b.bandwidth.cmp(&a.bandwidth))
    });
    let best = variants.iter().find(|(_, v)| !v.audio_only()).and_then(|(_, v)| v.resolution);
    let choices = variants
        .iter()
        .map(|(i, v)| Choice {
            id: format!("v{i}"),
            label: quality_label(v.resolution.map(|r| r.1), v.bandwidth, v.frame_rate, v.audio_only()),
            width: v.resolution.map(|r| r.0),
            height: v.resolution.map(|r| r.1),
            fps: v.frame_rate,
            ext: Some(if v.audio_only() { "m4a" } else { "mp4" }.into()),
            bandwidth: Some(v.bandwidth).filter(|b| *b > 0),
            size_bytes: None,
            audio_only: v.audio_only(),
        })
        .collect();
    let mut langs = HashSet::new();
    let audio: Vec<Choice> = m
        .renditions
        .iter()
        .enumerate()
        .filter(|(_, r)| r.kind == "AUDIO" && r.uri.is_some())
        .filter(|(_, r)| langs.insert((r.language.clone(), r.name.clone())))
        .map(|(i, r)| Choice {
            id: format!("a{i}"),
            label: match (r.name.is_empty(), r.language.is_empty()) {
                (false, _) => r.name.clone(),
                (true, false) => r.language.clone(),
                _ => format!("Track {}", i + 1),
            },
            width: None,
            height: None,
            fps: None,
            ext: Some("m4a".into()),
            bandwidth: None,
            size_bytes: None,
            audio_only: true,
        })
        .collect();
    (choices, if audio.len() > 1 { audio } else { Vec::new() }, best)
}

fn dash_choices(mpd: &Mpd) -> (Vec<Choice>, Vec<Choice>, Option<(u32, u32)>) {
    let reps = &mpd.representations;
    let mut videos: Vec<usize> = (0..reps.len())
        .filter(|&i| reps[i].kind == dash::Kind::Video && !reps[i].protected)
        .collect();
    videos.sort_by(|&a, &b| reps[b].height.cmp(&reps[a].height).then(reps[b].bandwidth.cmp(&reps[a].bandwidth)));
    let mut audios: Vec<usize> = Vec::new();
    for i in (0..reps.len()).filter(|&i| reps[i].kind == dash::Kind::Audio && !reps[i].protected) {
        match audios.iter().position(|&j| reps[j].lang == reps[i].lang) {
            Some(k) if reps[audios[k]].bandwidth < reps[i].bandwidth => audios[k] = i,
            Some(_) => {}
            None => audios.push(i),
        }
    }
    let best = videos.first().and_then(|&i| Some((reps[i].width?, reps[i].height?)));
    let mut variants: Vec<Choice> = videos
        .iter()
        .map(|&i| Choice {
            id: format!("r{i}"),
            label: quality_label(reps[i].height, reps[i].bandwidth, reps[i].frame_rate, false),
            width: reps[i].width,
            height: reps[i].height,
            fps: reps[i].frame_rate,
            ext: Some(reps[i].container().into()),
            bandwidth: Some(reps[i].bandwidth).filter(|b| *b > 0),
            size_bytes: None,
            audio_only: false,
        })
        .collect();
    variants.extend(audios.iter().map(|&i| {
        let lang = if reps[i].lang.is_empty() { String::new() } else { format!(" · {}", reps[i].lang) };
        Choice {
            id: format!("r{i}"),
            label: format!("Audio only{lang} · {}", format_bitrate(reps[i].bandwidth)),
            width: None,
            height: None,
            fps: None,
            ext: Some(reps[i].container().into()),
            bandwidth: Some(reps[i].bandwidth).filter(|b| *b > 0),
            size_bytes: None,
            audio_only: true,
        }
    }));
    let tracks = if audios.len() > 1 {
        audios
            .iter()
            .map(|&i| Choice {
                id: format!("r{i}"),
                label: [reps[i].label.as_str(), reps[i].lang.as_str()]
                    .into_iter()
                    .find(|s| !s.is_empty())
                    .unwrap_or("Audio")
                    .to_string(),
                width: None,
                height: None,
                fps: None,
                ext: Some(reps[i].container().into()),
                bandwidth: Some(reps[i].bandwidth).filter(|b| *b > 0),
                size_bytes: None,
                audio_only: true,
            })
            .collect()
    } else {
        Vec::new()
    };
    (variants, tracks, best)
}

fn ext_from_url_or_mime(url: &str, ct: &str) -> String {
    let ct_low = ct.to_ascii_lowercase();
    if ct_low.contains("webm") {
        return "webm".into();
    }
    if ct_low.contains("mp4") {
        return if ct_low.starts_with("audio/") { "m4a".into() } else { "mp4".into() };
    }
    if ct_low.contains("mpeg") && ct_low.starts_with("audio/") {
        return "mp3".into();
    }
    if ct_low.contains("ogg") {
        return "ogg".into();
    }
    let path = url.split('?').next().unwrap_or(url);
    if let Some((_, ext)) = path.rsplit_once('.') {
        let ext = ext.to_ascii_lowercase();
        if matches!(ext.as_str(), "mp4" | "webm" | "m4v" | "mov" | "mkv" | "m4a" | "mp3" | "ogg" | "opus" | "ts") {
            return ext;
        }
    }
    "mp4".into()
}

fn hls_subtitle_choices(m: &Master) -> Vec<SubtitleChoice> {
    let mut seen = HashSet::new();
    m.subtitle_renditions()
        .into_iter()
        .enumerate()
        .filter_map(|(i, r)| {
            let url = r.uri.as_deref()?;
            if !seen.insert(url.to_string()) {
                return None;
            }
            let lang = super::subtitles::normalize_lang((!r.language.is_empty()).then_some(r.language.as_str()));
            let label = if !r.name.trim().is_empty() {
                r.name.trim().to_string()
            } else {
                super::subtitles::default_label(&lang, i)
            };
            Some(SubtitleChoice { url: url.to_string(), lang, label, default: r.default })
        })
        .take(super::subtitles::MAX_SUBTITLES)
        .collect()
}

fn looks_like_manifest_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    let p = lower.split('?').next().unwrap_or(&lower);
    p.ends_with(".m3u8")
        || p.ends_with(".m3u")
        || p.ends_with(".mpd")
        || lower.contains(".m3u8")
        || lower.contains("mpegurl")
}

fn is_direct_media_mime(ct: &str) -> bool {
    let low = ct.to_ascii_lowercase();
    low.starts_with("video/") || low.starts_with("audio/") || low.contains("mpegurl") || low.contains("dash+xml")
}

pub fn build_headers(referer: Option<&str>, cookies: Option<&str>) -> Vec<(String, String)> {
    let mut h = Vec::new();
    if let Some(r) = referer.filter(|s| s.starts_with("http://") || s.starts_with("https://")) {
        h.push(("Referer".into(), r.to_string()));
    }
    if let Some(c) = cookies.filter(|s| !s.trim().is_empty()) {
        h.push(("Cookie".into(), c.to_string()));
    }
    h
}

fn empty_probe_result(ffmpeg: bool, ytdlp: bool, hint: impl Into<String>) -> UrlProbeResult {
    UrlProbeResult {
        probe_id: String::new(), engine: "none", items: Vec::new(),
        ffmpeg, ytdlp, hint: hint.into(), is_playlist: false, playlist_title: None,
    }
}

fn ytdlp_probe_result(items: Vec<MediaItem>, playlist_title: Option<String>, ffmpeg: bool) -> UrlProbeResult {
    let is_playlist = playlist_title.is_some() || items.len() > 1;
    let probe_id = if items.len() == 1 { store_cache(CachedSpec::Ytdlp { item: items[0].clone() }) } else { String::new() };
    UrlProbeResult {
        probe_id, engine: "ytdlp", items, ffmpeg, ytdlp: true,
        hint: String::new(), is_playlist, playlist_title,
    }
}

/// Probes a stream or page URL using Zenith's native HLS/DASH/Direct parser and optional `yt-dlp`.
pub fn probe_url(
    raw_url: &str,
    title_hint: Option<&str>,
    referer: Option<&str>,
    cookies: Option<&str>,
    user_agent: Option<&str>,
    prefer_ytdlp: bool,
) -> Result<UrlProbeResult, String> {
    let url = ytdlp::validate_public_url(raw_url)?;
    let ffmpeg = tools::find_ffmpeg();
    let ytdlp_bin = tools::find_ytdlp();
    let has_ffmpeg = ffmpeg.is_some();
    let has_ytdlp = ytdlp_bin.is_some();

    if prefer_ytdlp {
        let Some(yt) = ytdlp_bin.as_deref() else {
            return Ok(empty_probe_result(
                has_ffmpeg,
                false,
                "yt-dlp is not installed. Add yt-dlp.exe to PATH or Zenith tools folder.",
            ));
        };
        let (items, playlist_title) = ytdlp::probe_items(yt, ffmpeg.as_deref(), &url, referer, cookies, user_agent)?;
        return Ok(ytdlp_probe_result(items, playlist_title, has_ffmpeg));
    }

    // Try native HTTP inspection first (manifests and direct progressive media files).
    let ua = user_agent.filter(|s| !s.trim().is_empty()).unwrap_or(DEFAULT_UA);
    if let Ok(client) = http::Client::with_policy(ua, Box::new(|_| true)) {
        let hdrs = build_headers(referer, cookies);
        let hfn = move |_: &str| hdrs.clone();

        // Peek via ranged 0-0 or small GET to inspect Content-Type without downloading huge files.
        let mut native_spec: Option<(CachedSpec, MediaItem)> = None;
        if let Ok(mut resp) = client.get(&url, &hfn, Some((0, Some(65535))), true) {
            let final_url = if resp.final_url.is_empty() { url.clone() } else { resp.final_url.clone() };
            let ct = resp.content_type.clone();
            let total_size = resp.total.or(resp.content_length);
            let ct_low = ct.to_ascii_lowercase();
            let is_hls_or_dash = looks_like_manifest_url(&final_url)
                || ct_low.contains("mpegurl")
                || ct_low.contains("dash+xml")
                || ct_low.contains("xml");

            if is_hls_or_dash {
                drop(resp);
                if let Ok((text, f_url)) = client.text(&final_url, &hfn, 8 << 20) {
                    native_spec = parse_manifest_spec(&text, &f_url, title_hint);
                }
            } else if is_direct_media_mime(&ct) {
                let ext = ext_from_url_or_mime(&final_url, &ct);
                let audio_only = ct_low.starts_with("audio/");
                let title = title_hint
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .unwrap_or_else(|| stem_from_url(&final_url));
                let item = MediaItem {
                    id: "direct-1".into(),
                    kind: "direct".into(),
                    url: final_url.clone(),
                    title,
                    ext: ext.clone(),
                    size_bytes: total_size,
                    duration: None,
                    width: None,
                    height: None,
                    audio_only,
                    is_live: false,
                    protected: false,
                    note: String::new(),
                    thumbnail: None,
                    variants: vec![Choice {
                        id: "direct".into(),
                        label: format!("Original ({})", ext.to_ascii_uppercase()),
                        width: None,
                        height: None,
                        fps: None,
                        ext: Some(ext.clone()),
                        bandwidth: None,
                        size_bytes: total_size,
                        audio_only,
                    }],
                    audio_tracks: Vec::new(),
                    subtitles: Vec::new(),
                };
                native_spec = Some((CachedSpec::Direct { final_url, item: item.clone() }, item));
            } else if let Ok(snippet) = resp.bytes(65536) {
                let text = String::from_utf8_lossy(&snippet);
                if text.trim_start().starts_with("#EXTM3U") || text.contains("<MPD") {
                    drop(resp);
                    if let Ok((full, f_url)) = client.text(&final_url, &hfn, 8 << 20) {
                        native_spec = parse_manifest_spec(&full, &f_url, title_hint);
                    }
                }
            }
        }

        if let Some((spec, item)) = native_spec {
            let probe_id = store_cache(spec);
            return Ok(UrlProbeResult {
                probe_id,
                engine: "native",
                items: vec![item],
                ffmpeg: has_ffmpeg,
                ytdlp: has_ytdlp,
                hint: String::new(),
                is_playlist: false,
                playlist_title: None,
            });
        }
    }

    // Fallback to yt-dlp for web page URLs (YouTube, Twitch, Vimeo, etc.) when available.
    if let Some(yt) = ytdlp_bin.as_deref() {
        return match ytdlp::probe_items(yt, ffmpeg.as_deref(), &url, referer, cookies, user_agent) {
            Ok((items, playlist_title)) => Ok(ytdlp_probe_result(items, playlist_title, has_ffmpeg)),
            Err(e) => Ok(empty_probe_result(has_ffmpeg, true, e)),
        };
    }

    Ok(empty_probe_result(
        has_ffmpeg,
        false,
        "No direct stream found at this URL. Install yt-dlp to download from video sites.",
    ))
}

fn parse_manifest_spec(body: &str, final_url: &str, title_hint: Option<&str>) -> Option<(CachedSpec, MediaItem)> {
    let trimmed = body.trim_start();
    let title = title_hint
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| stem_from_url(final_url));

    if trimmed.starts_with("#EXTM3U") {
        let parsed = hls::parse(body, final_url).ok()?;
        match parsed {
            Playlist::Master(m) => {
                let (variants, audio_tracks, best) = hls_master_choices(&m);
                let subtitles = hls_subtitle_choices(&m);
                let item = MediaItem {
                    id: "hls-master".into(),
                    kind: "hls".into(),
                    url: final_url.to_string(),
                    title,
                    ext: "mp4".into(),
                    size_bytes: None,
                    duration: None,
                    width: best.map(|r| r.0),
                    height: best.map(|r| r.1),
                    audio_only: !variants.is_empty() && variants.iter().all(|v| v.audio_only),
                    is_live: false,
                    protected: m.encrypted,
                    note: if m.encrypted { PROTECTED_MSG.into() } else { String::new() },
                    thumbnail: None,
                    variants,
                    audio_tracks,
                    subtitles,
                };
                return Some((CachedSpec::HlsMaster { final_url: final_url.to_string(), master: m, item: item.clone() }, item));
            }
            Playlist::Media(p) => {
                let live = p.live();
                let dur = p.duration();
                let item = MediaItem {
                    id: "hls-media".into(),
                    kind: "hls".into(),
                    url: final_url.to_string(),
                    title,
                    ext: p.container().into(),
                    size_bytes: None,
                    duration: (dur.is_finite() && dur > 0.0).then_some(dur),
                    width: None,
                    height: None,
                    audio_only: matches!(p.container(), "aac" | "mp3"),
                    is_live: live,
                    protected: p.encrypted,
                    note: if p.encrypted { PROTECTED_MSG.into() } else { String::new() },
                    thumbnail: None,
                    variants: vec![Choice {
                        id: "hls:default".into(),
                        label: if live { "Live stream".into() } else { "Stream".into() },
                        width: None,
                        height: None,
                        fps: None,
                        ext: Some(p.container().into()),
                        bandwidth: None,
                        size_bytes: None,
                        audio_only: false,
                    }],
                    audio_tracks: Vec::new(),
                    subtitles: Vec::new(),
                };
                return Some((CachedSpec::HlsMedia { final_url: final_url.to_string(), playlist: p, item: item.clone() }, item));
            }
        }
    }

    if trimmed.starts_with("<MPD") || trimmed.contains("<MPD") {
        let mpd = dash::parse(body, final_url).ok()?;
        let (variants, audio_tracks, best) = dash_choices(&mpd);
        let protected = mpd.protected() && variants.is_empty();
        let item = MediaItem {
            id: "dash-1".into(),
            kind: "dash".into(),
            url: final_url.to_string(),
            title,
            ext: "mp4".into(),
            size_bytes: None,
            duration: mpd.duration,
            width: best.map(|r| r.0),
            height: best.map(|r| r.1),
            audio_only: !variants.is_empty() && variants.iter().all(|v| v.audio_only),
            is_live: mpd.dynamic,
            protected,
            note: if protected {
                PROTECTED_MSG.into()
            } else if mpd.dynamic {
                "Live DASH streams cannot be recorded.".into()
            } else {
                String::new()
            },
            thumbnail: None,
            variants,
            audio_tracks,
            subtitles: Vec::new(),
        };
        return Some((CachedSpec::Dash { final_url: final_url.to_string(), mpd, item: item.clone() }, item));
    }

    None
}
