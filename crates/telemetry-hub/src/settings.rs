//! The settings of this app in `config.json`, beside the keys of the kit (port, keep_running).
//!
//! `archive` is the folder of the telemetry exports the hub reads (`_Telemetry`, with a folder per machine). A path is a
//! statement of the person about this machine, never of the page: only the command `telemetry-desktop archive <folder>`
//! in a terminal names one. `recent` keeps the folders named that way, the newest first; the page may switch back to one
//! of them by its id, and take one out of the list. `TELEMETRY_DESKTOP_ARCHIVE` overrides `archive` at every start.

use std::path::{Path, PathBuf};

use appkit_hub::config::AppSettings;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct TelemetrySettings {
    /// The folder the page shows; none: the page says how to name one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archive: Option<PathBuf>,
    /// The folders used before, the newest first, at most [`MAX_RECENT`].
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub recent: Vec<PathBuf>,
}

/// How many folders `recent` keeps.
pub const MAX_RECENT: usize = 5;

/// Do the two paths name one folder? Compared as paths (a trailing separator says nothing), and without the letter case
/// where the file system has none.
#[must_use]
pub fn same_folder(a: &Path, b: &Path) -> bool {
    let key = |p: &Path| {
        let text = p
            .components()
            .collect::<PathBuf>()
            .to_string_lossy()
            .into_owned();
        if cfg!(windows) {
            text.to_lowercase()
        } else {
            text
        }
    };
    key(a) == key(b)
}

/// Put `folder` at the front of `recent`; an older entry of the same folder goes, and the list keeps [`MAX_RECENT`].
pub fn remember(recent: &mut Vec<PathBuf>, folder: &Path) {
    recent.retain(|p| !same_folder(p, folder));
    recent.insert(0, folder.to_path_buf());
    recent.truncate(MAX_RECENT);
}

/// The name the page uses for a folder instead of its path (FNV-1a of the path as [`same_folder`] compares it).
#[must_use]
pub fn folder_id(folder: &Path) -> String {
    let mut text = folder
        .components()
        .collect::<PathBuf>()
        .to_string_lossy()
        .into_owned();
    if cfg!(windows) {
        text = text.to_lowercase();
    }
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for b in text.bytes() {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{hash:016x}")
}

/// Is this a path the hub may read as the archive? Whole (absolute), no `..`, no control character.
///
/// # Errors
///
/// The reason, without the path.
pub fn check_archive(path: &Path) -> Result<(), &'static str> {
    let text = path.to_string_lossy();
    if text.is_empty() || !path.is_absolute() {
        return Err("archive must be a whole path");
    }
    if text.chars().any(char::is_control) {
        return Err("archive holds a control character");
    }
    if path
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err("archive must not climb with ..");
    }
    Ok(())
}

impl AppSettings for TelemetrySettings {
    fn validate(&self) -> Result<(), String> {
        self.archive
            .iter()
            .chain(&self.recent)
            .try_for_each(|path| check_archive(path).map_err(str::to_owned))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_archive_is_a_whole_path_without_climbing_or_control_characters() {
        let whole = std::env::temp_dir();
        assert!(check_archive(&whole).is_ok());
        for bad in [
            PathBuf::new(),
            PathBuf::from("relative/dir"),
            whole.join(".."),
            PathBuf::from(format!("{}\u{7}x", whole.display())),
        ] {
            assert!(check_archive(&bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn the_settings_validate_their_archive_and_refuse_a_key_they_do_not_know() {
        let ok = TelemetrySettings {
            archive: Some(std::env::temp_dir()),
            recent: vec![std::env::temp_dir()],
        };
        assert!(ok.validate().is_ok());
        assert!(TelemetrySettings::default().validate().is_ok());
        let bad = TelemetrySettings {
            archive: Some(PathBuf::from("nope")),
            recent: Vec::new(),
        };
        assert!(bad.validate().is_err());
        let bad = TelemetrySettings {
            archive: None,
            recent: vec![PathBuf::from("nope")],
        };
        assert!(bad.validate().is_err());
        assert!(serde_json::from_str::<TelemetrySettings>(r#"{"archives":[]}"#).is_err());
    }

    #[test]
    fn the_recent_folders_are_newest_first_without_doubles_and_at_most_five() {
        let base = std::env::temp_dir();
        let mut recent = Vec::new();
        for name in ["a", "b", "c", "d", "e", "f"] {
            remember(&mut recent, &base.join(name));
        }
        let want: Vec<PathBuf> = ["f", "e", "d", "c", "b"]
            .iter()
            .map(|n| base.join(n))
            .collect();
        assert_eq!(recent, want);
        // The same folder again, written with a trailing separator: it moves up and is not listed twice.
        let again = base.join("d").join("");
        remember(&mut recent, &again);
        assert_eq!(recent.len(), MAX_RECENT);
        assert!(same_folder(&recent[0], &base.join("d")));
        assert_eq!(
            recent
                .iter()
                .filter(|p| same_folder(p, &base.join("d")))
                .count(),
            1
        );
        assert_eq!(folder_id(&again), folder_id(&base.join("d")));
        assert_ne!(folder_id(&base.join("d")), folder_id(&base.join("e")));
        if cfg!(windows) {
            assert!(same_folder(
                Path::new(r"C:\Data\_Telemetry"),
                Path::new(r"c:\data\_telemetry")
            ));
        }
    }
}
