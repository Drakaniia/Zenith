use super::*;
use super::super::crypto;
use super::direct::sniff_direct_ext;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;

fn start_test_server(routes: Vec<(String, String, Vec<u8>)>) -> (String, std::thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let handle = std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let routes = routes.clone();
            std::thread::spawn(move || {
                let mut reader = BufReader::new(&stream);
                let mut req_line = String::new();
                if reader.read_line(&mut req_line).is_err() {
                    return;
                }
                let path = req_line.split_whitespace().nth(1).unwrap_or("/");
                let mut s = stream;
                if let Some((_, ct, body)) = routes.iter().find(|(p, _, _)| p == path) {
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: {ct}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    );
                    let _ = s.write_all(resp.as_bytes());
                    let _ = s.write_all(body);
                } else {
                    let _ = s.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                }
            });
        }
    });
    (format!("http://{addr}"), handle)
}

#[test]
fn probes_and_downloads_aes128_hls_stream() {
    let key: [u8; 16] = *b"0123456789abcdef";
    let iv = crypto::sequence_iv(0);
    let plain0 = b"TS_SEGMENT_ZERO_PAYLOAD_1234567890";
    let plain1 = b"TS_SEGMENT_ONE_PAYLOAD_ABCDEFGHIJK";
    let enc0 = crypto::encrypt_aes128_cbc(&key, &iv, plain0);
    let enc1 = crypto::encrypt_aes128_cbc(&key, &crypto::sequence_iv(1), plain1);

    let master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720\nmedia.m3u8\n";
    let media = "#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\n#EXTINF:4.0,\nseg0.ts\n#EXTINF:4.0,\nseg1.ts\n#EXT-X-ENDLIST\n";

    let (base, _srv) = start_test_server(vec![
        ("/master.m3u8".into(), "application/vnd.apple.mpegurl".into(), master.as_bytes().to_vec()),
        ("/media.m3u8".into(), "application/vnd.apple.mpegurl".into(), media.as_bytes().to_vec()),
        ("/key.bin".into(), "application/octet-stream".into(), key.to_vec()),
        ("/seg0.ts".into(), "video/mp2t".into(), enc0),
        ("/seg1.ts".into(), "video/mp2t".into(), enc1),
    ]);

    let url = format!("{base}/master.m3u8");
    let probed = probe::probe_url(&url, Some("Test HLS"), None, None, None, false).unwrap();
    assert_eq!(probed.engine, "native");
    assert_eq!(probed.items.len(), 1);
    assert_eq!(probed.items[0].variants.len(), 1);
    assert!(probed.items[0].variants[0].label.contains("720p"));

    let out_dir = WorkDir::create(None).unwrap();
    let plan = DownloadPlan {
        url,
        probe_id: Some(probed.probe_id),
        variant_id: Some(probed.items[0].variants[0].id.clone()),
        audio_id: None,
        output_format: None,
        title: "Test HLS".into(),
        referer: None,
        cookies: None,
        user_agent: None,
        output_dir: out_dir.path().to_path_buf(),
        force_ytdlp: false,
        subtitles: Vec::new(),
        staging_dir: None,
    };
    let ctl = JobControl::new();
    let sink = ProgressSink {
        downloaded: Arc::new(AtomicU64::new(0)),
        total: Arc::new(AtomicU64::new(0)),
        recorded_ms: Arc::new(AtomicU64::new(0)),
        stage: Arc::new(Mutex::new(String::new())),
        on_tick: Arc::new(|| {}),
    };
    let outcome = execute_plan(&plan, &ctl, &sink).unwrap();
    assert!(outcome.output_path.is_file());
    // If FFmpeg isn't installed (or raw .ts kept), decrypted bytes match exactly; if FFmpeg ran on synthetic bytes it falls back to .ts.
    let saved = fs::read(&outcome.output_path).unwrap();
    let mut expected = Vec::new();
    expected.extend_from_slice(plain0);
    expected.extend_from_slice(plain1);
    assert_eq!(saved, expected);
}

#[test]
fn sniffs_mp4_and_webm_magic_bytes() {
    assert_eq!(sniff_direct_ext(b"\x00\x00\x00\x18ftypisom"), Some("mp4"));
    assert_eq!(sniff_direct_ext(b"\x1a\x45\xdf\xa3\x01\x00webm"), Some("webm"));
    assert_eq!(sniff_direct_ext(b"\x1a\x45\xdf\xa3\x01\x00matroska"), Some("mkv"));
    assert_eq!(sniff_direct_ext(b"<html>nope"), None);
}

#[test]
fn pause_and_resume_reuses_partial_direct_file() {
    let payload = vec![b'Z'; 1024];
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let p_clone = payload.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let data = p_clone.clone();
            std::thread::spawn(move || {
                let mut reader = BufReader::new(&stream);
                let mut headers = String::new();
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                        break;
                    }
                    headers.push_str(&line);
                }
                let range_start = headers
                    .lines()
                    .find_map(|l| l.to_ascii_lowercase().strip_prefix("range: bytes=").map(|s| s.to_string()))
                    .and_then(|s| s.split('-').next()?.trim().parse::<usize>().ok());
                let mut s = stream;
                if let Some(start) = range_start {
                    let end = data.len() - 1;
                    let body = &data[start..];
                    let resp = format!(
                        "HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nContent-Range: bytes {start}-{end}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        data.len(),
                        body.len()
                    );
                    let _ = s.write_all(resp.as_bytes());
                    let _ = s.write_all(body);
                } else {
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        data.len()
                    );
                    let _ = s.write_all(resp.as_bytes());
                    let _ = s.write_all(&data);
                }
            });
        }
    });

    let staging = WorkDir::create(None).unwrap();
    let out_dir = WorkDir::create(None).unwrap();
    // Pre-seed 400 bytes in video.part as if paused mid-download.
    fs::write(staging.path().join("video.part"), &payload[..400]).unwrap();
    let url = format!("http://{addr}/clip.bin");
    let sig = format!("{url}|||");
    fs::write(staging.path().join("sig.txt"), sig).unwrap();
    let client = Client::new("test").unwrap();
    let ctl = JobControl::new();
    let sink = ProgressSink {
        downloaded: Arc::new(AtomicU64::new(0)),
        total: Arc::new(AtomicU64::new(0)),
        recorded_ms: Arc::new(AtomicU64::new(0)),
        stage: Arc::new(Mutex::new(String::new())),
        on_tick: Arc::new(|| {}),
    };
    let dest = out_dir.path().join("track0.part");
    let hfn = |_: &str| Vec::new();
    let out = download_file(&client, &hfn, &url, staging.path(), &dest, "bin", &ctl, &sink).unwrap();
    assert_eq!(fs::read(&out.path).unwrap(), payload);
    assert_eq!(sink.downloaded.load(Ordering::Relaxed), payload.len() as u64);
}
