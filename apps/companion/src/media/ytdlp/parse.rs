use std::collections::BTreeMap;
use serde::Deserialize;

use super::super::naming::quality_label;
use super::super::probe::{Choice, MediaItem, SubtitleChoice};
use super::super::subtitles;
use super::PROTECTED_MSG;

const MAX_PLAYLIST_ITEMS: usize = 50;

#[derive(Deserialize, Debug, Default)]
#[serde(default)]
struct YtThumbnail {
    url: Option<String>,
    width: Option<u32>,
    preference: Option<i64>,
}

#[derive(Deserialize, Debug, Default)]
#[serde(default)]
struct YtSub {
    url: Option<String>,
    ext: Option<String>,
    name: Option<String>,
}

#[derive(Deserialize, Debug, Default)]
#[serde(default)]
struct YtEntry {
    id: Option<String>,
    title: Option<String>,
    url: Option<String>,
    webpage_url: Option<String>,
    duration: Option<f64>,
    thumbnail: Option<String>,
    thumbnails: Vec<YtThumbnail>,
    ie_key: Option<String>,
}

#[derive(Deserialize, Debug, Default)]
#[serde(default)]
struct YtInfo {
    #[serde(rename = "_type")]
    kind_type: Option<String>,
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
    subtitles: BTreeMap<String, Vec<YtSub>>,
    entries: Vec<Option<YtEntry>>,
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

fn pick_thumbnail(thumbnails: &[YtThumbnail], fallback: Option<&str>) -> Option<String> {
    let valid = |u: &str| {
        let s = u.trim();
        (s.starts_with("http://") || s.starts_with("https://")).then(|| s.to_string())
    };
    let list: Vec<(String, u32, i64)> = thumbnails
        .iter()
        .filter_map(|t| Some((valid(t.url.as_deref()?)?, t.width.unwrap_or(0), t.preference.unwrap_or(0))))
        .collect();
    list.iter()
        .filter(|(_, w, _)| (240..=640).contains(w))
        .max_by_key(|(_, w, p)| (*w, *p))
        .or_else(|| list.iter().filter(|(_, w, _)| *w > 640).min_by_key(|(_, w, _)| *w))
        .map(|(u, _, _)| u.clone())
        .or_else(|| fallback.and_then(valid))
        .or_else(|| list.last().map(|(u, _, _)| u.clone()))
}

fn normalize_container(ext: &str) -> String {
    match ext.trim().to_ascii_lowercase().as_str() {
        "mp4" | "m4v" | "mov" => "mp4".into(),
        "webm" => "webm".into(),
        "mkv" => "mkv".into(),
        "ts" | "mpegts" => "mp4".into(),
        other if !other.is_empty() => other.into(),
        _ => "mp4".into(),
    }
}

fn container_rank(ext: &str) -> u8 {
    match ext {
        "mp4" => 0,
        "webm" => 1,
        "mkv" => 2,
        _ => 3,
    }
}

fn parse_subtitles(map: &BTreeMap<String, Vec<YtSub>>) -> Vec<SubtitleChoice> {
    let mut out = Vec::new();
    // Prefer English first, then alphabetical.
    let mut keys: Vec<&String> = map.keys().collect();
    keys.sort_by_key(|k| {
        let low = k.to_ascii_lowercase();
        let prio = if low == "en" || low.starts_with("en-") || low == "eng" { 0 } else { 1 };
        (prio, low)
    });
    for (idx, lang_key) in keys.into_iter().enumerate() {
        if out.len() >= subtitles::MAX_SUBTITLES {
            break;
        }
        let Some(entries) = map.get(lang_key) else { continue };
        let picked = entries
            .iter()
            .find(|s| matches!(s.ext.as_deref(), Some("vtt") | Some("srt")) && s.url.as_deref().is_some_and(|u| u.starts_with("http")))
            .or_else(|| entries.iter().find(|s| s.url.as_deref().is_some_and(|u| u.starts_with("http"))));
        let Some(sub) = picked else { continue };
        let Some(url) = sub.url.as_ref() else { continue };
        let norm = subtitles::normalize_lang(Some(lang_key));
        let label = sub
            .name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
            .unwrap_or_else(|| subtitles::default_label(&norm, idx));
        let is_en = norm == "eng";
        out.push(SubtitleChoice {
            url: url.clone(),
            lang: lang_key.clone(),
            label,
            default: is_en && out.is_empty(),
        });
    }
    out
}

fn resolve_entry_url(entry: &YtEntry, base_url: &str) -> Option<String> {
    for candidate in [entry.webpage_url.as_deref(), entry.url.as_deref()] {
        if let Some(u) = candidate.map(str::trim).filter(|u| u.starts_with("http://") || u.starts_with("https://")) {
            return Some(u.to_string());
        }
    }
    let id = entry.id.as_deref().or(entry.url.as_deref())?.trim();
    if id.is_empty() {
        return None;
    }
    let low_base = base_url.to_ascii_lowercase();
    let is_yt = entry.ie_key.as_deref().is_some_and(|k| k.to_ascii_lowercase().contains("youtube"))
        || low_base.contains("youtube.com")
        || low_base.contains("youtu.be");
    if is_yt {
        return Some(format!("https://www.youtube.com/watch?v={id}"));
    }
    None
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

pub fn is_playlist_url(raw: &str) -> bool {
    let Ok(parsed) = url::Url::parse(raw) else { return false };
    let path = parsed.path().to_ascii_lowercase();
    if path.contains("/playlist") || path.contains("/sets/") || path.contains("/collections/") {
        return true;
    }
    let mut has_list = false;
    let mut has_video = false;
    for (k, v) in parsed.query_pairs() {
        if k == "list" && !v.trim().is_empty() {
            has_list = true;
        }
        if k == "v" && !v.trim().is_empty() {
            has_video = true;
        }
    }
    has_list && !has_video
}

fn parse_single_info(info: &YtInfo, url: &str) -> MediaItem {
    let all_drm = is_drm(&info.has_drm)
        || (!info.formats.is_empty() && info.formats.iter().all(|f| is_drm(&f.has_drm)));

    // Keep distinct (height, container) variants so users can pick MP4 vs WEBM like VDH.
    let mut by_key: BTreeMap<(u32, String), &YtFormat> = BTreeMap::new();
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
                let container = normalize_container(&f.ext);
                let key = (h, container);
                let score = (f.fps.unwrap_or(0.0) as u64, f.tbr.unwrap_or(0.0) as u64);
                let replace = by_key
                    .get(&key)
                    .map(|cur| score > (cur.fps.unwrap_or(0.0) as u64, cur.tbr.unwrap_or(0.0) as u64))
                    .unwrap_or(true);
                if replace {
                    by_key.insert(key, f);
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
                    width: None,
                    height: None,
                    fps: None,
                    ext: Some(normalize_container(&f.ext)),
                    bandwidth: Some(bw).filter(|b| *b > 0),
                    size_bytes: f.filesize.or(f.filesize_approx),
                    audio_only: true,
                }
            })
            .collect()
    } else {
        Vec::new()
    };

    let mut ranked: Vec<((u32, String), &YtFormat)> = by_key.into_iter().collect();
    ranked.sort_by(|((ha, ca), fa), ((hb, cb), fb)| {
        hb.cmp(ha)
            .then(container_rank(ca).cmp(&container_rank(cb)))
            .then((fb.tbr.unwrap_or(0.0) as u64).cmp(&(fa.tbr.unwrap_or(0.0) as u64)))
    });

    let mut variants: Vec<Choice> = Vec::new();
    let mut top_w = None;
    let mut top_h = None;
    let mut top_ext = None;
    for ((h, container), f) in ranked {
        if top_h.is_none() {
            top_h = Some(h);
            top_w = f.width;
            top_ext = Some(container.clone());
            best_size = f.filesize.or(f.filesize_approx);
        }
        let bw = f.tbr.map(|k| (k * 1000.0) as u64).unwrap_or(0);
        variants.push(Choice {
            id: format!("yt:h{h}:{container}"),
            label: quality_label(Some(h), bw, f.fps, false),
            width: f.width,
            height: Some(h),
            fps: f.fps,
            ext: Some(container),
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
                width: None,
                height: None,
                fps: None,
                ext: Some("m4a".into()),
                bandwidth: Some(bw).filter(|b| *b > 0),
                size_bytes: a.filesize.or(a.filesize_approx),
                audio_only: true,
            });
            best_size = a.filesize.or(a.filesize_approx);
        } else {
            variants.push(Choice {
                id: "yt:best".into(),
                label: "Best quality".into(),
                width: None,
                height: None,
                fps: None,
                ext: Some("mp4".into()),
                bandwidth: None,
                size_bytes: None,
                audio_only: false,
            });
        }
    }

    let audio_only = !variants.is_empty() && variants.iter().all(|v| v.audio_only);
    let live = info.is_live.unwrap_or(false);
    let thumbnail = if audio_only { None } else { pick_thumbnail(&info.thumbnails, info.thumbnail.as_deref()) };
    let subtitles = parse_subtitles(&info.subtitles);
    MediaItem {
        id: "ytdlp-1".into(),
        kind: "ytdlp".into(),
        url: info.webpage_url.clone().filter(|u| !u.is_empty()).unwrap_or_else(|| url.to_string()),
        title: info.title.trim().to_string(),
        ext: if audio_only {
            "m4a".into()
        } else {
            top_ext.or_else(|| info.ext.clone()).unwrap_or_else(|| "mp4".into())
        },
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
        subtitles,
    }
}

