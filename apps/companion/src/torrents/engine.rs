#[allow(dead_code)]
#[path = "../../target/nano/src/core/bencode.rs"]
pub mod bencode;
mod core {
    pub use crate::bencode;
}
#[allow(dead_code)]
#[path = "../../target/nano/src/bittorrent/torrent_create.rs"]
pub mod torrent_create;
#[allow(dead_code)]
#[path = "../../target/nano/src/bittorrent/v2.rs"]
pub mod v2;
mod bittorrent {
    pub use crate::v2;
}
pub mod verified;
