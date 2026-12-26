# Zenith Servo Browser Engine Specification

**Status:** Proposed; requirements gathered through stakeholder interview  
**Date:** 2026-12-22  
**Scope:** Replace the bundled Chromium Embedded Framework (CEF 156.7.0 / Chromium 156.0.31) runtime with a pinned, Rust-native Servo engine while retaining Zenith's identity, Svelte 5 interface, pure-Rust backend architecture, and Windows 11 x64 release target.  
**Implementation authorization:** This document is a specification only. No implementation is included or implied by its creation.

## 1. Executive summary

Zenith v0.6.1 is a pure CEF + Rust + Svelte 5 desktop browser for Windows 11 x64 with no Tauri, wry, or WebView2 runtime dependencies (`apps/desktop/src-tauri/Cargo.toml`). CEF provides Chromium 156 web compatibility, sandboxing, and extensions, but carries a large C++/Chromium build and patch surface, multi-process Chromium overhead, and external native child-HWND placement complexity (`host/placement.rs`, `host/chrome.rs`).

The selected direction is a **full production migration from CEF to Servo**:

- Remove CEF completely once Servo satisfies every release gate in this specification. Do not maintain two permanent production engines.
- Host **both** the trusted Svelte 5 UI and untrusted web content inside Servo with a strict origin-isolated IPC bridge and no second web engine.
- Keep **Windows 11 x64** as the sole release target for the first stable Servo release while keeping the internal engine adapter interface OS-agnostic.
- Start with **in-process Servo** for the initial integration spike, but require **multiprocess isolation and OS sandboxing** before stable release.
- Composite the trusted Svelte UI and tab WebViews into a **single native Win32 window** via WebRender / shared GPU surface, eliminating Win32 child-HWND z-order and overlay-lease management.
- Pin one upstream **Servo git revision** with a small, documented, auditable patch set (mirroring the current `cef-build/` workflow).
- **Drop Chrome/MV3 extension compatibility** for the first stable Servo release, relying on built-in Zenith features (`blocker/`, dark mode, `vault/`) plus a minimal future userscript/WebExtension roadmap.
- Support standard HTML5 audio/video (via GStreamer or a bundled media backend) plus H.264/AAC where licensed; mark **Widevine DRM** explicitly unsupported for the first stable Servo release.
- Integrate the existing Rust `adblock` crate (`0.13`) directly into Servo's network fetch layer with cosmetic CSS injection, preserve zero unsolicited telemetry, and replace Google Safe Browsing with an optional privacy-preserving blocklist (or defer Safe Browsing to post-stable).
- Target Servo's native **WebDriver** and built-in DevTools protocol/inspector for debugging and E2E testing; explicitly drop Chrome CDP parity.
- **Preserve all Zenith-owned data** (profiles, settings, sessions, history, bookmarks, notes, vault, downloads, blocker lists) and start website cookies, cache, site storage, and permissions fresh with a pre-upgrade notice and untouched legacy CEF backup.
- Require **full parity with current CEF website compatibility** (including WebRTC, WebGPU, WebAuthn/passkeys, and built-in PDF viewing) before removing CEF, and retain the current CEF size/memory budgets.

> **Key feasibility warning:** Requiring full Chromium 156 web-compatibility parity (specifically WebRTC, WebGPU, WebAuthn/passkeys, and PDF viewing) *and* Windows multiprocess OS sandboxing *before* stable release is a high-bar gate relative to current upstream Servo maturity. Phase 2 and Phase 4 define hard go/no-go gates so any unresolved upstream gap blocks CEF removal rather than shipping a regressed browser silently.

## 2. Problem statement

Replacing CEF with Servo shifts Zenith from a C++/Chromium wrapper to a Rust-native browser engine. The migration targets four concrete structural improvements:

1. **Single-language engine boundary:** Eliminate the C++/CEF ABI, `cef-build/` GN/Chromium build pipeline, and cross-language callback plumbing in favor of a Rust-native engine crate with direct Rust integration for `blocker/`, `media/`, `pdf/`, and `storage/`.
2. **Unified GPU compositing:** Replace Win32 child-HWND embedding, `ResizeObserver` placeholder rectangles, and overlay leases with WebRender compositing of trusted chrome and web content inside one native window.
3. **Direct network and blocking control:** Call the existing thread-safe `adblock` crate inside Servo's resource pipeline without Chromium UI-thread hops or C++ request-handler shims.
4. **Reduced vendor surface:** Remove Chromium's large bundled surface, Google-derived services, and CEF release lag in favor of a pinned, auditable Servo revision.

## 3. Goals

### 3.1 Product goals

- Preserve Zenith's minimalist Zen-style Svelte 5 interface and all non-extension, non-DRM stable features.
- Achieve parity with current CEF website compatibility (including WebRTC, WebGPU, WebAuthn/passkeys, and built-in PDF viewing) before replacing CEF on the stable channel.
- Maintain Zenith's no-telemetry, no-account posture with zero unsolicited vendor network calls.
- Provide strong content blocking (EasyList/EasyPrivacy network + cosmetic filtering) as a first-class built-in capability.
- Stay within or below current CEF installer, installed-size, startup, and memory budgets.

### 3.2 Engineering goals

- Isolate Servo-specific code behind an OS-agnostic engine adapter trait so feature domains remain engine-independent.
- Preserve existing command names, event names, settings/session JSON shapes, and Zenith-owned storage paths per `AGENTS.md`.
- Keep untrusted pages, frames, and workers unable to reach the trusted UI IPC bridge.
- Keep upstream Servo revision, Cargo features, media backend binaries, patches, and third-party licenses reproducible and auditable.
- Maintain automated security tracking for Servo, Rust dependencies, WebRender/Skia/GStreamer, and TLS stacks.

## 4. Non-goals and scope boundaries

The first stable Servo release does **not** aim to:

- Support macOS, Linux, Windows ARM64, or Windows 10. Target is **Windows 11 x64 only**.
- Support Chrome Web Store, CRX2/CRX3 packages, Manifest V3 service workers, or Chrome extension APIs (`extensions/` is retired from the stable Servo contract).
- Support Widevine DRM or any protected-media playback/downloading.
- Maintain Chrome DevTools Protocol (CDP) compatibility or existing `scripts/cdp-session.test.ts` protocol assumptions.
- Maintain CEF as a permanent fallback or user-selectable dual engine once stable migration completes.
- Migrate CEF cookies, HTTP cache, localStorage, IndexedDB, service/shared-worker storage, or Chromium site permissions.
- Require Google Safe Browsing hash-lookup parity as a stable release blocker.

## 5. Decisions from stakeholder interview

| Area | Decision |
| --- | --- |
| Migration goal | Full production replacement; remove CEF completely once release gates pass |
| Trusted UI host | Servo hosts both trusted Svelte 5 UI and untrusted web content; no second web engine |
| Platform target | Windows 11 x64 only for first stable release; OS-agnostic engine adapter interface |
| Process model & sandbox | In-process Servo for initial spike; multiprocess isolation + OS sandboxing required before stable |
| Rendering & compositing | Single native Win32 window via WebRender/shared GPU surface; eliminate child-HWND overlay leases |
| Extensions | Drop Chrome/MV3 extensions for first stable; rely on built-in features + future userscript/WebExtension roadmap |
| Media & DRM | HTML5 audio/video (GStreamer or bundled backend) + H.264/AAC where licensed; Widevine DRM explicitly unsupported |
| Engine distribution | Pinned upstream Servo git revision + small, documented, auditable patch set |
| Data migration | Preserve all Zenith-owned data; fresh cookies/cache/site storage/permissions; pre-upgrade notice + untouched legacy CEF backup |
| DevTools & automation | Servo native WebDriver + built-in DevTools protocol/inspector; drop Chrome CDP parity |
| Content blocking & Safe Browsing | Hook existing Rust `adblock` crate into Servo network fetch + cosmetic CSS; zero telemetry; optional privacy-preserving blocklist or defer Safe Browsing |
| Web compatibility gate | Full parity with current CEF website compatibility (WebRTC, WebGPU, WebAuthn/passkeys, built-in PDF viewer) before stable |
| Size & performance budgets | Retain current CEF budgets (<=150 MiB installer, <=400 MiB installed, <1 s cold UI start, <=120 MB app overhead) |

