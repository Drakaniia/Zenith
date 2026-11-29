//! All network and disk I/O runs on the delivery worker. The only published object is a whole
//! verified tool directory. A process death can at worst leave an unpublished sibling `.part`.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, Write};
use std::os::windows::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use super::pins::{self, Manifest};
use super::{Delivery, State, Tool};
use crate::media::http;

const MIB: u64 = 1 << 20;
const ARCHIVE_LIMIT: u64 = 192 * MIB;
fn output_limit(name: &str) -> u64 {
    match name { "ffmpeg.exe" => 192 * MIB, "yt-dlp.exe" => 64 * MIB, _ => 4 * MIB }
}

/// Keep a Windows read handle that denies writes/deletes for the lifetime of this selection.
/// UI-thread lookup does not rehash 100MB; the bytes verified here cannot be edited underneath it.
pub(super) struct Verified {
    pub path: PathBuf,
    _file: File,
}

fn ioerr(e: impl std::fmt::Display) -> io::Error { io::Error::other(e.to_string()) }

fn checked_copy(
    mut input: impl Read, mut out: impl Write, limit: u64, total: Option<u64>, hash: &str,
    mut tick: impl FnMut(u64) -> io::Result<()>,
) -> io::Result<()> {
    if total.is_some_and(|n| n > limit) { return Err(ioerr("Pinned artifact exceeds size limit")); }
    let mut digest = Sha256::new();
    let mut received = 0;
    let mut buf = [0; 64 * 1024];
    loop {
        tick(received)?;
        let n = input.read(&mut buf)?;
        if n == 0 { break; }
        received += n as u64;
        if received > limit || total.is_some_and(|n| received > n) { return Err(ioerr("Oversize pinned artifact")); }
        digest.update(&buf[..n]);
        out.write_all(&buf[..n])?;
    }
    if total.is_some_and(|n| n != received) || format!("{:x}", digest.finalize()) != hash {
        return Err(ioerr("Incomplete or corrupt pinned artifact"));
    }
    Ok(())
}

fn open_locked(path: &Path) -> io::Result<File> {
    OpenOptions::new().read(true).share_mode(1 /* FILE_SHARE_READ */).open(path)
}

pub(super) fn validate(dir: &Path, spec: &Manifest, tool: Tool) -> io::Result<Verified> {
    let mut verified = None;
    for (name, hash) in spec.artifacts(tool).flat_map(|a| a.outputs()) {
        let path = dir.join(name);
        let mut file = open_locked(&path)?;
        checked_copy(&mut file, io::sink(), output_limit(name), None, hash, |_| Ok(()))?;
        if name == tool.exe() { verified = Some(Verified { path, _file: file }); }
    }
    let (name, text) = spec.notice(tool);
    let mut actual = Vec::new();
    File::open(dir.join("notices").join(name))?.take(text.len() as u64 + 1).read_to_end(&mut actual)?;
    if actual != text.as_bytes() { return Err(ioerr("Incomplete helper notices")); }
    verified.ok_or_else(|| ioerr("Missing pinned executable"))
}

struct Body(http::Response);
impl Read for Body {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> { self.0.read(buf).map_err(ioerr) }
}

fn unzip(
    file: File, dir: &Path, members: &[pins::Member], check: &mut impl FnMut() -> io::Result<()>,
) -> io::Result<()> {
    // The *entire* bounded archive has already matched the build's digest. Never call extract().
    let mut zip = zip::ZipArchive::new(file).map_err(ioerr)?;
    for member in members {
        let entry = zip.by_name(&member.name).map_err(ioerr)?;
        if !entry.is_file() || entry.is_symlink() { return Err(ioerr("Pinned member isn't a regular file")); }
        let size = entry.size();
        let mut output = File::create_new(dir.join(&member.install_as))?;
        checked_copy(entry, &mut output, output_limit(&member.install_as), Some(size), &member.sha256, |_| check())?;
        output.sync_all()?;
    }
    Ok(())
}

struct Stage(PathBuf);
impl Drop for Stage {
    fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); }
}

pub(super) fn discard(dir: &Path) -> io::Result<()> {
    match fs::symlink_metadata(dir) {
        Ok(md) if md.is_dir() => fs::remove_dir_all(dir),
        Ok(_) => fs::remove_file(dir),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    }
}

pub(super) fn install(
    dir: &Path, spec: &Manifest, tool: Tool, mut check: impl FnMut() -> io::Result<()>, mut report: impl FnMut(Delivery),
) -> io::Result<Verified> {
    let client = http::Client::with_policy("Zenith media helpers", Box::new(pins::upstream)).map_err(ioerr)?;
    install_with(dir, spec, tool, &mut check, &mut report, |url| {
        let response = client.get(url, &|_| vec![], None, false).map_err(ioerr)?;
        if response.status != 200 { return Err(ioerr("Expected a complete pinned artifact")); }
        Ok((response.content_length, Box::new(Body(response))))
    })
}

