//! CEF `App`, `BrowserProcessHandler`, and `RenderProcessHandler`.
//!
//! - Disables unsolicited Google telemetry/background services and external Chrome registry
//!   extensions.
//! - Registers the `zenith://app/` custom scheme for the trusted Svelte UI.
//! - Injects the authenticated V8 bridge ONLY into `TrustedUi` main frames; ordinary web pages
//!   receive ONLY Zenith's unprivileged page scripts (modified-click, autofill, Web Store,
//!   optional stream capture, extension popup helper).

mod pump;
mod render;

pub use pump::{destroy_message_pump, init_message_pump, quit_message_pump, run_message_pump, schedule_work};

use std::sync::{Arc, Mutex};

use cef::*;

use crate::app::bridge::{ui_dist_dir, ZenithSchemeFactory};
use crate::app::security::{TRUSTED_HOST, TRUSTED_SCHEME};
use render::{RenderState, ZenithRenderHandler};

static INITIAL_WINDOW: Mutex<Option<String>> = Mutex::new(None);

pub fn set_initial_window(label: String) {
    if let Ok(mut slot) = INITIAL_WINDOW.lock() {
        *slot = Some(label);
    }
}

fn take_initial_window() -> Option<String> {
    INITIAL_WINDOW.lock().ok().and_then(|mut s| s.take())
}

pub fn cef_str(s: CefStringUserfree) -> String {
    CefString::from(&s).to_string()
}

pub fn opt_cef_str(s: Option<&CefString>) -> String {
    s.map(|v| v.to_string()).unwrap_or_default()
}


wrap_life_span_handler! {
    struct ExternalLifeSpanHandler;

    impl LifeSpanHandler {
        fn on_after_created(&self, browser: Option<&mut Browser>) {
            if let Some(browser) = browser {
                super::track_browser(browser);
                if let Some(frame) = browser.main_frame() {
                    let url = cef_str(frame.url());
                    if !url.is_empty() && url != "about:blank" && !url.starts_with("devtools://") {
                        crate::extensions::bridge::adopt_external_url(url);
                        if let Some(host) = browser.host() {
                            host.close_browser(1);
                        }
                    }
                }
            }
        }

        fn on_before_close(&self, browser: Option<&mut Browser>) {
            if let Some(browser) = browser {
                super::untrack_browser(browser.identifier());
            }
        }
    }
}

wrap_display_handler! {
    struct ExternalDisplayHandler;

    impl DisplayHandler {
        fn on_address_change(
            &self,
            browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            url: Option<&CefString>,
        ) {
            if frame.is_some_and(|f| f.is_main() == 0) {
                return;
            }
            let uri = opt_cef_str(url);
            if uri.is_empty() || uri == "about:blank" || uri.starts_with("devtools://") {
                return;
            }
            crate::extensions::bridge::adopt_external_url(uri);
            if let Some(host) = browser.and_then(|b| b.host()) {
                host.close_browser(1);
            }
        }
    }
}

wrap_client! {
    struct ExternalClient;

    impl Client {
        fn life_span_handler(&self) -> Option<LifeSpanHandler> {
            Some(ExternalLifeSpanHandler::new())
        }
        fn display_handler(&self) -> Option<DisplayHandler> {
            Some(ExternalDisplayHandler::new())
        }
    }
}

wrap_browser_process_handler! {
    struct ZenithBrowserProcessHandler;

    impl BrowserProcessHandler {
        fn on_context_initialized(&self) {
            // Suppress Chromium background component updates, DoH auto-probing, and Google SB pings.
            if let Some(ctx) = request_context_get_global_context() {
                if let Some(mut v_false) = value_create() {
                    v_false.set_bool(0);
                    let mut err = CefString::default();
                    for pref in [
                        "component_updates.component_updates_enabled",
                        "safebrowsing.enabled",
                        "safebrowsing.enhanced",
                        "alternate_error_pages.enabled",
                        "search.suggest_enabled",
                        "net.network_prediction_options",
                    ] {
                        let _ = ctx.set_preference(Some(&CefString::from(pref)), Some(&mut v_false), Some(&mut err));
                    }
                }
                if let Some(mut v_off) = value_create() {
                    v_off.set_string(Some(&CefString::from("off")));
                    let mut err = CefString::default();
                    let _ = ctx.set_preference(Some(&CefString::from("dns_over_https.mode")), Some(&mut v_off), Some(&mut err));
                }
            }
            let mut factory = ZenithSchemeFactory::new(ui_dist_dir());
            register_scheme_handler_factory(
                Some(&CefString::from(TRUSTED_SCHEME)),
                Some(&CefString::from(TRUSTED_HOST)),
                Some(&mut factory),
            );
            crate::pdf::scheme::register(ui_dist_dir());
            // Only attach global CDP service-worker discovery when at least one extension is enabled.
            if !crate::extensions::enabled_extension_dirs().is_empty() {
                crate::app::runtime::post_ui_delayed(100, crate::extensions::runtime::init);
            }
            if let Some(label) = take_initial_window() {
                crate::app::create_initial_window(&label);
            }
        }

        fn on_schedule_message_pump_work(&self, delay_ms: i64) {
            pump::schedule_work(delay_ms);
        }

        fn default_client(&self) -> Option<Client> {
            // Adopt Chrome-created extension windows (tabs.create, welcome/uninstall) into Zenith.
            Some(ExternalClient::new())
        }

        fn default_request_context_handler(&self) -> Option<RequestContextHandler> {
            // Worker-aware request blocking for service workers & shared workers on the IO thread.
            Some(super::tab::create_request_context_handler())
        }
    }
}

