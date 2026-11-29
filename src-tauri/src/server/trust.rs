use super::{home, json_status, Ctx};
use crate::security::{abs_path_in, approve};
use crate::state::lk;
use axum::{body::Bytes, extract::State, http::StatusCode, response::Response};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::{Path, PathBuf, MAIN_SEPARATOR};
use std::sync::{Arc, Mutex};
use tauri_plugin_dialog::DialogExt;

// ---- path helpers (ports of core/security.ts + core/state.ts) ----
fn fold(p: &Path) -> String {
    let mut s = p.to_string_lossy().into_owned();
    if cfg!(windows) {
        s = s.replace('\\', "/");
    }
    if s.len() > 1 {
        s = s.trim_end_matches('/').to_string();
    }
    if cfg!(any(windows, target_os = "macos")) { s.to_lowercase() } else { s }
}

/// normPathKey(): resolve, forward slashes, lowercase (identical on every OS, like trustStore.ts)
pub fn norm_key(p: &Path) -> String {
    abs_path_in(None, p).to_string_lossy().replace('\\', "/").to_lowercase()
}

/// `child` is `parent` or below it (case-insensitive on Windows / macOS)
pub fn inside(parent: &Path, child: &Path) -> bool {
    let a = fold(&abs_path_in(None, parent));
    let b = fold(&abs_path_in(None, child));
    if a == b {
        return true;
    }
    let pre = if a.ends_with('/') { a } else { format!("{a}/") };
    b.starts_with(&pre)
}

/// realpathLoose: canonical path, else canonical parent + name, else the lexical absolute path
pub fn real_path_loose(p: &Path) -> PathBuf {
    let abs = abs_path_in(None, p);
    if let Ok(c) = dunce::canonicalize(&abs) {
        return c;
    }
    if let (Some(parent), Some(name)) = (abs.parent(), abs.file_name()) {
        if let Ok(c) = dunce::canonicalize(parent) {
            return c.join(name);
        }
    }
    abs
}

fn same(a: &Path, b: &Path) -> bool {
    fold(&real_path_loose(a)) == fold(&real_path_loose(b))
}

/// LIB_PATH_RE: node_modules / site-packages / dist-packages / .jetide/libraries / .cargo/registry / go/pkg/mod as path segments
fn is_lib_path(p: &Path) -> bool {
    let l = p.to_string_lossy().to_lowercase().replace('\\', "/");
    let seg: Vec<&str> = l.split('/').filter(|s| !s.is_empty()).collect();
    seg.iter().any(|s| matches!(*s, "node_modules" | "site-packages" | "dist-packages"))
        || seg.windows(2).any(|w| (w[0] == ".jetide" && w[1] == "libraries") || (w[0] == ".cargo" && w[1] == "registry"))
        || seg.windows(3).any(|w| w[0] == "go" && w[1] == "pkg" && w[2] == "mod")
}

fn unc(p: &str) -> bool {
    let mut ch = p.trim().chars();
    matches!((ch.next(), ch.next()), (Some('/' | '\\'), Some('/' | '\\')))
}

fn desktop_dir() -> PathBuf {
    let mut c: Vec<PathBuf> = Vec::new();
    for k in ["OneDrive", "OneDriveConsumer"] {
        if let Some(v) = std::env::var_os(k) {
            c.push(PathBuf::from(v).join("Desktop"));
        }
    }
    if let Some(v) = std::env::var_os("XDG_DESKTOP_DIR") {
        c.push(PathBuf::from(v));
    }
    c.push(home().join("Desktop"));
    c.into_iter().find(|p| p.is_dir()).unwrap_or_else(home)
}