pub fn parse_probe_items(json: &str, url: &str) -> Result<(Vec<MediaItem>, Option<String>), String> {
    let info: YtInfo = serde_json::from_str(json).map_err(|e| format!("Could not read yt-dlp output: {e}"))?;
    let is_playlist = info.kind_type.as_deref() == Some("playlist") || !info.entries.is_empty();
    if is_playlist && !info.entries.is_empty() {
        let mut items = Vec::new();
        for (idx, maybe_entry) in info.entries.iter().enumerate() {
            if items.len() >= MAX_PLAYLIST_ITEMS {
                break;
            }
            let Some(entry) = maybe_entry else { continue };
            let Some(item_url) = resolve_entry_url(entry, url) else { continue };
            let title = entry
                .title
                .as_deref()
                .map(str::trim)
                .filter(|t| !t.is_empty() && *t != "[Private video]" && *t != "[Deleted video]")
                .map(String::from)
                .unwrap_or_else(|| format!("Video {}", idx + 1));
            let thumbnail = pick_thumbnail(&entry.thumbnails, entry.thumbnail.as_deref());
            items.push(MediaItem {
                id: format!("ytdlp-pl-{}", idx + 1),
                kind: "ytdlp".into(),
                url: item_url,
                title,
                ext: "mp4".into(),
                size_bytes: None,
                duration: entry.duration.filter(|d| d.is_finite() && *d > 0.0),
                width: None,
                height: None,
                audio_only: false,
                is_live: false,
                protected: false,
                note: String::new(),
                thumbnail,
                variants: vec![Choice {
                    id: "yt:best".into(),
                    label: "Best quality".into(),
                    width: None,
                    height: None,
                    fps: None,
                    ext: Some("mp4".into()),
                    bandwidth: None,
                    size_bytes: None,
                    audio_only: false,
                }],
                audio_tracks: Vec::new(),
                subtitles: Vec::new(),
            });
        }
        if !items.is_empty() {
            let pl_title = (!info.title.trim().is_empty()).then(|| info.title.trim().to_string());
            return Ok((items, pl_title));
        }
    }
    Ok((vec![parse_single_info(&info, url)], None))
}

pub fn parse_probe_json(json: &str, url: &str) -> Result<MediaItem, String> {
    let (items, _) = parse_probe_items(json, url)?;
    items.into_iter().next().ok_or_else(|| "No media items found".into())
}
