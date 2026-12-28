//! Dedicated torrent worker. Only the browser launches this protocol.
mod metadata;
mod stream;

use anyhow::{bail, ensure, Context, Result};
use librqbit::{
    AddTorrentOptions, ConnectionOptions, DhtSessionConfig, ListenerOptions, ManagedTorrent,
    Session, SessionOptions,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    io,
    num::NonZeroU32,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::OnceCell;
use zenith_torrent::verified;

static ENGINE: OnceCell<Arc<Session>> = OnceCell::const_new();

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Network {
    proxy: Option<String>,
    interface: Option<String>,
    dht: bool,
    pex: bool,
    local: bool,
    upnp: bool,
    port: u16,
    up: u32,
    down: u32,
}

impl Network {
    async fn open(&self, discovery: bool, transfer: bool) -> Result<Arc<Session>> {
        let public = discovery && self.proxy.is_none();
        let config = SessionOptions {
            dht: (public && self.dht).then(|| DhtSessionConfig {
                persistence: None,
                ..Default::default()
            }),
            disable_local_service_discovery: !(public && self.local && transfer),
            disable_pex: !(self.pex && transfer),
            bind_device_name: self.interface.clone(),
            connect: self.proxy.clone().map(|url| ConnectionOptions {
                proxy_url: Some(url),
                ..Default::default()
            }),
            listen: (transfer && self.proxy.is_none()).then(|| ListenerOptions {
                listen_addr: ([0, 0, 0, 0], self.port).into(),
                enable_upnp_port_forwarding: self.upnp,
                ..Default::default()
            }),
            ..Default::default()
        };
        let s = Session::new_with_opts(std::env::temp_dir(), config)
            .await
            .map_err(|_| anyhow::anyhow!("Check proxy, network interface and listening port"))?;
        self.limits(&s);
        Ok(s)
    }
    fn limits(&self, s: &Session) {
        s.ratelimits.set_download_bps(NonZeroU32::new(self.down));
        s.ratelimits.set_upload_bps(NonZeroU32::new(self.up));
    }
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Request {
    cmd: String,
    req_id: String,
    id: usize,
    file: usize,
    network: Network,
    data: String,
    source: String,
    public: bool,
    directory: PathBuf,
    priorities: Vec<u8>,
    reuse: bool,
    paused: bool,
    private: bool,
    forget: bool,
    trackers: Vec<String>,
    files: Vec<PathBuf>,
    format: String,
    up: u32,
    down: u32,
}

fn handle(id: usize) -> Result<Arc<ManagedTorrent>> {
    ENGINE
        .get()
        .and_then(|s| s.get(id.into()))
        .context("Transfer no longer available")
}

fn stream_target(id: i64, file: usize) -> Option<(Arc<ManagedTorrent>, String)> {
    let h = handle(usize::try_from(id).ok()?).ok()?;
    if h.only_files().is_some_and(|files| !files.contains(&file)) {
        return None;
    }
    let name = h
        .with_metadata(|m| {
            m.file_infos
                .get(file)
                .filter(|f| !f.attrs.padding)
                .map(|f| f.relative_filename.display().to_string())
        })
        .ok()??;
    Some((h, name))
}

fn selection(files: &[metadata::File], priorities: &[u8]) -> Result<Vec<usize>> {
    ensure!(
        priorities.len() == files.len() && priorities.iter().all(|&p| p <= 3),
        "Invalid priorities"
    );
    let mut chosen: Vec<_> = files
        .iter()
        .zip(priorities)
        .filter(|(_, p)| **p > 0)
        .collect();
    ensure!(!chosen.is_empty(), "Select at least one file");
    chosen.sort_by_key(|(_, p)| std::cmp::Reverse(**p));
    Ok(chosen.into_iter().map(|(f, _)| f.index).collect())
}

async fn dispatch(r: Request) -> Result<Value> {
    match r.cmd.as_str() {
        "create" => {
            let data = tokio::task::spawn_blocking(move || {
                metadata::create(r.directory, &r.format, r.private, r.trackers)
            })
            .await??;
            return Ok(json!({"data":data}));
        }
        "resolve" => {
            ensure!(r.source.starts_with("magnet:?"), "Expected magnet");
            ensure!(
                r.public
                    || url::Url::parse(&r.source)?
                        .query_pairs()
                        .any(|(k, _)| k == "tr"),
                "Public discovery permission required"
            );
            let session = r.network.open(r.public, false).await?;
            let resolved = tokio::time::timeout(
                Duration::from_secs(60),
                verified::resolve(&session, &r.source, Default::default()),
            )
            .await;
            session.stop().await;
            let raw = resolved
                .context("Metadata lookup timed out")?
                .context("Could not retrieve verified metadata")?;
            return Ok(serde_json::to_value(
                metadata::inspect(raw, &mut Default::default())?.0,
            )?);
        }
        "inspect" | "check" | "start" | "select" => {
            let mut opts = AddTorrentOptions::default();
            let (preview, input) = metadata::inspect(metadata::decode(&r.data)?, &mut opts)?;
            if r.cmd == "inspect" {
                return Ok(serde_json::to_value(preview)?);
            }
            let (root, existing) = preview.targets(&r.directory)?;
            if r.cmd == "check" {
                return Ok(json!({"root":root,"existing":existing}));
            }
            let chosen = selection(&preview.files, &r.priorities)?;
            if r.cmd == "select" {
                let h = handle(r.id)?;
                ensure!(
                    h.with_metadata(
                        |m| m.torrent_bytes == metadata::decode(&r.data).unwrap_or_default()
                    )?,
                    "Torrent changed"
                );
                ENGINE
                    .get()
                    .unwrap()
                    .update_only_files(&h, &chosen.iter().copied().collect::<HashSet<_>>())
                    .await?;
                h.set_file_priorities(chosen);
                return Ok(Value::Null);
            }
            ensure!(
                existing.is_empty() || r.reuse,
                "Destination already contains files"
            );
            opts.overwrite = r.reuse;
            opts.output_folder = Some(root.to_str().context("Invalid destination")?.to_owned());
            opts.only_files = Some(chosen.clone());
            opts.paused = r.paused;
            opts.ratelimits.upload_bps = NonZeroU32::new(r.up);
            opts.ratelimits.download_bps = NonZeroU32::new(r.down);
            if !r.trackers.is_empty() && !preview.private {
                opts.trackers = Some(r.trackers);
            } else if preview.hash2.is_some() && preview.id.len() == 64 {
                opts.trackers = Some(preview.trackers);
            }
            let s = ENGINE
                .get_or_try_init(|| r.network.open(true, true))
                .await?;
            let result = s
                .add_torrent(input, Some(opts))
                .await
                .context("Unable to start transfer")?;
            ensure!(
                !matches!(result, librqbit::AddTorrentResponse::AlreadyManaged(..)),
                "Already downloading"
            );
            let h = result.into_handle().context("Missing handle")?;
            h.set_file_priorities(chosen);
            return Ok(json!({"id":h.id(),"root":root,"existing":existing}));
        }
        "list" => {
            let Some(s) = ENGINE.get() else {
                return Ok(json!([]));
            };
            s.with_torrents(|iter|Ok(Value::Array(iter.map(|(id,h)|{
                let stats=h.stats();
                json!({"id":id,"status":stats.state.to_string(),"done":stats.finished,
                    "progress":stats.progress_bytes,"total":stats.total_bytes,"files":stats.file_progress,
                    "uploaded":stats.uploaded_bytes,"live":stats.live})
            }).collect())))
        }
        "limits" => {
            if let Some(s) = ENGINE.get() {
                r.network.limits(s)
            }
            Ok(Value::Null)
        }
        "stream" => {
            let (_, name) = stream_target(r.id as i64, r.file).context("File not selected")?;
            ensure!(
                matches!(
                    stream::content_type(&name).split('/').next(),
                    Some("video" | "audio" | "text")
                ),
                "Unsupported file type"
            );
            Ok(json!(stream::url(r.id as i64, r.file, &name)
                .await
                .map_err(anyhow::Error::msg)?))
        }
        "details" => {
            let h = handle(r.id)?;
            let trackers: Vec<_> = ENGINE
                .get()
                .unwrap()
                .tracker_stats_snapshot(h.info_hash())
                .into_iter()
                .map(|(_, t)| json!({"seeds":t.seeders,"peers":t.leechers,"failures":t.fails}))
                .collect();
            Ok(json!({"trackers":trackers,"peers":h.live().map(|l|l.per_peer_have_pieces())}))
        }
        "delete_owned" => {
            if r.forget {
                if let Some(s) = ENGINE.get() {
                    if s.get(r.id.into()).is_some() {
                        let _ = s.delete(r.id.into(), false).await;
                    }
                }
            }
            let (deleted, skipped) = remove_owned(&r.directory, &r.files)?;
            Ok(json!({ "deleted": deleted, "skipped": skipped }))
        }
        _ => {
            let h = handle(r.id)?;
            let s = ENGINE.get().unwrap();
            match r.cmd.as_str() {
                "pause" => s.pause(&h).await?,
                "resume" => s.unpause(&h).await?,
                "remove" => s.delete(r.id.into(), false).await?,
                _ => bail!("Unknown command"),
            }
            Ok(Value::Null)
        }
    }
}

fn remove_owned(root: &std::path::Path, files: &[PathBuf]) -> Result<(Vec<String>, Vec<String>)> {
    ensure!(metadata::check_path(root).is_ok(), "Invalid torrent root");
    let mut deleted = Vec::new();
    let mut skipped = Vec::new();
    for file in files {
        let ok_root = file.starts_with(root);
        let safe = ok_root && matches!(metadata::check_path(file), Ok(true));
        if safe && file.is_file() && std::fs::remove_file(file).is_ok() {
            deleted.push(file.display().to_string());
        } else {
            skipped.push(file.display().to_string());
        }
    }
    Ok((deleted, skipped))
}

pub fn run() -> io::Result<()> {
    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(3)
        .enable_all()
        .build()?;
    let out = Arc::new(Mutex::new(io::stdout()));
    let mut reader = io::stdin().lock();
    while let Some(frame) = crate::read_frame_limit(&mut reader, 24 * 1024 * 1024)? {
        let request: Request = serde_json::from_slice(&frame).map_err(io::Error::other)?;
        let writer = out.clone();
        rt.spawn(async move {
            let id = request.req_id.clone();
            let reply = match dispatch(request).await {
                Ok(result) => json!({"ok":true,"req_id":id,"result":result}),
                Err(e) => json!({"ok":false,"req_id":id,"error":e.to_string()}),
            };
            if let Ok(mut guard) = writer.lock() {
                let _ = crate::write_frame(&mut *guard, &serde_json::to_vec(&reply).unwrap());
            }
        });
    }
    if let Some(s) = ENGINE.get() {
        rt.block_on(s.stop());
    }
    rt.shutdown_timeout(Duration::from_secs(3));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remove_owned_respects_root_and_missing_files() {
        let base = std::env::temp_dir().join(format!("zenith-own-{}", std::process::id()));
        let root = base.join("job");
        let outside = base.join("other.bin");
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&root).unwrap();
        let owned = root.join("file.bin");
        std::fs::write(&owned, b"data").unwrap();
        std::fs::write(&outside, b"keep").unwrap();
        let missing = root.join("missing.bin");

        let (deleted, skipped) = remove_owned(&root, &[owned.clone(), outside.clone(), missing]).unwrap();
        assert_eq!(deleted, vec![owned.display().to_string()]);
        assert_eq!(skipped.len(), 2);
        assert!(!owned.exists());
        assert!(outside.exists());
        let _ = std::fs::remove_dir_all(&base);
    }
}
