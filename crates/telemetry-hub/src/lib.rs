//! The hub of telemetry.desktop, on `appkit-hub` and without an engine or a vault ("A hub without a vault" in the
//! README of appkit): it serves the page, reads the telemetry archive that its settings name (`archive`), follows the
//! folder and tells the page when it changed. `snapshot`, `events`, `rescan` and `about` only read; `recent`, `open` and
//! `forget` let the page go back to a folder used before (never to one it names itself).
//! The commands of the program (`serve`, `start`, `stop`, `open`, `archive`, `autostart`, `install`, `uninstall`) are
//! in `app` and `background`.

use std::net::SocketAddr;
use std::sync::{Arc, LazyLock};
use std::time::Duration;

use appkit_core::authn::{Clock, Secret};
use appkit_core::identity::AppIdentity;
use appkit_hub::{serve, GuardRules, Limits, RunningServer, ServeParts};

pub mod app;
pub mod archive;
pub mod background;
mod folders;
mod routes;
mod runtime;
pub mod settings;
pub mod store;
pub mod ui;
pub mod watch;

// The one helper that gives a test a folder in the temp dir; the integration tests share the same file.
#[cfg(test)]
#[allow(dead_code)]
#[path = "../tests/common/scratch.rs"]
mod scratch;

pub use routes::{MakeRoute, Shared, ROUTES};
pub use runtime::TelemetryRuntime;

pub use appkit_hub::client;

/// The names of the app: its config folder, its program, its variables, its port and its routes.
pub const IDENTITY: AppIdentity = AppIdentity {
    app: "telemetry-desktop",
    binary: "telemetry-hub",
    env_prefix: "TELEMETRY_DESKTOP",
    title: "Telemetry",
    default_port: 17620,
    route_ns: "telemetry",
};

/// What the login entries and the launcher say about this app.
pub const LOGIN: appkit_hub::loginitems::LoginApp<'static> = appkit_hub::loginitems::LoginApp {
    identity: &IDENTITY,
    summary: "the runtime telemetry",
};

/// The version of this build, as `telemetry-hub --version` and `about` say it.
#[must_use]
pub fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

/// What a build that is not a release says about itself (the commit it was made from): set by the workflow of the
/// rolling build through `TELEMETRY_HUB_BUILD`, absent in a release and in a local build.
pub const BUILD: Option<&str> = option_env!("TELEMETRY_HUB_BUILD");

/// The line `--version` prints: `telemetry-hub 0.0.0`, and `telemetry-hub 0.0.0 (build abc1234)` for a rolling build.
#[must_use]
pub fn version_line() -> String {
    version_line_for(BUILD)
}

/// [`version_line`] for a given build (so that both forms are testable: `BUILD` is fixed at compile time).
#[must_use]
pub fn version_line_for(build: Option<&str>) -> String {
    match build {
        Some(build) if !build.is_empty() => {
            format!("{} {} (build {build})", IDENTITY.binary, version())
        }
        _ => format!("{} {}", IDENTITY.binary, version()),
    }
}

/// The routes that need a session, by name under `/api/telemetry/`: every route of [`ROUTES`], so the security matrix
/// tries each one that is served.
pub static DATA_ROUTES: LazyLock<Vec<&'static str>> =
    LazyLock::new(|| ROUTES.iter().map(|(name, _)| *name).collect());

/// What a start of the hub is given; the rest are the hub's own names.
pub struct Start {
    /// Must be loopback; port 0 picks a free port.
    pub addr: SocketAddr,
    pub limits: Limits,
    pub clock: Arc<dyn Clock>,
    pub pairing_ttl: Duration,
    pub control_secret: Secret,
    pub instance: Secret,
    /// The folder of the archive; `None`: the page says that none is set.
    pub archive: Option<std::path::PathBuf>,
    /// The config folder, for the recent folders in `config.json`; `None`: there are none (the security matrix).
    pub settings: Option<std::path::PathBuf>,
    /// How the folder is followed (the watcher, the timer and `rescan`); `None`: it is read once at the start and never
    /// again (the security matrix).
    pub watch: Option<watch::Timing>,
    /// The files of the page; [`ui::UiFiles::none`] serves the placeholder page of the core.
    pub ui: ui::UiFiles,
}

/// Starts the hub. The archive is read once before it serves.
///
/// # Errors
///
/// When the address is not loopback or cannot be bound.
pub async fn start(s: Start) -> std::io::Result<RunningServer> {
    let archive = s.archive;
    let store = tokio::task::spawn_blocking(move || {
        Arc::new(store::Store::new(archive, archive::Limits::default()))
    })
    .await
    .map_err(std::io::Error::other)?;
    let runtime = TelemetryRuntime::new(Arc::clone(&store), s.watch, s.settings);
    serve(
        ServeParts {
            addr: s.addr,
            limits: s.limits,
            clock: s.clock,
            pairing_ttl: s.pairing_ttl,
            control_secret: s.control_secret,
            instance: s.instance,
            app: IDENTITY.app,
            version: version(),
            build_id: BUILD,
            // `rescan` asks for a scan, `open` and `forget` change the settings of this hub: all under the limit of
            // every POST.
            guard_rules: GuardRules::new(IDENTITY.route("hello"), Vec::<String>::new()),
            ui: Arc::new(s.ui),
            runtime,
            // There is one archive and no list to choose from, so this is never called.
            build: Arc::new(move |()| TelemetryRuntime::new(Arc::clone(&store), None, None)),
            vaults: None,
        },
        routes::app_routes,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_is_semver_shaped() {
        assert_eq!(version().split('.').count(), 3);
    }

    #[test]
    fn a_rolling_build_names_its_commit_and_a_release_does_not() {
        let release = format!("telemetry-hub {}", version());
        assert_eq!(version_line_for(None), release);
        assert_eq!(version_line_for(Some("")), release);
        assert_eq!(
            version_line_for(Some("abc1234")),
            format!("{release} (build abc1234)")
        );
    }

    #[test]
    fn the_names_are_the_familys_and_the_port_is_its_own() {
        assert_eq!(IDENTITY.route("snapshot"), "/api/telemetry/snapshot");
        assert!(IDENTITY.program_file().starts_with("telemetry-hub"));
        // The ports of tasks, rules, the demo of the kit, testing, pult and hub-desktop's own.
        for taken in [17610, 17615, 17616, 17617, 17618, 17619] {
            assert_ne!(IDENTITY.default_port, taken);
        }
    }
}
