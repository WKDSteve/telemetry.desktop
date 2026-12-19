//! The routes of the app, under `/api/telemetry/`. Each is under `/api/`, so the guard asked for a session before a
//! handler runs. No route takes a path: a folder is named in a terminal (`telemetry-desktop archive <folder>`). `open`
//! goes back to one of the folders named before, by the id `recent` gave, and `forget` takes one out of that list;
//! `rescan` only asks for the folder to be read again.
//!
//! [`ROUTES`] is the one list of them: the router is built from it and the security matrix reads its names, so a route
//! cannot be served without the matrix trying it without a session.

use std::sync::Arc;

use appkit_hub::guard::{error_body, SessionEnd};
use appkit_hub::streams::{sse_response, too_many_streams};
use appkit_hub::{bearer, etag_matches, json_response, no_query, not_modified, single, Core};
use axum::body::Bytes;
use axum::extract::{RawQuery, State};
use axum::http::header::{self, HeaderMap};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, MethodRouter};
use axum::{Extension, Router};
use serde::Deserialize;
use serde_json::json;
use tokio::sync::{broadcast, mpsc};

use crate::folders::{Folders, Refusal};
use crate::runtime::TelemetryRuntime;
use crate::store::Store;
use crate::IDENTITY;

/// The core of the hub with the runtime of this app.
pub type Shared = Core<TelemetryRuntime>;

/// How one route is answered: its method and handler.
pub type MakeRoute = fn() -> MethodRouter<Arc<Shared>>;

/// Every route of the app, by its name below `/api/telemetry/`.
pub const ROUTES: &[(&str, MakeRoute)] = &[
    ("snapshot", || get(snapshot)),
    ("events", || get(events)),
    ("rescan", || post(rescan)),
    ("about", || get(about)),
    ("recent", || get(recent)),
    ("open", || post(open)),
    ("forget", || post(forget)),
];

/// The router of the app, built from [`ROUTES`] and from nothing else: a route added beside the table would be served
/// without the security matrix trying it.
pub(crate) fn app_routes(_core: &Arc<Shared>) -> Router<Arc<Shared>> {
    ROUTES.iter().fold(Router::new(), |router, (name, make)| {
        router.route(&IDENTITY.route(name), make())
    })
}

/// `GET /api/telemetry/snapshot`: the archive (`telemetry.archive`, schema 1) with its digest as the `ETag`;
/// `If-None-Match` with that tag is a 304 without a body.
async fn snapshot(
    State(st): State<Arc<Shared>>,
    RawQuery(query): RawQuery,
    headers: HeaderMap,
) -> Response {
    if let Some(response) = no_query(query.as_deref()) {
        return response;
    }
    let held = st.rt().store.current();
    let seen = single(&headers, &header::IF_NONE_MATCH).ok().flatten();
    if seen.is_some_and(|h| etag_matches(&h, &held.etag)) {
        return not_modified(&held.etag);
    }
    json_response(StatusCode::OK, held.body.clone(), Some(&held.etag))
}

/// `GET /api/telemetry/events`: server-sent events. A `hello` first (with the revision the stream starts from), then
/// one `archive` event per change. An event is a hint: the client reads the snapshot again. There is no replay: a client
/// that connects reads the snapshot first. A client that was too slow for the buffer gets `resync`.
async fn events(
    State(st): State<Arc<Shared>>,
    Extension(end): Extension<SessionEnd>,
    RawQuery(query): RawQuery,
    headers: HeaderMap,
) -> Response {
    if let Some(response) = no_query(query.as_deref()) {
        return response;
    }
    let rt = st.rt();
    // The guard has checked the session; the token is the key of the count.
    let token = bearer(&headers).unwrap_or_default();
    let Some(guard) = rt
        .streams
        .acquire(&token, st.limits.max_streams_per_session)
    else {
        return too_many_streams();
    };
    let (mut changes, rev) = rt.store.subscribe();
    let (tx, rx) = mpsc::channel::<Bytes>(16);
    let heartbeat = st.limits.heartbeat;
    let instance = st.instance.clone();
    let shared = Arc::clone(&st);
    tokio::spawn(async move {
        let _guard = guard;
        let hello = format!(
            "event: hello\ndata: {}\n\n",
            json!({ "rev": rev, "instance": instance })
        );
        if !shared.sessions.check(&token) || tx.send(Bytes::from(hello)).await.is_err() {
            return;
        }
        let mut ticker =
            tokio::time::interval_at(tokio::time::Instant::now() + heartbeat, heartbeat);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            let message = tokio::select! {
                change = changes.recv() => match change {
                    Ok(rev) => format!("event: archive\ndata: {}\n\n", json!({ "rev": rev })),
                    Err(broadcast::error::RecvError::Lagged(_)) => "event: resync\ndata: {}\n\n".to_owned(),
                    Err(broadcast::error::RecvError::Closed) => return,
                },
                _ = ticker.tick() => ": ping\n\n".to_owned(),
                () = tx.closed() => return,
                // The session was signed out, revoked or pushed out: the stream ends now.
                () = end.ended() => return,
            };
            // A session that was closed since the stream was opened takes its streams with it.
            if !shared.sessions.check(&token) || tx.send(Bytes::from(message)).await.is_err() {
                return;
            }
        }
    });
    sse_response(rx)
}

