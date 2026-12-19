//! The security matrix of appkit (guard, pairing, limits), run for the telemetry hub, and the names it must not share
//! with another app of the family.

use std::sync::Arc;
use std::time::Duration;

use appkit_core::authn::{ManualClock, Secret, CODE_BYTES, TOKEN_BYTES};
use appkit_core::identity::AppIdentity;
use appkit_hub::{BoxFuture, HubStatus, Limits, RunningServer};
use appkit_testkit::subject::{StartConfig, Subject};
use appkit_testkit::subjects::DEMO_IDENTITY;

mod common;

use common::{get, session};

/// The telemetry hub, as the matrix starts it: no archive, nothing followed, no page.
pub struct Telemetry;

impl Subject for Telemetry {
    fn identity(&self) -> &'static AppIdentity {
        &telemetry_hub::IDENTITY
    }

    fn start(&self, cfg: StartConfig) -> BoxFuture<'_, std::io::Result<RunningServer>> {
        Box::pin(telemetry_hub::start(telemetry_hub::Start {
            addr: cfg.addr,
            limits: cfg.limits,
            clock: cfg.clock,
            pairing_ttl: cfg.pairing_ttl,
            control_secret: cfg.control_secret,
            instance: cfg.instance,
            archive: None,
            settings: None,
            watch: None,
            ui: telemetry_hub::ui::UiFiles::none(),
        }))
    }

    fn data_routes(&self) -> Vec<&'static str> {
        telemetry_hub::DATA_ROUTES.to_vec()
    }
}

mod telemetry {
    appkit_testkit::security_matrix!(crate::Telemetry);
}

#[tokio::test]
async fn about_names_the_app_to_a_session_and_to_nobody_else() {
    let control = Secret::generate(TOKEN_BYTES).unwrap();
    let server = Telemetry
        .start(StartConfig {
            addr: "127.0.0.1:0".parse().unwrap(),
            limits: Limits::default(),
            clock: Arc::new(ManualClock::new()),
            pairing_ttl: Duration::from_secs(60),
            control_secret: control.clone(),
            instance: Secret::generate(CODE_BYTES).unwrap(),
            status: HubStatus {
                engine_ready: false,
                problem: None,
                capabilities: Vec::new(),
            },
        })
        .await
        .expect("the hub starts");

    let hello = get(&server, "/api/telemetry/hello", None).await;
    assert_eq!(hello.status, 200, "{hello:?}");
    assert_eq!(hello.json()["app"], "telemetry-desktop");
    // A hub without an engine and without a vault: nothing for a list of apps to set up first.
    assert_eq!(hello.json()["setup_required"], false, "{hello:?}");

    let about = telemetry_hub::IDENTITY.route("about");
    assert_eq!(get(&server, &about, None).await.status, 401);

    let token = session(&server, &control).await;
    let r = get(&server, &about, Some(&token)).await;
    assert_eq!(r.status, 200, "{r:?}");
    assert_eq!(r.json()["app"], "telemetry-desktop");
    assert_eq!(r.json()["version"], telemetry_hub::version());
    assert_eq!(r.json()["archive"], false);
}

/// The names of the other hubs of the family, copied: they are not dependencies here, and the hubs run on one machine
/// side by side (tasks-desktop, rules-desktop, testing-desktop, pult; the catalog of hub-desktop holds the same).
const OTHERS: [AppIdentity; 4] = [
    AppIdentity {
        app: "tasks-desktop",
        binary: "tasks-hub",
        env_prefix: "TASKS_DESKTOP",
        title: "Tasks",
        default_port: 17615,
        route_ns: "tasks",
    },
    AppIdentity {
        app: "rules-desktop",
        binary: "rules-hub",
        env_prefix: "RULES_DESKTOP",
        title: "Rules",
        default_port: 17616,
        route_ns: "rules",
    },
    AppIdentity {
        app: "testing-desktop",
        binary: "testing-hub",
        env_prefix: "TESTING_DESKTOP",
        title: "Testing",
        default_port: 17618,
        route_ns: "testing",
    },
    AppIdentity {
        app: "pult",
        binary: "pult",
        env_prefix: "PULT",
        title: "pult",
        default_port: 17619,
        route_ns: "pult",
    },
];

/// Every name that lands on the disk, in the registry or in the environment of a person.
fn names(id: &AppIdentity) -> Vec<(&'static str, String)> {
    vec![
        ("app", id.app.to_owned()),
        ("program file", id.program_file()),
        ("config dir variable", id.var("CONFIG_DIR")),
        ("install dir variable", id.var("INSTALL_DIR")),
        ("port variable", id.var("PORT")),
        ("no-login-sync variable", id.var("NO_LOGIN_SYNC")),
        ("desktop file", id.desktop_file()),
        ("agent file", id.agent_file()),
        ("agent label", id.agent_label()),
        ("route of hello", id.route("hello")),
        ("default port", id.default_port.to_string()),
    ]
}

/// The name of the first name two identities share, if any.
fn shared_name(a: &AppIdentity, b: &AppIdentity) -> Option<String> {
    names(a)
        .into_iter()
        .zip(names(b))
        .find(|((_, x), (_, y))| x == y)
        .map(|((what, x), _)| format!("{what}: {x}"))
}

#[test]
fn no_name_of_the_telemetry_hub_is_a_name_of_another_app() {
    for theirs in OTHERS.iter().chain([&DEMO_IDENTITY]) {
        assert_eq!(
            shared_name(&telemetry_hub::IDENTITY, theirs),
            None,
            "a name the same as {}'s",
            theirs.app
        );
    }
    // The port of hub-desktop itself, which has no identity of the kit.
    assert_ne!(telemetry_hub::IDENTITY.default_port, 17610);
}

#[test]
fn a_copy_of_the_names_of_another_hub_is_caught() {
    // The likely slip: the identity of rules-hub taken over with only the port changed.
    let copied = AppIdentity {
        default_port: 17699,
        ..OTHERS[1]
    };
    assert_eq!(
        shared_name(&copied, &OTHERS[1]),
        Some("app: rules-desktop".to_owned())
    );
    assert_eq!(shared_name(&telemetry_hub::IDENTITY, &copied), None);
}
