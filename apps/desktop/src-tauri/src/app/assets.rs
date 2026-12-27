//! Packaged UI asset resolution, in-memory cache, pre-warming, and `zenith://app/` scheme handler.

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, LazyLock, Mutex, RwLock};

use cef::wrapper::byte_read_handler::{ByteReadHandler, ByteStream};
use cef::wrapper::stream_resource_handler::StreamResourceHandler;
use cef::*;

use super::security::{is_trusted_origin, resolve_asset_path};

static UI_ASSET_CACHE: LazyLock<RwLock<HashMap<PathBuf, Vec<u8>>>> = LazyLock::new(Default::default);

/// Locates the built Svelte `dist` directory for `zenith://app/`.
pub fn ui_dist_dir() -> PathBuf {
    if let Ok(custom) = std::env::var("ZENITH_UI_DIR") {
        let p = PathBuf::from(custom);
        if p.join("index.html").is_file() {
            return p;
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let packaged = dir.join("ui");
            if packaged.join("index.html").is_file() {
                return packaged;
            }
        }
    }
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("dist")
}

pub fn mime_for_path(path: &str) -> &'static str {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".html") {
        "text/html"
    } else if lower.ends_with(".js") || lower.ends_with(".mjs") {
        "application/javascript"
    } else if lower.ends_with(".css") {
        "text/css"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".ico") {
        "image/x-icon"
    } else if lower.ends_with(".json") {
        "application/json"
    } else if lower.ends_with(".wasm") {
        "application/wasm"
    } else if lower.ends_with(".woff2") {
        "font/woff2"
    } else if lower.ends_with(".woff") {
        "font/woff"
    } else if lower.ends_with(".ttf") {
        "font/ttf"
    } else {
        "application/octet-stream"
    }
}

/// Pre-reads `index.html` and `assets/*` into RAM on a background thread while CEF initializes
/// so `zenith://app/` loads without disk seeks on cold start.
pub fn prewarm_ui_assets(ui_dir: PathBuf) {
    if cfg!(debug_assertions) {
        return;
    }
    std::thread::Builder::new()
        .name("zenith-ui-prewarm".into())
        .spawn(move || {
            let mut entries = vec![ui_dir.join("index.html")];
            if let Ok(dir) = fs::read_dir(ui_dir.join("assets")) {
                entries.extend(
                    dir.flatten()
                        .map(|e| e.path())
                        .filter(|p| {
                            p.is_file()
                                && !p
                                    .file_name()
                                    .and_then(|n| n.to_str())
                                    .is_some_and(|n| n.starts_with("pdf"))
                        }),
                );
            }
            let mut loaded = Vec::with_capacity(entries.len());
            for path in entries {
                if let Ok(bytes) = fs::read(&path) {
                    loaded.push((path, bytes));
                }
            }
            if let Ok(mut cache) = UI_ASSET_CACHE.write() {
                for (path, bytes) in loaded {
                    cache.entry(path).or_insert(bytes);
                }
            }
        })
        .ok();
}

fn should_cache_ui_asset(path: &std::path::Path) -> bool {
    !path
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n.starts_with("pdf"))
}

fn read_ui_asset(path: &PathBuf) -> Option<Vec<u8>> {
    if !cfg!(debug_assertions) && should_cache_ui_asset(path) {
        if let Some(hit) = UI_ASSET_CACHE.read().ok().and_then(|c| c.get(path).cloned()) {
            return Some(hit);
        }
        let bytes = fs::read(path).ok()?;
        if let Ok(mut c) = UI_ASSET_CACHE.write() {
            c.insert(path.clone(), bytes.clone());
        }
        return Some(bytes);
    }
    fs::read(path).ok()
}

wrap_scheme_handler_factory! {
    pub struct ZenithSchemeFactory {
        ui_dir: PathBuf,
    }

    impl SchemeHandlerFactory {
        fn create(
            &self,
            _browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            _scheme_name: Option<&CefString>,
            request: Option<&mut Request>,
        ) -> Option<ResourceHandler> {
            let url = request
                .map(|r| CefString::from(&r.url()).to_string())
                .unwrap_or_default();
            if !is_trusted_origin(&url) {
                return None;
            }
            let path = resolve_asset_path(&self.ui_dir, &url)?;
            let bytes = read_ui_asset(&path)?;
            let mime = mime_for_path(&path.to_string_lossy()).to_string();
            let mut reader = ByteReadHandler::new(Arc::new(Mutex::new(ByteStream::new(bytes))));
            let stream = stream_reader_create_for_handler(Some(&mut reader))?;
            Some(StreamResourceHandler::new_with_stream(mime, stream))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::should_cache_ui_asset;
    use std::path::Path;

    #[test]
    fn skips_caching_pdf_assets_in_ui_cache() {
        assert!(should_cache_ui_asset(Path::new("ui/index.html")));
        assert!(should_cache_ui_asset(Path::new("ui/assets/app.js")));
        assert!(!should_cache_ui_asset(Path::new("ui/pdf.html")));
        assert!(!should_cache_ui_asset(Path::new("ui/assets/pdf-worker.js")));
    }
}
