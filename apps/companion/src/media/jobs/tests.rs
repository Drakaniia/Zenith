use super::*;

#[test]
fn open_output_rejects_untracked_paths() {
    let mgr = JobManager::new();
    assert!(mgr.open_output("C:\\Windows\\System32\\calc.exe", false).is_err());
}

#[test]
fn persists_and_resets_interrupted_jobs_to_paused() {
    let mut rnd = [0u8; 8];
    let _ = getrandom::getrandom(&mut rnd);
    let dir = std::env::temp_dir().join(format!("zenith-jobs-test-{:x}", u64::from_ne_bytes(rnd)));
    fs::create_dir_all(&dir).unwrap();
    let snap = JobSnapshot {
        id: "j9".into(),
        title: "Demo".into(),
        url: "https://example.com/v.mp4".into(),
        quality: "720p".into(),
        output_format: "video".into(),
        engine: "native".into(),
        is_live: false,
        status: "downloading".into(),
        stage: "Downloading".into(),
        downloaded_bytes: 512,
        total_bytes: 1024,
        speed_bps: 100,
        percent: 50.0,
        recorded_secs: 0,
        thumbnail: Some("https://example.com/thumb.jpg".into()),
        duration: Some(125.0),
        ext: Some("mp4".into()),
        width: Some(1280),
        height: Some(720),
        output_path: None,
        note: None,
        error: None,
        created_at: 1,
    };
    let plan = DownloadPlan {
        url: "https://example.com/v.mp4".into(),
        probe_id: None,
        variant_id: None,
        audio_id: None,
        output_format: None,
        title: "Demo".into(),
        referer: None,
        cookies: Some("secret=1".into()),
        user_agent: None,
        output_dir: dir.clone(),
        force_ytdlp: false,
        subtitles: Vec::new(),
        staging_dir: Some(dir.join("partial").join("j9")),
    };
    let mgr = JobManager::load(Some(dir.clone()));
    {
        let mut inner = mgr.inner.lock().unwrap();
        inner.order.push("j9".into());
        inner.jobs.insert("j9".into(), make_entry(snap, plan));
        mgr.persist_locked(&inner);
    }
    let raw = fs::read_to_string(dir.join(INDEX_FILE)).unwrap();
    assert!(!raw.contains("secret=1"), "cookies must not be persisted to disk");

    let reloaded = JobManager::load(Some(dir.clone()));
    let list = reloaded.list();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].status, "paused");
    assert_eq!(list[0].speed_bps, 0);
    assert_eq!(list[0].thumbnail.as_deref(), Some("https://example.com/thumb.jpg"));
    assert_eq!(list[0].duration, Some(125.0));
    assert_eq!(list[0].ext.as_deref(), Some("mp4"));
    assert_eq!(list[0].width, Some(1280));
    assert_eq!(list[0].height, Some(720));

    // Delete job removes entry safely even when no output file exists yet.
    assert!(reloaded.delete_file("unknown-id").is_err());
    reloaded.delete_file("j9").unwrap();
    assert!(reloaded.list().is_empty());

    let _ = fs::remove_dir_all(&dir);
}
