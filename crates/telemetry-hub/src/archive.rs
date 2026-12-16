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
use std::io;
use std::path::Path;

/// A file larger than this is not read (the page's `MAX_FILE_BYTES`).
pub const MAX_FILE: u64 = 16 * 1024 * 1024;
/// A walk stops after this many files, so a wrong folder (a whole drive) ends instead of reading for minutes.
pub const MAX_FILES: usize = 20_000;
/// The texts of one snapshot together: what one answer may carry.
pub const MAX_TOTAL: u64 = 64 * 1024 * 1024;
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
    /// The walk stopped early: at [`MAX_FILES`] files or [`MAX_TOTAL`] bytes.
    pub truncated: bool,
}

/// Limits of one walk; the tests make them small.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    pub max_files: usize,
    pub max_total: u64,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_files: MAX_FILES,
            max_total: MAX_TOTAL,
        }
    }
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
    let mut out = Archive {
        folder: folder.clone(),
        ..Archive::default()
    };
    let mut total = 0u64;
    // The root itself must be listable; below it a folder that is not is skipped and named.
    let first = entries(root)?;
    walk(&mut out, &mut total, limits, first, &folder);
    Ok(out)
}

/// The entries of a folder in name order (by their bytes, as the page sorts by `<` on the names).
fn entries(dir: &Path) -> io::Result<Vec<fs::DirEntry>> {
    let mut list: Vec<fs::DirEntry> = fs::read_dir(dir)?.filter_map(Result::ok).collect();
    list.sort_by_key(fs::DirEntry::file_name);
    Ok(list)
}

fn walk(out: &mut Archive, total: &mut u64, limits: Limits, list: Vec<fs::DirEntry>, prefix: &str) {
    for entry in list {
        if out.truncated {
            return;
        }
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            out.skipped.push(Skipped {
                path: format!("{prefix}/{}", entry.file_name().to_string_lossy()),
                reason: "Name ist kein Text".to_owned(),
            });
            continue;
        };
        let path = format!("{prefix}/{name}");
        // The type of the entry itself: a link is neither followed nor read.
        let Ok(kind) = entry.file_type() else {
            out.skipped.push(Skipped {
                path,
                reason: "nicht lesbar".to_owned(),
            });
            continue;
        };
        if kind.is_symlink() {
            continue;
        }
        if kind.is_dir() {
            if SKIP_DIRS.contains(&name.as_str()) {
                continue;
            }
            match entries(&entry.path()) {
                Ok(inner) => walk(out, total, limits, inner, &path),
                Err(_) => out.skipped.push(Skipped {
                    path,
                    reason: "Ordner nicht lesbar".to_owned(),
                }),
            }
            continue;
        }
        if !kind.is_file() {
            continue;
        }
        out.seen += 1;
        if out.seen > limits.max_files {
            out.seen -= 1;
            out.truncated = true;
            return;
        }
        let Ok(meta) = entry.metadata() else {
            out.skipped.push(Skipped {
                path,
                reason: "nicht lesbar".to_owned(),
            });
            continue;
        };
        if !wanted(&name, meta.len()) {
            continue;
        }
        if *total + meta.len() > limits.max_total {
            out.truncated = true;
            return;
        }
        match fs::read(entry.path()) {
            Ok(bytes) => {
                *total += bytes.len() as u64;
                out.files.push(File {
                    path,
                    // As the page decodes a file it picked (`TextDecoder`): broken bytes become U+FFFD.
                    text: String::from_utf8_lossy(&bytes).into_owned(),
                });
            }
            Err(_) => out.skipped.push(Skipped {
                path,
                reason: "nicht lesbar".to_owned(),
            }),
        }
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
                max_total: MAX_TOTAL,
            },
        )
        .unwrap();
        assert!(few.truncated);
        assert_eq!(few.seen, 3);
        assert_eq!(few.files.len(), 3);
        let small = scan(
            &root,
            Limits {
                max_files: MAX_FILES,
                max_total: 25,
            },
        )
        .unwrap();
        assert!(small.truncated);
        assert_eq!(small.files.len(), 2);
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
