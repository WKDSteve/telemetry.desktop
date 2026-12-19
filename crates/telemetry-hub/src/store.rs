//! The snapshot the hub holds: the archive as the page reads it, as one JSON document with its tag, read again when the
//! folder changes. A change is announced to the event streams by its revision; the page then reads the snapshot again.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};

use axum::body::Bytes;
use serde::Serialize;
use tokio::sync::{broadcast, Notify};

use crate::archive::{self, Archive, File, Limits, Skipped};

/// What `snapshot` answers: the document and its tag.
#[derive(Debug, Clone)]
pub struct Snapshot {
    pub body: Bytes,
    pub etag: String,
}

/// Why there is nothing to show; `Ready` when the archive was read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    /// No archive is set (`config.json`, `TELEMETRY_DESKTOP_ARCHIVE`).
    NoArchive,
    /// An archive is set, but the folder is not there or is not one.
    Missing,
    Ready,
}

impl State {
    #[must_use]
    pub fn code(self) -> &'static str {
        match self {
            Self::NoArchive => "no_archive",
            Self::Missing => "missing",
            Self::Ready => "ready",
        }
    }
}

#[derive(Serialize)]
struct Doc<'a> {
    schema: u32,
    kind: &'static str,
    state: &'static str,
    folder: Option<&'a str>,
    files: Vec<FileOut<'a>>,
    skipped: Vec<SkippedOut<'a>>,
    seen: usize,
    truncated: bool,
}

#[derive(Serialize)]
struct FileOut<'a> {
    path: &'a str,
    text: &'a str,
}

fn file_out(f: &File) -> FileOut<'_> {
    FileOut {
        path: &f.path,
        text: &f.text,
    }
}

fn skipped_out(s: &Skipped) -> SkippedOut<'_> {
    SkippedOut {
        path: &s.path,
        reason: &s.reason,
    }
}

#[derive(Serialize)]
struct SkippedOut<'a> {
    path: &'a str,
    reason: &'a str,
}

/// The document of `GET /api/telemetry/snapshot` (`telemetry.archive`, schema 1). Paths start with the folder's own
/// name; the whole path of the folder is never in it. Written straight from the archive, without a copy of its texts
/// in between: the archive may hold up to [`archive::MAX_TOTAL`] of them.
#[must_use]
pub fn document(state: State, folder: Option<&str>, archive: Option<&Archive>) -> Vec<u8> {
    let doc = Doc {
        schema: 1,
        kind: "telemetry.archive",
        state: state.code(),
        folder,
        files: archive
            .map(|a| a.files.iter().map(file_out).collect())
            .unwrap_or_default(),
        skipped: archive
            .map(|a| a.skipped.iter().map(skipped_out).collect())
            .unwrap_or_default(),
        seen: archive.map_or(0, |a| a.seen),
        truncated: archive.is_some_and(|a| a.truncated),
    };
    // Strings and numbers only: writing them cannot fail.
    serde_json::to_vec(&doc).unwrap_or_default()
}

/// Read the archive at `root` (or say there is none) into a snapshot.
#[must_use]
pub fn read(root: Option<&Path>, limits: Limits) -> Snapshot {
    let Some(root) = root else {
        let body = document(State::NoArchive, None, None);
        return Snapshot {
            etag: tag(&body),
            body: Bytes::from(body),
        };
    };
    let folder = root.file_name().map(|n| n.to_string_lossy().into_owned());
    match archive::scan(root, limits) {
        Ok(found) => {
            let body = document(State::Ready, Some(&found.folder), Some(&found));
            Snapshot {
                etag: archive::digest(&found),
                body: Bytes::from(body),
            }
        }
        Err(_) => {
            let body = document(State::Missing, folder.as_deref(), None);
            Snapshot {
                etag: tag(&body),
                body: Bytes::from(body),
            }
        }
    }
}

/// The tag of a document that is not an archive (FNV-1a of its text).
fn tag(body: &[u8]) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for b in body {
        hash ^= u64::from(*b);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{hash:016x}")
}

/// The held snapshot, its revision and who wants to hear of a change.
pub struct Store {
    root: RwLock<Option<PathBuf>>,
    /// Held over a read of the folder and the swap: a scan of the folder before a switch cannot land after it.
    scanning: Mutex<()>,
    limits: Limits,
    current: RwLock<Arc<Snapshot>>,
    rev: AtomicU64,
    changes: broadcast::Sender<u64>,
    rescan: Notify,
    scans: AtomicU64,
}

impl Store {
    /// A store of the archive at `root`, read once now (on the calling thread: this is before the hub serves).
    #[must_use]
    pub fn new(root: Option<PathBuf>, limits: Limits) -> Self {
        let first = read(root.as_deref(), limits);
        let (changes, _) = broadcast::channel(16);
        Self {
            root: RwLock::new(root),
            scanning: Mutex::new(()),
            limits,
            current: RwLock::new(Arc::new(first)),
            rev: AtomicU64::new(1),
            changes,
            rescan: Notify::new(),
            scans: AtomicU64::new(1),
        }
    }

