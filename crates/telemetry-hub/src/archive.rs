//! Reading the archive: every telemetry file below one folder, as text, with the same rules as the web page
//! (`ui/src/web/folder.ts` and `wanted` in `ui/src/lib/telemetry/read.ts`): `.json` and `.md` files of at most
//! [`MAX_FILE`] bytes, in name order, `.git`, `node_modules` and `.cache` not entered, at most [`MAX_FILES`] files
//! looked at. The hub does not parse a file: the page does, with the reader it has for a folder it picked, so the two
//! variants show the same thing.
//!
//! Paths leave the hub only below the folder, starting with its own name (`_Telemetry/PC/2026-12-10/x.json`): the page
//! never learns where on the machine the folder is. A link is not followed (it could lead out of the folder), and a
//! name that is not text is skipped and named.

use std::fs;
use std::io::{self, Read};
use std::path::Path;

/// A file larger than this is not read (the page's `MAX_FILE_BYTES`).
pub const MAX_FILE: u64 = 16 * 1024 * 1024;
/// A walk stops after this many files, so a wrong folder (a whole drive) ends instead of reading for minutes.
pub const MAX_FILES: usize = 20_000;
/// The texts of one snapshot together: what one answer may carry.
pub const MAX_TOTAL: u64 = 64 * 1024 * 1024;
/// A walk goes at most this deep below the folder: an archive is `<machine>/<date>/`, a store a few levels more.
pub const MAX_DEPTH: usize = 32;
/// Folders a walk never enters (the page's `SKIP_DIRS`).
pub const SKIP_DIRS: [&str; 3] = [".git", "node_modules", ".cache"];

/// Whether a file is worth reading at all, by its name and size (the page's `wanted`).
#[must_use]
pub fn wanted(name: &str, size: u64) -> bool {
    let lower = name.to_ascii_lowercase();
    (lower.ends_with(".json") || lower.ends_with(".md")) && size <= MAX_FILE
}

/// One file of the archive: its path below the folder (starting with the folder's name, `/` separated) and its text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct File {
    pub path: String,
    pub text: String,
}

/// A file that was meant to be read and could not be, with the reason in the words of the page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Skipped {
    pub path: String,
    pub reason: String,
}

/// What one walk found.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Archive {
    /// The name of the folder (its last component), never the whole path.
    pub folder: String,
    pub files: Vec<File>,
    pub skipped: Vec<Skipped>,
    /// Files looked at, also those that are not telemetry.
    pub seen: usize,
    /// The walk stopped early: at [`MAX_FILES`] files or folders, or at [`MAX_TOTAL`] bytes of text. A folder deeper
    /// than [`MAX_DEPTH`] is not entered and named in `skipped`.
    pub truncated: bool,
}

/// Limits of one walk; the tests make them small.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// Files looked at, and folders entered, each.
    pub max_files: usize,
    /// The texts together, as they go out (decoded: a broken byte is three).
    pub max_total: u64,
    /// One file, as it is on disk.
    pub max_file: u64,
    pub max_depth: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_files: MAX_FILES,
            max_total: MAX_TOTAL,
            max_file: MAX_FILE,
            max_depth: MAX_DEPTH,
        }
    }
}

/// Read at most `max + 1` bytes: `None` when there are more than `max`. The size the folder listing gave is not
/// trusted: on Windows it can be the one of before a write, and a file can grow between the listing and the read.
///
/// # Errors
///
/// The reader failed.
pub fn read_capped(reader: impl Read, max: u64) -> io::Result<Option<Vec<u8>>> {
    let mut bytes = Vec::new();
    reader.take(max.saturating_add(1)).read_to_end(&mut bytes)?;
    Ok((bytes.len() as u64 <= max).then_some(bytes))
}

/// What one walk keeps while it goes.
struct Walk {
    out: Archive,
    total: u64,
    folders: usize,
    limits: Limits,
}