const SENSITIVE_HOME_DIRS: [&str; 13] = [
    ".ssh", ".aws", ".gnupg", ".azure", ".kube", ".docker", ".config/gcloud", ".config/gh", ".npmrc", ".netrc",
    ".git-credentials", ".pgpass", "library/keychains",
];
const SENSITIVE_FILES: [&str; 12] = [
    ".npmrc", ".netrc", ".git-credentials", ".pgpass", "id_rsa", "id_ed25519", ".bashrc", ".bash_profile", ".profile",
    ".zshrc", ".zprofile", ".zshenv",
];
const SYSTEM_DIRS: [&str; 12] = [
    "/etc", "/usr", "/var", "/proc", "/sys", "/boot", "/root", "/bin", "/sbin", "c:\\windows", "c:\\program files",
    "c:\\program files (x86)",
];
const BROAD_EXACT: [&str; 10] = [
    "/home", "/users", "/mnt", "/media", "/volumes", "/opt", "/srv", "c:\\users", "c:\\users\\public", "c:\\programdata",
];

#[derive(Default)]
struct Inner {
    active: Option<PathBuf>,
    known: HashSet<PathBuf>,
    granted: HashSet<PathBuf>,
    /// normPathKey of every file the user opened on purpose (path AND real path)
    opened: HashSet<String>,
    /// normPathKey of locations a language server / the debugger handed to the editor
    allowed: HashSet<String>,
}

pub struct Trust {
    inner: Mutex<Inner>,
    recent_file: PathBuf,
    last_recent: Mutex<String>,
}

pub type Denied = (StatusCode, String);

impl Trust {
    /// same boot logic as backendServer.bootWarmup: last workspace + recents (only existing, non-broad folders)
    pub fn load() -> Self {
        let jet = home().join(".jetide");
        let t = Trust { inner: Mutex::new(Inner::default()), recent_file: jet.join("recent-workspaces.json"), last_recent: Mutex::new(String::new()) };
        let mut inner = Inner::default();
        if let Ok(s) = std::fs::read_to_string(jet.join("last-workspace.txt")) {
            let p = PathBuf::from(s.trim());
            if !s.trim().is_empty() && p.exists() && !t.is_broad_root(&p) {
                let abs = abs_path_in(None, &p);
                inner.known.insert(abs.clone());
                inner.active = Some(abs);
            }
        }
        for r in t.recent() {
            if r.exists() && !t.is_broad_root(&r) {
                inner.known.insert(abs_path_in(None, &r));
            }
        }
        *lk(&t.inner) = inner;
        t
    }

