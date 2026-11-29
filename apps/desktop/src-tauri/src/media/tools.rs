//! Windows media helpers. A user override takes priority over the verified per-user cache.
//! Older managed copies and PATH remain fallbacks; only the legacy managed copy is removable.

use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::host::RuntimeConfig;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Tool {
    Ffmpeg,
    Ytdlp,
}

impl Tool {
    fn parse(id: &str) -> Result<Self, String> {
        match id {
            "ffmpeg" => Ok(Self::Ffmpeg),
            "ytdlp" => Ok(Self::Ytdlp),
            _ => Err(format!("Unknown tool: {id}")),
        }
    }

    pub(super) fn exe(self) -> &'static str {
        match self {
            Self::Ffmpeg => "ffmpeg.exe",
            Self::Ytdlp => "yt-dlp.exe",
        }
    }

    pub(super) fn settings(self, cfg: &RuntimeConfig) -> (bool, Option<&Path>) {
        match self {
            Self::Ffmpeg => (cfg.use_ffmpeg, cfg.ffmpeg_path.as_deref()),
            Self::Ytdlp => (cfg.use_ytdlp, cfg.ytdlp_path.as_deref()),
        }
    }

    pub(super) fn unavailable(self) -> String {
        let name = match self {
            Self::Ffmpeg => "FFmpeg",
            Self::Ytdlp => "yt-dlp",
        };
        if self.settings(&crate::host::config()).0 {
            format!("{name} isn't ready. Check helper status in Settings → Downloads, or choose {} there.", self.exe())
        } else {
            format!("{name} is turned off. Enable it in Settings → Downloads.")
        }
    }
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Custom,
    Pinned,
    Bundled,
    Managed,
    Path,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Tools {
    pub ffmpeg: Option<String>,
    pub ffmpeg_source: Option<Source>,
    pub ffmpeg_managed: bool,
    pub ytdlp: Option<String>,
    pub ytdlp_source: Option<Source>,
    pub ytdlp_managed: bool,
    pub ffmpeg_delivery: super::delivery::Delivery,
    pub ytdlp_delivery: super::delivery::Delivery,
}

struct Locations {
    current_exe: Option<PathBuf>,
    managed_dir: PathBuf,
    path: Option<OsString>,
    pinned: [Option<PathBuf>; 2],
}

impl Locations {
    fn runtime() -> Self {
        Self {
            current_exe: std::env::current_exe().ok(),
            managed_dir: crate::host::paths().local.join("tools"),
            path: std::env::var_os("PATH"),
            pinned: super::delivery::verified_paths(),
        }
    }

    fn resolve(&self, tool: Tool, cfg: &RuntimeConfig) -> Option<(PathBuf, Source)> {
        let (enabled, custom) = tool.settings(cfg);
        if !enabled {
            return None;
        }
        let exe = tool.exe();
        let bundled = self.current_exe.as_deref().and_then(Path::parent).map(|p| p.join("media-tools").join(exe));
        let candidates = [
            (custom.map(Path::to_owned), Source::Custom),
            (self.pinned[tool as usize].clone(), Source::Pinned),
            (bundled, Source::Bundled),
            (Some(self.managed_dir.join(exe)), Source::Managed),
        ];
        candidates.into_iter().filter_map(|(p, source)| Some((p?, source)))
            .chain(self.path.iter().flat_map(std::env::split_paths)
                .filter(|dir| !dir.as_os_str().is_empty()).map(|dir| (dir.join(exe), Source::Path)))
            .find_map(|(p, source)| {
                // Even a relative setting/PATH entry must launch the file we checked, not a bare name.
                let p = std::path::absolute(p).ok()?;
                p.is_file().then_some((p, source))
            })
    }

    fn status(&self, cfg: &RuntimeConfig) -> Tools {
        let selected = |tool| match self.resolve(tool, cfg) {
            Some((p, s)) => (Some(p.display().to_string()), Some(s)),
            None => (None, None),
        };
        let (ffmpeg, ffmpeg_source) = selected(Tool::Ffmpeg);
        let (ytdlp, ytdlp_source) = selected(Tool::Ytdlp);
        Tools {
            ffmpeg, ffmpeg_source,
            ffmpeg_managed: self.managed_dir.join(Tool::Ffmpeg.exe()).is_file(),
            ytdlp, ytdlp_source,
            ytdlp_managed: self.managed_dir.join(Tool::Ytdlp.exe()).is_file(),
            ffmpeg_delivery: super::delivery::status(Tool::Ffmpeg, cfg, ffmpeg_source),
            ytdlp_delivery: super::delivery::status(Tool::Ytdlp, cfg, ytdlp_source),
        }
    }
}

fn find(tool: Tool) -> Option<PathBuf> {
    Locations::runtime().resolve(tool, &crate::host::config()).map(|(path, _)| path)
}

pub fn find_ffmpeg() -> Option<PathBuf> {
    find(Tool::Ffmpeg)
}

pub fn find_ytdlp() -> Option<PathBuf> {
    find(Tool::Ytdlp)
}

pub fn status() -> Tools {
    Locations::runtime().status(&crate::host::config())
}

