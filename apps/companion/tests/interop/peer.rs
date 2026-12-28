//! Loopback-only adapter for comparing the embedded engine with an independent client.
use anyhow::{ensure, Context, Result};
use librqbit::{AddTorrentOptions, ListenerMode, ListenerOptions, Session, SessionOptions};
use std::{io::SeekFrom, net::SocketAddr, path::Path, time::Duration};
use tokio::io::{AsyncReadExt, AsyncSeekExt};

use zenith_torrent::verified;

#[tokio::main(worker_threads = 2)]
async fn main() -> Result<()> {
    let mut args = std::env::args().skip(1);
    let source = args.next().context("Missing input")?;
    let peer: SocketAddr = args.next().context("Missing seed")?.parse()?;
    ensure!(peer.ip().is_loopback());
    let proxy = args.next();
    if let Some(url) = &proxy {
        ensure!(url::Url::parse(url)?.host_str() == Some("127.0.0.1"));
    }
    let root = std::env::current_dir()?;
    let session = Session::new_with_opts(
        root.clone(),
        SessionOptions {
            dht: None,
            connect: proxy.as_ref().map(|url| librqbit::ConnectionOptions {
                proxy_url: Some(url.clone()),
                ..Default::default()
            }),
            disable_pex: true,
            disable_trackers: true,
            disable_local_service_discovery: true,
            listen: Some(ListenerOptions {
                listen_addr: "127.0.0.1:0".parse()?,
                mode: ListenerMode::TcpOnly,
                enable_upnp_port_forwarding: false,
                ..Default::default()
            }),
            ..Default::default()
        },
    )
    .await?;
    ensure!(proxy.is_none() || session.listen_addr().is_none());
    let restart = source == "restart";
    let options = || AddTorrentOptions {
        initial_peers: (!restart).then_some(vec![peer]),
        overwrite: restart,
        ..Default::default()
    };
    let saved = Path::new("../resolved.torrent");
    let bytes = if restart {
        std::fs::read(saved)?.into()
    } else if source.starts_with("magnet:") {
        let bytes = verified::resolve(&session, &source, options()).await?;
        ensure!(
            std::fs::read_dir(&root)?.next().is_none(),
            "Metadata preview wrote payload"
        );
        bytes
    } else {
        std::fs::read(source)?.into()
    };
    let mut opts = options();
    let input = verified::prepare(bytes.clone(), &mut opts)?;
    if !restart {
        std::fs::write(saved, bytes)?;
    }
    let handle = session
        .add_torrent(input, Some(opts))
        .await?
        .into_handle()
        .context("No torrent")?;
    let mut stream = handle.clone().stream(0).await?;
    stream.seek(SeekFrom::Start(72_000)).await?;
    let mut buf = [0; 1024];
    stream.read_exact(&mut buf).await?;
    ensure!(buf
        .iter()
        .enumerate()
        .all(|(i, &b)| b == ((i + 72000) % 251) as u8));
    handle.wait_until_completed().await?;
    if restart {
        println!("READY {}", session.listen_addr().unwrap());
        tokio::time::sleep(Duration::from_secs(60)).await;
    }
    session.stop().await;
    Ok(())
}
