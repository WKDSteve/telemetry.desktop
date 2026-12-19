//! Following the archive: the watcher is the kit's (`fs_watch`), the rule of which paths matter is this app's, and a
//! scan on a timer is the net under both (events get lost, and a folder that is not there yet cannot be watched).

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use tokio::time::Instant;

pub use appkit_hub::fs_watch::{Entry, Hint, Watcher};
use tokio::sync::mpsc;

use crate::archive::SKIP_DIRS;
use crate::store::Store;

/// How the refresher keeps time.
#[derive(Debug, Clone, Copy)]
pub struct Timing {
    /// A scan this often whatever the watcher says, and a new try to watch a folder that was not there.
    pub period: Duration,
    /// After a hint, this long for more hints before the scan: an export writes many files at once.
    pub settle: Duration,
    /// This often a look whether the archive folder itself is there. The watcher sees what changes in the folder, not
    /// the folder being moved away, renamed or made again; without the look the page learns it only from the timer.
    pub presence: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            period: Duration::from_secs(60),
            settle: Duration::from_millis(400),
            presence: Duration::from_secs(2),
        }
    }
}

/// Is a change at this path (below the archive) worth a scan? A telemetry file (`.json`, `.md`), or a folder that came
/// or went; nothing below the folders the walk never enters, no file of another kind.
#[must_use]
pub fn relevant(relative: &Path, entry: impl FnOnce() -> Entry) -> bool {
    let Some(parts) = relative
        .components()
        .map(|c| c.as_os_str().to_str())
        .collect::<Option<Vec<&str>>>()
    else {
        // A name that is not text: the scan on the timer sees what it is.
        return false;
    };
    let Some(last) = parts.last() else {
        return false;
    };
    if parts.iter().any(|p| SKIP_DIRS.contains(p)) {
        return false;
    }
    let lower = last.to_ascii_lowercase();
    if lower.ends_with(".json") || lower.ends_with(".md") {
        return true;
    }
    // A folder is moved, renamed and removed as a whole, and the system then names the folder, not the files in it.
    entry() != Entry::File
}

fn filter(relative: &Path, entry: &dyn Fn() -> Entry) -> bool {
    relevant(relative, entry)
}

/// When to try a new watcher after the last one failed: at once the first time, then after a pause that doubles up to
/// the period of the timer. A watcher that keeps failing (a network drive, a buffer that overflows on every export)
/// would otherwise mean a new watcher and a whole scan every few hundred milliseconds; the timer still scans meanwhile.
#[derive(Debug, Clone, Copy)]
pub struct Retry {
    failures: u32,
    timing: Timing,
}

impl Retry {
    #[must_use]
    pub fn new(timing: Timing) -> Self {
        Self {
            failures: 0,
            timing,
        }
    }

    /// The watcher failed now: how long until the next one.
    pub fn failed(&mut self) -> Duration {
        let pause = if self.failures == 0 {
            Duration::ZERO
        } else {
            let doubled = self
                .timing
                .settle
                .saturating_mul(1 << self.failures.min(16));
            doubled.min(self.timing.period)
        };
        self.failures = self.failures.saturating_add(1);
        pause
    }

    /// The watcher said something that was no failure: it works again.
    pub fn worked(&mut self) {
        self.failures = 0;
    }
}