## 6. Current CEF architecture and migration inventory

### 6.1 Files directly coupled to CEF

Based on current `apps/desktop/src-tauri/src/` imports:

- **Application & trusted UI bridge:** `app/bridge.rs`, `app/mod.rs`, `app/runtime.rs`
- **Engine & message pump:** `host/cef_app/mod.rs`, `host/cef_app/pump.rs`, `host/cef_app/render.rs`
- **Windowing, placement & chrome:** `host/chrome.rs`, `host/placement.rs`, `host/focus.rs`, `host/accelerators.rs`, `host/window_proc.rs`
- **Tab lifecycle & features:** `host/tab/` (`mod.rs`, `context_menu.rs`, `events.rs`, `favicon.rs`, `find.rs`, `new_window.rs`, `permissions.rs`, `requests.rs`, `scripts.rs`, `sleep.rs`, `warm.rs`)
- **DevTools & debugging:** `host/devtools.rs`, `host/devtools_view.rs`, `host/debug.rs`, `scripts/cdp-session.test.ts`
- **Downloads & page tools:** `host/downloads.rs`, `host/fast_download.rs`, `host/page_tools.rs`, `host/profile.rs`
- **Domain hooks:** `media/sniff.rs`, `pdf/context_menu.rs`, `pdf/scheme.rs`, `security/mod.rs`
- **Retired for stable Servo:** `extensions/` (Chrome/MV3 runtime), `cef-build/` (`args.gn`, `build-cef.ps1`, `manifest.json`, `patches/`)

### 6.2 Engine-independent components to preserve

- Svelte 5 feature UI and stores (`apps/desktop/src/features/`) for tabs, Spaces, Essentials, pins, split view, Glance, bookmarks, history, settings, profiles, palette, sidebar, toolbar, shortcuts, downloads, notes, vault, onboarding, and updates.
- Plain `.ts` logic and colocated `*.test.ts` suites.
- Rust storage and domain modules: `bookmarks/`, `history/`, `notes/`, `profiles/`, `search/`, `session/`, `settings/`, `shortcuts/`, `storage/`, `vault/` (Argon2id + AES-256-GCM), `torrents/` (`librqbit`), `updates/` (`minisign-verify`), `blocker/` (`adblock = "0.13"`), and `importer/`.
- Existing command names, event names, settings/session JSON shapes, and storage paths (`storage::Paths`).
- `apps/desktop/src/platform/` contract (adapting `layout.svelte.ts`, `rects.ts`, and `webview-api.ts` where child-HWND rects become compositor regions).

## 7. Target Servo architecture

### 7.1 Process and trust model

**Phase 1 spike (in-process):**

- Single OS process running Rust host, Svelte 5 trusted UI WebView, and content WebViews via `libservo`.
- Used solely to prove embedding, WebRender compositing, Svelte 5 rendering, IPC isolation, media, and basic navigation.
- **Must not** ship as stable.

**Stable release (multiprocess + sandboxed):**

