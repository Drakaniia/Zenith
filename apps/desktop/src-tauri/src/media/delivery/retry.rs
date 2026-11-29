//! Small version/tool-specific retry record. Only accessed under the cross-process writer lock.
//! Reserve before GET; opt-outs/network policy changes do not count as failures.

use std::fs::File;
use std::io::{self, Read};
use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};

#[derive(Default, Serialize, Deserialize)]
pub(super) struct Retry { attempts: u8, started: i64 }

const DELAYS: [u64; 5] = [60, 5 * 60, 30 * 60, 2 * 3600, 6 * 3600];

impl Retry {
    pub fn wait(&self, now: i64) -> Option<Duration> {
        let delay = *DELAYS.get(usize::from(self.attempts.checked_sub(1)?))? * 1000;
        // Wall clocks can move backwards between sessions. Never defer forever on a future stamp.
        if self.started > now || self.started < 0 { return None; }
        let elapsed = now.saturating_sub(self.started) as u64;
        (elapsed < delay).then(|| Duration::from_millis(delay - elapsed))
    }

    pub fn reserve(&self, path: &Path, now: i64) -> io::Result<Self> {
        let next = Self { attempts: self.attempts.saturating_add(1).min(DELAYS.len() as u8), started: now };
        crate::storage::write_atomic(path, &serde_json::to_vec(&next)?)?;
        Ok(next)
    }
}

pub(super) fn read(path: &Path) -> io::Result<Retry> {
    let file = match File::open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Retry::default()),
        Err(e) => return Err(e),
    };
    let mut buf = Vec::new();
    file.take(257).read_to_end(&mut buf)?;
    Ok(if buf.len() > 256 { Retry::default() } else { serde_json::from_slice(&buf).unwrap_or_default() })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restarts_honor_reserved_window_and_backoff_is_bounded() {
        let mut id = [0; 8];
        getrandom::getrandom(&mut id).unwrap();
        let file = std::env::temp_dir().join(format!("zenith-delivery-{:x}.retry", u64::from_ne_bytes(id)));
        let first = read(&file).unwrap();
        assert_eq!(first.wait(500), None);
        first.reserve(&file, 1000).unwrap();
        let resumed = read(&file).unwrap();
        assert_eq!(resumed.wait(2000), Some(Duration::from_secs(59)));
        assert_eq!(resumed.wait(62000), None);
        assert_eq!(resumed.wait(1), None);
        for _ in 0..8 { read(&file).unwrap().reserve(&file, 10000).unwrap(); }
        assert_eq!(read(&file).unwrap().wait(10000), Some(Duration::from_secs(6 * 3600)));
        std::fs::remove_file(file).unwrap();
    }
}
