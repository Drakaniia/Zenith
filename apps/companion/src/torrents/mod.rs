//! Persistent librqbit torrent engine + local HTTP byte-range video streamer.

pub mod stream;

use std::path::PathBuf;
use std::sync::{Arc, LazyLock};

use librqbit::dht::DhtPersistenceConfig;
use librqbit::{
    AddTorrent, AddTorrentOptions, DhtSessionConfig, ListenerOptions, ManagedTorrent, Session,
    SessionOptions, SessionPersistenceConfig,
};
use serde::Serialize;
use tokio::runtime::Runtime;
use tokio::sync::OnceCell;

pub static RUNTIME: LazyLock<Runtime> = LazyLock::new(|| {
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .thread_name("zenith-torrent")
        .enable_all()
        .build()
        .expect("tokio runtime")
});

static SESSION: OnceCell<Arc<Session>> = OnceCell::const_new();

#[derive(Debug, Serialize)]
pub struct TorrentFile {
    pub index: usize,
    pub name: String,
    pub bytes: u64,
}

#[derive(Debug, Serialize)]
pub struct TorrentSummary {
    pub id: usize,
    pub name: String,
    pub progress_bytes: u64,
    pub total_bytes: u64,
    pub finished: bool,
    pub files: Vec<TorrentFile>,
}

fn default_download_dir() -> PathBuf {
    std::env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("Downloads")
}

fn state_dir() -> PathBuf {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("Zenith")
        .join("torrents")
}

pub async fn session() -> Result<Arc<Session>, String> {
    SESSION
        .get_or_try_init(|| async {
            let dir = state_dir();
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            let opts = SessionOptions {
                persistence: Some(SessionPersistenceConfig::Json { folder: Some(dir.join("session")) }),
                fastresume: true,
                dht: Some(DhtSessionConfig {
                    persistence: Some(DhtPersistenceConfig {
                        config_filename: Some(dir.join("dht.json")),
                        ..Default::default()
                    }),
                    ..Default::default()
                }),
                listen: Some(ListenerOptions { enable_upnp_port_forwarding: true, ..Default::default() }),
                ..Default::default()
            };
            Session::new_with_opts(default_download_dir(), opts).await.map_err(|e| format!("{e:#}"))
        })
        .await
        .cloned()
}

pub(crate) fn stream_target(id: i64, file: usize) -> Option<(Arc<ManagedTorrent>, String)> {
    let s = SESSION.get()?;
    let idx = usize::try_from(id).ok()?;
    let handle = s.get(idx.into())?;
    let name = handle.with_metadata(|m| {
        m.file_infos.get(file).map(|f| f.relative_filename.display().to_string())
    }).ok()??;
    Some((handle, name))
}

pub async fn add(source: String) -> Result<String, String> {
    let s = session().await?;
    let opts = AddTorrentOptions { overwrite: true, ..Default::default() };
    let added = s.add_torrent(AddTorrent::from_url(source), Some(opts)).await.map_err(|e| format!("{e:#}"))?;
    let name = added.into_handle().and_then(|h| h.name()).unwrap_or_else(|| "torrent".into());
    Ok(format!("Added torrent: {name}"))
}

pub fn list() -> Vec<TorrentSummary> {
    let Some(s) = SESSION.get() else { return Vec::new() };
    s.with_torrents(|iter| {
        iter.map(|(id, h)| {
            let stats = h.stats();
            let files = h
                .with_metadata(|m| {
                    m.file_infos
                        .iter()
                        .enumerate()
                        .map(|(index, f)| TorrentFile {
                            index,
                            name: f.relative_filename.display().to_string(),
                            bytes: f.len,
                        })
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            TorrentSummary {
                id,
                name: h.name().unwrap_or_else(|| format!("torrent-{id}")),
                progress_bytes: stats.progress_bytes,
                total_bytes: stats.total_bytes,
                finished: stats.finished,
                files,
            }
        })
        .collect()
    })
}

pub async fn stream_url(id: usize, file: usize) -> Result<String, String> {
    let (_, name) = stream_target(id as i64, file).ok_or_else(|| "Torrent or file not found".to_string())?;
    stream::url(id as i64, file, &name).await
}