/// Watch the archive and scan it again on every change that matters, on the timer and when a page asks. Ends when the
/// returned task is aborted (the hub stops).
pub fn spawn(store: Arc<Store>, timing: Timing) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let (tx, mut rx) = mpsc::unbounded_channel::<Hint>();
        let mut watcher: Option<Watcher> = None;
        let mut retry = Retry::new(timing);
        // No new watcher before this (after a failure).
        let mut not_before: Option<Instant> = None;
        // The store has just read the folder: the first tick is one period from now, not at once.
        let mut ticker = tokio::time::interval_at(Instant::now() + timing.period, timing.period);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut looks = tokio::time::interval_at(Instant::now() + timing.presence, timing.presence);
        looks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let present = |s: &Store| s.root().is_some_and(|r| r.is_dir());
        // Whether the folder was there at the last scan.
        let mut was_there = present(&store);
        // The folder the watcher watches.
        let mut watched = store.root();
        loop {
            // Another folder was chosen: the old watcher goes, and the pause after its failures with it.
            if store.root() != watched {
                watched = store.root();
                watcher = None;
                not_before = None;
                retry.worked();
                was_there = present(&store);
            }
            // A folder that was not there (or went away and came back) is watched once it is.
            if watcher.is_none()
                && not_before.is_none_or(|t| Instant::now() >= t)
                && let Some(root) = store.root().filter(|r| r.is_dir())
            {
                not_before = None;
                watcher = appkit_hub::fs_watch::start(&root, tx.clone(), filter).ok();
            }
            let wait_retry = async {
                match not_before {
                    Some(t) if watcher.is_none() => tokio::time::sleep_until(t).await,
                    _ => std::future::pending().await,
                }
            };
            tokio::select! {
                // The pause after a failure is over: a new watcher at the top of the loop, no scan for it.
                () = wait_retry => continue,
                hint = rx.recv() => {
                    if hint.is_none() {
                        return;
                    }
                    tokio::time::sleep(timing.settle).await;
                    let mut lost = hint == Some(Hint::Lost);
                    while let Ok(more) = rx.try_recv() {
                        lost |= more == Hint::Lost;
                    }
                    if lost {
                        // The watcher failed: a new one after the pause of `Retry`.
                        watcher = None;
                        not_before = Some(Instant::now() + retry.failed());
                    } else {
                        retry.worked();
                    }
                }
                _ = ticker.tick() => {}
                _ = looks.tick() => {
                    if present(&store) == was_there {
                        continue;
                    }
                }
                () = store.rescan_asked() => {}
            }
            let s = Arc::clone(&store);
            let _ = tokio::task::spawn_blocking(move || s.refresh()).await;
            was_there = present(&store);
            if store.root().is_some() && !was_there {
                watcher = None;
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_watcher_that_keeps_failing_is_tried_again_less_and_less_often() {
        let timing = Timing {
            period: Duration::from_secs(60),
            settle: Duration::from_millis(400),
            presence: Duration::from_secs(2),
        };
        let mut retry = Retry::new(timing);
        let pauses: Vec<u128> = (0..10).map(|_| retry.failed().as_millis()).collect();
        assert_eq!(
            pauses,
            [0, 800, 1600, 3200, 6400, 12800, 25600, 51200, 60000, 60000]
        );
        retry.worked();
        assert_eq!(retry.failed(), Duration::ZERO);
    }

    #[tokio::test(start_paused = true)]
    async fn the_first_scan_of_the_timer_is_one_period_after_the_start() {
        let dir = crate::scratch::Scratch::new("watch-first-tick");
        let root = dir.join("_Telemetry");
        std::fs::create_dir_all(&root).unwrap();
        let store = Arc::new(Store::new(Some(root), crate::archive::Limits::default()));
        let timing = Timing {
            period: Duration::from_secs(60),
            settle: Duration::from_millis(400),
            presence: Duration::from_secs(2),
        };
        let task = spawn(Arc::clone(&store), timing);
        tokio::time::sleep(Duration::from_secs(30)).await;
        assert_eq!(store.scans(), 1, "only the read of Store::new");
        tokio::time::sleep(Duration::from_secs(31)).await;
        // The blocking read runs on a thread of its own: give it the time it needs.
        for _ in 0..200 {
            if store.scans() == 2 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(store.scans(), 2);
        task.abort();
    }

    /// Waits (in paused time) for the blocking read on its own thread to reach `n` scans.
    async fn scans_reach(store: &Store, n: u64) {
        for _ in 0..200 {
            if store.scans() >= n {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    #[tokio::test(start_paused = true)]
    async fn an_archive_folder_that_goes_or_comes_back_is_scanned_before_the_timer() {
        let dir = crate::scratch::Scratch::new("watch-presence");
        let root = dir.join("_Telemetry");
        let away = dir.join("_Telemetry-away");
        std::fs::create_dir_all(&root).unwrap();
        let store = Arc::new(Store::new(
            Some(root.clone()),
            crate::archive::Limits::default(),
        ));
        let task = spawn(Arc::clone(&store), Timing::default());
        tokio::time::sleep(Duration::from_secs(5)).await;
        assert_eq!(store.scans(), 1, "nothing changed, no scan");
        std::fs::rename(&root, &away).unwrap();
        tokio::time::sleep(Duration::from_secs(3)).await;
        scans_reach(&store, 2).await;
        assert_eq!(store.scans(), 2, "the folder went: scanned within one look");
        std::fs::rename(&away, &root).unwrap();
        tokio::time::sleep(Duration::from_secs(3)).await;
        scans_reach(&store, 3).await;
        assert_eq!(
            store.scans(),
            3,
            "the folder came back: scanned within one look"
        );
        task.abort();
    }

    fn file(p: &str) -> bool {
        relevant(Path::new(p), || Entry::File)
    }

    fn folder(p: &str) -> bool {
        relevant(Path::new(p), || Entry::Folder)
    }

    #[test]
    fn the_telemetry_files_matter() {
        for yes in [
            "PC/2026-12-10/demo.nvim.json",
            "PC/16112026/demo.nvim.md",
            "LAPTOP/x.JSON",
            "store.json",
        ] {
            assert!(file(yes), "{yes}");
        }
    }

    #[test]
    fn a_folder_that_came_or_went_matters() {
        for yes in ["PC", "PC/2026-12-10"] {
            assert!(folder(yes), "{yes}");
            assert!(relevant(Path::new(yes), || Entry::Gone), "{yes}");
        }
    }

    #[test]
    fn other_files_and_the_skipped_folders_do_not_matter() {
        for no in [
            "notes.txt",
            "PC/x.json.tmp",
            "PC/x.json~",
            ".git/index",
            ".git/objects/a.json",
            "node_modules/p/package.json",
            "PC/.cache/x.md",
        ] {
            assert!(!file(no), "{no}");
        }
        assert!(!folder(".git"));
        assert!(!folder("node_modules/p"));
        assert!(!relevant(Path::new(""), || Entry::Folder));
    }
}