/// Read the archive below `root`.
///
/// # Errors
///
/// `root` is not a folder or cannot be listed. A file or a subfolder that cannot be read is named in `skipped`.
pub fn scan(root: &Path, limits: Limits) -> io::Result<Archive> {
    if !fs::metadata(root)?.is_dir() {
        return Err(io::Error::new(io::ErrorKind::NotADirectory, "not a folder"));
    }
    let folder = root.file_name().map_or_else(
        || "archive".to_owned(),
        |n| n.to_string_lossy().into_owned(),
    );
    let out = Archive {
        folder: folder.clone(),
        ..Archive::default()
    };
    // The root itself must be listable; below it a folder that is not is skipped and named.
    let first = entries(root)?;
    let mut w = Walk {
        out,
        total: 0,
        folders: 0,
        limits,
    };
    walk(&mut w, first, &folder, 0);
    Ok(w.out)
}

/// The entries of a folder in name order (by their bytes, as the page sorts by `<` on the names).
fn entries(dir: &Path) -> io::Result<Vec<fs::DirEntry>> {
    let mut list: Vec<fs::DirEntry> = fs::read_dir(dir)?.filter_map(Result::ok).collect();
    list.sort_by_key(fs::DirEntry::file_name);
    Ok(list)
}

fn walk(w: &mut Walk, list: Vec<fs::DirEntry>, prefix: &str, depth: usize) {
    for entry in list {
        if w.out.truncated {
            return;
        }
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            w.out.skipped.push(Skipped {
                path: format!("{prefix}/{}", entry.file_name().to_string_lossy()),
                reason: "Name ist kein Text".to_owned(),
            });
            continue;
        };
        let path = format!("{prefix}/{name}");
        // The type of the entry itself: a link (on Windows a junction too) is neither followed nor read.
        let Ok(kind) = entry.file_type() else {
            w.out.skipped.push(skipped(path, "nicht lesbar"));
            continue;
        };
        if kind.is_symlink() {
            continue;
        }
        if kind.is_dir() {
            if SKIP_DIRS.contains(&name.as_str()) {
                continue;
            }
            if depth + 1 >= w.limits.max_depth {
                w.out.skipped.push(skipped(path, "Ordner zu tief"));
                continue;
            }
            // A tree of empty folders ends as a tree of files does.
            w.folders += 1;
            if w.folders > w.limits.max_files {
                w.out.truncated = true;
                return;
            }
            match entries(&entry.path()) {
                Ok(inner) => walk(w, inner, &path, depth + 1),
                Err(_) => w.out.skipped.push(skipped(path, "Ordner nicht lesbar")),
            }
            continue;
        }
        if !kind.is_file() {
            continue;
        }
        w.out.seen += 1;
        if w.out.seen > w.limits.max_files {
            w.out.seen -= 1;
            w.out.truncated = true;
            return;
        }
        // The name first; the size is the one of the read, not of the listing.
        if !wanted(&name, 0) {
            continue;
        }
        let read =
            fs::File::open(entry.path()).and_then(|file| read_capped(file, w.limits.max_file));
        match read {
            // Larger than a file the page reads: left out as the page leaves it out.
            Ok(None) => {}
            Ok(Some(bytes)) => {
                // As the page decodes a file it picked (`TextDecoder`): broken bytes become U+FFFD.
                let text = String::from_utf8_lossy(&bytes).into_owned();
                if w.total + text.len() as u64 > w.limits.max_total {
                    w.out.truncated = true;
                    return;
                }
                w.total += text.len() as u64;
                w.out.files.push(File { path, text });
            }
            Err(_) => w.out.skipped.push(skipped(path, "nicht lesbar")),
        }
    }
}

fn skipped(path: String, reason: &str) -> Skipped {
    Skipped {
        path,
        reason: reason.to_owned(),
    }
}

