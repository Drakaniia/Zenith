//! The build and the runtime consume this same checked-in lock. A change in any artifact or notice
//! yields a different cache directory. No URL, ZIP path, or installation name comes from the web.

use std::collections::BTreeMap;
use std::sync::LazyLock;

use serde::Deserialize;
use sha2::{Digest, Sha256};

use crate::media::tools::Tool;

const SPEC: &str = include_str!("../../../../scripts/media-tools/windows-x64.json");
pub(super) static VERSION: LazyLock<String> = LazyLock::new(|| format!("{:x}", Sha256::digest(SPEC.as_bytes())));

#[derive(Deserialize)]
pub(super) struct Manifest {
    pub artifacts: Vec<Artifact>,
    notices: BTreeMap<String, Vec<String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Artifact {
    pub url: String,
    pub sha256: String,
    pub install_as: Option<String>,
    #[serde(default)]
    pub members: Vec<Member>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Member {
    pub name: String,
    pub sha256: String,
    pub install_as: String,
}

fn owner(dest: &str) -> Option<Tool> {
    match dest {
        "ffmpeg.exe" | "notices/ffmpeg-LICENSE.txt" | "notices/ffmpeg-README.txt" => Some(Tool::Ffmpeg),
        "yt-dlp.exe" | "notices/yt-dlp-LICENSE.txt" | "notices/yt-dlp-THIRD_PARTY_LICENSES.txt" => Some(Tool::Ytdlp),
        _ => None,
    }
}

impl Artifact {
    pub(super) fn outputs(&self) -> impl Iterator<Item = (&str, &str)> {
        self.install_as.iter().map(|name| (name.as_str(), self.sha256.as_str()))
            .chain(self.members.iter().map(|m| (m.install_as.as_str(), m.sha256.as_str())))
    }
}

impl Manifest {
    pub fn artifacts(&self, tool: Tool) -> impl Iterator<Item = &Artifact> {
        self.artifacts.iter().filter(move |a| a.outputs().next().and_then(|(n, _)| owner(n)) == Some(tool))
    }

    pub fn notice(&self, tool: Tool) -> (&'static str, String) {
        let name = match tool { Tool::Ffmpeg => "ffmpeg.txt", Tool::Ytdlp => "yt-dlp.txt" };
        (name, self.notices[name].join("\n") + "\n")
    }

    fn parse() -> Result<Self, String> {
        let spec: Self = serde_json::from_str(SPEC).map_err(|e| e.to_string())?;
        let mut names = std::collections::HashSet::new();
        let digest = |s: &str| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit());
        for a in &spec.artifacts {
            if !upstream(&a.url) || !digest(&a.sha256) || a.install_as.is_some() != a.members.is_empty() {
                return Err("Invalid pinned artifact".into());
            }
            let tool = a.outputs().next().and_then(|(n, _)| owner(n)).ok_or("Missing pinned output")?;
            for (name, hash) in a.outputs() {
                if owner(name) != Some(tool) || !digest(hash) || !names.insert(name) {
                    return Err("Invalid or duplicate pinned output".into());
                }
            }
        }
        if names.len() != 6 || !["yt-dlp.txt", "ffmpeg.txt"].iter().all(|n| spec.notices.contains_key(*n)) {
            return Err("Incomplete media tool lock".into());
        }
        Ok(spec)
    }
}

pub(super) fn upstream(url: &str) -> bool {
    url::Url::parse(url).is_ok_and(|u| u.scheme() == "https" && u.port().is_none()
        && u.username().is_empty() && u.password().is_none()
        && matches!(u.host_str(), Some("github.com" | "raw.githubusercontent.com" | "release-assets.githubusercontent.com" | "objects.githubusercontent.com")))
}

pub(super) fn manifest() -> Result<&'static Manifest, String> {
    static PINS: LazyLock<Result<Manifest, String>> = LazyLock::new(Manifest::parse);
    (*PINS).as_ref().map_err(Clone::clone)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn runtime_pins_come_from_build_lock_and_redirects_stay_on_https_upstream() {
        let spec = manifest().unwrap();
        for tool in [Tool::Ffmpeg, Tool::Ytdlp] {
            let outputs: Vec<_> = spec.artifacts(tool).flat_map(Artifact::outputs).collect();
            assert_eq!(outputs.len(), 3);
            assert!(outputs.iter().any(|(name, _)| *name == tool.exe()));
        }
        assert!(upstream("https://release-assets.githubusercontent.com/download?token=test"));
        for url in ["http://github.com/tool", "https://github.com.invalid/tool", "https://github.com@invalid.test/tool", "https://evil@github.com/tool", "https://github.com:8443/tool"] {
            assert!(!upstream(url));
        }
    }
}
