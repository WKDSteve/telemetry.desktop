//! The settings of this app in `config.json`, beside the keys of the kit (port, keep_running).
//!
//! `archive` is the folder of the telemetry exports the hub reads (`_Telemetry`, with a folder per machine). It is a
//! statement of the person about this machine, never of the page: there is no route that sets it, only the command
//! `telemetry-desktop archive <folder>` in a terminal. `TELEMETRY_DESKTOP_ARCHIVE` overrides the file.

use std::path::{Path, PathBuf};

use appkit_hub::config::AppSettings;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct TelemetrySettings {
    /// The folder the page shows; none: the page says how to name one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archive: Option<PathBuf>,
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
        match &self.archive {
            Some(path) => check_archive(path).map_err(str::to_owned),
            None => Ok(()),
        }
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
        };
        assert!(ok.validate().is_ok());
        assert!(TelemetrySettings::default().validate().is_ok());
        let bad = TelemetrySettings {
            archive: Some(PathBuf::from("nope")),
        };
        assert!(bad.validate().is_err());
        assert!(serde_json::from_str::<TelemetrySettings>(r#"{"archives":[]}"#).is_err());
    }
}