fn install_with(
    dir: &Path, spec: &Manifest, tool: Tool, check: &mut impl FnMut() -> io::Result<()>, report: &mut impl FnMut(Delivery),
    mut fetch: impl FnMut(&str) -> io::Result<(Option<u64>, Box<dyn Read>)>,
) -> io::Result<Verified> {
    let staging = dir.with_extension("part");
    discard(&staging)?;
    fs::create_dir(&staging)?;
    let stage = Stage(staging);
    fs::create_dir(stage.0.join("notices"))?;
    for a in spec.artifacts(tool) {
        check()?;
        let (total, body) = fetch(&a.url)?;
        let limit = a.install_as.as_deref().map_or(ARCHIVE_LIMIT, output_limit);
        let path = stage.0.join(a.install_as.as_deref().unwrap_or("archive.zip"));
        let mut f = OpenOptions::new().create_new(true).write(true).read(true).share_mode(0).open(&path)?;
        checked_copy(body, &mut f, limit, total, &a.sha256, |received| {
            check()?;
            report(Delivery { state: State::Downloading, received, total, reason: None });
            Ok(())
        })?;
        f.sync_all()?;
        report(State::Verifying.into());
        if !a.members.is_empty() {
            f.rewind()?;
            unzip(f, &stage.0, &a.members, check)?;
            fs::remove_file(path)?;
        }
    }
    let (name, text) = spec.notice(tool);
    let mut notice = File::create_new(stage.0.join("notices").join(name))?;
    notice.write_all(text.as_bytes())?;
    notice.sync_all()?;
    drop(notice);
    check()?;
    // The caller holds the per-tool cross-process writer lock and has found `dir` missing/corrupt.
    // Keep the previous directory untouched until every replacement file passes its digest.
    discard(dir)?;
    fs::rename(&stage.0, dir)?;
    validate(dir, spec, tool)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    use serde_json::json;

    fn digest(bytes: &[u8]) -> String { format!("{:x}", Sha256::digest(bytes)) }
    fn temp(label: &str) -> Stage {
        let mut id = [0; 8];
        getrandom::getrandom(&mut id).unwrap();
        let root = std::env::temp_dir().join(format!("zenith-delivery-{label}-{:x}", u64::from_ne_bytes(id)));
        fs::create_dir(&root).unwrap();
        Stage(root)
    }

    #[test]
    fn bounded_transfer_rejects_truncation_lies_bad_hash_and_unknown_length_overflow() {
        let bytes = b"fixture";
        let hash = digest(bytes);
        let try_copy = |cap, len, hash: &str| checked_copy(&bytes[..], io::sink(), cap, len, hash, |_| Ok(()));
        assert!(try_copy(7, None, &hash).is_ok());
        assert!(try_copy(7, Some(7), &hash).is_ok());
        for (cap, len) in [(7, Some(8)), (8, Some(8)), (7, Some(6)), (6, None)] {
            assert!(try_copy(cap, len, &hash).is_err());
        }
        assert!(try_copy(7, None, &digest(b"other")).is_err());
    }

    #[test]
    fn failed_fetch_preserves_old_directory_and_never_publishes_a_partial() {
        let tmp = temp("fail");
        let dir = tmp.0.join("yt-dlp");
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("yt-dlp.exe"), b"legacy").unwrap();
        fs::create_dir(dir.with_extension("part")).unwrap();
        let spec: Manifest = serde_json::from_value(json!({
            "artifacts":[{"url":"fixture", "installAs":"yt-dlp.exe", "sha256":digest(b"verified")}],
            "notices":{"yt-dlp.txt":["fixture notice"]}
        })).unwrap();
        let result = install_with(&dir, &spec, Tool::Ytdlp, &mut || Ok(()), &mut |_| {}, |_| {
            Ok((None, Box::new(Cursor::new(b"corrupt"))))
        });
        assert!(result.is_err());
        assert_eq!(fs::read(dir.join("yt-dlp.exe")).unwrap(), b"legacy");
        assert!(!dir.with_extension("part").exists());
        assert!(validate(&dir, &spec, Tool::Ytdlp).is_err());
    }

    #[test]
    fn verified_archive_installs_only_named_members_and_holds_exe_read_only() {
        let tmp = temp("success");
        let dir = tmp.0.join("ffmpeg");
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name, bytes) in [("package/bin/ffmpeg.exe", &b"fixture"[..]), ("extra.exe", &b"never extracted"[..])] {
            zip.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(bytes).unwrap();
        }
        let archive = zip.finish().unwrap().into_inner();
        let len = archive.len() as u64;
        let spec: Manifest = serde_json::from_value(json!({
            "artifacts":[{"url":"fixture", "sha256":digest(&archive), "members":[
                {"name":"package/bin/ffmpeg.exe", "installAs":"ffmpeg.exe", "sha256":digest(b"fixture")}
            ]}], "notices":{"ffmpeg.txt":["fixture notice"]}
        })).unwrap();
        let mut final_count = 0;
        let verified = install_with(&dir, &spec, Tool::Ffmpeg, &mut || Ok(()), &mut |p| {
            if p.state == State::Downloading { assert_eq!(p.total, Some(len)); final_count = p.received; }
        }, |_| Ok((Some(len), Box::new(Cursor::new(archive.clone()))))).unwrap();
        assert_eq!(final_count, len);
        assert_eq!(fs::read(&verified.path).unwrap(), b"fixture");
        assert!(!dir.join("extra.exe").exists());
        assert!(!dir.join("archive.zip").exists());
        assert!(!dir.with_extension("part").exists());
        assert!(fs::write(&verified.path, b"tamper").is_err());
        drop(verified);
        fs::write(dir.join("ffmpeg.exe"), b"tamper").unwrap();
        assert!(validate(&dir, &spec, Tool::Ffmpeg).is_err());
    }
}
