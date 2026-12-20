//! Convert a downloaded site icon into the data URL sent with a tab update.
use base64::Engine as _;
use cef::*;
use super::TabPatch;

wrap_download_image_callback! {
    pub(super) struct FaviconDownloadCb {
        tab_id: String,
    }

    impl DownloadImageCallback {
        fn on_download_image_finished(
            &self,
            _image_url: Option<&CefString>,
            http_status_code: ::std::os::raw::c_int,
            image: Option<&mut Image>,
        ) {
            if http_status_code != 200 {
                return;
            }
            let Some(img) = image else { return };
            let (mut pw, mut ph) = (0, 0);
            if let Some(bin) = img.as_png(1.0, 1, Some(&mut pw), Some(&mut ph)) {
                let len = bin.size();
                if len > 0 && len <= 512 * 1024 {
                    let mut buf = vec![0u8; len];
                    let copied = bin.data(Some(&mut buf), 0);
                    if copied > 0 {
                        let b64 = base64::engine::general_purpose::STANDARD.encode(&buf[..copied]);
                        TabPatch { favicon: Some(format!("data:image/png;base64,{b64}")), ..TabPatch::new(&self.tab_id) }.send();
                    }
                }
            }
        }
    }
}
