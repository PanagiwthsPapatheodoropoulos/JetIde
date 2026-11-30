//! Native file layer: /api/fs/{tree,children,read,raw,write,mtimes} and /api/history/{list,get,label,snapshot,restore}.
use super::trust::{inside, Denied};
use super::{excludes, fileio, history, json_status, Ctx};
use crate::security::abs_path_in;
use axum::{
    body::{Body, Bytes},
    extract::State,
    http::{header, StatusCode, Uri},
    response::{IntoResponse, Response},
};
use futures_util::{future::BoxFuture, stream, FutureExt, StreamExt};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::UNIX_EPOCH;
use tokio::io::AsyncReadExt;
use tokio_util::io::ReaderStream;

// ------------------------------------------------------------------ helpers
fn query(uri: &Uri) -> Vec<(String, String)> {
    tauri::Url::parse(&format!("http://x{uri}"))
        .map(|u| u.query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect())
        .unwrap_or_default()
}
fn qget(q: &[(String, String)], k: &str) -> String {
    q.iter().find(|(a, _)| a == k).map(|(_, v)| v.clone()).unwrap_or_default()
}
fn err(status: StatusCode, msg: &str) -> Response {
    json_status(status, json!({ "success": false, "error": msg }))
}
fn denied(d: Denied) -> Response {
    err(d.0, &d.1)
}
fn mtime_ms(md: &std::fs::Metadata) -> f64 {
    md.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0)
}
fn body_json(b: &Bytes) -> Value {
    serde_json::from_slice(b).unwrap_or(Value::Null)
}
fn extname(name: &str) -> String {
    match name.rfind('.') {
        Some(i) if i > 0 => name[i..].to_lowercase(),
        _ => String::new(),
    }
}
fn locale_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    a.to_lowercase().cmp(&b.to_lowercase()).then_with(|| b.cmp(a)) // "a" before "A", like localeCompare
}
/// tells the Node layer that a file became "opened" (its assertWritable / assertReadable must agree with ours)
async fn opened(ctx: &Ctx, p: &Path) {
    if ctx.trust.mark_opened(p) {
        ctx.node.post("/api/internal/trust", &json!({ "op": "opened", "path": p.to_string_lossy() })).await;
    }
}

// ------------------------------------------------------------------ tree
/// class | interface | enum | record | annotation, read from the file itself (cached by mtime)
async fn java_kind(p: &Path) -> Option<String> {
    static C: OnceLock<Mutex<HashMap<PathBuf, (u64, String)>>> = OnceLock::new();
    let cache = C.get_or_init(|| Mutex::new(HashMap::new()));
    let md = tokio::fs::metadata(p).await.ok()?;
    let m = mtime_ms(&md) as u64;
    if let Some((cm, k)) = cache.lock().unwrap_or_else(|e| e.into_inner()).get(p) {
        if *cm == m {
            return if k.is_empty() { None } else { Some(k.clone()) };
        }
    }
    let mut f = tokio::fs::File::open(p).await.ok()?;
    let mut buf = vec![0u8; md.len().min(16384) as usize];
    let n = f.read(&mut buf).await.ok()?;
    let text = String::from_utf8_lossy(&buf[..n]).into_owned();
    let base: Vec<char> = p.file_stem()?.to_string_lossy().chars().collect();
    let kind = detect_java_kind(&strip_comments(&text), &base);
    let mut g = cache.lock().unwrap_or_else(|e| e.into_inner());
    if g.len() > 20_000 {
        g.clear();
    }
    g.insert(p.to_path_buf(), (m, kind.clone().unwrap_or_default()));
    kind
}
fn strip_comments(s: &str) -> Vec<char> {
    let c: Vec<char> = s.chars().collect();
    let (mut out, mut i) = (Vec::with_capacity(c.len()), 0);
    while i < c.len() {
        if c[i] == '/' && c.get(i + 1) == Some(&'*') {
            i += 2;
            while i < c.len() && !(c[i] == '*' && c.get(i + 1) == Some(&'/')) {
                i += 1;
            }
            i += 2;
            out.push(' ');
        } else if c[i] == '/' && c.get(i + 1) == Some(&'/') {
            while i < c.len() && c[i] != '\n' {
                i += 1;
            }
        } else {
            out.push(c[i]);
            i += 1;
        }
    }
    out
}
/// \b(@interface|interface|enum|record|class)\s+<base>\b
fn detect_java_kind(cs: &[char], base: &[char]) -> Option<String> {
    let w = |c: char| c.is_alphanumeric() || c == '_';
    let n = cs.len();
    let mut i = 0;
    while i < n {
        if w(cs[i]) && (i == 0 || !w(cs[i - 1])) {
            let s = i;
            while i < n && w(cs[i]) {
                i += 1;
            }
            let word: String = cs[s..i].iter().collect();
            if matches!(word.as_str(), "interface" | "enum" | "record" | "class") {
                let mut j = i;
                while j < n && cs[j].is_whitespace() {
                    j += 1;
                }
                if j > i {
                    let mut k = j;
                    while k < n && w(cs[k]) {
                        k += 1;
                    }
                    if &cs[j..k] == base && (k == n || !w(cs[k])) {
                        return Some(if word == "interface" && s > 0 && cs[s - 1] == '@' { "annotation".into() } else { word });
                    }
                }
            }
        } else {
            i += 1;
        }
    }
    None
}

