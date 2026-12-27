//! The commands of the program: `serve`, `open` and `archive`, and the launcher of the browser.
//!
//! They live in the library so that their parts can be tested; `main.rs` only reads the arguments.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use appkit_core::authn::{Secret, SystemClock, CODE_BYTES, TOKEN_BYTES};
use appkit_core::registry::{self, HubRecord};
use appkit_hub::config::FileConfig;
use appkit_hub::env::Env;
use appkit_hub::Limits;
use serde_json::Value;

use crate::settings::{check_archive, remember, TelemetrySettings};
use crate::ui::UiFiles;
use crate::watch::Timing;
use crate::{client, Start, IDENTITY};

/// What to do when the hub is started.
#[derive(Debug, Clone, Default)]
pub struct ServeOptions {
    /// Overrides the settings file and the environment.
    pub port: Option<u16>,
}

/// The folder for `hub.json`, `control.secret` and `config.json`.
fn app_dir(env: &Env) -> Result<PathBuf, String> {
    appkit_hub::instance::config_folder(env, &IDENTITY)
}

/// The port to try first: the option, the environment, the settings file, then the default.
fn wanted_port(
    opts: &ServeOptions,
    file: &FileConfig<TelemetrySettings>,
    env: &Env,
) -> Result<u16, String> {
    if let Some(p) = opts.port {
        return Ok(p);
    }
    let port_var = IDENTITY.var("PORT");
    if let Some(v) = env.get(&port_var) {
        let text = v.to_string_lossy();
        return text
            .parse::<u16>()
            .ok()
            .filter(|p| *p >= 1024)
            .ok_or_else(|| format!("{port_var} is not a port from 1024 to 65535: {text:?}"));
    }
    match file.port {
        Some(p) if p < 1024 => Err(format!(
            "port in config.json is not a port from 1024 to 65535: {p}"
        )),
        Some(p) => Ok(p),
        None => Ok(IDENTITY.default_port),
    }
}

/// The archive: `TELEMETRY_DESKTOP_ARCHIVE`, else `archive` of `config.json`. One that cannot be used stops the start (a
/// typo must not turn into another folder being read).
fn archive_of(file: &FileConfig<TelemetrySettings>, env: &Env) -> Result<Option<PathBuf>, String> {
    let archive = env
        .path(&IDENTITY.var("ARCHIVE"))
        .or_else(|| file.app.archive.clone());
    if let Some(path) = &archive {
        check_archive(path).map_err(|why| format!("archive: {why}"))?;
    }
    Ok(archive)
}

/// Wait for Ctrl-C, or for SIGTERM where there is one.
async fn wait_for_stop() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        if let Ok(mut term) = signal(SignalKind::terminate()) {
            tokio::select! {
                _ = tokio::signal::ctrl_c() => {}
                _ = term.recv() => {}
            }
            return;
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}

/// Wait until the hub is to end: Ctrl-C (or SIGTERM), `telemetry-hub stop`, or, for a hub in the background, being left
/// alone. Such a hub has no window to close: it ends itself once no page has been connected for a while, unless the
/// person gave it an order to stay (the start with the login, a paired device, `keep_running` in `config.json`). The
/// settings are read then, not at the start: the order may be new.
async fn wait_until_over(running: &appkit_hub::RunningServer, dir: &Path, env: &Env) {
    let presence = running.presence();
    let stay = || {
        let keep_running = match appkit_hub::config::load_file::<TelemetrySettings>(dir) {
            Ok(file) => file.keep_running.unwrap_or(false),
            // Settings that cannot be read are no reason to go: the order may stand in them.
            Err(e) => {
                println!("the settings cannot be read, so the hub stays: {e}");
                true
            }
        };
        appkit_hub::background::has_order(
            &crate::background::APP,
            env,
            keep_running,
            running.paired_devices(),
        )
    };
    tokio::select! {
        () = wait_for_stop() => {}
        () = appkit_hub::background::left_alone(&crate::background::APP, env, &presence, stay) => {
            println!("no page is connected and nothing asks the hub to stay: it ends");
        }
    }
}

