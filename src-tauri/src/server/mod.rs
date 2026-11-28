pub mod auth;
pub mod excludes;
pub mod fileio;
pub mod files;
pub mod history;
pub mod node;
pub mod proxy;
pub mod pty;
pub mod static_ui;
pub mod store;
pub mod trust;
pub mod watch;

use crate::state::Shared;
use axum::{
    extract::{DefaultBodyLimit, Request, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{any, get, post},
    Json, Router,
};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;

pub struct Ctx {
    pub token: String,
    pub legacy_port: Option<u16>,
    pub static_dir: PathBuf,
    pub http: reqwest::Client,
    pub node: node::NodeLink,
    pub store: store::Store,
    pub trust: Arc<trust::Trust>,
    pub watch: Arc<watch::Watcher>,
    pub locks: fileio::PathLocks,
    pub shared: Arc<Shared>,
    pub app: tauri::AppHandle,
}

pub fn home() -> PathBuf {
    std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from).unwrap_or_default()
}

pub fn json_status(status: StatusCode, v: Value) -> Response {
    (status, Json(v)).into_response()
}

/// Watcher batches -> Node (LSP didChangeWatchedFiles + the `fs-change` broadcast on /ws/lsp-diagnostics), strictly in order.
pub fn attach_watch_sink(sh: &Shared, node: &node::NodeLink) {
    if node.port.is_none() {
        return;
    }
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<(Vec<watch::Change>, bool)>();
    let n = node.clone();
    tauri::async_runtime::spawn(async move {
        while let Some((changes, repo)) = rx.recv().await {
            let list: Vec<Value> = changes.iter().map(|(p, t)| json!({ "path": p.to_string_lossy(), "type": t })).collect();
            n.post("/api/internal/fs", &json!({ "kind": "batch", "changes": list, "repo": repo })).await;
        }
    });
    sh.watch.set_sink(Box::new(move |c, r| {
        let _ = tx.send((c, r));
    }));
}

pub fn spawn(ctx: Arc<Ctx>, port: u16) -> Result<(), String> {
    let l = std::net::TcpListener::bind(("127.0.0.1", port)).map_err(|e| format!("cannot bind 127.0.0.1:{port}: {e}"))?;
    l.set_nonblocking(true).map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn(async move {
        let l = tokio::net::TcpListener::from_std(l).expect("listener");
        if let Err(e) = axum::serve(l, router(ctx)).await {
            crate::backend::log(&format!("rust server stopped: {e}"));
        }
    });
    Ok(())
}

fn router(ctx: Arc<Ctx>) -> Router {
    Router::new()
        .route("/api/health", get(|| async { Json(json!({ "success": true })) }))
        .route("/api/session", any(session))
        .route("/api/env/pty", get(|| async { Json(json!({ "success": true, "available": true })) }))
        .route("/api/store", get(store::get).post(store::post))
        // ---- trust
        .route("/api/fs/grant", any(trust::grant))
        .route("/api/fs/pick-folder", any(trust::pick_folder))
        .route("/api/fs/pick-file", any(trust::pick_file))
        // ---- file layer
        .route("/api/fs/tree", get(files::tree))
        .route("/api/fs/children", get(files::children))
        .route("/api/fs/read", get(files::read))
        .route("/api/fs/raw", get(files::raw))
        .route("/api/fs/write", post(files::write))
        .route("/api/fs/mtimes", post(files::mtimes))
        // ---- local history
        .route("/api/history/list", get(files::history_list))
        .route("/api/history/get", get(files::history_get))
        .route("/api/history/label", post(files::history_label))
        .route("/api/history/snapshot", post(files::history_snapshot))
        .route("/api/history/restore", post(files::history_restore))
        .route("/ws/pty", get(pty::route))
        .route("/ws/*rest", get(ws_fallback))
        .fallback(fallback)
        .layer(DefaultBodyLimit::max(64 * 1024 * 1024)) // same cap as the Node body reader
        .layer(axum::middleware::from_fn_with_state(ctx.clone(), auth::guard))
        .with_state(ctx)
}

/// With a legacy backend the window registration (LSP pruning) lives there; the token is the same value.
async fn session(State(ctx): State<Arc<Ctx>>, req: Request) -> Response {
    if ctx.legacy_port.is_some() {
        return proxy::http(&ctx, req).await;
    }
    Json(json!({ "success": true, "token": ctx.token })).into_response()
}

async fn ws_fallback(State(ctx): State<Arc<Ctx>>, ws: axum::extract::WebSocketUpgrade, uri: axum::http::Uri) -> Response {
    proxy::bridge(&ctx, ws, uri)
}

async fn fallback(State(ctx): State<Arc<Ctx>>, req: Request) -> Response {
    let authed = req.extensions().get::<auth::Authed>().copied().unwrap_or(auth::Authed(false)).0;
    // Rust <-> Node plumbing: a renderer must never reach it through the proxy
    if req.uri().path().starts_with("/api/internal/") {
        return json_status(StatusCode::NOT_FOUND, json!({ "success": false, "error": "Unknown endpoint" }));
    }
    if req.uri().path().starts_with("/api/") {
        return proxy::http(&ctx, req).await;
    }
    static_ui::serve(&ctx, req.method().clone(), req.uri().path().to_string(), authed).await
}