fn read_tree<'a>(dir: PathBuf, max: u32, depth: u32, expand: &'a HashSet<String>) -> BoxFuture<'a, Vec<Value>> {
    async move {
        if depth > max && !expand.contains(dir.to_string_lossy().as_ref()) {
            return Vec::new();
        }
        let Ok(mut rd) = tokio::fs::read_dir(&dir).await else { return Vec::new() };
        let mut entries = Vec::new();
        while let Ok(Some(e)) = rd.next_entry().await {
            let name = e.file_name().to_string_lossy().into_owned();
            if excludes::always_hidden(&name) || name.ends_with(".pyc") || name.ends_with(".pyo") {
                continue;
            }
            if let Ok(ft) = e.file_type().await {
                entries.push((name, ft));
            }
        }
        let dir_ref = &dir;
        let mut nodes: Vec<(bool, String, Value)> = stream::iter(entries.into_iter().map(|(name, ft)| {
            let dir = dir_ref.clone();
            async move {
                let full = dir.join(&name);
                let full_s = full.to_string_lossy().into_owned();
                let mut is_dir = ft.is_dir();
                if !is_dir && ft.is_symlink() {
                    is_dir = tokio::fs::metadata(&full).await.map(|m| m.is_dir()).unwrap_or(false);
                }
                let mut node = Map::new();
                node.insert("id".into(), json!(full_s));
                node.insert("name".into(), json!(name));
                node.insert("path".into(), json!(full_s));
                node.insert("isDir".into(), json!(is_dir));
                if !is_dir {
                    node.insert("extension".into(), json!(extname(&name)));
                }
                if is_dir && ((depth < max && !excludes::is_excluded_dir(&name, Some(&dir))) || expand.contains(&full_s)) {
                    node.insert("children".into(), Value::Array(read_tree(full.clone(), max, depth + 1, expand).await));
                }
                if !is_dir && name.ends_with(".java") {
                    if let Some(k) = java_kind(&full).await {
                        node.insert("javaKind".into(), json!(k));
                    }
                }
                (is_dir, name, Value::Object(node))
            }
        }))
        .buffer_unordered(32)
        .collect()
        .await;
        nodes.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| locale_cmp(&a.1, &b.1)));
        nodes.into_iter().map(|n| n.2).collect()
    }
    .boxed()
}

pub async fn tree(State(ctx): State<Arc<Ctx>>, uri: Uri) -> Response {
    let q = query(&uri);
    let raw = qget(&q, "path");
    // the client calls /api/fs/grant first; the tree can no longer whitelist any path itself
    if let Err(d) = ctx.trust.assert_trusted(&raw, "list") {
        return denied(d);
    }
    let root = abs_path_in(None, Path::new(&raw));
    let ok = root.exists() && !ctx.trust.is_broad_root(&root);
    if ok {
        let (t, r) = (ctx.trust.clone(), root.clone());
        let _ = tokio::task::spawn_blocking(move || t.push_recent(&r)).await;
        ctx.watch.watch_root(&root);
        if ctx.trust.active().as_deref() != Some(root.as_path()) {
            ctx.trust.remember(&root);
            // Node: setActiveWorkspace + rememberWorkspace + warmupWorkspace(eager): language servers boot before the first keystroke
            ctx.node.post("/api/internal/workspace", &json!({ "path": root.to_string_lossy() })).await;
        }
    }
    let depth = qget(&q, "depth").parse::<i64>().ok().filter(|n| *n != 0).unwrap_or(1).clamp(0, 3) as u32;
    let expand: HashSet<String> = q
        .iter()
        .filter(|(k, _)| k == "expand")
        .take(60)
        .map(|(_, v)| abs_path_in(None, Path::new(v)))
        .filter(|p| inside(&root, p))
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    let tree = read_tree(root, depth, 0, &expand).await;
    json_status(StatusCode::OK, json!({ "success": true, "tree": tree }))
}

