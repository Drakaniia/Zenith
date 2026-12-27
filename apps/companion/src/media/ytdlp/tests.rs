use super::*;

#[test]
fn parses_ytdlp_json_containers_subtitles_and_drm() {
    let json = r#"{
        "title": "Demo Clip",
        "duration": 90.0,
        "webpage_url": "https://example.com/watch?v=1",
        "formats": [
            {"format_id": "137", "ext": "mp4", "vcodec": "avc1", "acodec": "none", "width": 1920, "height": 1080, "fps": 60, "tbr": 4200.0, "filesize": 50000000},
            {"format_id": "248", "ext": "webm", "vcodec": "vp9", "acodec": "none", "width": 1920, "height": 1080, "fps": 60, "tbr": 3800.0},
            {"format_id": "136", "ext": "mp4", "vcodec": "avc1", "acodec": "none", "width": 1280, "height": 720, "fps": 30, "tbr": 1800.0},
            {"format_id": "140", "ext": "m4a", "vcodec": "none", "acodec": "mp4a", "abr": 128.0, "language": "en"},
            {"format_id": "141", "ext": "m4a", "vcodec": "none", "acodec": "mp4a", "abr": 128.0, "language": "es"}
        ],
        "subtitles": {
            "en": [{"url": "https://example.com/en.vtt", "ext": "vtt", "name": "English"}],
            "es": [{"url": "https://example.com/es.srt", "ext": "srt"}]
        }
    }"#;
    let item = parse_probe_json(json, "https://example.com/watch?v=1").unwrap();
    assert_eq!(item.title, "Demo Clip");
    assert_eq!(item.variants.len(), 3);
    assert_eq!(item.variants[0].id, "yt:h1080:mp4");
    assert_eq!(item.variants[0].width, Some(1920));
    assert_eq!(item.variants[0].ext.as_deref(), Some("mp4"));
    assert_eq!(item.variants[1].id, "yt:h1080:webm");
    assert_eq!(item.variants[2].id, "yt:h720:mp4");
    assert_eq!(item.audio_tracks.len(), 2);
    assert_eq!(item.subtitles.len(), 2);
    assert_eq!(item.subtitles[0].lang, "en");
    assert!(item.subtitles[0].default);
    assert!(!item.protected);

    let drm = parse_probe_json(r#"{"title":"Locked","_has_drm":true,"formats":[]}"#, "https://example.com/drm").unwrap();
    assert!(drm.protected);
}

#[test]
fn parses_flat_playlist_items() {
    let json = r#"{
        "_type": "playlist",
        "title": "Mix Tape",
        "entries": [
            {"id": "abc123", "title": "Track One", "duration": 125.0, "ie_key": "Youtube", "thumbnail": "https://i.ytimg.com/vi/abc123/hqdefault.jpg"},
            {"url": "https://example.com/v2", "title": "Track Two", "duration": 64.0}
        ]
    }"#;
    let (items, pl_title) = parse_probe_items(json, "https://www.youtube.com/playlist?list=PL123").unwrap();
    assert_eq!(pl_title.as_deref(), Some("Mix Tape"));
    assert_eq!(items.len(), 2);
    assert_eq!(items[0].url, "https://www.youtube.com/watch?v=abc123");
    assert_eq!(items[0].duration, Some(125.0));
    assert_eq!(items[1].url, "https://example.com/v2");
    assert!(is_playlist_url("https://www.youtube.com/playlist?list=PL123"));
    assert!(!is_playlist_url("https://www.youtube.com/watch?v=abc123&list=PL123"));
}

#[test]
fn progress_and_format_selectors_work() {
    assert_eq!(parse_progress_line("ZENITH|1024|4096|NA|512.5"), Some((1024, 4096, 512)));
    assert_eq!(parse_progress_line("ZENITH|512|NA|2048|NA"), Some((512, 2048, 0)));
    assert_eq!(format_selector(Some("yt:h1080"), Some("yt:a:es"), true), "bestvideo[height<=1080]+bestaudio[language=es]/bestaudio/best[height<=1080]/best");
    assert_eq!(format_selector(Some("yt:h1080:webm"), None, true), "bestvideo[height<=1080][ext=webm]+bestaudio/bestvideo[height<=1080]+bestaudio/best[height<=1080]/best");
    assert_eq!(merge_container_for(Some("yt:h1080:webm")), "webm");
    assert_eq!(merge_container_for(Some("yt:h1080:mp4")), "mp4");
    assert_eq!(format_selector(Some("yt:h720"), None, false), "best[height<=720]/best");
}

#[test]
fn cookie_jar_creates_and_cleans_up() {
    let path = {
        let jar = TempCookieJar::from_header("https://example.com/v", Some("sid=abc123; pref=dark")).unwrap();
        let content = fs::read_to_string(jar.path()).unwrap();
        assert!(content.contains(".example.com\tTRUE\t/\tTRUE\t0\tsid\tabc123"));
        jar.path().to_path_buf()
    };
    assert!(!path.exists());
}