/// Compatibility for older clients: return the usable helper without fetching executable code.
pub fn install(id: &str) -> Result<String, String> {
    let tool = Tool::parse(id)?;
    let result = find(tool).map(|p| p.display().to_string()).ok_or_else(|| tool.unavailable());
    // Older clients listen for this terminal event to clear their progress indicator.
    crate::host::emit("media-tool-progress", serde_json::json!({
        "tool": id, "stage": "", "received": 0, "total": 0
    }));
    result
}

fn remove_managed(dir: &Path, tool: Tool) -> Result<(), String> {
    match fs::remove_file(dir.join(tool.exe())) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("Could not remove {}: {e}", tool.exe())),
    }
}

/// Never remove the selected path: it may be bundled or supplied by the user.
pub fn remove(id: &str) -> Result<(), String> {
    let tool = Tool::parse(id)?;
    remove_managed(&Locations::runtime().managed_dir, tool)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn helper_resolution_and_legacy_removal() {
        let mut random = [0u8; 8];
        getrandom::getrandom(&mut random).unwrap();
        let dir = std::env::temp_dir().join(format!("zenith-media-helpers-{:x}", u64::from_ne_bytes(random)));
        let custom_dir = dir.join("user folder");
        let app_dir = dir.join("Zenith");
        let bundled_dir = app_dir.join("media-tools");
        let managed_dir = dir.join("tools");
        let path_dir = dir.join("path");
        for p in [&custom_dir, &bundled_dir, &managed_dir, &path_dir] {
            fs::create_dir_all(p).unwrap();
        }
        let mut locations = Locations {
            current_exe: Some(app_dir.join("zenith.exe")),
            managed_dir: managed_dir.clone(),
            path: Some(std::env::join_paths([&path_dir]).unwrap()),
            pinned: [None, None],
        };
        for tool in [Tool::Ffmpeg, Tool::Ytdlp] {
            let exe = tool.exe();
            let custom = custom_dir.join("override.exe");
            let bundled = bundled_dir.join(exe);
            let managed = managed_dir.join(exe);
            let on_path = path_dir.join(exe);
            for p in [&custom, &bundled, &managed, &on_path] {
                fs::write(p, b"fixture").unwrap();
            }
            let mut cfg = RuntimeConfig {
                ffmpeg_path: Some(custom.clone()), ytdlp_path: Some(custom.clone()), ..Default::default()
            };
            let pinned = dir.join(exe);
            fs::write(&pinned, b"verified fixture").unwrap();
            locations.pinned[tool as usize] = Some(pinned.clone());
            assert_eq!(locations.resolve(tool, &cfg), Some((custom.clone(), Source::Custom)));
            fs::remove_file(custom).unwrap();
            assert_eq!(locations.resolve(tool, &cfg), Some((pinned.clone(), Source::Pinned)));
            let delivery = match tool { Tool::Ffmpeg => "ffmpegDelivery", Tool::Ytdlp => "ytdlpDelivery" };
            assert_eq!(serde_json::to_value(locations.status(&cfg)).unwrap()[delivery]["state"], "ready");
            locations.pinned[tool as usize] = None;
            assert_eq!(locations.resolve(tool, &cfg), Some((bundled.clone(), Source::Bundled)));
            let (source, exists) = match tool {
                Tool::Ffmpeg => ("ffmpegSource", "ffmpegManaged"),
                Tool::Ytdlp => ("ytdlpSource", "ytdlpManaged"),
            };
            let status = serde_json::to_value(locations.status(&cfg)).unwrap();
            assert_eq!(status[source], "bundled");
            assert_eq!(status[exists], true);
            cfg.use_ffmpeg = false;
            cfg.use_ytdlp = false;
            assert_eq!(locations.resolve(tool, &cfg), None);
            let status = serde_json::to_value(locations.status(&cfg)).unwrap();
            assert!(status[source].is_null());
            assert_eq!(status[delivery]["state"], "disabled");
            assert_eq!(status[exists], true);
            let cfg = RuntimeConfig::default();
            remove_managed(&managed_dir, tool).unwrap();
            remove_managed(&managed_dir, tool).unwrap();
            assert!(!managed.exists());
            assert_eq!(locations.resolve(tool, &cfg), Some((bundled.clone(), Source::Bundled)));
            fs::remove_file(&bundled).unwrap();
            // A directory in the bundle isn't an executable.
            fs::create_dir(&bundled).unwrap();
            fs::write(&managed, b"legacy").unwrap();
            assert_eq!(locations.resolve(tool, &cfg), Some((managed.clone(), Source::Managed)));
            fs::remove_file(managed).unwrap();
            assert_eq!(locations.resolve(tool, &cfg), Some((on_path.clone(), Source::Path)));
            fs::remove_file(on_path).unwrap();
            assert_eq!(locations.resolve(tool, &cfg), None);
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn helper_commands_reject_unknown_ids_before_accessing_files() {
        for bad in ["", "../ffmpeg", "yt-dlp.exe", "tools/other"] {
            assert!(install(bad).unwrap_err().starts_with("Unknown tool"));
            assert!(remove(bad).unwrap_err().starts_with("Unknown tool"));
        }
    }
}