pub async fn children(State(ctx): State<Arc<Ctx>>, uri: Uri) -> Response {
    let folder = qget(&query(&uri), "path");
    if folder.is_empty() || !Path::new(&folder).exists() {
        return json_status(StatusCode::OK, json!({ "success": true, "children": [] }));
    }
    if let Err(d) = ctx.trust.assert_trusted(&folder, "list") {
        return denied(d);
    }
    let abs = abs_path_in(None, Path::new(&folder));
    ctx.watch.watch_directory(&abs);
    let children = read_tree(abs, 0, 0, &HashSet::new()).await;
    json_status(StatusCode::OK, json!({ "success": true, "children": children }))
}

// ------------------------------------------------------------------ read / raw
pub async fn read(State(ctx): State<Arc<Ctx>>, uri: Uri) -> Response {
    let q = query(&uri);
    let fp = qget(&q, "path");
    if !fp.is_empty() {
        // trust first: no existence oracle for paths outside the project
        if let Err(d) = ctx.trust.assert_readable(&fp) {
            return denied(d);
        }
    }
    let path = abs_path_in(None, Path::new(&fp));
    let md = match tokio::fs::metadata(&path).await {
        Ok(m) if !fp.is_empty() => m,
        _ => return err(StatusCode::NOT_FOUND, "File not found"),
    };
    let max = std::env::var("JETIDE_MAX_FILE_MB").ok().and_then(|s| s.parse::<f64>().ok()).filter(|n| *n > 0.0).unwrap_or(5.0) * 1_048_576.0;
    if md.is_dir() || md.len() as f64 > max {
        return json_status(StatusCode::OK, json!({ "success": false, "tooLarge": true, "error": format!("File is too large to edit ({:.1} MB)", md.len() as f64 / 1_048_576.0) }));
    }
    let buf = match tokio::fs::read(&path).await {
        Ok(b) => b,
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    };
    let forced = qget(&q, "encoding");
    match fileio::decode_buffer(&buf, if forced.is_empty() { None } else { Some(forced.as_str()) }) {
        fileio::Decoded::Binary => json_status(StatusCode::OK, json!({ "success": false, "binary": true, "error": "Binary file - not shown in the editor" })),
        fileio::Decoded::Error(e) => json_status(StatusCode::OK, json!({ "success": false, "error": e })),
        fileio::Decoded::Text(t) => {
            if ctx.trust.trusted_roots().iter().any(|r| inside(r, &path)) {
                opened(&ctx, &path).await;
            }
            json_status(StatusCode::OK, json!({ "success": true, "content": t.text, "mtimeMs": mtime_ms(&md), "encoding": t.encoding, "bom": t.bom }))
        }
    }
}

fn raw_mime(ext: &str) -> Option<&'static str> {
    Some(match ext {
        ".png" => "image/png",
        ".jpg" | ".jpeg" => "image/jpeg",
        ".gif" => "image/gif",
        ".webp" => "image/webp",
        ".svg" => "image/svg+xml",
        ".ico" => "image/x-icon",
        ".bmp" => "image/bmp",
        ".avif" => "image/avif",
        ".pdf" => "application/pdf",
        _ => return None,
    })
}
fn text_status(s: StatusCode, m: &'static str) -> Response {
    (s, m).into_response()
}

