# Zenith Servo Migration — Phase 0 Gap Matrix & Feasibility Gate

**Date:** 2026-12-22
**Parent spec:** [servo-browser-engine-spec.md](servo-browser-engine-spec.md)
**Zenith baseline:** v0.6.1 (`15cf6b1`), `cef = "=156.7.0"` (CEF `156.0.31+ge603d97+chromium-156.0.8078.100`)
**Upstream Servo audited:** `https://github.com/servo/servo`
- `HEAD`: `03a2bfd81a36ad2441e15fc4179d7aa8cdf1db76` (fetched via `git ls-remote` on 2026-12-22)
- Latest tagged release: `v0.9.0` (`d3c09dcb1e33f1106af961a2bb2e9db953b1edf8`)
- Published crate: `servo` on crates.io (initial `0.1.0` in April 2026, iterative releases through `0.9.0`)

## Gate Decision

**Phase 0 exit:** Complete (this matrix).
**Phase 2 hard go/no-go forecast:** **NO-GO** under the current specification.
**Migration action:** Halt Phases 1–6 implementation and do not remove CEF, `cef-build/`, `extensions/`, or `scripts/cdp-session.test.ts`. Per Section 16 of the parent spec, each phase starts only after the previous exit gate passes, and unresolved upstream blockers on Windows multiprocess sandboxing and Chromium 156 compatibility parity halt CEF removal until scope is revised or upstream Servo closes the gaps.

## 1. Local Build Environment Inventory (Windows 11 x64)

| Item | Observed | Status for Phase 1 Spike |
| --- | --- | --- |
| OS | Windows 11 Enterprise `10.0.26200` (Build 26200) | Supported |
| CPU / RAM | 12 logical CPUs / **7.7 GiB RAM** | **Blocker (local host):** compiling/linking Servo + SpiderMonkey (`mozjs_sys`) + WebRender typically needs 16–32 GiB RAM |
| Disk free (`C:`) | 133.9 GiB free / 341.9 GiB used | Tight but plausible for a single Cargo profile |
| Rust toolchain | `rustc 1.100.0` / `cargo 1.100.0` (`stable-x86_64-pc-windows-msvc`) | Supported (Servo pin may require a specific nightly/MSRV) |
| MSVC | Visual Studio Build Tools 2026 (`18.7.11903.348`) at `C:\Program Files (x86)\Microsoft Visual Studio\18\BuildTools` | Supported (must verify Servo/SpiderMonkey compatibility with VS 18) |
| Node / pnpm | `v24.12.0` / `12.3.4` | Supported |
| Native tools | `git`, `cmake`, `ninja`, `python` (3.14), `uv`, `clang`, `nasm`, `perl`, `pkg-config` present | `python3` alias missing; `LIBCLANG_PATH` unset (`C:\Program Files\LLVM\bin\libclang.dll` exists) |
| GStreamer MSVC x64 | `GSTREAMER_1_0_ROOT_MSVC_X86_64` unset; `C:\gstreamer` absent | **Missing prerequisite** for `media-gstreamer` |
| Cached Servo source | None in `%USERPROFILE%\.cargo\git\checkouts` | Not pre-cached |

## 2. Requirement-by-Requirement Gap Matrix

Classification legend:
- **Supported** — available in upstream Servo or already engine-independent in Zenith.
- **Patchable** — achievable inside Zenith adapter code or a bounded patch set.
- **Upstream work required** — substantial missing functionality in upstream Servo without a drop-in patch.
- **Blocker** — violates a mandatory Phase 2 / Phase 4 / stable release gate today.

