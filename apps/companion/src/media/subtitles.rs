//! Optional subtitle track discovery, fetching (single SRT/VTT or HLS WebVTT playlist),
//! language normalization, and sidecar fallback writer.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::hls::{self, Playlist};
use super::http::Client;

pub const MAX_SUBTITLES: usize = 8;
const MAX_SUBTITLE_BYTES: usize = 5 * 1024 * 1024;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct SubtitleInput {
    pub url: String,
    #[serde(default)]
    pub lang: Option<String>,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub default: bool,
}

#[derive(Debug, Clone)]
pub struct SavedSubtitle {
    pub path: PathBuf,
    pub lang: String,
    pub label: String,
    pub default: bool,
    pub ext: &'static str,
}

/// Normalizes a language tag to a 3-letter lowercase ISO 639-2 code for MP4/FFmpeg metadata.
pub fn normalize_lang(raw: Option<&str>) -> String {
    let s = raw.unwrap_or("").trim().to_ascii_lowercase();
    let base = s.split(['-', '_']).next().unwrap_or("");
    if base.len() == 3 && base.bytes().all(|b| b.is_ascii_lowercase()) {
        return base.to_string();
    }
    match base {
        "en" => "eng",
        "es" => "spa",
        "fr" => "fre",
        "de" => "ger",
        "it" => "ita",
        "pt" => "por",
        "nl" => "dut",
        "pl" => "pol",
        "ru" => "rus",
        "uk" => "ukr",
        "tr" => "tur",
        "el" => "gre",
        "ro" => "rum",
        "hu" => "hun",
        "cs" => "cze",
        "sv" => "swe",
        "da" => "dan",
        "fi" => "fin",
        "no" | "nb" | "nn" => "nor",
        "ar" => "ara",
        "he" => "heb",
        "fa" => "per",
        "hi" => "hin",
        "id" => "ind",
        "ms" => "may",
        "tl" | "fil" => "tgl",
        "vi" => "vie",
        "th" => "tha",
        "zh" => "chi",
        "ja" => "jpn",
        "kor" | "ko" => "kor",
        _ => "und",
    }
    .to_string()
}

pub fn default_label(lang: &str, index: usize) -> String {
    match lang {
        "eng" => "English",
        "spa" => "Spanish",
        "fre" => "French",
        "ger" => "German",
        "ita" => "Italian",
        "por" => "Portuguese",
        "dut" => "Dutch",
        "pol" => "Polish",
        "rus" => "Russian",
        "ukr" => "Ukrainian",
        "tur" => "Turkish",
        "gre" => "Greek",
        "rum" => "Romanian",
        "hun" => "Hungarian",
        "cze" => "Czech",
        "swe" => "Swedish",
        "dan" => "Danish",
        "fin" => "Finnish",
        "nor" => "Norwegian",
        "ara" => "Arabic",
        "heb" => "Hebrew",
        "per" => "Persian",
        "hin" => "Hindi",
        "ind" => "Indonesian",
        "may" => "Malay",
        "tgl" => "Tagalog",
        "vie" => "Vietnamese",
        "tha" => "Thai",
        "chi" => "Chinese",
        "jpn" => "Japanese",
        "kor" => "Korean",
        _ => return format!("Subtitle {}", index + 1),
    }
    .to_string()
}

/// Sniffs body bytes because subtitle URLs often omit `.vtt` / `.srt` extensions.
pub fn subtitle_ext(data: &[u8]) -> &'static str {
    let body = data.strip_prefix(b"\xef\xbb\xbf").unwrap_or(data);
    if body.trim_ascii_start().starts_with(b"WEBVTT") { "vtt" } else { "srt" }
}

/// Joins segmented WebVTT payloads from an HLS subtitle playlist into one valid WebVTT file.
pub fn merge_vtt_segments(segments: &[Vec<u8>]) -> Vec<u8> {
    let mut out = String::from("WEBVTT\n\n");
    let mut seen = std::collections::HashSet::new();
    for raw in segments {
        let text = String::from_utf8_lossy(raw.strip_prefix(b"\xef\xbb\xbf").unwrap_or(raw));
        let normalized = text.replace("\r\n", "\n");
        for block in normalized.split("\n\n") {
            let trimmed = block.trim();
            if trimmed.is_empty()
                || trimmed.starts_with("WEBVTT")
                || trimmed.starts_with("NOTE")
                || trimmed.starts_with("STYLE")
                || trimmed.starts_with("REGION")
            {
                continue;
            }
            // Only keep cue blocks containing timing arrows.
            if !trimmed.contains("-->") {
                continue;
            }
            if seen.insert(trimmed.to_string()) {
                out.push_str(trimmed);
                out.push_str("\n\n");
            }
        }
    }
    out.into_bytes()
}

