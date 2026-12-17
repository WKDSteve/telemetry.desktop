//! The routes of the telemetry hub against an archive in a folder of the test: the snapshot and its tag, the event
//! stream that tells of a change the watcher saw, the rescan, and that no whole path ever leaves.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use appkit_core::authn::{ManualClock, Secret, CODE_BYTES, TOKEN_BYTES};
use appkit_hub::{Limits, RunningServer};
use telemetry_hub::watch::Timing;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

mod common;

use common::scratch::Scratch;
use common::{get, get_with, post, session};

fn route(name: &str) -> String {
    telemetry_hub::IDENTITY.route(name)
}

struct Hub {
    server: RunningServer,
    token: String,
}

async fn hub(archive: Option<&Path>, watch: Option<Timing>) -> Hub {
    let control = Secret::generate(TOKEN_BYTES).unwrap();
    let server = telemetry_hub::start(telemetry_hub::Start {
        addr: "127.0.0.1:0".parse().unwrap(),
        limits: Limits::default(),
        clock: Arc::new(ManualClock::new()),
        pairing_ttl: Duration::from_secs(60),
        control_secret: control.clone(),
        instance: Secret::generate(CODE_BYTES).unwrap(),
        archive: archive.map(Path::to_path_buf),
        watch,
        ui: telemetry_hub::ui::UiFiles::none(),
    })
    .await
    .expect("the hub starts");
    let token = session(&server, &control).await;
    Hub { server, token }
}

/// A quick refresher for the tests: a scan every 200 ms is the net, a hint settles for 50 ms.
const QUICK: Timing = Timing {
    period: Duration::from_millis(200),
    settle: Duration::from_millis(50),
    presence: Duration::from_millis(50),
};

fn archive(dir: &Scratch) -> std::path::PathBuf {
    let root = dir.join("_Telemetry");
    std::fs::create_dir_all(root.join("PC").join("2026-12-10")).unwrap();
    std::fs::write(
        root.join("PC").join("2026-12-10").join("demo.nvim.json"),
        r#"{"namespace":"demo.nvim","data":{}}"#,
    )
    .unwrap();
    std::fs::write(root.join("notes.txt"), "not ours").unwrap();
    root
}

#[tokio::test]
async fn the_snapshot_carries_the_files_below_the_folders_name_with_a_tag() {
    let dir = Scratch::new("routes-snapshot");
    let root = archive(&dir);
    let hub = hub(Some(&root), None).await;
    let r = get(&hub.server, &route("snapshot"), Some(&hub.token)).await;
    assert_eq!(r.status, 200, "{r:?}");
    let doc = r.json();
    assert_eq!(doc["kind"], "telemetry.archive");
    assert_eq!(doc["state"], "ready");
    assert_eq!(doc["folder"], "_Telemetry");
    assert_eq!(doc["files"].as_array().unwrap().len(), 1);
    assert_eq!(
        doc["files"][0]["path"],
        "_Telemetry/PC/2026-12-10/demo.nvim.json"
    );
    assert_eq!(doc["seen"], 2);
    // The whole path of the folder never leaves, in no spelling.
    let body = r.body.clone();
    for spelling in [
        dir.to_string_lossy().into_owned(),
        dir.to_string_lossy().replace('\\', "\\\\"),
        dir.to_string_lossy().replace('\\', "/"),
    ] {
        assert!(!body.contains(&spelling), "{spelling} in {body}");
    }

    let etag = r.header("etag").expect("a tag").to_owned();
    let again = get_with(
        &hub.server,
        &route("snapshot"),
        Some(&hub.token),
        &[("If-None-Match", etag.as_str())],
    )
    .await;
    assert_eq!(again.status, 304, "{again:?}");
    assert!(again.body.is_empty());

    // A query is refused, as on every route that takes none.
    let q = get(
        &hub.server,
        &format!("{}?x=1", route("snapshot")),
        Some(&hub.token),
    )
    .await;
    assert_eq!(q.status, 400, "{q:?}");
}

#[tokio::test]
async fn no_archive_and_a_missing_one_are_said_and_not_an_error() {
    let none = hub(None, None).await;
    let r = get(&none.server, &route("snapshot"), Some(&none.token)).await;
    assert_eq!(r.status, 200, "{r:?}");
    assert_eq!(r.json()["state"], "no_archive");

    let dir = Scratch::new("routes-missing");
    let gone = hub(Some(&dir.join("_Telemetry")), None).await;
    let r = get(&gone.server, &route("snapshot"), Some(&gone.token)).await;
    assert_eq!(r.json()["state"], "missing");
    assert_eq!(r.json()["folder"], "_Telemetry");
    let about = get(&gone.server, &route("about"), Some(&gone.token)).await;
    assert_eq!(about.json()["archive"], true);
}