| Spec Area | Requirement | Classification | Evidence / Notes |
| --- | --- | --- | --- |
| §7.1 Process model & sandbox | Multiprocess isolation + Windows OS sandboxing before stable (in-process forbidden for stable) | **Blocker** | Upstream Servo multiprocess is off by default; Windows sandboxing (Named Pipes IPC + AppContainer/restricted token) is not production-ready. |
| §11.1 WebAuthn / passkeys | Windows Hello / platform authenticator parity with CEF | **Blocker** | Unimplemented upstream (`servo/servo#37148`), blocked on Credential Management API (`#38788`). |
| §11.1 WebRTC | Audio/video calls, screen share, ICE/DTLS/SRTP parity with Chromium 156 | **Blocker** | Upstream Servo has early GStreamer/DOM scaffolding only; not production parity. |
| §11.1 Top-sites compat | Full Chromium 156 HTML/CSS/JS parity | **Upstream work required** | Servo v0.9.0 improved CSS Grid and complex apps, but no formal Zenith parity matrix exists yet and parity against Chromium 156 is unproven. |
| §11.1 WebGPU / WebGL2 | WebGPU + WebGL/WebGL2 fallback | **Patchable** | WebGPU exists via `wgpu` behind `dom.webgpu.enabled` preference; requires conformance/stability testing on target Windows GPUs. |
| §11.1 PDF viewer | Built-in PDF viewer (view + save) | **Patchable** | Servo has no native PDF renderer, but Zenith already bundles `pdfjs-dist` (`6.5.438`) and `pdf-lib` (`1.17.1`) for `pdf.html` on `zenith://pdf/`. |
| §11.2 HTML5 media + H.264/AAC | Standard `<audio>`/`<video>` playback via GStreamer or bundled backend | **Patchable** | `libservo` supports opt-in `media-gstreamer` on Windows; needs MSVC GStreamer install, minimal plugin trimming, size check against 150 MiB/400 MiB budgets, and H.264/AAC licensing review. |
| §11.2 Widevine DRM | Explicitly unsupported with clear site notice | **Supported** (with UI work) | Matches upstream Servo (no EME/Widevine). Requires removing `cef-build/patches/0002-zenith-widevine-cdm-registration.patch` and adding an unsupported-DRM notice UI. |
| §7.2 Embedding API | OS-agnostic `EngineAdapter` / `WebViewHandle` over `libservo` | **Patchable** | `libservo` exposes `Servo`, `ServoBuilder`, `WebView`, `WebViewBuilder`, `WebViewDelegate`, and `EventLoopWaker`. Requires replacing 30 Rust files importing `cef::` and 22 `wrap_*!` handler macros. |
| §7.3 Trusted UI bridge | Origin-isolated `zenith://app/` IPC bridge | **Supported** (logic) / **Patchable** (transport) | `apps/desktop/src-tauri/src/app/security.rs` (`GenerationTable`, `BridgeToken`, `is_trusted_origin`, `authorize_invoke`, `resolve_asset_path`, `verify_runtime_manifest`) has zero `cef::` imports. Transport in `app/bridge.rs` must move off CEF process messages and V8 hooks. |
| §8.1 Single-window compositing | WebRender / shared GPU surface replacing child HWNDs and overlay leases | **Patchable** | Eliminates `host/placement.rs` (576 lines) and Win32 region cutouts, but requires adapting `apps/desktop/src/platform/layout.svelte.ts` (449 lines) and `webview-api.ts` from HWND overlay cutouts to compositor layers. |
| §8.2 Input, DPI, IME, fullscreen | Mixed-DPI, IME, clipboard, DnD, accelerators, fullscreen | **Upstream work required** | Needs verification inside embedded `libservo` on Windows 11 mixed-DPI displays; some edge cases (e.g. IME/native menus/pointer capture) may require upstream fixes. |
| §8.2 Accessibility | Windows UI Automation tree for chrome + web content | **Patchable** | Servo integrates AccessKit (`TreeUpdate` streams), which maps to Windows UIA; needs embedding wiring and screen-reader QA. |
| §9 Extensions | Drop Chrome/MV3; keep registry untouched; show notice | **Supported** (scope drop) | `extensions/` (`9` files) can be removed at Phase 6 cutover; registry retention matches `storage/migration.rs` pattern. |
| §10.1 Content blocking | `adblock` (`0.13`) in fetch layer + cosmetic CSS | **Supported** (engine) / **Patchable** (hook) | `apps/desktop/src-tauri/src/blocker/mod.rs` is pure Rust, thread-safe, serialized, and bounded against hostile lists. Needs wiring into Servo's resource pipeline and isolated style injection. |
| §10.2 Privacy & Safe Browsing | Zero telemetry; optional local hash blocklist | **Supported** | `apps/desktop/src-tauri/src/security/mod.rs` already implements offline SHA-256 prefix matching (`threats.bin`), `classify_download`, `write_motw`, and `validate_external_protocol`. Only `PendingCertError`, `PendingDownloadConfirm`, and `queue_cert_error` touch CEF types. |
| §11.3 Downloads, media sniff, torrents | Preserved download worker, HLS/DASH sniff, `librqbit` | **Patchable** | `media/sniff.rs` (491 lines) uses CEF `ResourceRequestHandler`, `CookieManager`, and DevTools `Runtime.evaluate`; must move onto Servo request/response/cookie/eval hooks. |
| §12 WebDriver E2E | Native WebDriver replacing CDP test harness | **Patchable** | Servo includes a built-in HTTP WebDriver server, with known edge cases on modal dialogs and `<select>`. Requires rewriting `scripts/cdp-session.test.ts` and `apps/desktop/scripts/dev/e2e/` (`11` case files). |
| §12 Built-in DevTools | Docked/embedded inspector UI for console, network, DOM | **Upstream work required** | Servo speaks the **Firefox Remote Debug Protocol** (external Firefox attaches via `about:debugging`); it does not embed an in-app DevTools panel like `host/devtools_view.rs` (508 lines). Either revise §12 to external Firefox DevTools or build/embed an inspector frontend. |
| §14 Data migration & paths | Engine-versioned Servo storage dir, pre-migration backup, notice | **Patchable** | `storage/mod.rs` and `storage/migration.rs` currently implement `WebView2` -> `CEF/v1` (`pre-cef-backup`); add `Servo/v1` and `pre-servo-backup` without altering `CEF/v1` or `WebView2/`. `MigrationNotice.svelte` text and `engine_info` contract currently report CEF fields. |
| §13 Budgets | <=150 MiB installer, <=400 MiB installed, <1 s cold UI start, <=120 MB 1-tab overhead | **Unknown / Unmeasured** | Cannot be measured until a Phase 1 Windows build completes with trimmed GStreamer plugins. |
| §15 Packaging & entry point | Native executable replacing CEF `bootstrap.exe` + `cdylib` | **Patchable** | `apps/desktop/src-tauri/src/lib.rs` exports `RunWinMain` / `RunConsoleMain` for CEF's `bootstrap.exe`. Servo builds as a direct Rust binary with `zenith-sign` / `minisign-verify` updater reused intact. |