    pub fn recent(&self) -> Vec<PathBuf> {
        std::fs::read_to_string(&self.recent_file)
            .ok()
            .and_then(|t| serde_json::from_str::<Value>(&t).ok())
            .and_then(|v| v.as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(PathBuf::from)).collect()))
            .unwrap_or_default()
    }

    /// recent-workspaces.json (same file / format as core/security.ts pushRecent), written only on change
    pub fn push_recent(&self, p: &Path) {
        let abs = abs_path_in(None, p);
        let k = abs.to_string_lossy().into_owned();
        {
            let mut l = lk(&self.last_recent);
            if *l == k {
                return;
            }
            *l = k;
        }
        let key = norm_key(&abs);
        let mut next = vec![abs];
        next.extend(self.recent().into_iter().filter(|x| norm_key(x) != key));
        next.truncate(30);
        if let Some(dir) = self.recent_file.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let list: Vec<String> = next.iter().map(|x| x.to_string_lossy().into_owned()).collect();
        let _ = std::fs::write(&self.recent_file, serde_json::to_string(&list).unwrap_or_default());
    }

    pub fn active(&self) -> Option<PathBuf> {
        lk(&self.inner).active.clone()
    }

    /// activate + remember (Node: setActiveWorkspace + knownWorkspaces.add)
    pub fn remember(&self, p: &Path) {
        let abs = abs_path_in(None, p);
        let broad = self.is_broad_root(&abs);
        let mut g = lk(&self.inner);
        g.active = Some(abs.clone());
        if !broad {
            g.known.insert(abs);
        }
    }

    /// Home, Desktop, drive root, system dirs or credential folders: never grant / scan / delete these.
    pub fn is_broad_root(&self, p: &Path) -> bool {
        let real = real_path_loose(p);
        let n = real.to_string_lossy().to_lowercase();
        let h = home();
        let hl = h.to_string_lossy().to_lowercase();
        if n == hl || n == desktop_dir().to_string_lossy().to_lowercase() {
            return true;
        }
        if let Some(root) = Path::new(&n).ancestors().last() {
            if *root.to_string_lossy() == *n {
                return true;
            }
        }
        for sys in SYSTEM_DIRS {
            let under = format!("{sys}{MAIN_SEPARATOR}");
            if hl == sys || hl.starts_with(&under) {
                continue; // running as root: /root IS the home, projects live below it
            }
            if n == sys || n.starts_with(&under) {
                return true;
            }
        }
        if BROAD_EXACT.contains(&n.as_str()) {
            return true;
        }
        if inside(&h, &real) {
            let (fr, fh) = (fold(&real), fold(&h));
            let rel = fr.get(fh.len()..).unwrap_or("").trim_start_matches('/').to_lowercase();
            let mut it = rel.split('/');
            let top = it.next().unwrap_or("");
            if SENSITIVE_HOME_DIRS.contains(&top) {
                return true;
            }
            if let Some(second) = it.next() {
                if SENSITIVE_HOME_DIRS.contains(&format!("{top}/{second}").as_str()) {
                    return true;
                }
            }
            if SENSITIVE_FILES.contains(&top) {
                return true;
            }
        }
        false
    }

    pub fn trusted_roots(&self) -> Vec<PathBuf> {
        let g = lk(&self.inner);
        let mut v: Vec<PathBuf> = Vec::new();
        if let Some(a) = &g.active {
            if !self.is_broad_root(a) {
                v.push(a.clone());
            }
        }
        v.extend(g.known.iter().cloned());
        v.extend(g.granted.iter().cloned());
        if let Some(extra) = std::env::var_os("JETIDE_PROJECT_ROOTS") {
            v.extend(std::env::split_paths(&extra).filter(|p| !p.as_os_str().is_empty()));
        }
        let jet = home().join(".jetide");
        v.push(jet.join("scratches"));
        v.push(jet.join("libraries"));
        v
    }

    /// assertTrusted(): the canonical path when it lies inside a trusted root
    pub fn assert_trusted(&self, p: &str, what: &str) -> Result<PathBuf, Denied> {
        if p.is_empty() {
            return Err((StatusCode::BAD_REQUEST, format!("Cannot {what}: path required")));
        }
        if unc(p) {
            return Err((StatusCode::BAD_REQUEST, format!("Refusing UNC path: {p}")));
        }
        let abs = real_path_loose(Path::new(p));
        if self.trusted_roots().iter().any(|r| inside(&real_path_loose(r), &abs)) {
            Ok(abs)
        } else {
            Err((StatusCode::FORBIDDEN, format!("Refusing to {what} outside your project folders: {}", abs.display())))
        }
    }

    // ---- opened / allowed sets (mirrors of core/security.ts + security/trustStore.ts) ----
    /// true when something new was recorded (the caller then tells the Node layer)
    pub fn mark_opened(&self, p: &Path) -> bool {
        let (a, b) = (norm_key(p), norm_key(&real_path_loose(p)));
        let mut g = lk(&self.inner);
        let (x, y) = (g.opened.insert(a), g.opened.insert(b));
        x || y
    }
    fn is_opened(&self, abs: &Path) -> bool {
        let k = norm_key(&real_path_loose(abs)); // a file swapped for a symlink to ~/.ssh/... no longer matches
        lk(&self.inner).opened.contains(&k)
    }
    fn read_allowed(&self, abs: &Path) -> bool {
        lk(&self.inner).allowed.contains(&norm_key(abs))
    }

    /// Saving: project files, or a file the user opened in the editor (Ctrl+O).
    pub fn assert_writable(&self, p: &str) -> Result<PathBuf, Denied> {
        if p.is_empty() || unc(p) {
            return Err((StatusCode::BAD_REQUEST, format!("Invalid or UNC path: {p}")));
        }
        let abs = abs_path_in(None, Path::new(p));
        if self.is_opened(&abs) {
            Ok(abs)
        } else {
            self.assert_trusted(&abs.to_string_lossy(), "write")
        }
    }

    pub fn assert_readable(&self, p: &str) -> Result<PathBuf, Denied> {
        if p.is_empty() || unc(p) {
            return Err((StatusCode::BAD_REQUEST, format!("Invalid or UNC path: {p}")));
        }
        let abs = abs_path_in(None, Path::new(p));
        if self.is_opened(&abs) || self.read_allowed(&abs) {
            return Ok(abs);
        }
        if self.is_scoped_lib_path(&abs) && self.is_scoped_lib_path(&real_path_loose(&abs)) {
            return Ok(abs); // the REAL path must also be a scoped library path
        }
        self.assert_trusted(&abs.to_string_lossy(), "read")
    }

    fn is_scoped_lib_path(&self, p: &Path) -> bool {
        if !is_lib_path(p) || self.is_broad_root(p) {
            return false;
        }
        inside(&home(), p) || self.trusted_roots().iter().any(|r| inside(&real_path_loose(r), p))
    }

    /// messages from the legacy Node layer (stdio `trust-sync`)
    pub fn apply_sync(&self, op: &str, p: &str) {
        let mut g = lk(&self.inner);
        match op {
            "active" => g.active = if p.is_empty() { None } else { Some(abs_path_in(None, Path::new(p))) },
            "known" if !p.is_empty() => {
                g.known.insert(abs_path_in(None, Path::new(p)));
            }
            "grant" if !p.is_empty() => {
                g.granted.insert(real_path_loose(Path::new(p)));
            }
            "revoke" if !p.is_empty() => {
                let t = PathBuf::from(p);
                g.granted.retain(|x| !inside(&t, x));
            }
            "opened" if !p.is_empty() => {
                let (a, b) = (norm_key(Path::new(p)), norm_key(&real_path_loose(Path::new(p))));
                g.opened.insert(a);
                g.opened.insert(b);
            }
            "allow" if !p.is_empty() => {
                if g.allowed.len() > 5000 {
                    g.allowed.clear();
                }
                g.allowed.insert(norm_key(Path::new(p)));
            }
            "excludes" => super::excludes::set_user(p),
            _ => {}
        }
    }

    pub fn grant_dir(&self, p: &Path) {
        lk(&self.inner).granted.insert(real_path_loose(p));
    }
}