    /// The folder that is read, if one is set.
    #[must_use]
    pub fn root(&self) -> Option<PathBuf> {
        self.root
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    /// Read another folder from now on: read it, announce the change and wake the refresher, which then watches the new
    /// one. Blocking, as [`Store::refresh`].
    pub fn switch(&self, root: PathBuf) {
        *self
            .root
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(root);
        self.refresh();
        self.request_rescan();
    }

    #[must_use]
    pub fn current(&self) -> Arc<Snapshot> {
        Arc::clone(
            &self
                .current
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner),
        )
    }

    #[must_use]
    pub fn rev(&self) -> u64 {
        self.rev.load(Ordering::SeqCst)
    }

    /// The changes from now on, and the revision the caller starts from.
    #[must_use]
    pub fn subscribe(&self) -> (broadcast::Receiver<u64>, u64) {
        let rx = self.changes.subscribe();
        (rx, self.rev())
    }

    /// Read the folder again; when the snapshot changed, hold the new one and announce its revision. Blocking: the
    /// refresher calls it on a thread for blocking work. Returns whether it changed.
    pub fn refresh(&self) -> bool {
        let _one = self
            .scanning
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        self.scans.fetch_add(1, Ordering::SeqCst);
        let next = read(self.root().as_deref(), self.limits);
        let mut held = self
            .current
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if held.etag == next.etag {
            return false;
        }
        *held = Arc::new(next);
        let rev = self.rev.fetch_add(1, Ordering::SeqCst) + 1;
        drop(held);
        // Nobody listening is fine: the next stream reads the snapshot first.
        let _ = self.changes.send(rev);
        true
    }

    /// How often the folder was read, the first read of `new` included.
    #[must_use]
    pub fn scans(&self) -> u64 {
        self.scans.load(Ordering::SeqCst)
    }

    /// A page asks for a scan (it got the focus back); the refresher does it.
    pub fn request_rescan(&self) {
        self.rescan.notify_one();
    }

    /// Wait until a scan is asked for.
    pub async fn rescan_asked(&self) {
        self.rescan.notified().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scratch::Scratch;
    use serde_json::Value;

    fn doc(s: &Snapshot) -> Value {
        serde_json::from_slice(&s.body).unwrap()
    }

    #[test]
    fn no_archive_and_a_missing_one_say_so_without_the_path() {
        let none = read(None, Limits::default());
        assert_eq!(doc(&none)["state"], "no_archive");
        assert_eq!(doc(&none)["folder"], Value::Null);
        let dir = Scratch::new("store-missing");
        let gone = read(Some(&dir.join("_Telemetry")), Limits::default());
        let d = doc(&gone);
        assert_eq!(d["state"], "missing");
        assert_eq!(d["folder"], "_Telemetry");
        assert!(!gone.etag.is_empty());
        assert!(!String::from_utf8_lossy(&gone.body).contains(&*dir.to_string_lossy()));
    }

    #[test]
    fn a_read_archive_carries_its_files_below_the_folders_name_only() {
        let dir = Scratch::new("store-ready");
        let root = dir.join("_Telemetry");
        std::fs::create_dir_all(root.join("PC")).unwrap();
        std::fs::write(root.join("PC").join("a.json"), "{}").unwrap();
        let snap = read(Some(&root), Limits::default());
        let d = doc(&snap);
        assert_eq!(d["schema"], 1);
        assert_eq!(d["kind"], "telemetry.archive");
        assert_eq!(d["state"], "ready");
        assert_eq!(d["files"][0]["path"], "_Telemetry/PC/a.json");
        assert_eq!(d["files"][0]["text"], "{}");
        assert_eq!(d["seen"], 1);
        assert_eq!(d["truncated"], false);
        let text = String::from_utf8_lossy(&snap.body).into_owned();
        let parent = dir.to_string_lossy().replace('\\', "\\\\");
        assert!(!text.contains(&parent), "{text}");
    }

    #[test]
    fn a_refresh_announces_a_change_and_only_a_change() {
        let dir = Scratch::new("store-refresh");
        let root = dir.join("_Telemetry");
        std::fs::create_dir_all(&root).unwrap();
        let store = Store::new(Some(root.clone()), Limits::default());
        let (mut rx, rev) = store.subscribe();
        assert_eq!(rev, 1);
        assert!(!store.refresh());
        assert!(rx.try_recv().is_err());
        std::fs::write(root.join("a.json"), "{}").unwrap();
        assert!(store.refresh());
        assert_eq!(rx.try_recv().unwrap(), 2);
        assert_eq!(
            doc(&store.current())["files"][0]["path"],
            "_Telemetry/a.json"
        );
        // The folder goes away: that is a change too.
        std::fs::remove_dir_all(&root).unwrap();
        assert!(store.refresh());
        assert_eq!(doc(&store.current())["state"], "missing");
    }

    #[test]
    fn a_switch_reads_the_other_folder_and_announces_it() {
        let dir = Scratch::new("store-switch");
        let (first, second) = (dir.join("First"), dir.join("Second"));
        std::fs::create_dir_all(&first).unwrap();
        std::fs::create_dir_all(&second).unwrap();
        std::fs::write(second.join("a.json"), "{}").unwrap();
        let store = Store::new(Some(first), Limits::default());
        let (mut rx, _) = store.subscribe();
        store.switch(second.clone());
        assert_eq!(store.root(), Some(second));
        assert_eq!(rx.try_recv().unwrap(), 2);
        assert_eq!(doc(&store.current())["files"][0]["path"], "Second/a.json");
    }
}
