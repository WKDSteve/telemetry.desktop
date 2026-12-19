//! The folders the page may switch between: the one that is read and the ones used before (`recent` of `config.json`).
//!
//! The page only ever names a folder by its id ([`folder_id`]). The paths come from the settings, where a command in a
//! terminal put them, so no request can make the hub read a folder the person did not name. What the page is told of a
//! folder is its name and the name of the folder around it, never the whole path.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use appkit_hub::config::FileConfig;
use serde::Serialize;

use crate::settings::{folder_id, remember, same_folder, TelemetrySettings};
use crate::store::Store;

/// One folder, as the page shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Folder {
    pub id: String,
    pub name: String,
    /// The name of the folder around it; several archives are all called `_Telemetry`.
    pub parent: Option<String>,
    /// Is it a folder right now?
    pub there: bool,
    /// Is it the one that is read?
    pub current: bool,
}

/// Why a folder could not be opened or forgotten.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    /// No folder of the list has this id.
    Unknown,
    /// It is not a folder any more.
    Gone,
    /// The folder that is read stays in the list.
    InUse,
    /// The settings cannot be read or written.
    Settings(String),
}

/// What the hub needs to keep the list: its config folder (none: there is no list) and one change at a time, so that
/// what the settings say and what is read stay the same when two pages click at once.
#[derive(Debug, Default)]
pub struct Folders {
    settings: Option<PathBuf>,
    changing: Mutex<()>,
}

impl Folders {
    #[must_use]
    pub fn new(settings: Option<PathBuf>) -> Self {
        Self {
            settings,
            changing: Mutex::new(()),
        }
    }

    /// The folder that is read first, then the others, the newest first.
    fn paths(&self, store: &Store) -> Result<Vec<PathBuf>, Refusal> {
        let mut paths: Vec<PathBuf> = store.root().into_iter().collect();
        let Some(dir) = &self.settings else {
            return Ok(paths);
        };
        let file: FileConfig<TelemetrySettings> =
            appkit_hub::config::load_file(dir).map_err(|e| Refusal::Settings(e.to_string()))?;
        for path in file.app.recent {
            if !paths.iter().any(|p| same_folder(p, &path)) {
                paths.push(path);
            }
        }
        Ok(paths)
    }

    fn find(&self, store: &Store, id: &str) -> Result<PathBuf, Refusal> {
        self.paths(store)?
            .into_iter()
            .find(|p| folder_id(p) == id)
            .ok_or(Refusal::Unknown)
    }

    /// The list. Blocking: it looks at each folder.
    ///
    /// # Errors
    ///
    /// The settings cannot be read.
    pub fn list(&self, store: &Store) -> Result<Vec<Folder>, Refusal> {
        let current = store.root();
        Ok(self
            .paths(store)?
            .into_iter()
            .map(|path| Folder {
                id: folder_id(&path),
                name: name_of(&path),
                parent: path.parent().and_then(Path::file_name).map(text),
                there: path.is_dir(),
                current: current.as_deref().is_some_and(|c| same_folder(c, &path)),
            })
            .collect())
    }

    /// Read the folder with this id from now on, and at the next start. Blocking: it reads the folder.
    ///
    /// # Errors
    ///
    /// See [`Refusal`].
    pub fn open(&self, store: &Store, id: &str) -> Result<(), Refusal> {
        let _one = self.lock();
        let path = self.find(store, id)?;
        let before = store.root();
        if before.as_deref().is_some_and(|b| same_folder(b, &path)) {
            return Ok(());
        }
        if !path.is_dir() {
            return Err(Refusal::Gone);
        }
        self.change(|settings| {
            if let Some(before) = &before {
                remember(&mut settings.recent, before);
            }
            remember(&mut settings.recent, &path);
            settings.archive = Some(path.clone());
        })?;
        store.switch(path);
        Ok(())
    }