/// Run the server until Ctrl-C.
///
/// # Errors
///
/// A text for the person at the terminal: what is missing or in the way.
pub async fn serve(opts: ServeOptions) -> Result<(), String> {
    let env = Env::from_process();
    let dir = app_dir(&env)?;
    let file: FileConfig<TelemetrySettings> =
        appkit_hub::config::load_file(&dir).map_err(|e| e.to_string())?;
    let want = wanted_port(&opts, &file, &env)?;

    // One start at a time: two at once, with the wanted port held by another program, would bring up two hubs.
    let starting = appkit_hub::instance::start_lock(&dir).await?;
    if let Some(other) = appkit_hub::instance::running_hub(&dir, &IDENTITY).await {
        return Err(format!(
            "a hub is already running (port {}, process {})",
            other.port, other.pid
        ));
    }

    let archive = archive_of(&file, &env)?;
    match &archive {
        None => eprintln!(
            "note: no archive is set: `{} archive <folder>` names the folder of the telemetry exports",
            IDENTITY.app
        ),
        Some(path) if !path.is_dir() => {
            eprintln!(
                "note: the archive {} is not a folder (yet): the page says so until it is",
                path.display()
            );
        }
        Some(_) => {}
    }

    let ui = match env.path("TELEMETRY_HUB_UI_DIR") {
        Some(dir) => match UiFiles::load(&dir) {
            Ok(files) => files,
            Err(e) => {
                eprintln!(
                    "note: the interface in {} cannot be used: {e}",
                    dir.display()
                );
                UiFiles::embedded()
            }
        },
        None => UiFiles::embedded(),
    };

    let control = Secret::generate(TOKEN_BYTES).map_err(|e| e.to_string())?;
    let instance = Secret::generate(CODE_BYTES).map_err(|e| e.to_string())?;
    let make = |port: u16| Start {
        addr: std::net::SocketAddr::from(([127, 0, 0, 1], port)),
        limits: Limits::default(),
        clock: Arc::new(SystemClock::new()),
        pairing_ttl: Duration::from_secs(60),
        control_secret: control.clone(),
        instance: instance.clone(),
        archive: archive.clone(),
        settings: Some(dir.clone()),
        watch: Some(Timing::default()),
        ui: ui.clone(),
    };
    // The port is part of the origin, so the wanted one is tried first. When it is taken the server still starts, on
    // another port, and says so.
    let running = match crate::start(make(want)).await {
        Ok(r) => r,
        Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => {
            if appkit_hub::instance::hello_of(want, &IDENTITY)
                .await
                .is_some()
            {
                return Err(format!("a hub is already running on port {want}"));
            }
            eprintln!("note: port {want} is in use, using a free port; the origin changes");
            crate::start(make(0)).await.map_err(|e| e.to_string())?
        }
        Err(e) => return Err(e.to_string()),
    };
    let port = running.addr().port();

    let record = HubRecord {
        app: IDENTITY.app.to_owned(),
        port,
        pid: std::process::id(),
        version: crate::version().to_owned(),
        instance: running.instance().to_owned(),
    };
    let written = registry::write_secret(&dir, &control.to_hex())
        .and_then(|()| registry::write_record(&dir, &record));
    if let Err(e) = written {
        registry::remove_secret(&dir);
        registry::remove_record(&dir);
        running.shutdown().await;
        return Err(e.to_string());
    }
    // hub.json is written: the next start finds this hub.
    drop(starting);

    println!(
        "{} hub {} on http://127.0.0.1:{port}/",
        IDENTITY.app,
        crate::version()
    );
    println!(
        "run `{} open` for a pairing link; Ctrl-C stops the hub",
        IDENTITY.binary
    );

    // On the heap: a large future in `serve` overflows the 1 MB stack of the main thread of Windows in a debug build.
    Box::pin(wait_until_over(&running, &dir, &env)).await;
    // Only this hub's files: a next hub that a `start` brought up while this one ends has written its own.
    registry::remove_own_with_secret(&dir, &record.instance, Some(&control.to_hex()));
    running.shutdown().await;
    Ok(())
}

/// What `archive` does: show the folder that is set, set one, or take it away.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ArchiveCommand {
    Show,
    Set(PathBuf),
    Clear,
}

/// `telemetry-desktop archive [<folder>|--clear]`: the folder the hub reads, kept in `config.json`. A relative folder
/// is taken from the working folder of the terminal. A hub that runs reads the new folder after a restart.
///
/// # Errors
///
/// A text for the person at the terminal.
pub fn archive(command: &ArchiveCommand) -> Result<String, String> {
    let env = Env::from_process();
    let dir = app_dir(&env)?;
    let overridden = env.path(&IDENTITY.var("ARCHIVE")).is_some();
    let note = if overridden {
        format!(
            "\nnote: {} is set and wins over config.json",
            IDENTITY.var("ARCHIVE")
        )
    } else {
        String::new()
    };
    match command {
        ArchiveCommand::Show => {
            let file: FileConfig<TelemetrySettings> =
                appkit_hub::config::load_file(&dir).map_err(|e| e.to_string())?;
            Ok(match archive_of(&file, &env)? {
                Some(path) => format!("{}{note}\n", path.display()),
                None => format!(
                    "no archive is set: `{} archive <folder>` sets one\n",
                    IDENTITY.app
                ),
            })
        }
        ArchiveCommand::Set(path) => {
            let whole = if path.is_absolute() {
                path.clone()
            } else {
                std::env::current_dir()
                    .map_err(|e| e.to_string())?
                    .join(path)
            };
            check_archive(&whole).map_err(|why| format!("archive: {why}"))?;
            if !whole.is_dir() {
                return Err(format!("{} is not a folder", whole.display()));
            }
            set_archive(&dir, Some(whole.clone()))?;
            Ok(format!(
                "the archive is {}; a running hub reads it after `{} restart`{note}\n",
                whole.display(),
                IDENTITY.app
            ))
        }
        ArchiveCommand::Clear => {
            set_archive(&dir, None)?;
            Ok(format!("no archive is set any more{note}\n"))
        }
    }
}

