use super::Ctx;
use axum::{
    body::Body,
    http::{header, HeaderValue, Method, StatusCode},
    response::Response,
};
use tokio_util::io::ReaderStream;

const CSP: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' ws://127.0.0.1:* ws://localhost:* http://127.0.0.1:* http://localhost:* ipc: http://ipc.localhost; worker-src 'self' blob:; object-src 'self' blob:; base-uri 'self'; form-action 'none'; frame-src 'self' blob: data:; frame-ancestors 'none'";

fn status(s: StatusCode) -> Response {
    let mut r = Response::new(Body::empty());
    *r.status_mut() = s;
    r
}

pub async fn serve(ctx: &Ctx, method: Method, uri_path: String, authed: bool) -> Response {
    if method != Method::GET && method != Method::HEAD {
        return status(StatusCode::NOT_FOUND);
    }
    let rel = match urlencoding_decode(&uri_path) { Some(p) => p, None => return status(StatusCode::BAD_REQUEST) };
    let root = match tokio::fs::canonicalize(&ctx.static_dir).await { Ok(r) => r, Err(_) => return status(StatusCode::NOT_FOUND) };
    let mut file = root.join(rel.trim_start_matches('/'));
    let mut is_dir_or_missing = tokio::fs::metadata(&file).await.map(|m| m.is_dir()).unwrap_or(true);
    if is_dir_or_missing {
        if std::path::Path::new(&rel).extension().is_some() {
            return status(StatusCode::NOT_FOUND); // a missing asset is never answered with index.html
        }
        file = root.join("index.html"); // SPA route
        is_dir_or_missing = false;
    }
    let _ = is_dir_or_missing;
    let file = match tokio::fs::canonicalize(&file).await { Ok(f) if f.starts_with(&root) => f, _ => return status(StatusCode::FORBIDDEN) };

    let mut res = Response::builder().status(StatusCode::OK);
    res = res.header("x-content-type-options", "nosniff").header("referrer-policy", "no-referrer");

    if file.file_name().map_or(false, |n| n == "index.html") {
        if !authed {
            return status(StatusCode::FORBIDDEN); // the page embeds the session token
        }
        let Ok(html) = tokio::fs::read_to_string(&file).await else { return status(StatusCode::NOT_FOUND) };
        let html = html.replacen("<head>", &format!("<head>\n<meta name=\"jetide-token\" content=\"{}\">", ctx.token), 1);
        return res
            .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
            .header(header::CACHE_CONTROL, "no-store")
            .header("content-security-policy", CSP)
            .body(if method == Method::HEAD { Body::empty() } else { Body::from(html) })
            .unwrap_or_else(|_| status(StatusCode::INTERNAL_SERVER_ERROR));
    }

    let mime = mime_guess::from_path(&file).first_or_octet_stream();
    let ct = if mime.type_() == "text" || mime.subtype() == "javascript" || mime.subtype() == "json" { format!("{mime}; charset=utf-8") } else { mime.to_string() };
    let cache = if rel.starts_with("/assets/") { "public, max-age=31536000, immutable" } else { "no-cache" };
    res = res.header(header::CONTENT_TYPE, HeaderValue::from_str(&ct).unwrap_or(HeaderValue::from_static("application/octet-stream"))).header(header::CACHE_CONTROL, cache);
    if method == Method::HEAD {
        return res.body(Body::empty()).unwrap_or_else(|_| status(StatusCode::INTERNAL_SERVER_ERROR));
    }
    match tokio::fs::File::open(&file).await {
        Ok(f) => res.body(Body::from_stream(ReaderStream::new(f))).unwrap_or_else(|_| status(StatusCode::INTERNAL_SERVER_ERROR)),
        Err(_) => status(StatusCode::NOT_FOUND),
    }
}

fn urlencoding_decode(p: &str) -> Option<String> {
    let b = p.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let h = std::str::from_utf8(b.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(h, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}