/// FNV-1a over the paths and texts: the tag of a snapshot (a fingerprint for "did it change", not a security measure).
#[must_use]
pub fn digest(archive: &Archive) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let mut eat = |bytes: &[u8]| {
        for b in bytes {
            hash ^= u64::from(*b);
            hash = hash.wrapping_mul(0x0100_0000_01b3);
        }
        // A separator, so that "ab"+"c" and "a"+"bc" differ.
        hash ^= 0xff;
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    };
    eat(archive.folder.as_bytes());
    for f in &archive.files {
        eat(f.path.as_bytes());
        eat(f.text.as_bytes());
    }
    for s in &archive.skipped {
        eat(s.path.as_bytes());
        eat(s.reason.as_bytes());
    }
    eat(&archive.seen.to_le_bytes());
    eat(&[u8::from(archive.truncated)]);
    format!("{hash:016x}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scratch::Scratch;

    fn write(root: &Path, rel: &str, text: &str) {
        let path = root.join(rel);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn archive_dir(name: &str) -> (Scratch, std::path::PathBuf) {
        let dir = Scratch::new(name);
        let root = dir.join("_Telemetry");
        fs::create_dir_all(&root).unwrap();
        (dir, root)
    }

    #[test]
    fn the_telemetry_files_are_read_in_name_order_below_the_folders_name() {
        let (_dir, root) = archive_dir("archive-order");
        write(&root, "PC/2026-12-10/demo.nvim.json", "{}");
        write(&root, "PC/16112026/demo.nvim.md", "# x");
        write(&root, "LAPTOP/2026-12-10/demo.nvim.JSON", "{\"a\":1}");
        write(&root, "notes.txt", "not ours");
        write(&root, ".git/objects/x.json", "{}");
        write(&root, "node_modules/p/package.json", "{}");
        let got = scan(&root, Limits::default()).unwrap();
        assert_eq!(got.folder, "_Telemetry");
        let paths: Vec<&str> = got.files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(
            paths,
            [
                "_Telemetry/LAPTOP/2026-12-10/demo.nvim.JSON",
                "_Telemetry/PC/16112026/demo.nvim.md",
                "_Telemetry/PC/2026-12-10/demo.nvim.json",
            ]
        );
        assert_eq!(got.files[0].text, "{\"a\":1}");
        // notes.txt is looked at, the skipped folders are not entered.
        assert_eq!(got.seen, 4);
        assert!(!got.truncated);
        assert!(got.skipped.is_empty());
    }

    #[test]
    fn the_walk_stops_at_its_limits_and_says_so() {
        let (_dir, root) = archive_dir("archive-limits");
        for i in 0..5 {
            write(&root, &format!("f{i}.json"), "0123456789");
        }
        let few = scan(
            &root,
            Limits {
                max_files: 3,
                ..Limits::default()
            },
        )
        .unwrap();
        assert!(few.truncated);
        assert_eq!(few.seen, 3);
        assert_eq!(few.files.len(), 3);
        let small = scan(
            &root,
            Limits {
                max_total: 25,
                ..Limits::default()
            },
        )
        .unwrap();
        assert!(small.truncated);
        assert_eq!(small.files.len(), 2);
    }

    /// A reader that fails once more than `limit` bytes were taken from it: a read that does not stop at the cap
    /// fails, and one that does never sees the failure.
    struct Endless {
        given: u64,
        limit: u64,
    }

    impl Read for Endless {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            if self.given > self.limit {
                return Err(io::Error::other("read past the cap"));
            }
            let n = buf.len().min(4096);
            buf[..n].fill(b'x');
            self.given += n as u64;
            Ok(n)
        }
    }

    #[test]
    fn a_file_is_read_only_up_to_its_cap_whatever_the_listing_said() {
        let endless = Endless {
            given: 0,
            limit: 64 * 1024,
        };
        assert_eq!(read_capped(endless, 1024).unwrap(), None);
        assert_eq!(
            read_capped(&b"0123"[..], 4).unwrap(),
            Some(b"0123".to_vec())
        );
        assert_eq!(read_capped(&b"01234"[..], 4).unwrap(), None);
    }

    #[test]
    fn a_file_over_the_cap_is_left_out_and_the_rest_is_read() {
        let (_dir, root) = archive_dir("archive-cap");
        write(&root, "a.json", "0123456789");
        write(&root, "b.json", "01");
        let got = scan(
            &root,
            Limits {
                max_file: 5,
                ..Limits::default()
            },
        )
        .unwrap();
        let paths: Vec<&str> = got.files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(paths, ["_Telemetry/b.json"]);
        assert!(!got.truncated);
    }

    #[test]
    fn the_budget_counts_the_text_as_it_goes_out() {
        // Six broken bytes are 18 bytes of text: over a budget of 10 that the bytes on disk are not.
        let (_dir, root) = archive_dir("archive-decoded");
        fs::write(root.join("x.json"), [0xff; 6]).unwrap();
        let got = scan(
            &root,
            Limits {
                max_total: 10,
                ..Limits::default()
            },
        )
        .unwrap();
        assert!(got.truncated);
        assert!(got.files.is_empty());
    }

    #[test]
    fn empty_folders_count_against_the_limit_and_the_depth_is_bounded() {
        let (_dir, root) = archive_dir("archive-folders");
        for i in 0..5 {
            fs::create_dir_all(root.join(format!("d{i}"))).unwrap();
        }
        let wide = scan(
            &root,
            Limits {
                max_files: 3,
                ..Limits::default()
            },
        )
        .unwrap();
        assert!(wide.truncated);
        write(&root, "d0/a/b/c/deep.json", "{}");
        write(&root, "d0/a/top.json", "{}");
        let deep = scan(
            &root,
            Limits {
                max_depth: 3,
                ..Limits::default()
            },
        )
        .unwrap();
        let paths: Vec<&str> = deep.files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(paths, ["_Telemetry/d0/a/top.json"]);
        assert_eq!(
            deep.skipped,
            [Skipped {
                path: "_Telemetry/d0/a/b".to_owned(),
                reason: "Ordner zu tief".to_owned(),
            }]
        );
    }

    #[test]
    fn broken_bytes_are_read_as_the_page_reads_them() {
        let (_dir, root) = archive_dir("archive-bytes");
        fs::write(root.join("x.json"), [b'{', 0xff, b'}']).unwrap();
        let got = scan(&root, Limits::default()).unwrap();
        assert_eq!(got.files[0].text, "{\u{fffd}}");
    }

    #[test]
    fn a_missing_folder_or_a_file_is_an_error() {
        let (dir, root) = archive_dir("archive-missing");
        assert!(scan(&dir.join("nope"), Limits::default()).is_err());
        write(&root, "a.json", "{}");
        assert!(scan(&root.join("a.json"), Limits::default()).is_err());
    }

    #[test]
    fn the_names_the_page_reads_are_the_same() {
        assert!(wanted("a.json", 1));
        assert!(wanted("A.MD", MAX_FILE));
        assert!(!wanted("a.json", MAX_FILE + 1));
        assert!(!wanted("a.txt", 1));
        assert!(!wanted("a.json.tmp", 1));
    }

    #[test]
    fn the_digest_changes_with_a_text_and_only_then() {
        let (_dir, root) = archive_dir("archive-digest");
        write(&root, "a.json", "{}");
        let one = digest(&scan(&root, Limits::default()).unwrap());
        assert_eq!(one, digest(&scan(&root, Limits::default()).unwrap()));
        write(&root, "a.json", "{ }");
        assert_ne!(one, digest(&scan(&root, Limits::default()).unwrap()));
    }

    /// A junction is what a person makes on Windows without rights (`mklink /J`); it is a link to the walk.
    #[cfg(windows)]
    #[test]
    fn a_junction_is_not_followed() {
        let (dir, root) = archive_dir("archive-junction");
        write(&dir, "outside/secret.json", "{}");
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(root.join("out"))
            .arg(dir.join("outside"))
            .output();
        if !made.is_ok_and(|o| o.status.success()) {
            println!("n/a  no junction could be made here");
            return;
        }
        let got = scan(&root, Limits::default()).unwrap();
        assert!(got.files.is_empty(), "{:?}", got.files);
        // Removing the junction leaves the folder it points to.
        fs::remove_dir(root.join("out")).unwrap();
        assert!(dir.join("outside/secret.json").is_file());
    }

    #[cfg(unix)]
    #[test]
    fn a_link_is_not_followed() {
        let (dir, root) = archive_dir("archive-link");
        write(&dir, "outside/secret.json", "{}");
        std::os::unix::fs::symlink(dir.join("outside"), root.join("out")).unwrap();
        let got = scan(&root, Limits::default()).unwrap();
        assert!(got.files.is_empty());
    }
}