- **Application / browser process:** Owns Win32 window, WebRender compositor, IPC command router, profiles, settings, sessions, SQLite/JSON stores, vault, downloads, torrents, updater, and `adblock` filter engine.
- **Trusted UI WebView / process:** Loads only packaged local Svelte 5 assets (or explicit dev URL in debug builds). Exposes the typed Zenith command/event bridge.
- **Content processes:** Spawned per origin/site-isolation policy with Windows OS sandboxing (restricted token / AppContainer / job object / integrity level) and zero access to Zenith's privileged IPC bridge.
- **Network / resource service:** Enforces `adblock` filtering, cookie/storage partitioning per profile and incognito context, TLS verification, and privacy defaults.

Untrusted web content, iframes, workers, downloaded files, and navigation errors remain untrusted input. No origin string, DOM message, or page-supplied tab ID may authorize privileged host commands.

### 7.2 OS-agnostic engine adapter boundary

Introduce an internal engine trait under `host/` (for example, `EngineAdapter` and `WebViewHandle`) isolating Servo types from feature domains. It covers:

- Engine initialization, shutdown, and profile/incognito context creation.
- WebView creation, destruction, generation-tagged ID mapping to stable Zenith tab IDs.
- Navigation (`load`, `reload`, `stop`, `back`, `forward`), URL/title/favicon/loading/audio/error/crash events.
- Compositor region updates (logical/physical bounds, z-order, clip, visibility, opacity, fullscreen).
- Focus, keyboard/mouse/touch/pen/IME input routing, clipboard, drag-and-drop, and accelerator interception.
- Zoom, find-in-page, print/save, page source, context menus, and permission prompts.
- Cookie, cache, and site-storage clearing.
- Request/response observation hooks (`blocker/`, `media/sniff.rs`, `pdf/scheme.rs`).
- Download start/progress/save handoff to Rust download workers.
- WebDriver and built-in DevTools endpoints.
- Trusted UI message transport and event dispatch.

### 7.3 Trusted UI bridge

Replace `app/bridge.rs`'s CEF message routing with a Servo-hosted trusted-origin bridge:

- Installed **only** on the trusted internal scheme/origin serving packaged Svelte 5 assets.
- Never installed on ordinary content WebViews or inherited via `window.open`, iframes, redirects, custom schemes, or drag-and-drop.
- Fails closed immediately if the trusted WebView attempts to navigate away from the trusted origin.
- Preserves existing typed command/event names and JSON payload schemas wherever feasible so Svelte stores require minimal churn.

### 7.4 Profile and incognito contexts

- Each Zenith profile keeps its own process identity, single-instance key, app data directory, and Servo storage directory.
- Add a new engine-versioned directory via `storage::Paths` (distinct from the legacy CEF directory). Never mutate or reinterpret CEF profile folders as Servo profiles.
- **Incognito:** Isolated non-persistent in-memory Servo storage/cookie/cache context; no history, download history, session, or changed settings written to disk; destroyed completely when the final incognito tab/window closes. Ensure `torrents/` and `media/` workers do not persist private metadata or reuse private cookies after context destruction.

## 8. Rendering, compositing, input, and accessibility

### 8.1 Single-window WebRender compositing

Replace CEF's native child-HWND model (`host/placement.rs`, overlay leases) with a single native Win32 window hosting a shared WebRender/GPU surface:

- The trusted Svelte 5 UI renders as the top compositor layer (or via explicit alpha-composited regions) with live content WebViews rendered underneath.
- Split view (1–4 panes), stacked/grid layouts, animated transitions, and Glance render as compositor layers/clip rects with zero Win32 child-window flicker or one-frame HWND offsets.
- Transparent floating UI (command palette, menus, popovers, compact chrome) composites directly over live web pages and video.
- `apps/desktop/src/platform/layout.svelte.ts` and `rects.ts` emit compositor region geometry rather than native window bounds.

### 8.2 Input, windowing, and accessibility parity

Must preserve:

