//! Universal MediaSource (`SourceBuffer.appendBuffer`) capture for unencrypted `blob:` streams
//! that have neither a sniffable manifest nor a `yt-dlp` extractor.
//!
//! Idle tabs keep only each `SourceBuffer`'s MIME type and tiny init segment (<= 512 KiB).
//! Actual media chunks flow to the browser process only while a user-initiated capture job is
//! active, and any EME (`mediaKeys`) or MP4 Common Encryption (`pssh`/`encv`) aborts immediately.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::{mpsc, Arc, LazyLock, Mutex};
use std::time::Duration;

use cef::*;

use super::job::output::finish_captured_tracks;
use super::job::{self, AudioFormat, Control, Halt, Output, Progress, CANCEL, PROTECTED, STOP};
use super::{mime_for, mp4, sanitize_stem, tools};
use crate::app::runtime::post_ui;
use crate::host::cef_app::cef_str;
use crate::host::tab::TabShared;
use crate::host::with_host;

pub const MSE_META_MSG: &str = "zenith_mse_meta";
pub const MSE_CHUNK_MSG: &str = "zenith_mse_chunk";
pub const MSE_ENDED_MSG: &str = "zenith_mse_ended";
pub const MSE_CTRL_MSG: &str = "zenith_mse_ctrl";

/// Evaluated in `RenderProcessHandler::on_context_created` before page scripts run.
/// Returns a private installer function invoked with native V8 callbacks; nothing is exposed on `window`.
pub const MSE_HOOK_SCRIPT: &str = r#"(function(sendMeta, sendChunk, sendEnded, registerCtrl) {
  try {
    const MAX_INIT = 512 * 1024;
    const MAX_CHUNK = 16 * 1024 * 1024;
    const buffers = new WeakMap();
    const list = [];
    let drm = false;
    let captureId = 0;

    const toBuf = (data) => {
      if (!data) return null;
      if (data instanceof ArrayBuffer) return data.slice(0);
      if (ArrayBuffer.isView(data)) {
        return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
      }
      return null;
    };

    const markDrm = () => {
      if (drm) return;
      drm = true;
      captureId = 0;
      try { sendMeta('', true, true); } catch {}
    };

    if (typeof HTMLMediaElement !== 'undefined' && HTMLMediaElement.prototype.setMediaKeys) {
      const origSetKeys = HTMLMediaElement.prototype.setMediaKeys;
      HTMLMediaElement.prototype.setMediaKeys = function(keys) {
        if (keys) markDrm();
        return origSetKeys.apply(this, arguments);
      };
    }

    const hookSource = (Ctor) => {
      if (!Ctor || !Ctor.prototype || !Ctor.prototype.addSourceBuffer) return;
      const origAdd = Ctor.prototype.addSourceBuffer;
      Ctor.prototype.addSourceBuffer = function(mime) {
        const sb = origAdd.apply(this, arguments);
        try {
          const m = String(mime || '').slice(0, 128);
          const isVideo = !/^audio\//i.test(m);
          const entry = { mime: m, isVideo, init: null, initSentFor: 0 };
          buffers.set(sb, entry);
          if (list.length < 8) list.push(entry);
          sendMeta(m, isVideo, drm);
        } catch {}
        return sb;
      };
    };

    hookSource(globalThis.MediaSource);
    hookSource(globalThis.ManagedMediaSource);

    if (typeof SourceBuffer !== 'undefined' && SourceBuffer.prototype.appendBuffer) {
      const origAppend = SourceBuffer.prototype.appendBuffer;
      SourceBuffer.prototype.appendBuffer = function(data) {
        try {
          const entry = buffers.get(this);
          if (entry && !drm) {
            const buf = toBuf(data);
            if (buf && buf.byteLength > 0 && buf.byteLength <= MAX_CHUNK) {
              const first = !entry.init && buf.byteLength <= MAX_INIT;
              if (first) entry.init = buf;
              if (captureId > 0) {
                if (entry.init && entry.initSentFor !== captureId) {
                  entry.initSentFor = captureId;
                  sendChunk(captureId, entry.isVideo, entry.mime, entry.init);
                  if (first) return origAppend.apply(this, arguments);
                }
                sendChunk(captureId, entry.isVideo, entry.mime, buf);
              }
            }
          }
        } catch {}
        return origAppend.apply(this, arguments);
      };
    }

    const watchEnded = (cid) => {
      try {
        for (const v of document.querySelectorAll('video')) {
          if (v.mediaKeys) { markDrm(); return; }
          v.addEventListener('ended', () => {
            if (captureId === cid) {
              captureId = 0;
              try { sendEnded(cid); } catch {}
            }
          }, { once: true });
        }
      } catch {}
    };

    registerCtrl((action, cid) => {
      if (action === 'start') {
        for (const v of document.querySelectorAll('video')) {
          if (v.mediaKeys) { markDrm(); return; }
        }
        if (drm) return;
        captureId = cid;
        for (const entry of list) {
          if (entry.init && entry.initSentFor !== cid) {
            entry.initSentFor = cid;
            try { sendChunk(cid, entry.isVideo, entry.mime, entry.init); } catch {}
          }
        }
        watchEnded(cid);
      } else if (action === 'stop') {
        if (!cid || captureId === cid) captureId = 0;
      }
    });
  } catch {}
})"#;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct MseInfo {
    pub video_mime: Option<String>,
    pub audio_mime: Option<String>,
}