/// Write `archive` of `config.json` in `dir`, keeping every other key. The folder set before and the new one go into
/// `recent`, the new one first.
///
/// # Errors
///
/// The file cannot be read or written.
pub fn set_archive(dir: &Path, archive: Option<PathBuf>) -> Result<(), String> {
    appkit_hub::config::update_file::<TelemetrySettings>(dir, |cfg| {
        if let Some(before) = cfg.app.archive.take() {
            remember(&mut cfg.app.recent, &before);
        }
        if let Some(path) = &archive {
            remember(&mut cfg.app.recent, path);
        }
        cfg.app.archive = archive;
        Ok(())
    })
}

/// Ask the running hub for a pairing code and return the link for it.
///
/// # Errors
///
/// A text for the person at the terminal.
pub async fn open() -> Result<String, String> {
    let env = Env::from_process();
    let dir = app_dir(&env)?;
    let record = registry::read_record(&dir)
        .map_err(|e| e.to_string())?
        .ok_or("no hub is running (no hub.json)")?;
    if record.app != IDENTITY.app {
        return Err("hub.json is not from this app".to_owned());
    }
    let secret = registry::read_secret(&dir)
        .map_err(|e| e.to_string())?
        .ok_or("no control secret: the hub is not running")?;

    // The secret goes only to the process that says it is this hub.
    let hello = client::request(record.port, "GET", &IDENTITY.route("hello"), &[], "")
        .await
        .map_err(|e| format!("the hub does not answer on port {}: {e}", record.port))?;
    let doc: Value = serde_json::from_str(&hello.body).map_err(|_| "not a hub on that port")?;
    if doc["app"] != IDENTITY.app || doc["instance"].as_str() != Some(record.instance.as_str()) {
        return Err(format!(
            "port {} is not the hub of hub.json (a stale file, or another program)",
            record.port
        ));
    }

    let auth = format!("Bearer {secret}");
    let reply = client::request(
        record.port,
        "POST",
        "/api/control/pair",
        &[
            ("Content-Type", "application/json"),
            ("Authorization", &auth),
        ],
        "{}",
    )
    .await
    .map_err(|e| e.to_string())?;
    if reply.status != 200 {
        return Err(format!(
            "the hub refused the request (HTTP {})",
            reply.status
        ));
    }
    let doc: Value = serde_json::from_str(&reply.body).map_err(|e| e.to_string())?;
    let code = doc["code"].as_str().ok_or("the hub sent no code")?;
    Ok(format!("http://127.0.0.1:{}/#pair={code}", record.port))
}