pub async fn raw(State(ctx): State<Arc<Ctx>>, uri: Uri) -> Response {
    let fp = qget(&query(&uri), "path");
    if !fp.is_empty() {
        if let Err(d) = ctx.trust.assert_readable(&fp) {
            return text_status(d.0, "Forbidden");
        }
    }
    let path = abs_path_in(None, Path::new(&fp));
    let md = match tokio::fs::metadata(&path).await {
        Ok(m) if !fp.is_empty() => m,
        _ => return text_status(StatusCode::NOT_FOUND, "File not found"),
    };
    if md.is_dir() {
        return text_status(StatusCode::BAD_REQUEST, "Path is a directory");
    }
    let ext = extname(&path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default());
    let Some(ct) = raw_mime(&ext) else { return text_status(StatusCode::FORBIDDEN, "Only image and PDF preview is supported on raw endpoint") };
    let Ok(f) = tokio::fs::File::open(&path).await else { return text_status(StatusCode::NOT_FOUND, "File not found") };
    let csp = if ext == ".pdf" { "default-src 'self' 'unsafe-inline' blob: data:; object-src 'self' blob:" } else { "default-src 'none'; style-src 'unsafe-inline'" };
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, ct)
        .header(header::CONTENT_LENGTH, md.len())
        .header(header::CACHE_CONTROL, "no-cache")
        .header("x-content-type-options", "nosniff")
        .header(header::CONTENT_DISPOSITION, "inline")
        .header("content-security-policy", csp)
        .body(Body::from_stream(ReaderStream::new(f)))
        .unwrap_or_else(|_| text_status(StatusCode::INTERNAL_SERVER_ERROR, "error"))
}

// ------------------------------------------------------------------ write / mtimes
pub async fn write(State(ctx): State<Arc<Ctx>>, body: Bytes) -> Response {
    let b = body_json(&body);
    let fp = b.get("filePath").and_then(Value::as_str).unwrap_or("");
    let (Some(content), false) = (b.get("content").and_then(Value::as_str), fp.is_empty()) else {
        return err(StatusCode::BAD_REQUEST, "filePath and content are required");
    };
    if let Err(d) = ctx.trust.assert_writable(fp) {
        return denied(d);
    }
    let path = abs_path_in(None, Path::new(fp));
    let force = matches!(b.get("force"), Some(Value::Bool(true)));
    let base_mtime = b.get("baseMtime").and_then(Value::as_f64);
    let disk = tokio::fs::metadata(&path).await.ok();
    let existed = disk.is_some();
    if disk.is_none() && !force && base_mtime.is_some() {
        // the editor knew this file; it was deleted outside
        return json_status(StatusCode::CONFLICT, json!({ "success": false, "conflict": true, "deleted": true }));
    }
    if let Some(parent) = path.parent() {
        if let Err(e) = tokio::fs::create_dir_all(parent).await {
            return err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string());
        }
    }
    if let (Some(d), Some(bm)) = (&disk, base_mtime) {
        if !force && mtime_ms(d) > bm + 2.0 && d.len() < 8 * 1024 * 1024 {
            // changed on disk since the editor read it: only a conflict when the content really differs
            let same = fileio::read_text_file(&path, None).await.map_or(false, |t| t.text == content);
            if !same {
                return json_status(StatusCode::CONFLICT, json!({ "success": false, "conflict": true, "mtimeMs": mtime_ms(d) }));
            }
        }
    }
    opened(&ctx, &path).await;
    if existed {
        history::ensure_baseline(&path).await; // what is on disk BEFORE the first overwrite
    }
    history::record_snapshot(&path, content.as_bytes(), None).await;
    let enc = b.get("encoding").and_then(Value::as_str).filter(|s| !s.is_empty());
    let bom = b.get("bom").and_then(Value::as_bool);
    if let Err(d) = fileio::write_file_serial(&ctx.locks, &ctx.watch, &path, content, enc, bom).await {
        return denied(d);
    }
    // Node: didSave to the language servers, build-file reload (pom / gradle / package.json ...)
    ctx.node.post("/api/internal/fs", &json!({ "kind": "saved", "path": path.to_string_lossy(), "text": content, "existed": existed })).await;
    let m = tokio::fs::metadata(&path).await.map(|m| mtime_ms(&m)).unwrap_or(0.0);
    json_status(StatusCode::OK, json!({ "success": true, "mtimeMs": m }))
}

pub async fn mtimes(State(ctx): State<Arc<Ctx>>, body: Bytes) -> Response {
    let b = body_json(&body);
    let mut out = Map::new();
    for p in b.get("paths").and_then(Value::as_array).map(|a| a.as_slice()).unwrap_or(&[]).iter().take(500) {
        let s = match p {
            Value::String(s) => s.clone(),
            other => other.to_string(),
        };
        let v = if ctx.trust.assert_readable(&s).is_ok() {
            tokio::fs::metadata(abs_path_in(None, Path::new(&s))).await.map(|m| json!(mtime_ms(&m))).unwrap_or(Value::Null)
        } else {
            Value::Null
        };
        out.insert(s, v);
    }
    json_status(StatusCode::OK, json!({ "success": true, "mtimes": out }))
}

