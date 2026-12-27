//! The render-process side: injects the authenticated V8 bridge into `TrustedUi` main frames
//! and only Zenith's unprivileged page scripts into ordinary web pages.

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use cef::*;

use super::cef_str;
use crate::app::bridge::{bridge_init_script, IPC_EVENT_MSG, IPC_INVOKE_MSG, IPC_RESPONSE_MSG};
use crate::app::security::is_trusted_origin;
use crate::media::mse::{MSE_CHUNK_MSG, MSE_CTRL_MSG, MSE_ENDED_MSG, MSE_HOOK_SCRIPT, MSE_META_MSG};

thread_local! {
    /// Registered V8 message callbacks for `TrustedUi` main frames on `TID_RENDERER`, avoiding
    /// per-message `execute_java_script` JS source compilation on IPC replies and events.
    static RECV_CBS: RefCell<HashMap<i32, (V8Context, V8Value)>> = RefCell::new(HashMap::new());
    /// Per-frame MSE capture control callbacks (`frame_id -> (browser_id, context, fn)`).
    static MSE_CTRL_CBS: RefCell<HashMap<String, (i32, V8Context, V8Value)>> = RefCell::new(HashMap::new());
}

#[derive(Clone)]
struct TrustedMeta {
    token: String,
    window: String,
    incognito: bool,
}

#[derive(Clone, Default)]
struct PageMeta {
    private: bool,
    ext_popup_opener: Option<String>,
    media_button: bool,
    triggers_json: Option<String>,
}

#[derive(Default)]
pub(super) struct RenderState {
    trusted: HashMap<i32, TrustedMeta>,
    pages: HashMap<i32, PageMeta>,
}

wrap_v8_handler! {
    struct NativeSendHandler {
        frame: Frame,
    }

    impl V8Handler {
        fn execute(
            &self,
            _name: Option<&CefString>,
            _object: Option<&mut V8Value>,
            arguments: Option<&[Option<V8Value>]>,
            retval: Option<&mut Option<V8Value>>,
            _exception: Option<&mut CefString>,
        ) -> ::std::os::raw::c_int {
            let payload = arguments
                .and_then(|a| a.first())
                .and_then(|v| v.as_ref())
                .map(|v| cef_str(v.string_value()))
                .unwrap_or_default();
            if let Some(mut msg) = process_message_create(Some(&CefString::from(IPC_INVOKE_MSG))) {
                if let Some(args) = msg.argument_list() {
                    args.set_string(0, Some(&CefString::from(payload.as_str())));
                }
                self.frame.send_process_message(ProcessId::BROWSER, Some(&mut msg));
            }
            if let Some(ret) = retval {
                *ret = v8_value_create_undefined();
            }
            1
        }
    }
}

wrap_v8_handler! {
    struct NativeRecvHandler {
        browser_id: i32,
        context: V8Context,
    }

    impl V8Handler {
        fn execute(
            &self,
            _name: Option<&CefString>,
            _object: Option<&mut V8Value>,
            arguments: Option<&[Option<V8Value>]>,
            retval: Option<&mut Option<V8Value>>,
            _exception: Option<&mut CefString>,
        ) -> ::std::os::raw::c_int {
            if let Some(cb) = arguments.and_then(|a| a.first()).and_then(|v| v.as_ref()).filter(|v| v.is_function() != 0) {
                RECV_CBS.with(|m| {
                    m.borrow_mut().insert(self.browser_id, (self.context.clone(), cb.clone()));
                });
            }
            if let Some(ret) = retval {
                *ret = v8_value_create_undefined();
            }
            1
        }
    }
}