fn err(status: StatusCode, msg: &str) -> Response {
    json_status(status, json!({ "success": false, "error": msg }))
}

const NOT_A_PROJECT: &str = "Choose a project folder or file (not a drive root, your home or Desktop folder)";

async fn grant_allowed(ctx: &Arc<Ctx>, abs: &Path) -> bool {
    if ctx.trust.assert_trusted(&abs.to_string_lossy(), "grant").is_ok() {
        return true; // already inside a trusted root
    }
    if ctx.trust.recent().iter().any(|r| same(r, abs)) {
        return true; // chosen in an earlier session
    }
    // native dialog (also short-circuits when the user already picked it natively: sh.approved)
    let (app, sh, p) = (ctx.app.clone(), ctx.shared.clone(), abs.to_string_lossy().into_owned());
    tokio::task::spawn_blocking(move || crate::backend::confirm_grant(&app, &sh, &p)).await.unwrap_or(false)
}

/// POST /api/fs/grant   (port of searchAndHistoryRoutes.ts)
pub async fn grant(State(ctx): State<Arc<Ctx>>, body: Bytes) -> Response {
    let b: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    let raw = b.get("path").and_then(Value::as_str).unwrap_or("");
    if raw.is_empty() {
        return err(StatusCode::BAD_REQUEST, NOT_A_PROJECT);
    }
    let abs = abs_path_in(None, Path::new(raw));
    let Ok(md) = std::fs::metadata(&abs) else { return err(StatusCode::BAD_REQUEST, NOT_A_PROJECT) };
    if ctx.trust.is_broad_root(&abs) {
        return err(StatusCode::BAD_REQUEST, NOT_A_PROJECT);
    }
    if !grant_allowed(&ctx, &abs).await {
        return err(StatusCode::FORBIDDEN, "Access to this location was not approved");
    }
    if md.is_dir() {
        ctx.trust.grant_dir(&abs);
        ctx.watch.watch_root(&abs);
        ctx.node.post("/api/internal/trust", &json!({ "op": "grant-dir", "path": abs.to_string_lossy() })).await; // Node: grantedPaths + trusted-workspaces.json
    } else {
        ctx.trust.mark_opened(&abs);
        ctx.node.post("/api/internal/trust", &json!({ "op": "opened", "path": abs.to_string_lossy() })).await;
    }
    json_status(StatusCode::OK, json!({ "success": true, "path": abs.to_string_lossy() }))
}