    /// Take the folder with this id out of the list.
    ///
    /// # Errors
    ///
    /// See [`Refusal`].
    pub fn forget(&self, store: &Store, id: &str) -> Result<(), Refusal> {
        let _one = self.lock();
        let path = self.find(store, id)?;
        if store.root().is_some_and(|c| same_folder(&c, &path)) {
            return Err(Refusal::InUse);
        }
        self.change(|settings| {
            settings.recent.retain(|p| !same_folder(p, &path));
            if settings
                .archive
                .as_deref()
                .is_some_and(|a| same_folder(a, &path))
            {
                // Named in a terminal and not read yet: what was named before it is the next start's folder again.
                settings.archive = settings.recent.first().cloned();
            }
        })
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, ()> {
        self.changing
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn change(&self, change: impl FnOnce(&mut TelemetrySettings)) -> Result<(), Refusal> {
        let Some(dir) = &self.settings else {
            return Err(Refusal::Unknown);
        };
        appkit_hub::config::update_file::<TelemetrySettings>(dir, |cfg| {
            change(&mut cfg.app);
            Ok(())
        })
        .map_err(Refusal::Settings)
    }
}

fn text(name: &std::ffi::OsStr) -> String {
    name.to_string_lossy().into_owned()
}

/// The folder's own name; a drive or the root has none and is called what it is.
fn name_of(path: &Path) -> String {
    path.file_name()
        .map_or_else(|| path.to_string_lossy().into_owned(), text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::archive::Limits;
    use crate::scratch::Scratch;

    fn made(dir: &Scratch, name: &str) -> PathBuf {
        let path = dir.join(name);
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    fn names(list: &[Folder]) -> Vec<&str> {
        list.iter().map(|f| f.name.as_str()).collect()
    }

    #[test]
    fn the_list_is_the_folder_in_use_and_the_others_and_a_gone_one_says_so() {
        let dir = Scratch::new("folders-list");
        let (a, b) = (made(&dir, "A"), made(&dir, "B"));
        let gone = dir.join("Gone");
        let config = made(&dir, "config");
        appkit_hub::config::update_file::<TelemetrySettings>(&config, |cfg| {
            cfg.app.recent = vec![b.clone(), gone.clone(), a.clone()];
            Ok(())
        })
        .unwrap();
        let store = Store::new(Some(a.clone()), Limits::default());
        let folders = Folders::new(Some(config));
        let list = folders.list(&store).unwrap();
        assert_eq!(names(&list), ["A", "B", "Gone"]);
        assert!(list[0].current && !list[1].current);
        assert_eq!(
            list.iter().map(|f| f.there).collect::<Vec<_>>(),
            [true, true, false]
        );

        assert_eq!(folders.open(&store, &list[2].id), Err(Refusal::Gone));
        assert_eq!(folders.open(&store, "0000"), Err(Refusal::Unknown));
        assert_eq!(folders.forget(&store, &list[0].id), Err(Refusal::InUse));
        folders.forget(&store, &list[2].id).unwrap();
        assert_eq!(names(&folders.list(&store).unwrap()), ["A", "B"]);
        assert_eq!(store.root(), Some(a));
    }

    #[test]
    fn opening_reads_the_folder_keeps_it_for_the_next_start_and_keeps_the_one_before() {
        let dir = Scratch::new("folders-open");
        let (a, b) = (made(&dir, "A"), made(&dir, "B"));
        let config = made(&dir, "config");
        appkit_hub::config::update_file::<TelemetrySettings>(&config, |cfg| {
            cfg.port = Some(20000);
            cfg.app.recent = vec![b.clone()];
            Ok(())
        })
        .unwrap();
        // The folder in use comes from the environment: it is in no list yet.
        let store = Store::new(Some(a.clone()), Limits::default());
        let folders = Folders::new(Some(config.clone()));
        let id = folders.list(&store).unwrap()[1].id.clone();
        folders.open(&store, &id).unwrap();
        assert_eq!(store.root(), Some(b.clone()));
        let file: FileConfig<TelemetrySettings> = appkit_hub::config::load_file(&config).unwrap();
        assert_eq!(file.app.archive, Some(b.clone()));
        assert_eq!(file.app.recent, [b, a]);
        assert_eq!(file.port, Some(20000));
    }

    #[test]
    fn forgetting_a_folder_named_but_not_yet_read_leaves_the_one_before_for_the_next_start() {
        let dir = Scratch::new("folders-forget-pending");
        let (a, c) = (made(&dir, "A"), made(&dir, "C"));
        let config = made(&dir, "config");
        crate::app::set_archive(&config, Some(a.clone())).unwrap();
        let store = Store::new(Some(a.clone()), Limits::default());
        // Named while the hub runs: read only after a restart.
        crate::app::set_archive(&config, Some(c)).unwrap();
        let folders = Folders::new(Some(config.clone()));
        let id = folders.list(&store).unwrap()[1].id.clone();
        folders.forget(&store, &id).unwrap();
        let file: FileConfig<TelemetrySettings> = appkit_hub::config::load_file(&config).unwrap();
        assert_eq!(file.app.archive, Some(a));
    }

    #[test]
    fn without_a_config_folder_there_is_only_the_folder_in_use() {
        let dir = Scratch::new("folders-none");
        let a = made(&dir, "A");
        let store = Store::new(Some(a), Limits::default());
        let folders = Folders::new(None);
        let list = folders.list(&store).unwrap();
        assert_eq!(names(&list), ["A"]);
        assert_eq!(folders.forget(&store, &list[0].id), Err(Refusal::InUse));
        assert_eq!(folders.open(&store, "0000"), Err(Refusal::Unknown));
    }
}
