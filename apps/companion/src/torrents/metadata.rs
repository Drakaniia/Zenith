use anyhow::{bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use bytes::Bytes;
use librqbit::{AddTorrent, AddTorrentOptions};
use serde::Serialize;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use zenith_torrent::{torrent_create, v2, verified};

#[derive(Serialize)]
pub struct File {
    pub index: usize,
    pub name: String,
    pub bytes: u64,
}

#[derive(Serialize)]
pub struct Preview {
    pub name: String,
    pub id: String,
    pub hash2: Option<String>,
    pub files: Vec<File>,
    pub private: bool,
    pub folder: bool,
    pub trackers: Vec<String>,
    pub data: String,
}

fn safe_name(name: &str) -> bool {
    let base = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    !name.is_empty()
        && !name.ends_with([' ', '.'])
        && !name
            .chars()
            .any(|c| c.is_control() || r#"<>:"/\|?*"#.contains(c))
        && !matches!(
            base.as_str(),
            "CON" | "NUL" | "PRN" | "AUX" | "CONIN$" | "CONOUT$"
        )
        && !["COM", "LPT"].iter().any(|prefix| {
            base.strip_prefix(prefix)
                .is_some_and(|n| n.chars().count() == 1 && "0123456789¹²³".contains(n))
        })
}

pub fn inspect(raw: Bytes, opts: &mut AddTorrentOptions) -> Result<(Preview, AddTorrent<'static>)> {
    ensure!(
        raw.len() <= 12 * 1024 * 1024,
        "Torrent metadata exceeds 12 MiB"
    );
    let v2 = v2::parse(&raw).map_err(anyhow::Error::msg)?;
    let input = verified::prepare(raw.clone(), opts)?;
    let AddTorrent::TorrentFileBytes(bytes) = &input else {
        unreachable!()
    };
    let torrent = librqbit::torrent_from_bytes(bytes).context("Invalid torrent metadata")?;
    let trackers = torrent
        .iter_announce()
        .map(|b| String::from_utf8_lossy(b.as_ref()).into_owned())
        .collect();
    let hash2 = v2.as_ref().map(|m| {
        m.info
            .info_hash_v2
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    });
    let id = match &v2 {
        Some(v) if !v.info.has_v1 => hash2.clone().unwrap(),
        _ => torrent.info_hash.as_string(),
    };
    let info = torrent
        .info
        .data
        .validate()
        .context("Invalid torrent layout")?;
    let name = info.name_or_else(|| id.clone()).into_owned();
    ensure!(safe_name(&name), "Unsafe torrent name");
    let mut files = Vec::new();
    let mut seen = HashSet::new();
    for (index, file) in info.iter_file_details().enumerate() {
        if file.attrs().padding {
            continue;
        }
        ensure!(
            !file.attrs().symlink && file.symlink_path.is_none(),
            "Torrent links are unsupported"
        );
        let parts: Vec<_> = file.filename.iter_components().collect();
        ensure!(
            !parts.is_empty() && parts.iter().all(|part| safe_name(part)),
            "Unsafe file path"
        );
        let path = parts.join("/");
        ensure!(seen.insert(path.to_lowercase()), "Duplicate file path");
        files.push(File {
            index,
            name: path,
            bytes: file.len,
        });
    }
    ensure!(!files.is_empty(), "No downloadable files");
    if let Some(v) = &v2 {
        ensure!(
            v.info.files.len() == files.len()
                && v.info
                    .files
                    .iter()
                    .zip(&files)
                    .all(|(a, b)| a.length == b.bytes && a.path() == b.name),
            "Torrent file lists disagree"
        );
    }
    let folder = info.info().files.is_some()
        && !(files.len() == 1 && files[0].name == name && hash2.is_some());
    Ok((
        Preview {
            name,
            id,
            hash2,
            folder,
            files,
            private: info.info().private,
            trackers,
            data: STANDARD.encode(raw),
        },
        input,
    ))
}

pub fn decode(encoded: &str) -> Result<Bytes> {
    Ok(STANDARD
        .decode(encoded)
        .context("Invalid torrent encoding")?
        .into())
}

pub fn check_path(path: &Path) -> Result<bool> {
    ensure!(path.is_absolute(), "Choose an absolute destination");
    let mut exists = true;
    for part in path.ancestors() {
        match part.symlink_metadata() {
            Ok(meta) => {
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    ensure!(
                        meta.file_attributes() & 0x400 == 0,
                        "Destination contains a link or junction"
                    );
                }
                ensure!(!meta.is_symlink(), "Destination contains a link");
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => exists = false,
            Err(e) => return Err(e.into()),
        }
    }
    Ok(exists)
}

impl Preview {
    pub fn targets(&self, base: &Path) -> Result<(PathBuf, Vec<PathBuf>)> {
        let root = if self.folder {
            base.join(&self.name)
        } else {
            base.to_owned()
        };
        let mut existing = Vec::new();
        for f in &self.files {
            let path = root.join(&f.name);
            if check_path(&path)? {
                ensure!(
                    path.is_file(),
                    "Another folder occupies a torrent file path"
                );
                existing.push(path);
            }
        }
        Ok((root, existing))
    }
}

pub fn create(
    source: PathBuf,
    format: &str,
    private: bool,
    trackers: Vec<String>,
) -> Result<String> {
    ensure!(check_path(&source)?, "Source unavailable");
    ensure!(
        !private || !trackers.is_empty(),
        "Private torrents require a tracker"
    );
    for tracker in &trackers {
        let url = url::Url::parse(tracker)?;
        ensure!(
            matches!(url.scheme(), "http" | "https" | "udp") && url.has_host(),
            "Invalid tracker"
        );
    }
    let version = match format {
        "v1" => torrent_create::TorrentVersion::V1,
        "v2" => torrent_create::TorrentVersion::V2,
        "hybrid" => torrent_create::TorrentVersion::Hybrid,
        _ => bail!("Unknown torrent format"),
    };
    let input = torrent_create::CreateInput {
        source,
        version,
        private,
        trackers,
        comment: String::new(),
        piece_length: None,
        created_by: "Zenith".into(),
    };
    let bytes = torrent_create::build(&input)?;
    inspect(bytes.into(), &mut Default::default()).map(|(p, _)| p.data)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn windows_names() {
        for bad in [
            "", ".", "..", "c:", "x/y", "x\\y", "NUL.txt", "lpt1", "a.", "a:stream",
        ] {
            assert!(!safe_name(bad), "{bad}");
        }
        assert!(safe_name("Demo 01.mkv"));
    }
}