impl MseInfo {
    pub fn ext(&self) -> &'static str {
        let m = self.video_mime.as_deref().or(self.audio_mime.as_deref()).unwrap_or("");
        ext_from_mime(m, self.video_mime.is_none())
    }

    pub fn audio_only(&self) -> bool {
        self.video_mime.is_none() && self.audio_mime.is_some()
    }
}

pub(crate) fn ext_from_mime(mime: &str, audio: bool) -> &'static str {
    let m = mime.to_ascii_lowercase();
    if m.contains("webm") {
        if audio { "weba" } else { "webm" }
    } else if audio {
        "m4a"
    } else {
        "mp4"
    }
}

enum Packet {
    Chunk { is_video: bool, mime: String, data: Vec<u8> },
    Ended,
}

static NEXT_CAPTURE: AtomicI32 = AtomicI32::new(1);
static CAPTURES: LazyLock<Mutex<HashMap<i32, mpsc::Sender<Packet>>>> = LazyLock::new(Mutex::default);

/// Handles `MSE_META_MSG`, `MSE_CHUNK_MSG`, and `MSE_ENDED_MSG` on the browser UI thread.
pub fn handle_process_message(shared: &Arc<TabShared>, msg: &ProcessMessage) -> bool {
    let name = cef_str(msg.name());
    let Some(args) = msg.argument_list() else {
        return false;
    };
    match name.as_str() {
        MSE_META_MSG => {
            let mime = cef_str(args.string(0));
            let is_video = args.bool(1) != 0;
            let drm = args.bool(2) != 0;
            let page = {
                let u = shared.url();
                if u.is_empty() { shared.nav_uri() } else { u }
            };
            let title = shared.title();
            let changed = shared
                .media
                .lock()
                .map(|mut m| m.note_mse(&mime, is_video, drm, &page, &title))
                .unwrap_or(false);
            if changed {
                super::sniff::notify(shared);
            }
            true
        }
        MSE_CHUNK_MSG => {
            let capture_id = args.int(0);
            let is_video = args.bool(1) != 0;
            let mime = cef_str(args.string(2));
            let Some(bin) = args.binary(3) else { return true };
            let len = bin.size();
            if len == 0 || len > 16 << 20 {
                return true;
            }
            let ptr = bin.raw_data();
            if ptr.is_null() {
                return true;
            }
            let data = unsafe { std::slice::from_raw_parts(ptr.cast::<u8>(), len) }.to_vec();
            if let Ok(map) = CAPTURES.lock() {
                if let Some(tx) = map.get(&capture_id) {
                    let _ = tx.send(Packet::Chunk { is_video, mime, data });
                }
            }
            true
        }
        MSE_ENDED_MSG => {
            let capture_id = args.int(0);
            if let Ok(map) = CAPTURES.lock() {
                if let Some(tx) = map.get(&capture_id) {
                    let _ = tx.send(Packet::Ended);
                }
            }
            true
        }
        _ => false,
    }
}