/// `POST /api/telemetry/rescan`: a page that got the focus back asks for a scan. The answer is 202: the scan runs on its
/// own, and the event stream tells when it found a change.
async fn rescan(State(st): State<Arc<Shared>>, RawQuery(query): RawQuery) -> Response {
    if let Some(response) = no_query(query.as_deref()) {
        return response;
    }
    st.rt().store.request_rescan();
    (StatusCode::ACCEPTED, axum::Json(json!({ "ok": true }))).into_response()
}

/// `GET /api/telemetry/about`: the build, and whether an archive is set (never where it is).
async fn about(State(st): State<Arc<Shared>>, RawQuery(query): RawQuery) -> Response {
    if let Some(response) = no_query(query.as_deref()) {
        return response;
    }
    let body = json!({
        "app": IDENTITY.app,
        "version": crate::version(),
        "build": crate::BUILD,
        "archive": st.rt().store.root().is_some(),
    });
    json_response(StatusCode::OK, body.to_string(), None)
}

/// `GET /api/telemetry/recent`: the folder that is read and the ones used before, each by id, name and the name of the
/// folder around it.
async fn recent(State(st): State<Arc<Shared>>, RawQuery(query): RawQuery) -> Response {
    if let Some(response) = no_query(query.as_deref()) {
        return response;
    }
    match on_folders(&st, |folders, store| folders.list(store)).await {
        Ok(list) => json_response(StatusCode::OK, json!({ "folders": list }).to_string(), None),
        Err(refusal) => refused(&refusal),
    }
}

/// The body of `open` and `forget`: an id of `recent`, and nothing else.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Chosen {
    id: String,
}

/// `POST /api/telemetry/open`: read this folder from now on. The event stream tells of the change.
async fn open(State(st): State<Arc<Shared>>, RawQuery(query): RawQuery, body: Bytes) -> Response {
    change(st, query.as_deref(), &body, Folders::open).await
}

/// `POST /api/telemetry/forget`: take this folder out of the list.
async fn forget(State(st): State<Arc<Shared>>, RawQuery(query): RawQuery, body: Bytes) -> Response {
    change(st, query.as_deref(), &body, Folders::forget).await
}

async fn change(
    st: Arc<Shared>,
    query: Option<&str>,
    body: &[u8],
    what: fn(&Folders, &Store, &str) -> Result<(), Refusal>,
) -> Response {
    if let Some(response) = no_query(query) {
        return response;
    }
    let Ok(chosen) = serde_json::from_slice::<Chosen>(body) else {
        return error_body(StatusCode::BAD_REQUEST, "bad_body", "an id is expected");
    };
    match on_folders(&st, move |folders, store| what(folders, store, &chosen.id)).await {
        Ok(()) => (StatusCode::OK, axum::Json(json!({ "ok": true }))).into_response(),
        Err(refusal) => refused(&refusal),
    }
}

/// The work on the list looks at folders and writes the settings: on a thread for blocking work.
async fn on_folders<T: Send + 'static>(
    st: &Shared,
    work: impl FnOnce(&Folders, &Store) -> Result<T, Refusal> + Send + 'static,
) -> Result<T, Refusal> {
    let folders = Arc::clone(&st.rt().folders);
    let store = Arc::clone(&st.rt().store);
    tokio::task::spawn_blocking(move || work(&folders, &store))
        .await
        .unwrap_or_else(|e| Err(Refusal::Settings(e.to_string())))
}

fn refused(refusal: &Refusal) -> Response {
    let (status, code, message) = match refusal {
        Refusal::Unknown => (
            StatusCode::NOT_FOUND,
            "unknown_folder",
            "this folder is not in the list",
        ),
        Refusal::Gone => (
            StatusCode::CONFLICT,
            "folder_gone",
            "the folder is not there",
        ),
        Refusal::InUse => (
            StatusCode::CONFLICT,
            "folder_in_use",
            "the folder that is read stays in the list",
        ),
        Refusal::Settings(why) => {
            // The reason names a path: it stays in the terminal of the hub.
            eprintln!("the settings cannot be used: {why}");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                "settings",
                "the hub cannot use its settings",
            )
        }
    };
    error_body(status, code, message)
}