fn fetch_bytes(
    client: &Client,
    headers: &(dyn Fn(&str) -> Vec<(String, String)> + Sync),
    url: &str,
) -> Option<Vec<u8>> {
    let mut resp = client.get(url, headers, None, true).ok()?;
    resp.bytes(MAX_SUBTITLE_BYTES).ok()
}

/// Fetches optional subtitles (up to `MAX_SUBTITLES`). A failed subtitle never fails the video.
pub fn fetch_subtitles(
    client: &Client,
    headers: &(dyn Fn(&str) -> Vec<(String, String)> + Sync),
    inputs: &[SubtitleInput],
    staging_dir: &Path,
) -> Vec<SavedSubtitle> {
    if inputs.is_empty() {
        return Vec::new();
    }
    let _ = fs::create_dir_all(staging_dir);
    let mut saved = Vec::new();
    for (index, sub) in inputs.iter().take(MAX_SUBTITLES).enumerate() {
        if !sub.url.starts_with("http://") && !sub.url.starts_with("https://") {
            continue;
        }
        let Some(mut data) = fetch_bytes(client, headers, &sub.url) else {
            continue;
        };
        let head = data.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&data);
        if head.trim_ascii_start().starts_with(b"#EXTM3U") {
            let text = String::from_utf8_lossy(&data);
            let Ok(Playlist::Media(playlist)) = hls::parse(&text, &sub.url) else {
                continue;
            };
            let mut segs = Vec::new();
            for seg in &playlist.segments {
                if let Some(bytes) = fetch_bytes(client, headers, &seg.uri) {
                    segs.push(bytes);
                }
            }
            if segs.is_empty() {
                continue;
            }
            data = merge_vtt_segments(&segs);
        }
        if data.is_empty() {
            continue;
        }
        let ext = subtitle_ext(&data);
        let path = staging_dir.join(format!("sub{index}.{ext}"));
        if fs::write(&path, &data).is_ok() {
            let lang = normalize_lang(sub.lang.as_deref());
            let label = sub
                .label
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .unwrap_or_else(|| default_label(&lang, index));
            saved.push(SavedSubtitle { path, lang, label, default: sub.default, ext });
        }
    }
    // Keep exactly one default subtitle track when subtitles are present.
    if let Some(idx) = saved.iter().position(|s| s.default) {
        for (i, s) in saved.iter_mut().enumerate() {
            s.default = i == idx;
        }
    } else if let Some(first) = saved.first_mut() {
        first.default = true;
    }
    saved
}

/// Copies subtitle files next to the finished video when embedding is skipped or fails.
pub fn write_sidecars(video_file: &Path, subs: &[SavedSubtitle]) -> usize {
    let stem = video_file.with_extension("");
    let mut written = 0usize;
    for (idx, sub) in subs.iter().enumerate() {
        let suffix = if subs.len() == 1 && sub.lang == "und" {
            String::new()
        } else if subs.len() == 1 {
            format!(".{}", sub.lang)
        } else {
            format!(".{}.{}", idx + 1, sub.lang)
        };
        let target = PathBuf::from(format!("{}{suffix}.{}", stem.display(), sub.ext));
        if fs::copy(&sub.path, &target).is_ok() {
            written += 1;
        }
    }
    written
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_languages() {
        assert_eq!(normalize_lang(Some("en-US")), "eng");
        assert_eq!(normalize_lang(Some("es")), "spa");
        assert_eq!(normalize_lang(Some("jpn")), "jpn");
        assert_eq!(normalize_lang(None), "und");
    }

    #[test]
    fn sniffs_subtitle_extension() {
        assert_eq!(subtitle_ext(b"\xef\xbb\xbf WEBVTT\n\n"), "vtt");
        assert_eq!(subtitle_ext(b"1\n00:00:01,000 --> 00:00:02,000\nHi\n"), "srt");
    }

    #[test]
    fn merges_and_deduplicates_vtt_segments() {
        let s1 = b"WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:0,LOCAL:00:00:00.000\n\n00:00:01.000 --> 00:00:02.000\nHello\n\n".to_vec();
        let s2 = b"WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n\n00:00:02.000 --> 00:00:03.000\nWorld\n\n".to_vec();
        let merged = String::from_utf8(merge_vtt_segments(&[s1, s2])).unwrap();
        assert!(merged.starts_with("WEBVTT\n\n"));
        assert_eq!(merged.matches("Hello").count(), 1);
        assert_eq!(merged.matches("World").count(), 1);
        assert!(!merged.contains("X-TIMESTAMP-MAP"));
    }
}
