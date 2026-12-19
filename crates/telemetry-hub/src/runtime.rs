//! What the hub keeps for its archive: the store, the open event streams and the refresher. No engine, no vault: the
//! status says so (`engine_ready: false`, no problem, no capabilities), as for a hub of the kit without a vault.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use appkit_hub::streams::StreamCounter;
use appkit_hub::{HubStatus, Runtime};

use crate::folders::Folders;
use crate::store::Store;
use crate::watch::{self, Timing};

pub struct TelemetryRuntime {
    status: HubStatus,
    pub(crate) store: Arc<Store>,
    pub(crate) folders: Arc<Folders>,
    pub(crate) streams: Arc<StreamCounter>,
    refresher: Mutex<Option<tokio::task::JoinHandle<()>>>,
}

impl TelemetryRuntime {
    /// The runtime of `store`; with `timing`, the archive is followed (a refresher task on the current runtime).
    /// `settings` is the config folder with the recent folders.
    #[must_use]
    pub fn new(store: Arc<Store>, timing: Option<Timing>, settings: Option<PathBuf>) -> Self {
        let refresher = timing.map(|t| watch::spawn(Arc::clone(&store), t));
        Self {
            status: HubStatus {
                engine_ready: false,
                problem: None,
                capabilities: Vec::new(),
            },
            store,
            folders: Arc::new(Folders::new(settings)),
            streams: Arc::default(),
            refresher: Mutex::new(refresher),
        }
    }
}

impl Runtime for TelemetryRuntime {
    type Target = ();

    fn status(&self) -> &HubStatus {
        &self.status
    }

    fn stop(&self) {
        if let Some(task) = self
            .refresher
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take()
        {
            task.abort();
        }
    }
}

impl Drop for TelemetryRuntime {
    fn drop(&mut self) {
        self.stop();
    }
}
