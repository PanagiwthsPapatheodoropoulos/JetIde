use super::Ctx;
use axum::{
    body::Body,
    extract::{ws::{Message as A, WebSocketUpgrade}, Request},
    http::{header, Method, StatusCode, Uri},
    response::Response,
};
use futures_util::{SinkExt, StreamExt};
use tokio_tungstenite::tungstenite::Message as T;

const SKIP_REQ: [&str; 10] = ["host", "origin", "cookie", "connection", "upgrade", "transfer-encoding", "x-jetide-token", "sec-fetch-site", "sec-fetch-mode", "sec-fetch-dest"];
const SKIP_RES: [&str; 3] = ["connection", "transfer-encoding", "keep-alive"];

fn offline() -> Response {
    // 502 is what the renderer's watchdog treats as "backend offline" and recovers from
    super::json_status(StatusCode::BAD_GATEWAY, serde_json::json!({ "success": false, "error": "backend offline" }))
}

/// Streaming reverse proxy (SSE / NDJSON endpoints keep working). Injects the session token the Node layer expects.
pub async fn http(ctx: &Ctx, req: Request) -> Response {
    let Some(lp) = ctx.legacy_port else {
        return super::json_status(StatusCode::NOT_FOUND, serde_json::json!({ "success": false, "error": format!("Unknown endpoint {}", req.uri().path()) }));
    };
    let (parts, body) = req.into_parts();
    let pq = parts.uri.path_and_query().map(|p| p.as_str()).unwrap_or("/");
    let mut rb = ctx.http.request(parts.method.clone(), format!("http://127.0.0.1:{lp}{pq}"));
    for (k, v) in parts.headers.iter() {
        if !SKIP_REQ.contains(&k.as_str()) {
            rb = rb.header(k, v);
        }
    }
    rb = rb.header("x-jetide-token", &ctx.token).header(header::HOST, format!("127.0.0.1:{lp}"));
    if parts.method != Method::GET && parts.method != Method::HEAD {
        rb = rb.body(reqwest::Body::wrap_stream(body.into_data_stream()));
    }
    match rb.send().await {
        Ok(r) => {
            let mut out = Response::builder().status(r.status());
            for (k, v) in r.headers() {
                if !SKIP_RES.contains(&k.as_str()) {
                    out = out.header(k, v);
                }
            }
            out.body(Body::from_stream(r.bytes_stream())).unwrap_or_else(|_| offline())
        }
        Err(_) => offline(),
    }
}

/// WebSocket bridge to the legacy backend (the client already put ?token= in the URL).
pub fn bridge(ctx: &Ctx, ws: WebSocketUpgrade, uri: Uri) -> Response {
    let Some(lp) = ctx.legacy_port else { return offline() };
    let pq = uri.path_and_query().map(|p| p.as_str().to_string()).unwrap_or_default();
    ws.max_message_size(8 * 1024 * 1024).on_upgrade(move |client| async move {
        let Ok((up, _)) = tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{lp}{pq}")).await else { return };
        let (mut c_tx, mut c_rx) = client.split();
        let (mut u_tx, mut u_rx) = up.split();
        let up_dir = async {
            while let Some(Ok(m)) = c_rx.next().await {
                let t = match m {
                    A::Text(s) => T::Text(s),
                    A::Binary(b) => T::Binary(b),
                    A::Ping(p) => T::Ping(p),
                    A::Pong(p) => T::Pong(p),
                    A::Close(_) => break,
                };
                if u_tx.send(t).await.is_err() { break; }
            }
            let _ = u_tx.close().await;
        };
        let down_dir = async {
            while let Some(Ok(m)) = u_rx.next().await {
                let a = match m {
                    T::Text(s) => A::Text(s),
                    T::Binary(b) => A::Binary(b),
                    T::Ping(p) => A::Ping(p),
                    T::Pong(p) => A::Pong(p),
                    T::Close(_) => break,
                    _ => continue,
                };
                if c_tx.send(a).await.is_err() { break; }
            }
            let _ = c_tx.close().await;
        };
        tokio::select! { _ = up_dir => {}, _ = down_dir => {} }
    })
}
