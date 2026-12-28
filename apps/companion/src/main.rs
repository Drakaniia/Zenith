//! Zenith Firefox Native Messaging companion (`zenith-helper`).
//! Protocol: 4-byte little-endian unsigned length prefix followed by UTF-8 JSON on stdin/stdout.
//! Supports both stateless `sendNativeMessage` and persistent `connectNative` / `Subprocess`
//! streams with `req_id` correlation and real-time `job_update` push events.

mod media;
mod torrents;

use std::io::{self, Read, Write};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use media::engine::DownloadPlan;
use media::jobs::{JobManager, JobMeta, JobSnapshot};
use media::probe::{self, UrlProbeResult};
use media::subtitles::SubtitleInput;
use media::tools;

const MAX_MSG_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, Deserialize)]
struct Envelope {
    #[serde(default)]
    req_id: Option<String>,
    #[serde(flatten)]
    req: Request,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
enum Request {
    Ping,
    Subscribe,
    InstallMediaTools,
    ProbeMedia {
        url: String,
        #[serde(default)]
        referer: Option<String>,
    },
    ProbeUrl {
        url: String,
        #[serde(default)]
        title: Option<String>,
        #[serde(default)]
        referer: Option<String>,
        #[serde(default)]
        cookies: Option<String>,
        #[serde(default)]
        user_agent: Option<String>,
        #[serde(default)]
        prefer_ytdlp: bool,
    },
    StartDownload {
        url: String,
        #[serde(default)]
        probe_id: Option<String>,
        #[serde(default)]
        variant_id: Option<String>,
        #[serde(default)]
        audio_id: Option<String>,
        #[serde(default)]
        output_format: Option<String>,
        #[serde(default)]
        title: Option<String>,
        #[serde(default)]
        quality_label: Option<String>,
        #[serde(default)]
        referer: Option<String>,
        #[serde(default)]
        cookies: Option<String>,
        #[serde(default)]
        user_agent: Option<String>,
        #[serde(default)]
        output_dir: Option<String>,
        #[serde(default)]
        force_ytdlp: bool,
        #[serde(default)]
        is_live: bool,
        #[serde(default)]
        subtitles: Vec<SubtitleInput>,
        #[serde(default)]
        thumbnail: Option<String>,
        #[serde(default)]
        duration: Option<f64>,
        #[serde(default)]
        ext: Option<String>,
        #[serde(default)]
        width: Option<u32>,
        #[serde(default)]
        height: Option<u32>,
    },
    SetConfig {
        #[serde(default)]
        max_concurrent: Option<usize>,
        #[serde(default)]
        download_dir: Option<String>,
    },
    ListJobs,
    PauseJob {
        id: String,
    },
    ResumeJob {
        id: String,
    },
    CancelJob {
        id: String,
    },
    StopRecording {
        id: String,
    },
    RetryJob {
        id: String,
    },
    RemoveJob {
        id: String,
    },
    DeleteJobFile {
        id: String,
    },
    PauseAll,
    ResumeAll,
    ClearCompleted,
    OpenPath {
        #[serde(default)]
        path: Option<String>,
        #[serde(default)]
        reveal: bool,
    },
    DownloadFile {
        url: String,
        #[serde(default)]
        referer: Option<String>,
        #[serde(default)]
        filename: Option<String>,
        #[serde(default)]
        output_dir: Option<String>,
    },
    DownloadVideo {
        url: String,
        #[serde(default)]
        referer: Option<String>,
        #[serde(default)]
        output_dir: Option<String>,
    },
}

#[derive(Debug, Default, Serialize)]
struct Response {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    req_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    event: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    yt_dlp: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ffmpeg: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    download_dir: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    probe: Option<media::ProbeReport>,
    #[serde(skip_serializing_if = "Option::is_none")]
    probe_result: Option<UrlProbeResult>,
    #[serde(skip_serializing_if = "Option::is_none")]
    job: Option<JobSnapshot>,
    #[serde(skip_serializing_if = "Option::is_none")]
    jobs: Option<Vec<JobSnapshot>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

fn err_resp(msg: impl Into<String>) -> Response {
    Response { ok: false, error: Some(msg.into()), ..Default::default() }
}

fn read_frame<R: Read>(reader: &mut R) -> io::Result<Option<Vec<u8>>> {
    read_frame_limit(reader, MAX_MSG_BYTES)
}

fn read_frame_limit<R: Read>(reader: &mut R, limit: usize) -> io::Result<Option<Vec<u8>>> {
    let mut len_buf = [0u8; 4];
    match reader.read_exact(&mut len_buf) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e),
    }
    let len = u32::from_le_bytes(len_buf) as usize;
    if len == 0 || len > limit {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "invalid message length"));
    }
    let mut body = vec![0u8; len];
    reader.read_exact(&mut body)?;
    Ok(Some(body))
}