/// Is this the link `open` prints: the loopback address, a port, `/#pair=` and hex, and nothing else a program could
/// take as an option or a path?
#[must_use]
pub fn is_own_link(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("http://127.0.0.1:") else {
        return false;
    };
    let Some((port, code)) = rest.split_once("/#pair=") else {
        return false;
    };
    !port.is_empty()
        && port.len() <= 5
        && port.bytes().all(|b| b.is_ascii_digit())
        && !code.is_empty()
        && code.len() <= 128
        && code.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Open a link of `open` in the default browser. The link is the hub's own, and nothing else is passed.
///
/// # Errors
///
/// The link is not the hub's own, or the program that opens links could not be started.
pub fn launch(url: &str) -> Result<(), String> {
    if !is_own_link(url) {
        return Err("the link is not the hub's own: not opened".to_owned());
    }
    // The port of the link is the only one the browser helper is allowed to open.
    let port = url
        .strip_prefix("http://127.0.0.1:")
        .and_then(|rest| rest.split_once('/'))
        .and_then(|(port, _)| port.parse::<u16>().ok())
        .ok_or("the link has no port: not opened")?;
    appkit_hub::browser::open(url, &[port])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scratch::Scratch;

    #[test]
    fn only_the_hubs_own_link_is_opened() {
        assert!(is_own_link(
            "http://127.0.0.1:17620/#pair=00ff00ff00ff00ff00ff00ff00ff00ff"
        ));
        for bad in [
            "",
            "https://127.0.0.1:17620/#pair=ab",
            "http://localhost:17620/#pair=ab",
            "http://127.0.0.1:17620/#pair=",
            "http://127.0.0.1:17620/#pair=ab cd",
            "http://127.0.0.1:17620/#pair=ab&x=1",
            "http://127.0.0.1:17620/path#pair=ab",
            "http://127.0.0.1:1/../#pair=ab",
            "http://127.0.0.1:17620@evil.example/#pair=ab",
            "--help",
            "file:///C:/Windows/System32/calc.exe",
            "http://127.0.0.1:17620/#pair=zz",
        ] {
            assert!(!is_own_link(bad), "{bad:?}");
        }
    }

    #[test]
    fn a_link_that_is_not_the_hubs_own_is_not_launched() {
        for bad in [
            "file:///C:/Windows/System32/calc.exe",
            "http://127.0.0.1:17620/other",
            "http://evil.example/#pair=ab",
        ] {
            let err = launch(bad).unwrap_err();
            assert!(err.contains("not opened"), "{bad}: {err}");
        }
    }

    #[test]
    fn the_port_comes_from_the_option_then_the_environment_then_the_file() {
        let file = FileConfig::<TelemetrySettings> {
            port: Some(20000),
            ..FileConfig::default()
        };
        let env = Env::from_pairs([("TELEMETRY_DESKTOP_PORT", "30000")]);
        let opts = ServeOptions { port: Some(40000) };
        assert_eq!(wanted_port(&opts, &file, &env).unwrap(), 40000);
        let none = ServeOptions::default();
        assert_eq!(wanted_port(&none, &file, &env).unwrap(), 30000);
        assert_eq!(wanted_port(&none, &file, &Env::default()).unwrap(), 20000);
        assert_eq!(
            wanted_port(&none, &FileConfig::default(), &Env::default()).unwrap(),
            IDENTITY.default_port
        );
        // The variable of another hub is not read.
        let other = Env::from_pairs([("RULES_DESKTOP_PORT", "30000")]);
        assert_eq!(
            wanted_port(&none, &FileConfig::default(), &other).unwrap(),
            IDENTITY.default_port
        );
        for bad in ["abc", "80", "70000", "-1"] {
            let env = Env::from_pairs([("TELEMETRY_DESKTOP_PORT", bad)]);
            assert!(
                wanted_port(&none, &FileConfig::default(), &env).is_err(),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn the_archive_comes_from_the_environment_then_the_file_and_a_bad_one_stops() {
        let whole = std::env::temp_dir();
        let file = FileConfig::<TelemetrySettings> {
            app: TelemetrySettings {
                archive: Some(whole.join("from-file")),
                recent: Vec::new(),
            },
            ..FileConfig::default()
        };
        assert_eq!(
            archive_of(&file, &Env::default()).unwrap(),
            Some(whole.join("from-file"))
        );
        let var = whole.join("from-env");
        let env = Env::from_pairs([("TELEMETRY_DESKTOP_ARCHIVE", var.to_str().unwrap())]);
        assert_eq!(archive_of(&file, &env).unwrap(), Some(var));
        assert_eq!(
            archive_of(&FileConfig::default(), &Env::default()).unwrap(),
            None
        );
        let rel = Env::from_pairs([("TELEMETRY_DESKTOP_ARCHIVE", "relative")]);
        assert!(archive_of(&file, &rel).is_err());
    }

    #[test]
    fn setting_the_archive_keeps_the_other_keys() {
        let dir = Scratch::new("app-archive");
        std::fs::write(dir.join("config.json"), r#"{"port":20000}"#).unwrap();
        let folder = dir.join("_Telemetry");
        set_archive(&dir, Some(folder.clone())).unwrap();
        let file: FileConfig<TelemetrySettings> = appkit_hub::config::load_file(&dir).unwrap();
        assert_eq!(file.port, Some(20000));
        assert_eq!(file.app.archive, Some(folder.clone()));
        assert_eq!(file.app.recent, std::slice::from_ref(&folder));
        let next = dir.join("Other");
        set_archive(&dir, Some(next.clone())).unwrap();
        let file: FileConfig<TelemetrySettings> = appkit_hub::config::load_file(&dir).unwrap();
        assert_eq!(file.app.recent, [next, folder]);
        set_archive(&dir, None).unwrap();
        let file: FileConfig<TelemetrySettings> = appkit_hub::config::load_file(&dir).unwrap();
        assert_eq!(file.app.archive, None);
        assert_eq!(file.port, Some(20000));
    }
}