## 3. Codebase Coupling Inventory

### 3.1 Rust files importing `cef::` (`30` files)

- **App / runtime / bridge:** `app/bridge.rs` (553 lines), `app/mod.rs` (251), `app/runtime.rs` (502)
- **CEF app & pump:** `host/cef_app/mod.rs` (267), `host/cef_app/pump.rs` (148), `host/cef_app/render.rs` (298)
- **Host core & windowing:** `host/accelerators.rs` (144), `host/chrome.rs` (529), `host/devtools.rs` (356), `host/devtools_view.rs` (508), `host/downloads.rs` (491), `host/fast_download.rs` (152), `host/focus.rs` (111), `host/mod.rs` (239), `host/page_tools.rs` (240), `host/profile.rs` (153)
- **Host tabs:** `host/tab/context_menu.rs` (168), `host/tab/events.rs` (583), `host/tab/favicon.rs` (36), `host/tab/find.rs` (90), `host/tab/mod.rs` (612), `host/tab/new_window.rs` (267), `host/tab/permissions.rs` (374), `host/tab/requests.rs` (343), `host/tab/scripts.rs` (321), `host/tab/warm.rs` (176)
- **Domain hooks:** `media/sniff.rs` (491), `pdf/context_menu.rs` (206), `pdf/scheme.rs` (93), `security/mod.rs` (564)

Additional non-`cef::` coupling: `host/placement.rs` (576 lines, child-HWND z-order/regions), `host/window_proc.rs` (179), `lib.rs` (57, `bootstrap.exe` exports), `app/commands.rs` (`CEF_ENGINE_VERSION`, `engine_info`), `storage/mod.rs` (`cef_data()`, `migration_backups()`), `storage/migration.rs`, `extensions/` (`9` files, retired at Phase 6), and `cef-build/` (`args.gn`, `build-cef.ps1`, `manifest.json`, patches `0001`–`0004`). Total files mentioning `cef`, `chromium`, or `webview2`: `70`.

### 3.2 CEF handler / callback macros to replace (`22`)

`wrap_app!`, `wrap_browser_process_handler!`, `wrap_client!`, `wrap_context_menu_handler!`, `wrap_cookie_visitor!`, `wrap_delete_cookies_callback!`, `wrap_dev_tools_message_observer!`, `wrap_display_handler!`, `wrap_download_handler!`, `wrap_download_image_callback!`, `wrap_find_handler!`, `wrap_focus_handler!`, `wrap_keyboard_handler!`, `wrap_life_span_handler!`, `wrap_load_handler!`, `wrap_permission_handler!`, `wrap_render_process_handler!`, `wrap_request_context_handler!`, `wrap_request_handler!`, `wrap_resource_request_handler!`, `wrap_scheme_handler_factory!`, `wrap_task!`.