wrap_v8_handler! {
    struct MseSendHandler {
        frame: Frame,
        kind: &'static str,
    }

    impl V8Handler {
        fn execute(
            &self,
            _name: Option<&CefString>,
            _object: Option<&mut V8Value>,
            arguments: Option<&[Option<V8Value>]>,
            retval: Option<&mut Option<V8Value>>,
            _exception: Option<&mut CefString>,
        ) -> ::std::os::raw::c_int {
            let a = arguments.unwrap_or(&[]);
            match self.kind {
                "meta" => {
                    let mime = a.first().and_then(|v| v.as_ref()).map(|v| cef_str(v.string_value())).unwrap_or_default();
                    let is_video = a.get(1).and_then(|v| v.as_ref()).is_none_or(|v| v.bool_value() != 0);
                    let drm = a.get(2).and_then(|v| v.as_ref()).is_some_and(|v| v.bool_value() != 0);
                    if let Some(mut msg) = process_message_create(Some(&CefString::from(MSE_META_MSG))) {
                        if let Some(args) = msg.argument_list() {
                            args.set_string(0, Some(&CefString::from(mime.as_str())));
                            args.set_bool(1, i32::from(is_video));
                            args.set_bool(2, i32::from(drm));
                        }
                        self.frame.send_process_message(ProcessId::BROWSER, Some(&mut msg));
                    }
                }
                "chunk" => {
                    let cid = a.first().and_then(|v| v.as_ref()).map(|v| v.int_value()).unwrap_or(0);
                    let is_video = a.get(1).and_then(|v| v.as_ref()).is_none_or(|v| v.bool_value() != 0);
                    let mime = a.get(2).and_then(|v| v.as_ref()).map(|v| cef_str(v.string_value())).unwrap_or_default();
                    if let Some(buf) = a.get(3).and_then(|v| v.as_ref()).filter(|v| v.is_array_buffer() != 0) {
                        let len = buf.array_buffer_byte_length();
                        let ptr = buf.array_buffer_data();
                        if !ptr.is_null() && len > 0 && len <= (16 << 20) {
                            let bytes = unsafe { std::slice::from_raw_parts(ptr.cast::<u8>(), len) };
                            if let (Some(mut bin), Some(mut msg)) = (
                                binary_value_create(Some(bytes)),
                                process_message_create(Some(&CefString::from(MSE_CHUNK_MSG))),
                            ) {
                                if let Some(args) = msg.argument_list() {
                                    args.set_int(0, cid);
                                    args.set_bool(1, i32::from(is_video));
                                    args.set_string(2, Some(&CefString::from(mime.as_str())));
                                    args.set_binary(3, Some(&mut bin));
                                }
                                self.frame.send_process_message(ProcessId::BROWSER, Some(&mut msg));
                            }
                        }
                    }
                }
                "ended" => {
                    let cid = a.first().and_then(|v| v.as_ref()).map(|v| v.int_value()).unwrap_or(0);
                    if let Some(mut msg) = process_message_create(Some(&CefString::from(MSE_ENDED_MSG))) {
                        if let Some(args) = msg.argument_list() {
                            args.set_int(0, cid);
                        }
                        self.frame.send_process_message(ProcessId::BROWSER, Some(&mut msg));
                    }
                }
                _ => {}
            }
            if let Some(ret) = retval {
                *ret = v8_value_create_undefined();
            }
            1
        }
    }
}

wrap_v8_handler! {
    struct MseCtrlRegHandler {
        browser_id: i32,
        frame_id: String,
        context: V8Context,
    }

    impl V8Handler {
        fn execute(
            &self,
            _name: Option<&CefString>,
            _object: Option<&mut V8Value>,
            arguments: Option<&[Option<V8Value>]>,
            retval: Option<&mut Option<V8Value>>,
            _exception: Option<&mut CefString>,
        ) -> ::std::os::raw::c_int {
            if let Some(cb) = arguments.and_then(|a| a.first()).and_then(|v| v.as_ref()).filter(|v| v.is_function() != 0) {
                MSE_CTRL_CBS.with(|m| {
                    m.borrow_mut().insert(self.frame_id.clone(), (self.browser_id, self.context.clone(), cb.clone()));
                });
            }
            if let Some(ret) = retval {
                *ret = v8_value_create_undefined();
            }
            1
        }
    }
}