fn broadcast_ctrl(tab_id: String, action: &'static str, capture_id: i32) {
    let _ = post_ui(move || {
        let browser = with_host(|h| h.tabs.get(&tab_id).and_then(|t| t.browser.clone())).flatten();
        let Some(browser) = browser else { return };
        let mut ids = CefStringList::new();
        browser.frame_identifiers(Some(&mut ids));
        for fid in ids {
            if let Some(frame) = browser.frame_by_identifier(Some(&CefString::from(fid.as_str()))) {
                if let Some(mut msg) = process_message_create(Some(&CefString::from(MSE_CTRL_MSG))) {
                    if let Some(args) = msg.argument_list() {
                        args.set_string(0, Some(&CefString::from(action)));
                        args.set_int(1, capture_id);
                    }
                    frame.send_process_message(ProcessId::RENDERER, Some(&mut msg));
                }
            }
        }
    });
}

/// Starts an MSE live capture job for `tab_id` that records into Downloads until stopped or ended.
pub fn start_capture(
    tab_id: &str,
    title: &str,
    page_url: &str,
    info: MseInfo,
    audio_format: Option<AudioFormat>,
) -> Result<i64, String> {
    if audio_format.is_some() && !info.audio_only() && tools::find_ffmpeg().is_none() {
        return Err(format!("Audio extraction needs FFmpeg. {}", tools::Tool::Ffmpeg.unavailable()));
    }
    let capture_id = NEXT_CAPTURE.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = mpsc::channel::<Packet>();
    CAPTURES.lock().map_err(|_| "mse capture unavailable")?.insert(capture_id, tx);

    let dir = job::download_dir();
    let stem = sanitize_stem(if title.trim().is_empty() { "stream" } else { title });
    let ext = audio_format.map(|f| f.ext()).unwrap_or_else(|| info.ext());
    let provisional = dir.join(format!("{stem}.{ext}"));
    let mime = mime_for(ext, audio_format.is_some() || info.audio_only());
    let tab_owned = tab_id.to_string();
    let tab_for_worker = tab_owned.clone();

    let res = job::start_external(
        tab_owned,
        page_url.to_string(),
        provisional,
        mime,
        true,
        move |control: Arc<Control>, progress: Arc<Progress>| {
            let outcome = run_capture(
                capture_id,
                &tab_for_worker,
                &dir,
                &stem,
                info,
                audio_format,
                rx,
                &control,
                &progress,
            );
            broadcast_ctrl(tab_for_worker, "stop", capture_id);
            if let Ok(mut map) = CAPTURES.lock() {
                map.remove(&capture_id);
            }
            outcome
        },
    );
    match res {
        Ok(id) => {
            broadcast_ctrl(tab_id.to_string(), "start", capture_id);
            Ok(id)
        }
        Err(e) => {
            if let Ok(mut map) = CAPTURES.lock() {
                map.remove(&capture_id);
            }
            Err(e)
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn run_capture(
    capture_id: i32,
    _tab_id: &str,
    dir: &PathBuf,
    stem: &str,
    info: MseInfo,
    audio_format: Option<AudioFormat>,
    rx: mpsc::Receiver<Packet>,
    control: &Control,
    progress: &Progress,
) -> Result<Output, Halt> {
    let work = crate::host::paths().local.join("media-tmp").join(format!("mse-{capture_id}"));
    let _ = fs::create_dir_all(&work);
    let v_path = work.join("track0.part");
    let a_path = work.join("track1.part");
    let mut v_file: Option<File> = None;
    let mut a_file: Option<File> = None;
    let mut v_bytes = 0u64;
    let mut a_bytes = 0u64;
    let mut v_ext = info.video_mime.as_deref().map(|m| ext_from_mime(m, false)).unwrap_or("mp4").to_string();
    let mut a_ext = info.audio_mime.as_deref().map(|m| ext_from_mime(m, true)).unwrap_or("m4a").to_string();
    let mut v_mp4 = v_ext == "mp4";
    let mut a_mp4 = a_ext == "m4a";

    progress.set_stage("Capturing playing stream… (play or seek to start, then Stop)");

    let finish_result = loop {
        match control.get() {
            CANCEL => break Err(Halt::Canceled),
            STOP => break Ok(()),
            _ => {}
        }
        match rx.recv_timeout(Duration::from_millis(120)) {
            Ok(Packet::Ended) => break Ok(()),
            Ok(Packet::Chunk { is_video, mime, data }) => {
                if is_video {
                    if v_bytes == 0 {
                        if mp4::is_protected(&data) {
                            break Err(Halt::Failed(PROTECTED.into()));
                        }
                        v_ext = ext_from_mime(&mime, false).to_string();
                        v_mp4 = v_ext == "mp4" || mp4::looks_like_mp4(&data);
                        progress.set_stage("Capturing stream…");
                    }
                    let f = match v_file.as_mut() {
                        Some(f) => f,
                        None => match File::create(&v_path) {
                            Ok(f) => v_file.insert(f),
                            Err(e) => break Err(Halt::Failed(format!("Could not write capture: {e}"))),
                        },
                    };
                    if let Err(e) = f.write_all(&data) {
                        break Err(Halt::Failed(format!("Could not write capture: {e}")));
                    }
                    v_bytes += data.len() as u64;
                    progress.tracks[0].bytes.store(v_bytes, Ordering::Relaxed);
                } else {
                    if a_bytes == 0 {
                        if mp4::is_protected(&data) {
                            break Err(Halt::Failed(PROTECTED.into()));
                        }
                        a_ext = ext_from_mime(&mime, true).to_string();
                        a_mp4 = a_ext == "m4a" || mp4::looks_like_mp4(&data);
                        if v_bytes == 0 {
                            progress.set_stage("Capturing stream…");
                        }
                    }
                    let f = match a_file.as_mut() {
                        Some(f) => f,
                        None => match File::create(&a_path) {
                            Ok(f) => a_file.insert(f),
                            Err(e) => break Err(Halt::Failed(format!("Could not write capture: {e}"))),
                        },
                    };
                    if let Err(e) = f.write_all(&data) {
                        break Err(Halt::Failed(format!("Could not write capture: {e}")));
                    }
                    a_bytes += data.len() as u64;
                    progress.tracks[1].bytes.store(a_bytes, Ordering::Relaxed);
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break Ok(()),
        }
    };

    drop(v_file);
    drop(a_file);

    let result = finish_result.and_then(|()| {
        if v_bytes == 0 && a_bytes == 0 {
            return Err(Halt::Failed("No stream data was captured. Play the video while capturing, then stop.".into()));
        }
        let cancelled = || control.get() == CANCEL;
        let ffmpeg = tools::find_ffmpeg();
        let (main, audio, source_is_audio) = if v_bytes > 0 {
            let main = (v_path.clone(), v_ext, v_mp4);
            let aud = (a_bytes > 0).then(|| (a_path.clone(), a_ext, a_mp4));
            (main, aud, false)
        } else {
            ((a_path.clone(), a_ext, a_mp4), None, true)
        };
        finish_captured_tracks(
            &work,
            dir,
            stem,
            main,
            audio,
            audio_format,
            source_is_audio,
            ffmpeg.as_deref(),
            progress,
            &cancelled,
        )
    });

    let _ = fs::remove_dir_all(&work);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_expected_container_extension_for_mse_mimes() {
        assert_eq!(ext_from_mime("video/mp4; codecs=\"avc1.640028\"", false), "mp4");
        assert_eq!(ext_from_mime("audio/mp4; codecs=\"mp4a.40.2\"", true), "m4a");
        assert_eq!(ext_from_mime("video/webm; codecs=\"vp09.00.10.08\"", false), "webm");
        assert_eq!(ext_from_mime("audio/webm; codecs=\"opus\"", true), "weba");
    }
}
