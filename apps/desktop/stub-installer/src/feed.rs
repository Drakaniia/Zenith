//! The signed release feed: endpoints, parsing and installer signature verification.

use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::Path;

use base64::Engine as _;
use minisign_verify::{PublicKey, Signature};
use serde::Deserialize;

const DEFAULT_ENDPOINT: &str =
    "https://github.com/Drakaniia/Zenith/releases/latest/download/latest.json";
const PREVIEW_ENDPOINT: &str =
    "https://github.com/Drakaniia/Zenith/releases/download/preview/preview.json";
const PUBKEY_B64: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDlEOTU0REY4Njc5NTBGQUQKUldTdEQ1Vm4rRTJWblk4K0Vha3hFR1gxYXZiVmhIZzVpZ3V2NU44NGdCc3Uyajg5NGFpWXdXcFUK";
const TARGET_PLATFORM: &str = "windows-x86_64";

#[derive(Deserialize)]
struct Feed {
    version: String,
    #[serde(default)]
    platforms: HashMap<String, FeedPlatform>,
}

#[derive(Deserialize)]
pub(crate) struct FeedPlatform {
    pub(crate) url: String,
    pub(crate) signature: String,
}

pub(crate) fn feed_endpoint() -> &'static str {
    if cfg!(feature = "preview") {
        PREVIEW_ENDPOINT
    } else {
        DEFAULT_ENDPOINT
    }
}

pub(crate) fn parse_feed_json(bytes: &[u8]) -> Result<(String, FeedPlatform), String> {
    let feed: Feed = serde_json::from_slice(bytes).map_err(|e| format!("Invalid release feed: {e}"))?;
    let plat = feed
        .platforms
        .into_iter()
        .find(|(k, _)| k == TARGET_PLATFORM)
        .map(|(_, v)| v)
        .ok_or_else(|| format!("No {TARGET_PLATFORM} package in release feed"))?;
    Ok((feed.version, plat))
}

fn parse_pubkey() -> Result<PublicKey, String> {
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(PUBKEY_B64)
        .map_err(|e| format!("Bad embedded public key encoding: {e}"))?;
    let text = String::from_utf8(decoded).map_err(|e| format!("Bad public key UTF-8: {e}"))?;
    PublicKey::decode(&text).map_err(|e| format!("Bad public key: {e}"))
}

pub(crate) fn verify_signature(path: &Path, sig_b64: &str) -> Result<(), String> {
    let pk = parse_pubkey()?;
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(sig_b64.trim())
        .map_err(|e| format!("Bad signature encoding: {e}"))?;
    let sig_text = String::from_utf8(decoded).map_err(|e| format!("Bad signature UTF-8: {e}"))?;
    let sig = Signature::decode(&sig_text).map_err(|e| format!("Bad signature: {e}"))?;
    let mut verifier = pk
        .verify_stream(&sig)
        .map_err(|e| format!("Signature header mismatch: {e}"))?;
    let mut file = File::open(path).map_err(|e| format!("Open downloaded installer: {e}"))?;
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf).map_err(|e| format!("Read installer: {e}"))?;
        if n == 0 {
            break;
        }
        verifier.update(&buf[..n]);
    }
    verifier
        .finalize()
        .map_err(|e| format!("Signature verification failed: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn parses_feed_and_embedded_pubkey() {
        assert!(parse_pubkey().is_ok());
        let json = br#"{"version":"0.2.0","platforms":{"windows-x86_64":{"url":"https://example.com/a.exe","signature":"abc"}}}"#;
        let (ver, plat) = parse_feed_json(json).unwrap();
        assert_eq!(ver, "0.2.0");
        assert_eq!(plat.url, "https://example.com/a.exe");
        assert_eq!(plat.signature, "abc");

        let missing = br#"{"version":"0.2.0","platforms":{}}"#;
        assert!(parse_feed_json(missing).is_err());
    }

    #[test]
    fn rejects_invalid_signature() {
        let tmp = std::env::temp_dir().join(format!("zenith-setup-test-{}.bin", std::process::id()));
        fs::write(&tmp, b"not a signed installer").unwrap();
        let res = verify_signature(&tmp, "not-base64!!!");
        let _ = fs::remove_file(&tmp);
        assert!(res.is_err());
    }
}