/// An open event stream, read as it comes.
struct Stream {
    socket: tokio::net::TcpStream,
    seen: String,
}

impl Stream {
    async fn open(hub: &Hub) -> Stream {
        let mut socket = tokio::net::TcpStream::connect(hub.server.addr())
            .await
            .unwrap();
        let host = format!("127.0.0.1:{}", hub.server.addr().port());
        let bearer = format!("Bearer {}", hub.token);
        let bytes = appkit_testkit::wire::request(
            "GET",
            &route("events"),
            &[("Host", host.as_str()), ("Authorization", bearer.as_str())],
            b"",
        );
        socket.write_all(&bytes).await.unwrap();
        Stream {
            socket,
            seen: String::new(),
        }
    }

    /// Read until the text holds `needle`; the whole text read so far.
    async fn until(&mut self, needle: &str) -> String {
        let end = std::time::Instant::now() + Duration::from_secs(15);
        while !self.seen.contains(needle) {
            let left = end.saturating_duration_since(std::time::Instant::now());
            let mut buf = [0u8; 4096];
            let n = tokio::time::timeout(left, self.socket.read(&mut buf))
                .await
                .unwrap_or_else(|_| panic!("no {needle:?} in {:?}", self.seen))
                .unwrap();
            assert!(n > 0, "the stream ended before {needle:?}: {:?}", self.seen);
            self.seen.push_str(&String::from_utf8_lossy(&buf[..n]));
        }
        self.seen.clone()
    }
}

#[tokio::test]
async fn the_stream_says_hello_and_then_that_the_archive_changed() {
    let dir = Scratch::new("routes-stream");
    let root = archive(&dir);
    let hub = hub(Some(&root), Some(QUICK)).await;
    let first = get(&hub.server, &route("snapshot"), Some(&hub.token)).await;
    let mut stream = Stream::open(&hub).await;
    let hello = stream.until("event: hello").await;
    assert!(hello.contains("text/event-stream"), "{hello}");
    stream.until("\n\n").await;

    // A new export of another machine.
    std::fs::create_dir_all(root.join("LAPTOP")).unwrap();
    std::fs::write(root.join("LAPTOP").join("demo.nvim.json"), "{}").unwrap();
    stream.until("event: archive").await;

    let next = get(&hub.server, &route("snapshot"), Some(&hub.token)).await;
    assert_ne!(first.header("etag"), next.header("etag"));
    let paths: Vec<String> = next.json()["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["path"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(
        paths,
        [
            "_Telemetry/LAPTOP/demo.nvim.json",
            "_Telemetry/PC/2026-12-10/demo.nvim.json"
        ]
    );
    drop(stream);
}

#[tokio::test]
async fn a_rescan_is_accepted_and_finds_what_changed() {
    let dir = Scratch::new("routes-rescan");
    let root = archive(&dir);
    // A refresher whose timer is far away: the rescan (or the watcher, which may be quicker) makes it scan; either way
    // the rescan is taken and the change arrives.
    let slow = Timing {
        period: Duration::from_secs(3600),
        settle: Duration::from_millis(50),
        presence: Duration::from_secs(3600),
    };
    let hub = hub(Some(&root), Some(slow)).await;
    let mut stream = Stream::open(&hub).await;
    stream.until("event: hello").await;
    std::fs::write(
        root.join("PC").join("2026-12-10").join("demo.nvim.json"),
        "{}",
    )
    .unwrap();
    // A query is refused, as on every other route.
    let q = post(
        &hub.server,
        &format!("{}?x=1", route("rescan")),
        Some(&hub.token),
        "{}",
    )
    .await;
    assert_eq!(q.status, 400, "{q:?}");
    let r = post(&hub.server, &route("rescan"), Some(&hub.token), "{}").await;
    assert_eq!(r.status, 202, "{r:?}");
    stream.until("event: archive").await;
    let next = get(&hub.server, &route("snapshot"), Some(&hub.token)).await;
    assert_eq!(next.json()["files"][0]["text"], "{}");
}

#[tokio::test]
async fn without_a_session_nothing_is_read() {
    let dir = Scratch::new("routes-nosession");
    let root = archive(&dir);
    let hub = hub(Some(&root), None).await;
    for name in telemetry_hub::DATA_ROUTES.iter() {
        let r = get(&hub.server, &route(name), None).await;
        assert_eq!(r.status, 401, "{name}: {r:?}");
        assert!(!r.body.contains("demo.nvim"), "{name}");
    }
}