fn install_mse_hook(browser_id: i32, frame: &Frame, context: &mut V8Context) {
    let mut rv = None;
    let mut exc = None;
    if context.eval(
        Some(&CefString::from(MSE_HOOK_SCRIPT)),
        Some(&CefString::from("zenith://internal/mse.js")),
        1,
        Some(&mut rv),
        Some(&mut exc),
    ) == 0
    {
        return;
    }
    let Some(factory) = rv.filter(|v| v.is_function() != 0) else { return };
    let mut h_meta = MseSendHandler::new(frame.clone(), "meta");
    let mut h_chunk = MseSendHandler::new(frame.clone(), "chunk");
    let mut h_ended = MseSendHandler::new(frame.clone(), "ended");
    let mut h_ctrl = MseCtrlRegHandler::new(browser_id, cef_str(frame.identifier()), context.clone());
    let f_meta = v8_value_create_function(Some(&CefString::from("m")), Some(&mut h_meta));
    let f_chunk = v8_value_create_function(Some(&CefString::from("c")), Some(&mut h_chunk));
    let f_ended = v8_value_create_function(Some(&CefString::from("e")), Some(&mut h_ended));
    let f_ctrl = v8_value_create_function(Some(&CefString::from("r")), Some(&mut h_ctrl));
    let _ = factory.execute_function_with_context(Some(context), None, Some(&[f_meta, f_chunk, f_ended, f_ctrl]));
}

