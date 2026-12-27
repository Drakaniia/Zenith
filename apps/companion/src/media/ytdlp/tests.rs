use super::*;

#[test]
fn parses_ytdlp_json_and_drm() {
    let json = r#"{
        "title": "Demo Clip",
        "duration": 90.0,
        "webpage_url": "https://example.com/watch?v=1",
        "formats": [
            {"format_id": "137", "ext": "mp4", "vcodec": "avc1", "acodec": "none", "width": 1920, "height": 1080, "fps": 60, "tbr": 4200.0, "filesize": 50000000},
            {"format_id": "136", "ext": "mp4", "vcodec": "avc1", "acodec": "none", "width": 1280, "height": 720, "fps": 30, "tbr": 1800.0},
            {"format_id": "140", "ext": "m4a", "vcodec": "none", "acodec": "mp4a", "abr": 128.0, "language": "en"},
            {"format_id": "141", "ext": "m4a", "vcodec": "none", "acodec": "mp4a", "abr": 128.0, "language": "es"}
        ]
    }"#;
    let item = parse_probe_json(json, "https://example.com/watch?v=1").unwrap();
    assert_eq!(item.title, "Demo Clip");
    assert_eq!(item.variants.len(), 2);
    assert_eq!(item.variants[0].id, "yt:h1080");
    assert_eq!(item.audio_tracks.len(), 2);
    assert!(!item.protected);

    let drm = parse_probe_json(r#"{"title":"Locked","_has_drm":true,"formats":[]}"#, "https://example.com/drm").unwrap();
    assert!(drm.protected);
}

#[test]
fn progress_and_format_selectors_work() {
    assert_eq!(parse_progress_line("ZENITH|1024|4096|NA|512.5"), Some((1024, 4096, 512)));
    assert_eq!(parse_progress_line("ZENITH|512|NA|2048|NA"), Some((512, 2048, 0)));
    assert_eq!(format_selector(Some("yt:h1080"), Some("yt:a:es"), true), "bestvideo[height<=1080]+bestaudio[language=es]/bestaudio/best[height<=1080]/best");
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