### 3.3 Preserved IPC contract

- **Domain commands:** `174` commands in `apps/desktop/src-tauri/src/app/handlers.rs` (including `ext_*` commands to retire or stub only at cutover, and `engine_info` whose CEF-specific fields need a versioned schema decision).
- **Window/event plugin commands:** `19` match arms in `apps/desktop/src-tauri/src/app/bridge.rs` (`plugin:window|*` and `plugin:event|*`, including `toggle_maximize` / `internal_toggle_maximize`).
- **Backend events emitted (`34`):** `app-close-requested`, `bookmarks-changed`, `card-save-offer`, `cert-error`, `devtools-changed`, `download`, `download-exists`, `download-warning`, `ext-badge`, `external-protocol`, `ext-install`, `find-result`, `insecure-form`, `media-changed`, `media-request`, `media-tool-progress`, `notes-changed`, `open-urls`, `password-save-offer`, `password-suggest`, `password-suggest-close`, `permission-request`, `popup-blocked`, `safebrowsing-block`, `settings-changed`, `shortcut`, `tab-close-request`, `tab-created`, `tab-focused`, `tab-open-request`, `tab-update`, `torrent-error`, `update-status`, `vault-status`.

### 3.4 Storage & migration paths

- Roaming (`%APPDATA%\dev.zenith.browser\`): `session.json`, `settings.json`, `window.json`, `zenith.db`, `vault.json`, `vault.bin`, `windows/`, `pre-cef-backup/`.
- Local (`%LOCALAPPDATA%\dev.zenith.browser\`): `WebView2/` (legacy), `CEF/v1/` (active), `extensions/`, `filters/`, `wallpapers/`, `security/threats.bin`.
- Target Servo additions (not created yet): `CEF/v1/` stays untouched alongside `WebView2/`; new engine dir (`Servo/v1/`) and backup dir (`pre-servo-backup/`).

### 3.5 CDP / E2E assumptions to replace

- Test harness files coupling to CDP: `scripts/cdp-session.test.ts`, `apps/desktop/scripts/dev/cdp.mjs`, `apps/desktop/scripts/dev/cdp-session.mjs`, `apps/desktop/scripts/dev/contexts.mjs`, `apps/desktop/scripts/dev/e2e.mjs`, `apps/desktop/scripts/dev/run.ps1`, `apps/desktop/scripts/measure-blocking.mjs`.
- E2E suites (`11` in `apps/desktop/scripts/dev/e2e/cases/`): `basics.mjs`, `downloads.mjs`, `extensions.mjs` (retire), `pages.mjs`, `pdf.mjs`, `phase4.mjs`, `restart.mjs`, `settings.mjs`, `tabs.mjs`, `tooltips.mjs`, `windows.mjs`.
- Production code coupling to CDP pipes: `host/devtools.rs` (`browser_cdp`, `eval_js`, anonymous Windows pipe `--remote-debugging-io-pipes`) used by `media/sniff.rs` and `host/profile.rs` (`Emulation.setEmulatedMedia`, `Network.clearBrowserCache`, `Storage.clearDataForOrigin`).

## 4. Recommended Next Decisions Before Starting Phase 1

1. **Resolve Phase 2 hard gate policy:** Either wait for upstream Servo Windows AppContainer sandboxing, WebAuthn/Credential Management, and WebRTC parity, or explicitly revise the spec to allow a preview/experimental build without full Chromium 156 parity (never deleting CEF until revised gates pass).
2. **Resolve DevTools expectation (§12):** Accept external Firefox Remote Debug Protocol (`about:debugging`) instead of an embedded docked DevTools panel, or scope a separate inspector UI project.
3. **Provision a build host for Phase 1 spike:** >=16–32 GiB RAM, GStreamer MSVC x64 (`GSTREAMER_1_0_ROOT_MSVC_X86_64`), `LIBCLANG_PATH=C:\Program Files\LLVM\bin`, `python3` alias, and confirm VS Build Tools 2026 compatibility with Servo/SpiderMonkey.
4. **Formalize the top-sites compatibility matrix** and H.264/AAC redistribution review before Phase 1 exit.