wrap_render_process_handler! {
    pub(super) struct ZenithRenderHandler {
        state: Arc<Mutex<RenderState>>,
    }

    impl RenderProcessHandler {
        fn on_browser_created(
            &self,
            browser: Option<&mut Browser>,
            extra_info: Option<&mut DictionaryValue>,
        ) {
            let (Some(browser), Some(info)) = (browser, extra_info) else { return };
            let id = browser.identifier();
            let role = cef_str(info.string(Some(&CefString::from("zenith_role"))));
            let Ok(mut st) = self.state.lock() else { return };
            if role == "trusted_ui" {
                let token = cef_str(info.string(Some(&CefString::from("zenith_token"))));
                let window = cef_str(info.string(Some(&CefString::from("zenith_window"))));
                let incognito = cef_str(info.string(Some(&CefString::from("zenith_incognito")))) == "1";
                if !token.is_empty() {
                    st.trusted.insert(id, TrustedMeta { token, window, incognito });
                }
            } else if role == "page" {
                let private = cef_str(info.string(Some(&CefString::from("zenith_private")))) == "1";
                let media_button = cef_str(info.string(Some(&CefString::from("zenith_media_button")))) == "1";
                let trig = cef_str(info.string(Some(&CefString::from("zenith_triggers"))));
                let triggers_json = (!trig.is_empty()).then_some(trig);
                let opener = cef_str(info.string(Some(&CefString::from("zenith_ext_opener"))));
                let ext_popup_opener = if info.has_key(Some(&CefString::from("zenith_ext_popup"))) != 0 {
                    Some(opener)
                } else {
                    None
                };
                st.pages.insert(id, PageMeta { private, ext_popup_opener, media_button, triggers_json });
            }
        }

        fn on_browser_destroyed(&self, browser: Option<&mut Browser>) {
            let Some(browser) = browser else { return };
            let id = browser.identifier();
            RECV_CBS.with(|m| {
                m.borrow_mut().remove(&id);
            });
            MSE_CTRL_CBS.with(|m| {
                m.borrow_mut().retain(|_, (bid, _, _)| *bid != id);
            });
            if let Ok(mut st) = self.state.lock() {
                st.trusted.remove(&id);
                st.pages.remove(&id);
            }
        }

        fn on_context_released(
            &self,
            browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            _context: Option<&mut V8Context>,
        ) {
            if let Some(f) = frame {
                let fid = cef_str(f.identifier());
                MSE_CTRL_CBS.with(|m| {
                    m.borrow_mut().remove(&fid);
                });
                if f.is_main() != 0 {
                    if let Some(browser) = browser {
                        let id = browser.identifier();
                        RECV_CBS.with(|m| {
                            m.borrow_mut().remove(&id);
                        });
                    }
                }
            }
        }

        fn on_context_created(
            &self,
            browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            context: Option<&mut V8Context>,
        ) {
            let (Some(browser), Some(frame), Some(context)) = (browser, frame, context) else {
                return;
            };
            let id = browser.identifier();
            let is_main = frame.is_main() != 0;
            let url = cef_str(frame.url());

            let (trusted, page) = match self.state.lock() {
                Ok(st) => (st.trusted.get(&id).cloned(), st.pages.get(&id).cloned()),
                Err(_) => return,
            };

            if let Some(meta) = trusted {
                if !is_main || !is_trusted_origin(&url) {
                    return;
                }
                let Some(global) = context.global() else { return };
                let mut handler = NativeSendHandler::new(frame.clone());
                let fn_name = CefString::from("__zenith_native_send");
                if let Some(mut func) = v8_value_create_function(Some(&fn_name), Some(&mut handler)) {
                    global.set_value_bykey(Some(&fn_name), Some(&mut func), V8Propertyattribute::default());
                }
                let mut recv_handler = NativeRecvHandler::new(id, context.clone());
                let recv_name = CefString::from("__zenith_native_on_msg");
                if let Some(mut func) = v8_value_create_function(Some(&recv_name), Some(&mut recv_handler)) {
                    global.set_value_bykey(Some(&recv_name), Some(&mut func), V8Propertyattribute::default());
                }
                let init_js = bridge_init_script(&meta.token, &meta.window, meta.incognito);
                eval_v8(context, &init_js, "zenith://internal/bridge.js");
                return;
            }

            // Untrusted page browser: NEVER install privileged IPC. Run only unprivileged page scripts.
            let page = page.unwrap_or_default();
            if let Some(trig) = &page.triggers_json {
                let js = format!("globalThis.__z_trig={trig};");
                eval_v8(context, &js, "zenith://internal/triggers.js");
            }
            eval_v8(context, crate::host::tab::PAGE_SCRIPT, "zenith://internal/page.js");
            if should_install_mse_hook(&url, page.media_button) {
                install_mse_hook(id, frame, context);
            }
            if page.media_button {
                eval_v8(context, crate::media::detect::BUTTON_SCRIPT, "zenith://internal/media-btn.js");
            }
            if is_main {
                eval_v8(context, crate::host::autofill::PAGE_SCRIPT, "zenith://internal/autofill.js");
                if !page.private {
                    eval_v8(context, crate::host::tab::STORE_SCRIPT, "zenith://internal/store.js");
                }
                let is_ext_page = url.starts_with("chrome-extension://");
                if is_ext_page || page.ext_popup_opener.is_some() {
                    let is_popup = page.ext_popup_opener.is_some();
                    let opener_opt = page.ext_popup_opener.filter(|s| !s.is_empty());
                    let opener_json = serde_json::to_string(&opener_opt).unwrap_or_else(|_| "null".into());
                    let script = crate::host::tab::EXT_POPUP_SCRIPT
                        .replace("__OPENER__", &opener_json)
                        .replace("__IS_POPUP__", if is_popup { "true" } else { "false" });
                    // Extension pages enforce MV3 CSP (`script-src 'self'`), which blocks V8 eval;
                    // `execute_java_script` runs directly on the frame bypassing page CSP.
                    frame.execute_java_script(
                        Some(&CefString::from(script.as_str())),
                        Some(&CefString::from("zenith://internal/ext-popup.js")),
                        1,
                    );
                }
            }
        }

        fn on_process_message_received(
            &self,
            browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            _source_process: ProcessId,
            message: Option<&mut ProcessMessage>,
        ) -> ::std::os::raw::c_int {
            let (Some(frame), Some(msg)) = (frame, message) else { return 0 };
            let name = cef_str(msg.name());
            if name == MSE_CTRL_MSG {
                let fid = cef_str(frame.identifier());
                let entry = MSE_CTRL_CBS.with(|m| m.borrow().get(&fid).cloned());
                if let (Some((_, mut ctx, cb)), Some(args)) = (entry, msg.argument_list()) {
                    let action = cef_str(args.string(0));
                    let cid = args.int(1);
                    if ctx.enter() != 0 {
                        let a_val = v8_value_create_string(Some(&CefString::from(action.as_str())));
                        let c_val = v8_value_create_int(cid);
                        let _ = cb.execute_function_with_context(Some(&mut ctx), None, Some(&[a_val, c_val]));
                        let _ = ctx.exit();
                    }
                }
                return 1;
            }
            if name != IPC_RESPONSE_MSG && name != IPC_EVENT_MSG {
                return 0;
            }
            let payload = msg
                .argument_list()
                .map(|a| cef_str(a.string(0)))
                .unwrap_or_default();

            if let Some(bid) = browser.map(|b| b.identifier()) {
                let entry = RECV_CBS.with(|m| m.borrow().get(&bid).cloned());
                if let Some((mut ctx, cb)) = entry {
                    if ctx.enter() != 0 {
                        let kind_v = v8_value_create_string(Some(&CefString::from(name.as_str())));
                        let data_v = v8_value_create_string(Some(&CefString::from(payload.as_str())));
                        let _ = cb.execute_function_with_context(
                            Some(&mut ctx),
                            None,
                            Some(&[kind_v, data_v]),
                        );
                        let _ = ctx.exit();
                        return 1;
                    }
                }
            }

            let js = if name == IPC_RESPONSE_MSG {
                format!("window.__ZENITH_BRIDGE__ && window.__ZENITH_BRIDGE__._recvResponse({payload});")
            } else {
                format!("window.__ZENITH_BRIDGE__ && window.__ZENITH_BRIDGE__._recvEvent({payload});")
            };
            frame.execute_java_script(
                Some(&CefString::from(js.as_str())),
                Some(&CefString::from("zenith://internal/dispatch.js")),
                1,
            );
            1
        }
    }
}