wrap_app! {
    struct ZenithCefApp {
        render_state: Arc<Mutex<RenderState>>,
    }

    impl App {
        fn on_before_command_line_processing(
            &self,
            process_type: Option<&CefString>,
            command_line: Option<&mut CommandLine>,
        ) {
            let Some(cmd) = command_line else { return };
            // Privacy & engine hardening: suppress unsolicited vendor/background traffic and
            // external Chrome registry extension leakage (Phase 1 finding #1).
            for switch in [
                "disable-background-networking",
                "disable-component-update",
                "disable-component-extensions-with-background-pages",
                "disable-default-apps",
                "disable-domain-reliability",
                "disable-field-trial-config",
                "disable-sync",
                "metrics-recording-only",
                "no-first-run",
                "no-default-browser-check",
                "no-pings",
                "safebrowsing-disable-auto-update",
                "disable-external-intent-requests",
                "disable-client-side-phishing-detection",
                "disable-popup-blocking",
                "disable-speech-api",
                "disable-speech-synthesis-api",
            ] {
                cmd.append_switch(Some(&CefString::from(switch)));
            }
            cmd.append_switch_with_value(
                Some(&CefString::from("component-updater")),
                Some(&CefString::from("disable")),
            );
            // Preserve CEF's own disable-features (e.g. GlicActorUi, AutofillActorMode,
            // LensOverlay, KillOnInvalidNavigationHeaders) — overwriting them crashes
            // RuntimeStyle::CHROME child browsers during BrowserWindowFeatures init.
            let existing_df = cef_str(cmd.switch_value(Some(&CefString::from("disable-features"))));
            const EXTRA_DISABLE_FEATURES: &str =
                "AutofillServerCommunication,PasswordManagerOnboarding,MediaRouter,\
                 OptimizationHints,OptimizationGuideModelDownloading,OptimizationHintsFetching,\
                 Translate,NetworkTimeServiceQuerying,PrivacySandboxSettings4,\
                 CertificateTransparencyComponentUpdater,InterestFeedContentSuggestions,\
                 DnsOverHttps,AimServerEligibility,LensOverlay,ChromeWhatsNewUI,\
                 SpareRendererForSitePerProcess,Prerender2,OptimizationGuideOnDeviceModel,\
                 TFLiteLanguageDetectionEnabled";
            let merged_df = if existing_df.is_empty() {
                EXTRA_DISABLE_FEATURES.to_string()
            } else {
                format!("{existing_df},{EXTRA_DISABLE_FEATURES}")
            };
            cmd.append_switch_with_value(
                Some(&CefString::from("disable-features")),
                Some(&CefString::from(merged_df.as_str())),
            );
            // Browser process: attach the in-process browser-target CDP pipe and load enabled extensions.
            if opt_cef_str(process_type).is_empty() {
                if let Some(pipes) = super::browser_cdp_pipe_arg() {
                    cmd.append_switch(Some(&CefString::from("remote-debugging-pipe")));
                    cmd.append_switch_with_value(
                        Some(&CefString::from("remote-debugging-io-pipes")),
                        Some(&CefString::from(pipes)),
                    );
                }
                let ext_dirs = crate::extensions::enabled_extension_dirs();
                if !ext_dirs.is_empty() {
                    let joined = ext_dirs
                        .iter()
                        .map(|p| p.to_string_lossy().into_owned())
                        .collect::<Vec<_>>()
                        .join(",");
                    cmd.append_switch_with_value(
                        Some(&CefString::from("load-extension")),
                        Some(&CefString::from(joined.as_str())),
                    );
                }
            }
        }

        fn on_register_custom_schemes(&self, registrar: Option<&mut SchemeRegistrar>) {
            let Some(reg) = registrar else { return };
            let flags = SchemeOptions::STANDARD.get_raw()
                | SchemeOptions::SECURE.get_raw()
                | SchemeOptions::DISPLAY_ISOLATED.get_raw()
                | SchemeOptions::FETCH_ENABLED.get_raw()
                | SchemeOptions::CORS_ENABLED.get_raw();
            reg.add_custom_scheme(Some(&CefString::from(TRUSTED_SCHEME)), flags as i32);
        }

        fn browser_process_handler(&self) -> Option<BrowserProcessHandler> {
            Some(ZenithBrowserProcessHandler::new())
        }

        fn render_process_handler(&self) -> Option<RenderProcessHandler> {
            Some(ZenithRenderHandler::new(self.render_state.clone()))
        }
    }
}

pub fn create_app() -> App {
    ZenithCefApp::new(Arc::new(Mutex::new(RenderState::default())))
}
