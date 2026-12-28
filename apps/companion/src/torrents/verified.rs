//! Resolve metadata without starting a payload. A hybrid must pass both checks.
use crate::{bittorrent::v2, core::bencode};
use anyhow::{bail, ensure, Context, Result};
use bytes::Bytes;
use librqbit::{
    AddTorrent, AddTorrentOptions, AddTorrentResponse, PieceHasher, PieceVerifier, Session,
};
use sha1::{Digest, Sha1};
use sha2::Sha256;
use std::sync::Arc;

#[derive(Debug)]
struct Hybrid {
    layout: v2::V2Layout,
    hashes: Vec<[u8; 20]>,
}

struct Check {
    v1: Sha1,
    expected: [u8; 20],
    v2: Box<dyn PieceHasher>,
}

impl PieceHasher for Check {
    fn update(&mut self, data: &[u8]) {
        self.v1.update(data);
        self.v2.update(data);
    }

    fn verify(self: Box<Self>) -> bool {
        self.v1.finalize()[..] == self.expected && self.v2.verify()
    }
}

impl PieceVerifier for Hybrid {
    fn hasher(&self, index: u32) -> Option<Box<dyn PieceHasher>> {
        Some(Box::new(Check {
            expected: *self.hashes.get(index as usize)?,
            v1: Sha1::new(),
            v2: self.layout.hasher(index)?,
        }))
    }
}

pub fn prepare(bytes: Bytes, opts: &mut AddTorrentOptions) -> Result<AddTorrent<'static>> {
    if let Some(meta) = v2::parse(&bytes).map_err(anyhow::Error::msg)? {
        if meta.info.has_v1 {
            let raw = bencode::dict_get(&meta.info.info_bytes, b"pieces")
                .and_then(bencode::string)
                .context("Missing hybrid piece hashes")?;
            let (hashes, rest) = raw.as_chunks::<20>();
            ensure!(
                rest.is_empty() && hashes.len() == meta.layout.pieces.len(),
                "Inconsistent hybrid piece counts"
            );
            opts.piece_verifier = Some(Arc::new(Hybrid {
                layout: meta.layout,
                hashes: hashes.to_vec(),
            }));
        }
    }
    Ok(AddTorrent::from_bytes(
        v2::apply(bytes, opts).map_err(anyhow::Error::msg)?,
    ))
}

pub async fn resolve(
    session: &Arc<Session>,
    uri: &str,
    mut opts: AddTorrentOptions,
) -> Result<Bytes> {
    let hashes = v2::magnet_hashes(uri);
    ensure!(hashes.wire_id().is_some(), "Invalid magnet");
    opts.list_only = true;
    // Fetch piece layers even for a hybrid. A v1 metadata exchange alone lacks them.
    let request = if let Some(digest) = hashes.v2 {
        opts.metadata_interceptor = Some(Arc::new(v2::V2Magnet::default()));
        let wire = librqbit::Id20::new(*digest.first_chunk().unwrap());
        let mut source = format!("magnet:?xt=urn:btih:{}", wire.as_string());
        for (key, value) in
            url::form_urlencoded::parse(uri.trim_start_matches("magnet:?").as_bytes())
        {
            if key == "tr" {
                source.push_str("&tr=");
                source.extend(url::form_urlencoded::byte_serialize(value.as_bytes()));
            }
        }
        source
    } else {
        v2::normalise_magnet(uri)
    };
    let AddTorrentResponse::ListOnly(list) = session
        .add_torrent(AddTorrent::from_url(request), Some(opts))
        .await?
    else {
        bail!("Torrent already added");
    };
    let info = bencode::dict_get(&list.torrent_bytes, b"info").context("Missing metadata")?;
    if let Some(expected) = hashes.v2 {
        ensure!(Sha256::digest(info)[..] == expected, "Wrong v2 identity");
    }
    if let Some(expected) = hashes.v1 {
        ensure!(Sha1::digest(info)[..] == expected, "Wrong v1 identity");
    }
    Ok(list.torrent_bytes)
}