// ------------------------------------------------------------------ local history
fn clip(s: &str) -> String {
    s.chars().take(120).collect()
}

pub async fn history_list(State(ctx): State<Arc<Ctx>>, uri: Uri) -> Response {
    let file = qget(&query(&uri), "file");
    if file.is_empty() {
        return err(StatusCode::BAD_REQUEST, "file is required");
    }
    if let Err(d) = ctx.trust.assert_readable(&file) {
        return denied(d);
    }
    let snaps = history::list_snapshots(&abs_path_in(None, Path::new(&file))).await;
    json_status(StatusCode::OK, json!({ "success": true, "snapshots": snaps.iter().map(|s| s.json()).collect::<Vec<_>>() }))
}

pub async fn history_get(State(ctx): State<Arc<Ctx>>, uri: Uri) -> Response {
    let q = query(&uri);
    let (file, id) = (qget(&q, "file"), qget(&q, "id"));
    if file.is_empty() || id.is_empty() {
        return err(StatusCode::BAD_REQUEST, "file and id are required");
    }
    if let Err(d) = ctx.trust.assert_readable(&file) {
        return denied(d);
    }
    match history::read_snapshot(&abs_path_in(None, Path::new(&file)), &id).await {
        Some(buf) => json_status(StatusCode::OK, json!({ "success": true, "content": String::from_utf8_lossy(&buf) })),
        None => err(StatusCode::NOT_FOUND, "Snapshot not found"),
    }
}

pub async fn history_label(State(ctx): State<Arc<Ctx>>, body: Bytes) -> Response {
    let b = body_json(&body);
    let (file, id) = (b.get("file").and_then(Value::as_str).unwrap_or(""), b.get("id").map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string())).unwrap_or_default());
    if file.is_empty() || id.is_empty() {
        return err(StatusCode::BAD_REQUEST, "file and id are required");
    }
    if let Err(d) = ctx.trust.assert_writable(file) {
        return denied(d);
    }
    let label = b.get("label").and_then(Value::as_str).map(clip);
    let ok = history::label_snapshot(&abs_path_in(None, Path::new(file)), &id, label.as_deref()).await;
    json_status(if ok { StatusCode::OK } else { StatusCode::NOT_FOUND }, json!({ "success": ok }))
}

pub async fn history_snapshot(State(ctx): State<Arc<Ctx>>, body: Bytes) -> Response {
    let b = body_json(&body);
    let file = b.get("file").and_then(Value::as_str).unwrap_or("");
    let Some(content) = b.get("content").and_then(Value::as_str) else { return err(StatusCode::BAD_REQUEST, "file and content are required") };
    if file.is_empty() {
        return err(StatusCode::BAD_REQUEST, "file and content are required");
    }
    if let Err(d) = ctx.trust.assert_writable(file) {
        return denied(d);
    }
    let label = b.get("label").and_then(Value::as_str).map(clip).unwrap_or_else(|| "Snapshot".into());
    history::record_snapshot(&abs_path_in(None, Path::new(file)), content.as_bytes(), Some(&label)).await;
    json_status(StatusCode::OK, json!({ "success": true }))
}

pub async fn history_restore(State(ctx): State<Arc<Ctx>>, body: Bytes) -> Response {
    let b = body_json(&body);
    let file = b.get("file").and_then(Value::as_str).unwrap_or("");
    let id = b.get("id").map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string())).unwrap_or_default();
    if file.is_empty() || id.is_empty() {
        return err(StatusCode::BAD_REQUEST, "file and id are required");
    }
    if let Err(d) = ctx.trust.assert_writable(file) {
        return denied(d);
    }
    let path = abs_path_in(None, Path::new(file));
    let Some(buf) = history::read_snapshot(&path, &id).await else { return err(StatusCode::NOT_FOUND, "Snapshot not found") };
    history::snapshot_existing(&path, "Before rollback").await;
    if let Err(d) = fileio::write_file_serial(&ctx.locks, &ctx.watch, &path, &String::from_utf8_lossy(&buf), None, None).await {
        return denied(d);
    }
    ctx.node.post("/api/internal/fs", &json!({ "kind": "changed", "path": path.to_string_lossy() })).await;
    json_status(StatusCode::OK, json!({ "success": true }))
}