fn write_frame<W: Write>(writer: &mut W, payload: &[u8]) -> io::Result<()> {
    let len = u32::try_from(payload.len())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "response too large"))?;
    writer.write_all(&len.to_le_bytes())?;
    writer.write_all(payload)?;
    writer.flush()
}

fn default_download_dir() -> PathBuf {
    std::env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("Downloads")
}

fn default_state_dir() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .map(|d| d.join("Zenith"))
}

fn is_http_url(url: &str) -> bool {
    url.starts_with("http://") || url.starts_with("https://")
}

fn handle(req: Request, jobs: &Arc<JobManager>, default_dir: &Arc<Mutex<PathBuf>>) -> Response {
    let active_dir = || default_dir.lock().map(|g| g.clone()).unwrap_or_else(|_| default_download_dir());
    match req {
        Request::Ping => Response {
            ok: true,
            version: Some(env!("CARGO_PKG_VERSION")),
            yt_dlp: Some(tools::find_ytdlp().is_some()),
            ffmpeg: Some(tools::find_ffmpeg().is_some()),
            download_dir: Some(active_dir().display().to_string()),
            jobs: Some(jobs.list()),
            ..Default::default()
        },
        Request::Subscribe => Response {
            ok: true,
            yt_dlp: Some(tools::find_ytdlp().is_some()),
            ffmpeg: Some(tools::find_ffmpeg().is_some()),
            download_dir: Some(active_dir().display().to_string()),
            jobs: Some(jobs.list()),
            ..Default::default()
        },
        Request::InstallMediaTools => match tools::install_media_tools(&|_| {}) {
            Ok((yt_dlp, ffmpeg)) => Response {
                ok: true,
                yt_dlp: Some(yt_dlp),
                ffmpeg: Some(ffmpeg),
                ..Default::default()
            },
            Err(e) => err_resp(e),
        },
        Request::SetConfig { max_concurrent, download_dir } => {
            if let Some(n) = max_concurrent {
                jobs.set_max_concurrent(n);
            }
            if let Some(raw) = download_dir {
                let next = if raw.trim().is_empty() { default_download_dir() } else { PathBuf::from(raw.trim()) };
                if let Ok(mut g) = default_dir.lock() {
                    *g = next;
                }
            }
            Response {
                ok: true,
                download_dir: Some(active_dir().display().to_string()),
                ..Default::default()
            }
        }
        Request::ProbeMedia { url, referer } => {
            if !is_http_url(&url) {
                return err_resp("Only http:// and https:// URLs are allowed");
            }
            match media::probe_manifest(&url, referer.as_deref()) {
                Ok(probe) => Response { ok: true, probe: Some(probe), ..Default::default() },
                Err(e) => err_resp(e),
            }
        }
        Request::ProbeUrl { url, title, referer, cookies, user_agent, prefer_ytdlp } => {
            if !is_http_url(&url) {
                return err_resp("Only http:// and https:// URLs are allowed");
            }
            match probe::probe_url(
                &url,
                title.as_deref(),
                referer.as_deref(),
                cookies.as_deref(),
                user_agent.as_deref(),
                prefer_ytdlp,
            ) {
                Ok(res) => Response { ok: true, probe_result: Some(res), ..Default::default() },
                Err(e) => err_resp(e),
            }
        }
        Request::StartDownload {
            url,
            probe_id,
            variant_id,
            audio_id,
            output_format,
            title,
            quality_label,
            referer,
            cookies,
            user_agent,
            output_dir,
            force_ytdlp,
            is_live,
            subtitles,
            thumbnail,
            duration,
            ext,
            width,
            height,
        } => {
            if !is_http_url(&url) {
                return err_resp("Only http:// and https:// URLs are allowed");
            }
            let dir = output_dir
                .filter(|s| !s.trim().is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(active_dir);
            let engine_label = if force_ytdlp || variant_id.as_deref().is_some_and(|v| v.starts_with("yt:")) {
                "ytdlp".to_string()
            } else {
                "native".to_string()
            };
            let plan = DownloadPlan {
                url,
                probe_id,
                variant_id,
                audio_id,
                output_format,
                title: title.unwrap_or_else(|| "Video".into()),
                referer,
                cookies,
                user_agent,
                output_dir: dir,
                force_ytdlp,
                subtitles,
                staging_dir: None,
            };
            let meta = JobMeta {
                quality: quality_label.unwrap_or_default(),
                engine: engine_label,
                is_live,
                thumbnail,
                duration,
                ext,
                width,
                height,
            };
            let snap = jobs.start(plan, meta);
            Response { ok: true, job: Some(snap), ..Default::default() }
        }
        Request::ListJobs => Response { ok: true, jobs: Some(jobs.list()), ..Default::default() },
        Request::PauseJob { id } => match jobs.pause(&id) {
            Ok(job) => Response { ok: true, job: Some(job), ..Default::default() },
            Err(e) => err_resp(e),
        },
        Request::ResumeJob { id } => match jobs.resume(&id) {
            Ok(job) => Response { ok: true, job: Some(job), ..Default::default() },
            Err(e) => err_resp(e),
        },
        Request::CancelJob { id } => match jobs.cancel(&id) {
            Ok(job) => Response { ok: true, job: Some(job), ..Default::default() },
            Err(e) => err_resp(e),
        },
        Request::StopRecording { id } => match jobs.stop_recording(&id) {
            Ok(job) => Response { ok: true, job: Some(job), ..Default::default() },
            Err(e) => err_resp(e),
        },
        Request::RetryJob { id } => match jobs.retry(&id) {
            Ok(job) => Response { ok: true, job: Some(job), ..Default::default() },
            Err(e) => err_resp(e),
        },
        Request::RemoveJob { id } => match jobs.remove(&id) {
            Ok(()) => Response { ok: true, jobs: Some(jobs.list()), ..Default::default() },
            Err(e) => err_resp(e),
        },
        Request::DeleteJobFile { id } => match jobs.delete_file(&id) {
            Ok(()) => Response { ok: true, jobs: Some(jobs.list()), ..Default::default() },
            Err(e) => err_resp(e),
        },
        Request::PauseAll => {
            jobs.pause_all();
            Response { ok: true, jobs: Some(jobs.list()), ..Default::default() }
        }
        Request::ResumeAll => {
            jobs.resume_all();
            Response { ok: true, jobs: Some(jobs.list()), ..Default::default() }
        }
        Request::ClearCompleted => {
            jobs.clear_completed();
            Response { ok: true, jobs: Some(jobs.list()), ..Default::default() }
        }
        Request::OpenPath { path, reveal } => {
            let res = match path.as_deref().filter(|s| !s.trim().is_empty()) {
                Some(p) => jobs.open_output(p, reveal),
                None => JobManager::open_dir(&active_dir()),
            };
            match res {
                Ok(()) => Response { ok: true, ..Default::default() },
                Err(e) => err_resp(e),
            }
        }
        Request::DownloadFile { url, referer, filename, output_dir } => {
            if !is_http_url(&url) {
                return err_resp("Only http:// and https:// URLs are allowed");
            }
            let dir = output_dir.map(PathBuf::from).unwrap_or_else(active_dir);
            let plan = DownloadPlan {
                url,
                probe_id: None,
                variant_id: None,
                audio_id: None,
                output_format: None,
                title: filename.unwrap_or_else(|| "download".into()),
                referer,
                cookies: None,
                user_agent: None,
                output_dir: dir,
                force_ytdlp: false,
                subtitles: Vec::new(),
                staging_dir: None,
            };
            let snap = jobs.start(plan, JobMeta { quality: "Direct".into(), engine: "native".into(), ..Default::default() });
            Response { ok: true, message: Some(format!("Started download {}", snap.id)), job: Some(snap), ..Default::default() }
        }
        Request::DownloadVideo { url, referer, output_dir } => {
            if !is_http_url(&url) {
                return err_resp("Only http:// and https:// URLs are allowed");
            }
            let dir = output_dir.map(PathBuf::from).unwrap_or_else(active_dir);
            let plan = DownloadPlan {
                url,
                probe_id: None,
                variant_id: None,
                audio_id: None,
                output_format: None,
                title: "Video".into(),
                referer,
                cookies: None,
                user_agent: None,
                output_dir: dir,
                force_ytdlp: true,
                subtitles: Vec::new(),
                staging_dir: None,
            };
            let snap = jobs.start(plan, JobMeta { quality: "Best".into(), engine: "ytdlp".into(), ..Default::default() });
            Response {
                ok: true,
                message: Some(format!("Started video download ({})", snap.id)),
                job: Some(snap),
                ..Default::default()
            }
        }
    }
}

fn send_json(writer: &Arc<Mutex<io::Stdout>>, resp: &Response) -> io::Result<()> {
    let bytes = serde_json::to_vec(resp).expect("serialize response");
    let mut guard = writer.lock().unwrap();
    write_frame(&mut *guard, &bytes)
}

fn main() -> io::Result<()> {
    if std::env::args().nth(1).as_deref() == Some("--torrents") {
        return torrents::run();
    }
    let stdin = io::stdin();
    let writer = Arc::new(Mutex::new(io::stdout()));
    let jobs = JobManager::load(default_state_dir());
    let default_dir = Arc::new(Mutex::new(default_download_dir()));
    let mut reader = stdin.lock();

    while let Some(frame) = read_frame(&mut reader)? {
        match serde_json::from_slice::<Envelope>(&frame) {
            Ok(env) => {
                let req_id = env.req_id;
                if matches!(env.req, Request::Subscribe) {
                    let push_writer = Arc::clone(&writer);
                    jobs.set_listener(Arc::new(move |job| {
                        let ev = Response {
                            ok: true,
                            event: Some("job_update"),
                            job: Some(job),
                            ..Default::default()
                        };
                        let _ = send_json(&push_writer, &ev);
                    }));
                }
                // Run probing and media-tool downloads on worker threads when req_id is present.
                if let (Some(rid), Request::InstallMediaTools) = (&req_id, &env.req) {
                    let rid = rid.clone();
                    let w = Arc::clone(&writer);
                    std::thread::spawn(move || {
                        let pw = Arc::clone(&w);
                        let resp = match tools::install_media_tools(&|msg| {
                            let ev = Response {
                                ok: true,
                                event: Some("tools_progress"),
                                message: Some(msg.to_string()),
                                ..Default::default()
                            };
                            let _ = send_json(&pw, &ev);
                        }) {
                            Ok((yt_dlp, ffmpeg)) => Response {
                                ok: true,
                                req_id: Some(rid),
                                yt_dlp: Some(yt_dlp),
                                ffmpeg: Some(ffmpeg),
                                ..Default::default()
                            },
                            Err(e) => Response {
                                ok: false,
                                req_id: Some(rid),
                                error: Some(e),
                                ..Default::default()
                            },
                        };
                        let _ = send_json(&w, &resp);
                    });
                } else if let (Some(rid), Request::ProbeUrl { .. }) = (&req_id, &env.req) {
                    let rid = rid.clone();
                    let w = Arc::clone(&writer);
                    let j = Arc::clone(&jobs);
                    let d = Arc::clone(&default_dir);
                    let req = env.req;
                    std::thread::spawn(move || {
                        let mut resp = handle(req, &j, &d);
                        resp.req_id = Some(rid);
                        let _ = send_json(&w, &resp);
                    });
                } else {
                    let mut resp = handle(env.req, &jobs, &default_dir);
                    resp.req_id = req_id;
                    send_json(&writer, &resp)?;
                }
            }
            Err(e) => {
                let resp = err_resp(format!("Invalid request: {e}"));
                send_json(&writer, &resp)?;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn test_dir() -> Arc<Mutex<PathBuf>> {
        Arc::new(Mutex::new(default_download_dir()))
    }

    #[test]
    fn roundtrip_native_messaging_frame() {
        let mut buf = Vec::new();
        let msg = br#"{"cmd":"ping"}"#;
        write_frame(&mut buf, msg).unwrap();
        assert_eq!(&buf[..4], &(msg.len() as u32).to_le_bytes());
        let decoded = read_frame(&mut Cursor::new(buf)).unwrap().unwrap();
        assert_eq!(decoded, msg);
    }

    #[test]
    fn rejects_non_http_download_url() {
        let jobs = JobManager::load(default_state_dir());
        let resp = handle(
            Request::DownloadVideo {
                url: "file:///C:/Windows/win.ini".into(),
                referer: None,
                output_dir: None,
            },
            &jobs,
            &test_dir(),
        );
        assert!(!resp.ok);
        assert!(resp.error.unwrap().contains("http://"));
    }

    #[test]
    fn envelope_parses_req_id_and_commands() {
        let env: Envelope = serde_json::from_str(
            r#"{"req_id":"r42","cmd":"probe_url","url":"https://example.com/v.m3u8","prefer_ytdlp":true}"#,
        )
        .unwrap();
        assert_eq!(env.req_id.as_deref(), Some("r42"));
        assert!(matches!(env.req, Request::ProbeUrl { prefer_ytdlp: true, .. }));
    }
}
