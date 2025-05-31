use crate::security::{abs_path_in, resolve_path};
use crate::state::{lk, Shared};
use crate::windows;
use serde_json::json;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tauri::{AppHandle, Manager, Url};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Dir,
    File,
}

#[derive(Clone)]
pub struct Requested {
    pub kind: Kind,
    pub path: PathBuf,
    pub project_dir: PathBuf,
    pub file_path: Option<PathBuf>,
    pub is_protocol: bool,
}

const ROOT_INDICATORS: [&str; 8] = [".git", "pom.xml", "build.gradle", "build.gradle.kts", "package.json", "Cargo.toml", "go.mod", "pyproject.toml"];

pub fn is_protocol_arg(a: &str) -> bool {
    a.get(..9).map_or(false, |s| s.eq_ignore_ascii_case("jetide://"))
}

fn resolve_project_root(file: &Path) -> PathBuf {
    let dir = file.parent().unwrap_or(file).to_path_buf();
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from);
    let mut cur = dir.clone();
    while let Some(parent) = cur.parent() {
        if home.as_deref() == Some(cur.as_path()) {
            break; // never treat the home folder (or anything above it) as a project
        }
        if ROOT_INDICATORS.iter().any(|i| cur.join(i).exists()) {
            return cur;
        }
        cur = parent.to_path_buf();
    }
    dir
}

pub fn parse_target(arg: &str, cwd: Option<&Path>) -> Option<Requested> {
    let (raw, is_protocol) = if is_protocol_arg(arg) {
        let u = Url::parse(arg).ok()?;
        let p = u.query_pairs().find(|(k, _)| k == "path")?.1.into_owned();
        (p, true)
    } else if !arg.is_empty() && !arg.starts_with('-') {
        (arg.to_string(), false)
    } else {
        return None;
    };
    if raw.is_empty() || raw.len() > 4096 {
        return None;
    }
    let abs = abs_path_in(cwd, Path::new(&raw));
    let md = std::fs::metadata(&abs).ok()?;
    if md.is_dir() {
        Some(Requested { kind: Kind::Dir, project_dir: abs.clone(), path: abs, file_path: None, is_protocol })
    } else if md.is_file() {
        Some(Requested { kind: Kind::File, project_dir: resolve_project_root(&abs), path: abs.clone(), file_path: Some(abs), is_protocol })
    } else {
        None
    }
}

/// opens (after a native confirmation for jetide:// links, which can come from any web page)
pub fn open_requested(app: &AppHandle, sh: &Arc<Shared>, t: Requested) {
    let (app, sh) = (app.clone(), sh.clone());
    std::thread::spawn(move || {
        if t.is_protocol {
            let what = if t.kind == Kind::File { "file" } else { "folder" };
            let ok = app
                .dialog()
                .message(format!("Open this {what} in JetIDE?\n\n{}", resolve_path(&t.path).display()))
                .title("JetIDE")
                .kind(MessageDialogKind::Info)
                .buttons(MessageDialogButtons::OkCancelCustom("Open".into(), "Cancel".into()))
                .blocking_show();
            if !ok {
                return;
            }
        }
        let project = t.project_dir.to_string_lossy().into_owned();
        let file = t.file_path.as_ref().map(|f| f.to_string_lossy().into_owned());
        let mut params: Vec<(&str, &str)> = vec![("newwin", "1"), ("open", project.as_str())];
        if let Some(f) = file.as_deref() {
            params.push(("file", f));
        }
        let origin = lk(&sh.local_origin).clone();
        if let Err(e) = windows::create_window(&app, &sh, &params, &origin) {
            eprintln!("[jetide] cannot open window: {e}");
        }
    });
}

pub fn dispatch(app: &AppHandle, sh: &Arc<Shared>, t: Requested) {
    if sh.ready.load(Ordering::SeqCst) {
        open_requested(app, sh, t);
    } else {
        lk(&sh.pending).push(t); // processed as soon as the backend is up
    }
}

pub fn on_second_instance(app: &AppHandle, sh: &Arc<Shared>, argv: Vec<String>, cwd: String) {
    let base = PathBuf::from(cwd);
    // jetide:// links arrive through the deep-link plugin instead
    let target = argv.iter().skip(1).filter(|a| !is_protocol_arg(a)).find_map(|a| parse_target(a, Some(&base)));
    if !sh.ready.load(Ordering::SeqCst) {
        if let Some(t) = target {
            lk(&sh.pending).push(t);
        }
        return;
    }
    let existing = app.webview_windows().into_values().find(|w| windows::from_ide(sh, w));
    match existing {
        Some(w) => {
            windows::bring_to_front(&w);
            if let Some(t) = target {
                match (t.kind, t.file_path.as_ref()) {
                    (Kind::File, Some(fp)) => {
                        let name = fp.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                        let _ = windows::emit_native(&w, json!({ "type": "open-file", "filePath": fp.to_string_lossy(), "name": name }));
                    }
                    _ => open_requested(app, sh, t),
                }
            }
        }
        None => match target {
            Some(t) => open_requested(app, sh, t),
            None => {
                let (app, sh) = (app.clone(), sh.clone());
                std::thread::spawn(move || {
                    let origin = lk(&sh.local_origin).clone();
                    let _ = windows::create_window(&app, &sh, &[], &origin);
                });
            }
        },
    }
}
