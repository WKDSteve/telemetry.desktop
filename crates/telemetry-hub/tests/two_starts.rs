//! Two starts of the hub at the same moment while a stranger holds the wanted port.

mod common;

use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use common::scratch::Scratch;

/// A start, killed when the test ends.
struct Started(Child);

impl Drop for Started {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// One hub comes up (on a free port) and the other start finds it. The stranger never answers, so each start asks it
/// for seconds whether it is a hub: without the lock of the start (`appkit_hub::instance::start_lock`) both are past
/// "does a hub run?" long before either writes `hub.json`, and both come up.
#[test]
fn two_starts_at_once_with_a_taken_port_bring_one_hub() {
    let config = Scratch::new("two-starts");
    let stranger = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = stranger.local_addr().unwrap().port().to_string();
    let said = |name: &str| std::fs::read_to_string(config.join(name)).unwrap();
    let start = |name: &str| {
        Started(
            Command::new(env!("CARGO_BIN_EXE_telemetry-hub"))
                .args(["serve", "--port", &port])
                .env("TELEMETRY_DESKTOP_CONFIG_DIR", config.path())
                .env_remove("TELEMETRY_DESKTOP_PORT")
                .env_remove("TELEMETRY_DESKTOP_ARCHIVE")
                .env_remove("TELEMETRY_HUB_UI_DIR")
                .stdout(Stdio::null())
                .stderr(std::fs::File::create(config.join(name)).unwrap())
                .spawn()
                .expect("the hub starts"),
        )
    };
    let mut hubs = [start("one.txt"), start("two.txt")];

    // The start that is refused ends once the other one is up.
    let deadline = Instant::now() + Duration::from_secs(90);
    let ended = loop {
        let ended = hubs.each_mut().map(|h| h.0.try_wait().unwrap());
        if ended.iter().any(Option::is_some) {
            break ended;
        }
        assert!(
            Instant::now() < deadline,
            "both starts run\n{}\n{}",
            said("one.txt"),
            said("two.txt")
        );
        std::thread::sleep(Duration::from_millis(50));
    };
    let (refused, why) = match ended {
        [None, Some(status)] => (status, said("two.txt")),
        [Some(status), None] => (status, said("one.txt")),
        both => panic!(
            "not exactly one hub: {both:?}\n{}\n{}",
            said("one.txt"),
            said("two.txt")
        ),
    };
    assert_eq!(refused.code(), Some(1), "{why}");
    assert!(why.contains("a hub is already running"), "{why}");
}
