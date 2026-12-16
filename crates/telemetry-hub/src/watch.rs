//! Following the archive: the watcher is the kit's (`fs_watch`), the rule of which paths matter is this app's, and a
//! scan on a timer is the net under both (events get lost, and a folder that is not there yet cannot be watched).

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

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
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            period: Duration::from_secs(60),
            settle: Duration::from_millis(400),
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

/// Watch the archive and scan it again on every change that matters, on the timer and when a page asks. Ends when the
/// returned task is aborted (the hub stops).
pub fn spawn(store: Arc<Store>, timing: Timing) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let (tx, mut rx) = mpsc::unbounded_channel::<Hint>();
        let mut watcher: Option<Watcher> = None;
        let mut ticker = tokio::time::interval(timing.period);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            // A folder that was not there (or went away and came back) is watched once it is.
            if watcher.is_none()
                && let Some(root) = store.root().filter(|r| r.is_dir())
            {
                watcher = appkit_hub::fs_watch::start(root, tx.clone(), filter).ok();
            }
            tokio::select! {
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
                        // The watcher failed: start a new one at the next turn.
                        watcher = None;
                    }
                }
                _ = ticker.tick() => {}
                () = store.rescan_asked() => {}
            }
            let s = Arc::clone(&store);
            let _ = tokio::task::spawn_blocking(move || s.refresh()).await;
            if store.root().is_some_and(|r| !r.is_dir()) {
                watcher = None;
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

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