fn eval_v8(context: &mut V8Context, script: &str, name: &str) {
    let mut rv = None;
    let mut exc = None;
    let _ = context.eval(
        Some(&CefString::from(script)),
        Some(&CefString::from(name)),
        1,
        Some(&mut rv),
        Some(&mut exc),
    );
}

/// Skip patching MediaSource/SourceBuffer/setMediaKeys when the media button is off or on
/// Google search/accounts/captcha origins that do not use Zenith's MSE capture.
fn should_install_mse_hook(url: &str, media_button: bool) -> bool {
    if !media_button || !(url.starts_with("http://") || url.starts_with("https://")) {
        return false;
    }
    let Some(host) = crate::platform::urls::host_of(url) else {
        return false;
    };
    !matches!(
        host.to_ascii_lowercase().as_str(),
        "google.com"
            | "www.google.com"
            | "accounts.google.com"
            | "www.gstatic.com"
            | "recaptcha.net"
            | "www.recaptcha.net"
    )
}

#[cfg(test)]
mod tests {
    use super::should_install_mse_hook;

    #[test]
    fn mse_hook_skips_when_disabled_or_on_google_captcha_hosts() {
        assert!(!should_install_mse_hook("https://www.youtube.com/watch?v=1", false));
        assert!(should_install_mse_hook("https://www.youtube.com/watch?v=1", true));
        assert!(!should_install_mse_hook("https://www.google.com/search?q=gg", true));
        assert!(!should_install_mse_hook("https://accounts.google.com/", true));
        assert!(!should_install_mse_hook("https://www.gstatic.com/recaptcha/api.js", true));
        assert!(!should_install_mse_hook("https://www.recaptcha.net/recaptcha/api2/anchor", true));
        assert!(!should_install_mse_hook("zenith://newtab", true));
    }
}