- Native Win32 window-edge resize responsiveness independent of busy JS in content or chrome.
- Correct per-monitor mixed-DPI scaling and live monitor-move transitions.
- Keyboard, mouse, touch, pen, IME composition, text selection, clipboard, drag-and-drop, scroll chaining, and pointer capture.
- Customizable Zenith accelerators intercepted before web content without breaking AltGr or reserved editing chords.
- HTML fullscreen, window fullscreen, and exit/crash recovery.
- Windows UI Automation / accessibility tree for both trusted Svelte chrome and web content, high contrast, and keyboard-only navigation.

## 9. Extensions and future roadmap

- **First stable Servo release:** Chrome Web Store, CRX2/CRX3, unpacked Chrome extensions, MV3 service workers, `declarativeNetRequest`, extension popups/options, native messaging, and extension badges are **out of scope**.
- Rely on built-in Zenith capabilities for the core use cases previously served by extensions: `blocker/` (ad/tracker blocking), built-in dark mode/reader CSS injection, and `vault/` (passwords/autofill).
- Retain the existing extension registry file untouched on disk so user data is never silently destroyed; display an informational migration notice stating extensions are unavailable in Servo-based Zenith.
- Post-stable roadmap may define a minimal, sandboxed userscript or lightweight WebExtension subset without committing to Chrome Web Store parity.

## 10. Content blocking, privacy, and security

### 10.1 Built-in content blocking

- Hook the existing Rust `adblock` crate (`0.13`, EasyList/EasyPrivacy, full regex) directly into Servo's network fetch layer on worker threads (no UI-thread blocking).
- Support resource types, domain/third-party constraints, exception/important rules, per-site disable state, counters, and existing list update settings.
- Inject cosmetic element-hiding CSS into page documents in an isolated style layer.
- Preserve first-party document protections and enforce bounded parsing/regex/memory limits to prevent malicious filter lists from hanging or crashing the browser.

### 10.2 Telemetry and Safe Browsing

- Zero unsolicited telemetry, metrics, variations, crash uploads, or vendor home-phoning.
- Google Safe Browsing is **not** a stable release blocker. Replace it with an optional, privacy-preserving local/hash-based blocklist or defer Safe Browsing to post-stable.
- Verify a fresh profile with no navigation produces zero unexpected outbound network connections; document every permitted destination (user-initiated navigation, filter list updates, Zenith signed app updates, optional search suggestions, FFmpeg/yt-dlp background helper download if enabled).

### 10.3 Hardening

- Multiprocess site isolation and Windows OS sandboxing must be active for stable release.
- Strict TLS certificate validation with clear interstitial UI; no silent bypass.
- Informed permission prompts (deny-by-default) for camera, microphone, geolocation, clipboard, notifications, MIDI, and local file access.
- External protocol launch prompts (keeping `magnet:` as the deliberate Zenith-handled exception).
- Safe filenames and Mark of the Web on downloaded files.
- No sensitive logging of cookies, passwords, tokens, full media URLs, or incognito activity.

## 11. Web compatibility, media, downloads, and PDF

### 11.1 Mandatory stable compatibility parity gate

Per stakeholder requirement, the stable Servo release must achieve parity with current CEF website compatibility before CEF is removed:

- Core HTML/CSS/JS standards across Zenith's top-sites and web-app regression matrix (no critical layout, auth, or JS breakage on mainstream apps).
- **WebRTC** (audio/video calls, screen share, ICE/DTLS/SRTP).
- **WebGPU** (plus WebGL/WebGL2 fallback where supported by hardware).
- **WebAuthn / passkeys** integrated with Windows Hello / platform authenticator.
- **Built-in PDF viewer** (porting `pdf/scheme.rs` and `pdf/context_menu.rs` or embedding a pure-Rust/PDF.js viewer on an isolated internal origin).
- Print/save-as, find-in-page, zoom, view source, and OAuth/payment `window.opener` popup flows.

### 11.2 Media and DRM

