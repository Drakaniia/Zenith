//! One worker per helper, armed only by a normal window's first saved-settings push. The lock
//! file also serializes profile processes; its OS handle (not its existence) denotes ownership.

mod package;
mod pins;
mod retry;

use std::fs::{self, OpenOptions};
use std::io;
use std::os::windows::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;

use super::tools::{Source, Tool};
use crate::host::RuntimeConfig;
use crate::platform::win::network_cost::{self, Cost};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum State { #[default] Pending, Checking, Downloading, Verifying, Ready, Deferred, Failed, Disabled }

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Reason { Offline, Metered, UnknownNetwork, DataSaver, Retry, Unsupported }

#[derive(Clone, Copy, Debug, Default, Serialize)]
pub struct Delivery {
    state: State,
    received: u64,
    total: Option<u64>,
    reason: Option<Reason>,
}
impl From<State> for Delivery {
    fn from(state: State) -> Self { Self { state, ..Default::default() } }
}
impl Delivery {
    fn because(state: State, reason: Reason) -> Self { Self { reason: Some(reason), ..state.into() } }
}

#[derive(Default, Clone, Debug, PartialEq, Eq)]
struct Prefs { enabled: bool, custom: Option<PathBuf>, data_saver: bool }

#[derive(Default)]
struct Slot {
    started: bool,
    prefs: Prefs,
    generation: u64,
    status: Delivery,
    verified: Option<package::Verified>,
}
static SLOTS: LazyLock<Mutex<[Slot; 2]>> = LazyLock::new(Default::default);
static CHANGED: Condvar = Condvar::new();
const RECHECK: Duration = Duration::from_secs(60);
const IDLE: Duration = Duration::from_secs(24 * 60 * 60);

pub(crate) fn configure(cfg: &RuntimeConfig) {
    let Ok(mut slots) = SLOTS.lock() else { return };
    for tool in [Tool::Ytdlp, Tool::Ffmpeg] {
        let slot = &mut slots[tool as usize];
        let (enabled, custom) = tool.settings(cfg);
        let prefs = Prefs { enabled, custom: custom.map(Path::to_owned), data_saver: cfg.data_saver };
        if slot.started && slot.prefs == prefs { continue; }
        slot.prefs = prefs;
        slot.generation += 1;
        slot.status = if enabled { State::Pending } else { State::Disabled }.into();
        if !slot.started && enabled {
            slot.started = std::thread::Builder::new().name(format!("delivery-{}", tool.exe()))
                .spawn(move || worker(tool)).is_ok();
            if !slot.started { slot.status = State::Failed.into(); }
        }
    }
    CHANGED.notify_all();
}

pub(super) fn verified_paths() -> [Option<PathBuf>; 2] {
    SLOTS.lock().map(|s| std::array::from_fn(|i| s[i].verified.as_ref().map(|v| v.path.clone()))).unwrap_or_default()
}

pub(super) fn status(tool: Tool, cfg: &RuntimeConfig, source: Option<Source>) -> Delivery {
    if !tool.settings(cfg).0 { return State::Disabled.into(); }
    if matches!(source, Some(Source::Custom | Source::Pinned)) { return State::Ready.into(); }
    let state = SLOTS.lock().map(|s| s[tool as usize].status).unwrap_or_else(|_| State::Failed.into());
    // The override may have disappeared (or verification just completed since path resolution).
    if state.state == State::Ready { State::Checking.into() } else { state }
}

struct Attempt { tool: Tool, generation: u64 }
impl Attempt {
    fn update(&self, f: impl FnOnce(&mut Slot)) -> bool {
        let Ok(mut slots) = SLOTS.lock() else { return false };
        let slot = &mut slots[self.tool as usize];
        if slot.generation != self.generation { return false; }
        f(slot);
        true
    }
    fn report(&self, status: Delivery) { self.update(|slot| slot.status = status); }
    fn ready(&self, verified: package::Verified) {
        self.update(|slot| { slot.verified = Some(verified); slot.status = State::Ready.into(); });
    }
    fn check(&self) -> io::Result<()> {
        self.update(|_| ()).then_some(()).ok_or_else(|| io::Error::new(io::ErrorKind::Interrupted, "Media settings changed"))
    }
}

fn worker(tool: Tool) {
    loop {
        let Ok(slots) = SLOTS.lock() else { return };
        let slot = &slots[tool as usize];
        let attempt = Attempt { tool, generation: slot.generation };
        let prefs = slot.prefs.clone();
        let verified = slot.verified.is_some();
        drop(slots);
        let delay = if !prefs.enabled { IDLE } else if verified {
            attempt.report(State::Ready.into());
            IDLE
        } else if prefs.custom.as_ref().is_some_and(|p| p.is_file()) {
            attempt.report(State::Ready.into());
            RECHECK // An override can disappear without a settings change.
        } else if !cfg!(all(target_os = "windows", target_arch = "x86_64")) {
            attempt.report(Delivery::because(State::Deferred, Reason::Unsupported));
            IDLE
        } else {
            let root = crate::profiles::active().base.local.join("media-tools").join(&*pins::VERSION);
            match run(&root, &attempt, &prefs) {
                Ok(delay) => delay,
                Err(e) => {
                    eprintln!("[media-tools] {}: {e}", tool.exe());
                    attempt.report(Delivery::because(State::Failed, Reason::Retry));
                    RECHECK
                }
            }
        };
        let Ok(slots) = SLOTS.lock() else { return };
        let _wait = CHANGED.wait_timeout_while(slots, delay, |s| s[tool as usize].generation == attempt.generation);
    }
}

fn wait_reason(cost: Cost) -> Option<Reason> {
    match cost {
        Cost::Unrestricted => None, Cost::Offline => Some(Reason::Offline),
        Cost::Metered => Some(Reason::Metered), Cost::Unknown => Some(Reason::UnknownNetwork),
    }
}

fn network_gate(data_saver: bool, cost: impl FnOnce() -> Cost) -> Option<Reason> {
    if data_saver { Some(Reason::DataSaver) } else { wait_reason(cost()) }
}

fn run(root: &Path, attempt: &Attempt, prefs: &Prefs) -> io::Result<Duration> {
    let tool = attempt.tool;
    let spec = pins::manifest().map_err(io::Error::other)?;
    fs::create_dir_all(root)?;
    let dir = root.join(match tool { Tool::Ffmpeg => "ffmpeg", Tool::Ytdlp => "yt-dlp" });
    let _exclusive = match OpenOptions::new().read(true).write(true).create(true).truncate(false)
        .share_mode(0).open(dir.with_extension("lock")) {
        Ok(file) => file,
        Err(e) if e.raw_os_error() == Some(32) => {
            attempt.report(State::Checking.into());
            return Ok(Duration::from_secs(5));
        }
        Err(e) => return Err(e),
    };
    attempt.check()?;
    package::discard(&dir.with_extension("part"))?;
    if dir.is_dir() {
        attempt.report(State::Verifying.into());
        if let Ok(v) = package::validate(&dir, spec, tool) {
            attempt.ready(v);
            return Ok(IDLE);
        }
    }
    // Verify the local cache even when offline. Never call WinHTTP unless the native query
    // positively reports unrestricted Internet and the saved preferences still permit it.
    if let Some(reason) = network_gate(prefs.data_saver, network_cost::current) {
        attempt.report(Delivery::because(State::Deferred, reason));
        return Ok(RECHECK);
    }
    let stamp = dir.with_extension("retry");
    let retry = retry::read(&stamp)?;
    if let Some(delay) = retry.wait(crate::storage::now_ms()) {
        attempt.report(Delivery::because(State::Failed, Reason::Retry));
        return Ok(delay);
    }
    // Persist the next eligible time *before* I/O so frequent restarts can't create a retry storm.
    let next = retry.reserve(&stamp, crate::storage::now_ms())?;
    let started = Instant::now();
    let mut last_cost = started;
    let mut interrupted = None;
    attempt.report(State::Checking.into());
    let result = package::install(&dir, spec, tool, || {
        attempt.check()?;
        if started.elapsed() > Duration::from_secs(30 * 60) {
            return Err(io::Error::new(io::ErrorKind::TimedOut, "Pinned helper transfer deadline exceeded"));
        }
        if last_cost.elapsed() >= Duration::from_secs(2) {
            last_cost = Instant::now();
            interrupted = wait_reason(network_cost::current());
            if interrupted.is_some() { return Err(io::Error::new(io::ErrorKind::Interrupted, "Connection cost changed")); }
        }
        Ok(())
    }, |s| attempt.report(s));
    match result {
        Ok(verified) => {
            let _ = fs::remove_file(stamp);
            attempt.ready(verified);
            Ok(IDLE)
        }
        Err(e) if e.kind() == io::ErrorKind::Interrupted => {
            let _ = fs::remove_file(stamp);
            if let Some(reason) = interrupted { attempt.report(Delivery::because(State::Deferred, reason)); }
            Ok(RECHECK)
        }
        Err(e) => {
            eprintln!("[media-tools] {}: {e}", tool.exe());
            attempt.report(Delivery::because(State::Failed, Reason::Retry));
            Ok(next.wait(crate::storage::now_ms()).unwrap_or(RECHECK))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn automatic_transfer_needs_both_preference_and_positive_native_cost() {
        assert_eq!(network_gate(true, || panic!("no cost query needed")), Some(Reason::DataSaver));
        for (cost, reason) in [(Cost::Offline, Reason::Offline), (Cost::Metered, Reason::Metered), (Cost::Unknown, Reason::UnknownNetwork)] {
            assert_eq!(network_gate(false, || cost), Some(reason));
        }
        assert_eq!(network_gate(false, || Cost::Unrestricted), None);
    }
}
