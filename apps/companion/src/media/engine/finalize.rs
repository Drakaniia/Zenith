use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};

use super::super::mp4;
use super::super::subtitles::{self, SavedSubtitle};
use super::super::tools;
use super::super::ytdlp::{AudioFormat, PROTECTED_MSG};
use super::{move_into_place, JobControl, ProgressSink, TrackOut};

fn finalize_sub_note(video_path: &Path, subs: &[SavedSubtitle], embedded: bool, base_note: String) -> String {
    if subs.is_empty() {
        return base_note;
    }
    let sub_note = if embedded {
        format!("Embedded {} subtitle track(s).", subs.len())
    } else {
        let count = subtitles::write_sidecars(video_path, subs);
        if count > 0 {
            format!("Saved {count} subtitle sidecar file(s).")
        } else {
            String::new()
        }
    };
    if base_note.is_empty() {
        sub_note
    } else if sub_note.is_empty() {
        base_note
    } else {
        format!("{base_note} {sub_note}")
    }
}

fn run_remux_mp4_with_subs(
    ff: &Path,
    main: &TrackOut,
    audio: Option<&TrackOut>,
    subs: &[SavedSubtitle],
    out: &Path,
    cancelled: &dyn Fn() -> bool,
) -> Result<bool, String> {
    let build_and_run = |with_subs: bool| -> Result<(), String> {
        let mut owned = Vec::<String>::new();
        let mut args: Vec<&OsStr> = Vec::new();
        args.extend(tools::ffmpeg_input(&main.path, &main.ext, main.mp4));
        if let Some(a) = audio {
            args.extend(tools::ffmpeg_input(&a.path, &a.ext, a.mp4));
        }
        if with_subs {
            let sub_base = if audio.is_some() { 2 } else { 1 };
            // Add subtitle inputs BEFORE map flags.
            for sub in subs {
                args.push(OsStr::new("-i"));
                args.push(sub.path.as_os_str());
            }
            if audio.is_some() {
                args.extend([OsStr::new("-map"), OsStr::new("0:v:0"), OsStr::new("-map"), OsStr::new("1:a:0")]);
            } else {
                args.extend([OsStr::new("-map"), OsStr::new("0:v?"), OsStr::new("-map"), OsStr::new("0:a?")]);
            }
            for (idx, sub) in subs.iter().enumerate() {
                owned.push(format!("{}:0", sub_base + idx));
                owned.push(format!("-metadata:s:s:{idx}"));
                owned.push(format!("language={}", sub.lang));
                if !sub.label.trim().is_empty() {
                    owned.push(format!("-metadata:s:s:{idx}"));
                    owned.push(format!("title={}", sub.label.trim()));
                }
                owned.push(format!("-disposition:s:{idx}"));
                owned.push(if sub.default { "default".into() } else { "0".into() });
            }
            let mut cursor = 0usize;
            for sub in subs {
                args.push(OsStr::new("-map"));
                args.push(OsStr::new(owned[cursor].as_str()));
                cursor += 1;
                args.push(OsStr::new(owned[cursor].as_str()));
                args.push(OsStr::new(owned[cursor + 1].as_str()));
                cursor += 2;
                if !sub.label.trim().is_empty() {
                    args.push(OsStr::new(owned[cursor].as_str()));
                    args.push(OsStr::new(owned[cursor + 1].as_str()));
                    cursor += 2;
                }
                args.push(OsStr::new(owned[cursor].as_str()));
                args.push(OsStr::new(owned[cursor + 1].as_str()));
                cursor += 2;
            }
            args.extend([
                OsStr::new("-c:v"), OsStr::new("copy"),
                OsStr::new("-c:a"), OsStr::new("copy"),
                OsStr::new("-c:s"), OsStr::new("mov_text"),
                OsStr::new("-movflags"), OsStr::new("+faststart"),
                out.as_os_str(),
            ]);
        } else {
            if audio.is_some() {
                args.extend([OsStr::new("-map"), OsStr::new("0:v:0"), OsStr::new("-map"), OsStr::new("1:a:0")]);
            } else {
                args.extend([OsStr::new("-map"), OsStr::new("0:v?"), OsStr::new("-map"), OsStr::new("0:a?")]);
            }
            args.extend([
                OsStr::new("-c"), OsStr::new("copy"),
                OsStr::new("-movflags"), OsStr::new("+faststart"),
                out.as_os_str(),
            ]);
        }
        tools::run_ffmpeg(ff, &args, cancelled)
    };
    if !subs.is_empty() && build_and_run(true).is_ok() {
        return Ok(true);
    }
    let _ = fs::remove_file(out);
    build_and_run(false)?;
    Ok(false)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn finalize_outputs(
    work: &Path,
    dir: &Path,
    stem: &str,
    outputs: Vec<TrackOut>,
    subs: &[SavedSubtitle],
    audio_fmt: Option<AudioFormat>,
    source_is_audio: bool,
    ffmpeg: Option<&Path>,
    ctl: &JobControl,
    sink: &ProgressSink,
) -> Result<(PathBuf, String), String> {
    let main = outputs.first().ok_or_else(|| "Nothing was downloaded".to_string())?;
    let cancelled = || ctl.is_halted();

    if let Some(fmt) = audio_fmt {
        let ext = fmt.ext();
        let matches_native = source_is_audio
            && match fmt {
                AudioFormat::M4a => main.ext == "m4a" || (main.mp4 && matches!(main.ext.as_str(), "mp4" | "m4a" | "aac")),
                AudioFormat::Opus => main.ext == "opus",
                AudioFormat::Mp3 => main.ext == "mp3",
            };
        if matches_native {
            let p = move_into_place(&main.path, dir, stem, ext)?;
            return Ok((p, String::new()));
        }
        if let Some(ff) = ffmpeg {
            sink.set_stage(&format!("Extracting {} audio...", ext.to_ascii_uppercase()));
            let out = work.join(format!("audio.{ext}"));
            let run_ext = |codec: &[&str]| -> Result<(), String> {
                let mut args = tools::ffmpeg_input(&main.path, &main.ext, main.mp4);
                args.push(OsStr::new("-vn"));
                for a in codec {
                    args.push(OsStr::new(a));
                }
                args.push(out.as_os_str());
                tools::run_ffmpeg(ff, &args, &cancelled)
            };
            let res = match fmt {
                AudioFormat::M4a => run_ext(&["-c:a", "copy", "-movflags", "+faststart"])
                    .or_else(|_| run_ext(&["-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"])),
                AudioFormat::Opus => run_ext(&["-c:a", "libopus", "-b:a", "128k"]),
                AudioFormat::Mp3 => run_ext(&["-c:a", "libmp3lame", "-q:a", "2"]),
            };
            res?;
            let p = move_into_place(&out, dir, stem, ext)?;
            return Ok((p, String::new()));
        }
        if source_is_audio {
            let native_ext = if main.mp4 { "m4a" } else { main.ext.as_str() };
            let p = move_into_place(&main.path, dir, stem, native_ext)?;
            return Ok((p, format!("Saved as .{native_ext} (install FFmpeg to convert to .{ext}).")));
        }
        return Err("Audio extraction requires FFmpeg (add ffmpeg.exe to PATH or Zenith tools folder).".into());
    }

    if let Some(audio) = outputs.get(1) {
        sink.set_stage("Merging audio and video...");
        let is_webm = |e: &str| matches!(e, "webm" | "weba" | "opus" | "ogg");
        // Try FFmpeg mov_text embed directly when subtitles are requested for MP4.
        if !subs.is_empty() && !is_webm(&main.ext) && !is_webm(&audio.ext) {
            if let Some(ff) = ffmpeg {
                let merged = work.join("merged.mp4");
                if let Ok(embedded) = run_remux_mp4_with_subs(ff, main, Some(audio), subs, &merged, &cancelled) {
                    let p = move_into_place(&merged, dir, stem, "mp4")?;
                    let note = finalize_sub_note(&p, subs, embedded, String::new());
                    return Ok((p, note));
                }
            }
        }
        if main.mp4 && audio.mp4 {
            let merged = work.join("merged.mp4");
            match mp4::merge(&main.path, &audio.path, &merged, &cancelled) {
                Ok(()) => {
                    let p = move_into_place(&merged, dir, stem, "mp4")?;
                    let note = finalize_sub_note(&p, subs, false, String::new());
                    return Ok((p, note));
                }
                Err(e) if e.contains("DRM") => return Err(PROTECTED_MSG.into()),
                Err(_) if cancelled() => return Err(ctl.halt_reason().into()),
                Err(_) => {}
            }
        }
        if let Some(ff) = ffmpeg {
            let ext = if is_webm(&main.ext) && is_webm(&audio.ext) {
                "webm"
            } else if is_webm(&main.ext) || is_webm(&audio.ext) {
                "mkv"
            } else {
                "mp4"
            };
            let merged = work.join(format!("merged.{ext}"));
            let res = if ext == "mp4" {
                run_remux_mp4_with_subs(ff, main, Some(audio), subs, &merged, &cancelled)
            } else {
                let mut args = tools::ffmpeg_input(&main.path, &main.ext, main.mp4);
                args.extend(tools::ffmpeg_input(&audio.path, &audio.ext, audio.mp4));
                args.extend([
                    OsStr::new("-map"), OsStr::new("0:v:0"),
                    OsStr::new("-map"), OsStr::new("1:a:0"),
                    OsStr::new("-c"), OsStr::new("copy"),
                    merged.as_os_str(),
                ]);
                tools::run_ffmpeg(ff, &args, &cancelled).map(|()| false)
            };
            if let Ok(embedded) = res {
                let p = move_into_place(&merged, dir, stem, ext)?;
                let note = finalize_sub_note(&p, subs, embedded, String::new());
                return Ok((p, note));
            }
        }
        // Fallback: save both video and audio separately so user never loses downloaded data.
        let v = move_into_place(&main.path, dir, stem, &main.ext)?;
        let a_ext = if audio.mp4 { "m4a" } else { audio.ext.as_str() };
        let _ = move_into_place(&audio.path, dir, &format!("{stem} (audio)"), a_ext);
        let note = finalize_sub_note(&v, subs, false, "Saved video and audio as separate files (install FFmpeg to mux).".into());
        return Ok((v, note));
    }

    if main.ext == "ts" && !main.mp4 {
        if let Some(ff) = ffmpeg {
            sink.set_stage("Converting to MP4...");
            let out = work.join("converted.mp4");
            if let Ok(embedded) = run_remux_mp4_with_subs(ff, main, None, subs, &out, &cancelled) {
                let p = move_into_place(&out, dir, stem, "mp4")?;
                let note = finalize_sub_note(&p, subs, embedded, String::new());
                return Ok((p, note));
            }
        }
    }

    if !subs.is_empty() && matches!(main.ext.as_str(), "mp4" | "m4v" | "mov" | "mkv") {
        if let Some(ff) = ffmpeg {
            sink.set_stage("Embedding subtitles...");
            let out = work.join("with_subs.mp4");
            if let Ok(true) = run_remux_mp4_with_subs(ff, main, None, subs, &out, &cancelled) {
                let p = move_into_place(&out, dir, stem, "mp4")?;
                let note = finalize_sub_note(&p, subs, true, String::new());
                return Ok((p, note));
            }
        }
    }

    let p = move_into_place(&main.path, dir, stem, &main.ext)?;
    let note = finalize_sub_note(&p, subs, false, String::new());
    Ok((p, note))
}
