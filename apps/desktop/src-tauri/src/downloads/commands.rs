//! Commands for the downloads page: downloads in progress, the saved records, and actions on
//! them.

use std::path::Path;

use crate::app::runtime::{AppHandle, WindowHandle};

use super::DownloadRecord;
use crate::app::command::{blocking, on_main, CmdResult};
use crate::host::db;
use crate::host::downloads::{self, DownloadEvent};

pub async fn downloads_active(app: AppHandle) -> CmdResult<Vec<DownloadEvent>> {
    on_main(&app, downloads::active).await
}

pub async fn downloads_history(app: AppHandle, limit: Option<i64>) -> CmdResult<Vec<DownloadRecord>> {
    let limit = limit.unwrap_or(200).clamp(1, 1000);
    let live: Vec<i64> = on_main(&app, || downloads::active().into_iter().map(|d| d.record.id).collect()).await?;
    let now = crate::storage::now_ms();
    db().call(move |c| {
        super::settle_stale(c, &live, now)?;
        super::downloads_list(c, limit)
    })
    .await
}

pub async fn download_action(app: AppHandle, id: i64, action: String) -> CmdResult<()> {
    on_main(&app, move || downloads::action(id, &action)).await?
}

/// Fetches a failed or canceled download that can't resume once more, with Zenith's own
/// downloader. The new download takes the old one's place in the list; returns its id.
pub async fn download_again(app: AppHandle, id: i64) -> CmdResult<i64> {
    let record = db()
        .call(move |c| super::download_get(c, id))
        .await?
        .ok_or("This download is no longer in the history (downloads from incognito windows aren't kept), so it can't be fetched again.")?;
    let new_id = on_main(&app, move || super::again::start(&record)).await??;
    super::thumbs::copy_for_retry(id, new_id);
    super::thumbs::remove(Some(id), &[]);
    db().call(move |c| super::downloads_remove(c, Some(id))).await?;
    Ok(new_id)
}

pub async fn downloads_remove(id: Option<i64>) -> CmdResult<()> {
    crate::media::job::forget(id);
    crate::torrents::forget(id);
    let mut keep = db()
        .call(move |c| {
            super::downloads_remove(c, id)?;
            if id.is_none() {
                super::download_ids(c)
            } else {
                Ok(Vec::new())
            }
        })
        .await?;
    if id.is_none() {
        keep.extend(crate::media::job::active().into_iter().map(|d| d.record.id));
    }
    super::thumbs::remove(id, &keep);
    Ok(())
}

/// Returns a `data:image/...` thumbnail for a download from cache, or extracts a frame from a
/// completed video file on disk when FFmpeg is available.
pub async fn download_thumbnail(app: AppHandle, id: i64) -> CmdResult<Option<String>> {
    let active_match = on_main(&app, move || {
        downloads::active().into_iter().find(|d| d.record.id == id).map(|d| {
            let private = crate::host::tab_is_private(&d.tab_id);
            let done_path = (d.record.state == "completed").then_some(d.record.path);
            (done_path, Some(d.record.mime), private)
        })
    })
    .await?;
    let (path, mime, private) = match active_match {
        Some(v) => v,
        None => {
            if let Some(rec) = db().call(move |c| super::download_get(c, id)).await? {
                let done_path = (rec.state == "completed").then_some(rec.path);
                (done_path, Some(rec.mime), false)
            } else if let Some(p) = super::finished_path(id) {
                (Some(p), None, true)
            } else {
                (None, None, false)
            }
        }
    };
    blocking(move || super::thumbs::get_or_extract(id, path.as_deref(), mime.as_deref(), private)).await
}

/// Drags a finished download's file out of the window (onto a page's upload area or another app)
/// until it is dropped; true when it was. Only files Zenith downloaded can be dragged.
pub async fn download_drag(app: AppHandle, window: WindowHandle, id: i64) -> CmdResult<bool> {
    let path = match super::finished_path(id) {
        Some(p) => Some(p),
        None => db().call(move |c| super::completed_path(c, id)).await?,
    };
    let path = path.ok_or("This download is no longer in the list.")?;
    if !Path::new(&path).is_file() {
        return Err("The file was moved or deleted.".into());
    }
    let label = window.label().to_string();
    on_main(&app, move || {
        let hwnd = crate::host::with_win(&label, |w| w.hwnd);
        crate::platform::win::drag::drag_file(hwnd, Path::new(&path))
    })
    .await?
}
