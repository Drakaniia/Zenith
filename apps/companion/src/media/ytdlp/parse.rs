use std::collections::BTreeMap;
use serde::Deserialize;

use super::super::naming::quality_label;
use super::super::probe::{Choice, MediaItem};
use super::PROTECTED_MSG;

#[derive(Deserialize, Debug, Default)]
#[serde(default)]
struct YtThumbnail {
    url: Option<String>,
    width: Option<u32>,
    preference: Option<i64>,
}

#[derive(Deserialize, Debug, Default)]
#[serde(default)]
struct YtInfo {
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

fn pick_thumbnail(info: &YtInfo) -> Option<String> {
    let valid = |u: &str| {
        let s = u.trim();
        (s.starts_with("http://") || s.starts_with("https://")).then(|| s.to_string())
    };
    let list: Vec<(String, u32, i64)> = info
        .thumbnails
        .iter()
        .filter_map(|t| Some((valid(t.url.as_deref()?)?, t.width.unwrap_or(0), t.preference.unwrap_or(0))))
        .collect();
    list.iter()
        .filter(|(_, w, _)| (240..=640).contains(w))
        .max_by_key(|(_, w, p)| (*w, *p))
        .or_else(|| list.iter().filter(|(_, w, _)| *w > 640).min_by_key(|(_, w, _)| *w))
        .map(|(u, _, _)| u.clone())
        .or_else(|| info.thumbnail.as_deref().and_then(valid))
        .or_else(|| list.last().map(|(u, _, _)| u.clone()))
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

pub fn parse_probe_json(json: &str, url: &str) -> Result<MediaItem, String> {
    let info: YtInfo = serde_json::from_str(json).map_err(|e| format!("Could not read yt-dlp output: {e}"))?;
    let all_drm = is_drm(&info.has_drm)
        || (!info.formats.is_empty() && info.formats.iter().all(|f| is_drm(&f.has_drm)));

    let mut by_height: BTreeMap<u32, &YtFormat> = BTreeMap::new();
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
                let score = (f.fps.unwrap_or(0.0) as u64, f.tbr.unwrap_or(0.0) as u64);
                let replace = by_height
                    .get(&h)
                    .map(|cur| score > (cur.fps.unwrap_or(0.0) as u64, cur.tbr.unwrap_or(0.0) as u64))
                    .unwrap_or(true);
                if replace {
                    by_height.insert(h, f);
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
                    height: None,
                    bandwidth: Some(bw).filter(|b| *b > 0),
                    size_bytes: f.filesize.or(f.filesize_approx),
                    audio_only: true,
                }
            })
            .collect()
    } else {
        Vec::new()
    };

    let mut variants: Vec<Choice> = Vec::new();
    let mut top_w = None;
    let mut top_h = None;
    for (&h, f) in by_height.iter().rev() {
        if top_h.is_none() {
            top_h = Some(h);
            top_w = f.width;
            best_size = f.filesize.or(f.filesize_approx);
        }
        let bw = f.tbr.map(|k| (k * 1000.0) as u64).unwrap_or(0);
        variants.push(Choice {
            id: format!("yt:h{h}"),
            label: quality_label(Some(h), bw, f.fps, false),
            height: Some(h),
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
                height: None,
                bandwidth: Some(bw).filter(|b| *b > 0),
                size_bytes: a.filesize.or(a.filesize_approx),
                audio_only: true,
            });
            best_size = a.filesize.or(a.filesize_approx);
        } else {
            variants.push(Choice {
                id: "yt:best".into(),
                label: "Best quality".into(),
                height: None,
                bandwidth: None,
                size_bytes: None,
                audio_only: false,
            });
        }
    }

    let audio_only = !variants.is_empty() && variants.iter().all(|v| v.audio_only);
    let live = info.is_live.unwrap_or(false);
    let thumbnail = if audio_only { None } else { pick_thumbnail(&info) };
    Ok(MediaItem {
        id: "ytdlp-1".into(),
        kind: "ytdlp".into(),
        url: info.webpage_url.filter(|u| !u.is_empty()).unwrap_or_else(|| url.to_string()),
        title: info.title.trim().to_string(),
        ext: if audio_only { "m4a".into() } else { info.ext.unwrap_or_else(|| "mp4".into()) },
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
        subtitles: Vec::new(),
    })
}
