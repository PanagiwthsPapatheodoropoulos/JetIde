use super::Ctx;
use axum::{
    body::Body,
    extract::{Request, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    middleware::Next,
    response::Response,
};
use hmac::{Hmac, Mac};
use sha2::Sha256;
use std::sync::Arc;
use subtle::ConstantTimeEq;

#[derive(Clone, Copy)]
pub struct Authed(pub bool);

pub fn ct_eq(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.as_bytes().ct_eq(b.as_bytes()).into()
}

fn cookie_value(token: &str, port: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(token.as_bytes()).expect("hmac key");
    mac.update(format!("jetide-cookie|{port}").as_bytes());
    mac.finalize().into_bytes().iter().map(|b| format!("{b:02x}")).collect()
}

fn hv<'a>(h: &'a HeaderMap, k: &str) -> &'a str {
    h.get(k).and_then(|v| v.to_str().ok()).unwrap_or("")
}

fn is_loopback(host: &str) -> bool {
    let h = host.rsplit_once(':').filter(|(_, p)| p.bytes().all(|b| b.is_ascii_digit()) && !host.ends_with(']')).map_or(host, |(a, _)| a).to_ascii_lowercase();
    h == "localhost" || h == "[::1]" || (h.starts_with("127.") && h.split('.').count() == 4)
}

/// Port of originGuard.ts: no cross-site calls, no DNS rebinding, no opaque origins.
/// Sandboxed extension webviews (`<iframe sandbox="allow-scripts">`) have `Origin: null` and
/// `Sec-Fetch-Site: cross-site` when fetching `/api/ext/webview/*` or `/api/ext/file`.
fn origin_trusted(h: &HeaderMap, allow_sandboxed: bool) -> bool {
    let site = hv(h, "sec-fetch-site");
    if !site.is_empty() && site != "same-origin" && site != "none" && !(allow_sandboxed && site == "cross-site") {
        return false;
    }
    let host = hv(h, "host");
    if !is_loopback(host) {
        return false;
    }
    match h.get(header::ORIGIN).and_then(|v| v.to_str().ok()) {
        None => true,
        Some("null") => allow_sandboxed,
        Some(o) => o.strip_prefix("http://").or_else(|| o.strip_prefix("https://")).map_or(false, |rest| rest == host),
    }
}

fn query_param(uri: &axum::http::Uri, key: &str) -> Option<String> {
    tauri::Url::parse(&format!("http://x{uri}")).ok()?.query_pairs().find(|(k, _)| k == key).map(|(_, v)| v.into_owned())
}

fn cookie_of(h: &HeaderMap, name: &str) -> String {
    for part in hv(h, "cookie").split(';') {
        if let Some((k, v)) = part.split_once('=') {
            if k.trim() == name {
                return v.trim().to_string();
            }
        }
    }
    String::new()
}

fn deny(status: StatusCode, msg: &str) -> Response {
    super::json_status(status, serde_json::json!({ "success": false, "error": msg }))
}

const BEACON: [&str; 3] = ["/api/store", "/api/recovery/save", "/api/recovery/clear"]; // sendBeacon cannot set headers
const EXEMPT: [&str; 3] = ["/api/health", "/api/ext/file", "/api/git/askpass"];

pub async fn guard(State(ctx): State<Arc<Ctx>>, req: Request, next: Next) -> Response {
    let path = req.uri().path().to_string();
    let is_webview_asset_get = req.method() == axum::http::Method::GET
        && (path.starts_with("/api/ext/webview/") || path == "/api/ext/file");
    if !origin_trusted(req.headers(), is_webview_asset_get) {
        return deny(StatusCode::FORBIDDEN, "Forbidden origin");
    }
    let port = {
        let host = hv(req.headers(), "host");
        host.rsplit_once(':').map(|(_, p)| p).filter(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit())).unwrap_or("80").to_string()
    };
    let want = cookie_value(&ctx.token, &port);

    // first navigation of a window: /?boot=<token>  ->  302 + HttpOnly cookie
    if req.method() == Method::GET {
        if let Some(boot) = query_param(req.uri(), "boot") {
            if ct_eq(&boot, &ctx.token) {
                if let Ok(mut u) = tauri::Url::parse(&format!("http://x{}", req.uri())) {
                    let rest: Vec<(String, String)> = u.query_pairs().filter(|(k, _)| k != "boot").map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
                    u.set_query(None);
                    if !rest.is_empty() {
                        u.query_pairs_mut().extend_pairs(rest);
                    }
                    let loc = format!("{}{}", u.path(), u.query().map(|q| format!("?{q}")).unwrap_or_default());
                    let mut r = Response::new(Body::empty());
                    *r.status_mut() = StatusCode::FOUND;
                    let hs = r.headers_mut();
                    if let Ok(v) = HeaderValue::from_str(&loc) { hs.insert(header::LOCATION, v); }
                    if let Ok(v) = HeaderValue::from_str(&format!("jetide_auth_{port}={want}; Path=/; HttpOnly; SameSite=Strict")) { hs.insert(header::SET_COOKIE, v); }
                    hs.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
                    return r;
                }
            }
        }
    }

    let header_tok = req.headers().get("x-jetide-token").and_then(|v| v.to_str().ok()).map(str::to_string);
    let mut authed = match &header_tok {
        Some(t) => ct_eq(t, &ctx.token),
        None => {
            // cookies are not port-isolated: only accept them from our own origin / top-level navigation
            let sfs = hv(req.headers(), "sec-fetch-site");
            (sfs.is_empty() || sfs == "same-origin" || sfs == "none") && ct_eq(&cookie_of(req.headers(), &format!("jetide_auth_{port}")), &want)
        }
    };

    let mut req = req;
    if !authed && req.method() == Method::POST && BEACON.contains(&path.as_str()) {
        let (parts, body) = req.into_parts();
        let bytes = axum::body::to_bytes(body, 64 * 1024 * 1024).await.unwrap_or_default();
        authed = serde_json::from_slice::<serde_json::Value>(&bytes).ok().and_then(|v| v.get("token").and_then(|t| t.as_str().map(|s| ct_eq(s, &ctx.token)))).unwrap_or(false);
        req = Request::from_parts(parts, Body::from(bytes));
    }

    let needs_token = if path.starts_with("/ws/") {
        // sockets carry ?token=
        authed = query_param(req.uri(), "token").map_or(false, |t| ct_eq(&t, &ctx.token));
        true
    } else if path.starts_with("/api/") {
        !(EXEMPT.contains(&path.as_str()) || (req.method() == Method::GET && path.starts_with("/api/ext/webview/")))
    } else {
        false
    };
    if needs_token && !authed {
        return deny(StatusCode::UNAUTHORIZED, "Unauthorized: missing or invalid session token");
    }
    req.extensions_mut().insert(Authed(authed));
    next.run(req).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn origin_guard_and_exempt_routes() {
        assert!(!EXEMPT.contains(&"/api/fs/raw"));

        let mut h = HeaderMap::new();
        h.insert(header::HOST, HeaderValue::from_static("127.0.0.1:4321"));
        h.insert(header::ORIGIN, HeaderValue::from_static("null"));
        h.insert("sec-fetch-site", HeaderValue::from_static("cross-site"));

        // Sandboxed extension webviews must be allowed on /api/ext/webview/* and /api/ext/file GETs
        assert!(origin_trusted(&h, true));
        // Normal API routes must reject opaque Origin: null + cross-site
        assert!(!origin_trusted(&h, false));
    }
}