- Standard HTML5 `<audio>`/`<video>` playback via GStreamer or a vetted bundled Windows media backend.
- H.264 and AAC support where licensing/redistribution review permits (or clean documentation of system/codec packaging).
- **Widevine DRM is explicitly unsupported** for the first stable Servo release. Protected streaming sites that require Widevine must fail predictably with a clear compatibility notice (no silent broken playback).

### 11.3 Downloads and torrents

- Preserve download records, safe filenames, pause/resume/retry/cancel, progress events, and Mark of the Web.
- Preserve `media/sniff.rs` equivalent hooks (HLS/DASH/plain-file detection using the owning profile's cookies, Referer/Origin/User-Agent propagation, HTTPS downgrade prevention).
- Preserve native MP4 merge, optional verified FFmpeg/yt-dlp background downloads, and `librqbit` magnet/torrent streaming.

## 12. DevTools and automation

- Integrate **Servo's native WebDriver** server for automated E2E browser testing (replacing Chromium CDP test harnesses).
- Integrate **Servo's built-in DevTools protocol/inspector** for page inspection, console, network, and DOM debugging.
- Chrome DevTools Protocol (CDP) parity and `scripts/cdp-session.test.ts` protocol compatibility are **explicitly dropped**; rewrite E2E automation tests against WebDriver before Phase 3 exit.
- Remote debugging/WebDriver endpoints must be opt-in, loopback-only, and disabled by default in release builds (honoring debug build / `remote-debug` feature gating similar to current `Cargo.toml`).

## 13. Lightweight budgets and measurement gates

Retain the current CEF release budgets as provisional ceilings for the stable Servo release:

- NSIS installer (offline-capable browser, excluding optional FFmpeg/yt-dlp helpers): **<=150 MiB**.
- Installed browser (UI + Servo runtime + required media backend): **<=400 MiB** (excluding user data, cache, symbols, optional media tools).
- Cold process start to visible trusted UI: **<1 second** on the reference Windows 11 x64 workload.
- App-owned overhead with one ordinary tab (host + trusted UI + browser/compositor private bytes): **<=120 MB**.
- Total one-tab memory lower than current stable Chrome, Edge, Firefox, and Zen under matched fresh-profile conditions.
- Report 5-tab/10-tab memory, sleeping-tab recovery, idle CPU, GPU memory, frame times, and input latency.
- Do not disable OS sandboxing or site isolation solely to meet resource budgets.

## 14. Data migration and upgrade experience

### 14.1 Preserved Zenith-owned data

Retain without silent schema resets across every profile:

- Profile list, last-used profile, names, colors, avatars, shortcuts, and process identity.
- Settings, keyboard bindings, Spaces, Essentials, pins, split/session metadata, open tab URLs, and onboarding completion.
- History, bookmarks (tree, tags, keywords, workspaces, backups), notes, and download records.
- Password vault, payment cards, recovery metadata, and wallpapers.
- Blocker filter lists, custom rules, per-site state, torrent metadata/downloaded files, and untouched extension registry preferences.

### 14.2 Intentionally fresh website state

Do **not** migrate from CEF:

- Cookies or website sign-ins.
- HTTP cache, localStorage, IndexedDB, Cache Storage, service/shared-worker storage, or site data.
- Chromium/CEF site permission decisions.

### 14.3 Notice, backup, and rollback

- Show a one-time pre-upgrade migration notice requiring acknowledgement that sites will be signed out and Chrome/MV3 extensions will be unavailable.
- Preserve legacy CEF profile directories untouched until the user explicitly deletes them.
- Create and verify integrity of pre-migration backups of JSON/SQLite application data before first write.
- Make startup migration idempotent and resumable after forced termination.
- Provide a rollback path to the prior signed CEF package plus untouched legacy data during the preview/transition window.

## 15. Build, patching, and atomic updates

- Replace `cef-build/` with a reproducible `servo-build/` manifest recording:
  - Exact pinned upstream Servo git commit hash.
  - Complete Cargo feature flags, toolchain (`rustc` version), and native build dependencies (e.g., GStreamer/ANGLE/MSVC versions).
  - Every local patch with purpose, upstream issue link, security impact, owner, and removal condition.
  - Third-party licenses, SBOM/provenance artifacts, and H.264/AAC redistribution review notes.
- Reuse Zenith's existing `minisign-verify` signed updater model to deliver atomic app-plus-Servo updates (staging verification, rollback preservation, multi-profile coordination).
- Track upstream Servo, WebRender, RustSec, and media backend security advisories; define an emergency patch/release workflow targeting <=72 hours from a usable upstream fix.

## 16. Delivery phases and exit gates

No calendar estimates are attached. Each phase starts only after the previous phase exit gate passes.

### Phase 0 — Baseline and Servo gap inventory

- Inventory every CEF symbol, callback, IPC command/event, profile path, and E2E assumption.
- Audit the pinned upstream Servo revision against Windows 11 x64 build, WebRender compositing, Svelte 5 JS/CSS features, multiprocess sandboxing, WebRTC, WebGPU, WebAuthn, PDF, GStreamer/media, WebDriver, and DevTools.
- **Exit:** Written gap matrix classifying every requirement as supported, patchable, upstream work required, or blocker.

### Phase 1 — In-process Servo + trusted Svelte UI spike

- Build pinned Servo with minimal patch pipeline on Windows 11 x64.
- Render Zenith's packaged Svelte 5 UI and one untrusted web page inside a single native Win32 window via WebRender.
- Prove origin-isolated typed IPC bridge (untrusted page cannot invoke commands) and clean startup/shutdown.
- **Exit:** Working single-window spike with no CEF dependency, reproducible build, and measured binary size/startup/memory baseline.

### Phase 2 — Multiprocess, sandbox, and parity go/no-go gate

- Prototype Windows multiprocess isolation and OS sandboxing.
- Verify WebRTC, WebGPU, WebAuthn/passkeys, built-in PDF viewer, H.264/AAC playback, IME/accessibility, and WebDriver automation.
- Benchmark memory, startup, resize latency, and GPU copies against current CEF.
- **Exit (HARD GO/NO-GO):** Concrete, funded implementation path for Windows multiprocess sandboxing *and* full CEF web-compatibility parity (WebRTC, WebGPU, WebAuthn, PDF) within budgets. If blocked, halt CEF removal and revise scope or defer migration.

### Phase 3 — Engine adapter and core browser parity

- Implement OS-agnostic `EngineAdapter` and replace `host/cef_app/`, `host/placement.rs`, `host/tab/`, `app/bridge.rs`, and `host/devtools*`.
- Integrate `adblock` directly into Servo's network fetch layer + cosmetic CSS injection.
- Port profiles, incognito isolation, permissions, downloads, fast-download/media sniffing, accelerators, zoom, find, print, sleep/discard, and crash recovery.
- Rewrite E2E suite from CDP to Servo WebDriver.
- **Exit:** Core browser flows and WebDriver E2E suite pass; zero privileged IPC in pages; profile/incognito isolation verified.

### Phase 4 — Full compatibility parity and media completion

- Complete WebRTC, WebGPU, WebAuthn/passkeys, built-in PDF viewer, GStreamer/H.264/AAC packaging, Widevine unsupported-site notice, and network-privacy audit (fresh profile zero unsolicited traffic).
- Restore full media sniffing, native MP4 merge, optional FFmpeg/yt-dlp, and `librqbit` torrents.
- Verify all size, startup, and memory budgets.
- **Exit:** Full compatibility parity gate, privacy audit, and budget gates pass.

### Phase 5 — Opt-in preview and migration validation

- Ship signed Servo preview build with explicit sign-out and no-extensions notice, pre-migration backups, and untouched legacy CEF data.
- Test upgrade, interrupted migration, forced kill, rollback to CEF, multi-profile updates, and fresh installs.
- **Exit:** No unresolved data-loss or security-critical bugs; rollback verified.

### Phase 6 — Stable cutover and CEF retirement

- Release signed atomic Servo-only stable build through staged rings.
- Remove `cef` dependency from `apps/desktop/src-tauri/Cargo.toml`, delete `cef-build/`, remove `extensions/` Chrome/MV3 runtime code, and clean up `scripts/cdp-session.test.ts` once WebDriver coverage replaces it.
- Retain legacy CEF cleanup helper for a defined support window.
- **Exit:** Supported stable Zenith installation is Servo-only; documentation and `AGENTS.md` updated.

## 17. Verification and acceptance criteria

### 17.1 Required repository checks

From repository root, every implementation milestone must pass:

- `pnpm check`
- `pnpm test`
- `pnpm check:structure`
- `pnpm --filter @zenith/desktop build`
- `pnpm test:rust`

Plus clean Windows 11 x64 Servo build/package tests and the Servo WebDriver E2E suite.

### 17.2 Functional and security acceptance

- Every preserved Zenith feature works identically against the migrated data stores.
- WebRTC, WebGPU, WebAuthn/passkeys, built-in PDF viewer, and top-sites compatibility matrix pass at CEF-parity level.
- Multiprocess OS sandboxing and site isolation are verified active on Windows 11 x64.
- Untrusted pages, iframes, workers, and redirects cannot reach the trusted UI IPC bridge.
- `adblock` blocks network requests on worker threads and injects cosmetic CSS with bounded resource usage.
- Zero unsolicited outbound network traffic on a fresh idle profile.
- Widevine-protected streams display an explicit unsupported notice instead of silently failing.
- Pre-upgrade notice, backup verification, untouched legacy CEF folder, and signed atomic update/rollback tests pass.
- Installer (<=150 MiB), installed size (<=400 MiB), cold start (<1 s), and one-tab overhead (<=120 MB) meet or beat current CEF budgets.

## 18. Primary risks and mitigations

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Upstream Servo gaps in WebRTC, WebGPU, WebAuthn, or PDF | Blocks stable cutover under parity gate | Hard Phase 2 go/no-go gate before deleting CEF; evaluate pure-Rust/WASM or PDF.js fallback for PDF |
| Windows multiprocess + OS sandboxing immaturity | Security regression vs Chromium sandbox | Block stable release on multiprocess + sandbox proof; never ship in-process Servo as stable |
| Svelte 5 UI edge cases in Servo layout/JS/IME/a11y | Broken browser chrome or poor accessibility | Prove full chrome UI in Phase 1 spike before feature migration |
| GStreamer Windows packaging size & H.264/AAC licensing | Installer budget blow-up or legal risk | Minimal plugin trimming, explicit redistribution review, measure early in Phase 1 |
| Long Rust/Servo compile times & patch maintenance | Slow security response (>72 h target) | Pinned revision, cached CI artifacts, minimal patch set, upstreaming fixes |
| Loss of Chrome/MV3 extensions & Widevine DRM | User churn on upgrade | Clear pre-upgrade notice, untouched CEF backup + rollback window, strong built-in `blocker/` + `vault/` |

## 19. Open items for Phase 0

- Exact upstream Servo commit hash and Cargo feature matrix for Windows 11 x64.
- Concrete Windows media backend selection (minimal GStreamer bundle vs Media Foundation / custom backend) and H.264/AAC licensing decision.
- Built-in PDF viewer architecture (Servo-hosted isolated PDF.js vs pure-Rust renderer).
- Exact multiprocess IPC and Windows sandbox primitive design (AppContainer vs restricted token + Job Object).
- Formalized top-sites/web-app compatibility matrix defining exact pass criteria for CEF parity.
- Concrete optional Safe Browsing blocklist source (or confirmed post-stable deferral).