async fn pick(ctx: Arc<Ctx>, dir: bool) -> Response {
    let app = ctx.app.clone();
    let picked = tokio::task::spawn_blocking(move || {
        let d = app.dialog().file().set_title(if dir { "Select Project Folder" } else { "Select File" });
        if dir { d.blocking_pick_folder() } else { d.blocking_pick_file() }
    })
    .await
    .ok()
    .flatten();
    let path = picked.and_then(|f| f.into_path().ok()).filter(|p| p.exists());
    if let Some(p) = &path {
        approve(&ctx.shared, p); // picked in a NATIVE dialog = consent
        if dir {
            if !ctx.trust.is_broad_root(p) {
                ctx.trust.grant_dir(p);
                ctx.watch.watch_root(p);
                ctx.node.post("/api/internal/trust", &json!({ "op": "grant-dir", "path": p.to_string_lossy() })).await;
            }
        } else {
            ctx.trust.mark_opened(p);
            ctx.node.post("/api/internal/trust", &json!({ "op": "opened", "path": p.to_string_lossy() })).await;
        }
    }
    json_status(StatusCode::OK, json!({ "success": true, "path": path.map(|p| p.to_string_lossy().into_owned()) }))
}

pub async fn pick_folder(State(ctx): State<Arc<Ctx>>) -> Response {
    pick(ctx, true).await
}
pub async fn pick_file(State(ctx): State<Arc<Ctx>>) -> Response {
    pick(ctx, false).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trust_boundaries_and_sync() {
        let t = Trust::load();
        assert!(t.is_broad_root(&home()));
        assert!(t.is_broad_root(&home().join(".ssh")));
        assert!(t.assert_trusted("\\\\server\\share\\file.txt", "read").is_err());

        let tmp_proj = std::env::temp_dir().join("jetide_rust_trust_test_proj");
        t.grant_dir(&tmp_proj);
        let inside_file = tmp_proj.join("src").join("lib.rs");
        assert!(t.assert_trusted(&inside_file.to_string_lossy(), "read").is_ok());
        assert!(t.assert_writable(&inside_file.to_string_lossy()).is_ok());

        let outside = std::env::temp_dir().join("jetide_outside_secret.txt");
        assert!(t.assert_readable(&outside.to_string_lossy()).is_err());
        t.apply_sync("allow", &outside.to_string_lossy());
        assert!(t.assert_readable(&outside.to_string_lossy()).is_ok());
        assert!(t.assert_writable(&outside.to_string_lossy()).is_err());

        t.apply_sync("opened", &outside.to_string_lossy());
        assert!(t.assert_writable(&outside.to_string_lossy()).is_ok());
    }
}
