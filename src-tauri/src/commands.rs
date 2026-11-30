use crate::state::{lk, Shared};
use crate::{security, windows};
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, State, Url, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

type Sh<'a> = State<'a, Arc<Shared>>;

#[tauri::command]
pub fn window_minimize(w: WebviewWindow, sh: Sh) {
    if windows::from_ide(&sh, &w) {
        let _ = w.minimize();
    }
}

#[tauri::command]
pub fn window_maximize(w: WebviewWindow, sh: Sh) {
    if !windows::from_ide(&sh, &w) {
        return;
    }
    if w.is_maximized().unwrap_or(false) {
        let _ = w.unmaximize();
    } else {
        let _ = w.maximize();
    }
}

#[tauri::command]
pub fn window_close(w: WebviewWindow, sh: Sh) {
    if windows::from_ide(&sh, &w) {
        let _ = w.close(); // goes through the unsaved-changes handshake
    }
}

#[tauri::command]
pub fn window_start_drag(w: WebviewWindow, sh: Sh) {
    if windows::from_ide(&sh, &w) {
        let _ = w.start_dragging();
    }
}

#[tauri::command]
pub fn window_set_title(w: WebviewWindow, sh: Sh, title: String) {
    if windows::from_ide(&sh, &w) {
        let t: String = title.chars().take(200).collect();
        let _ = w.set_title(if t.is_empty() { "JetIDE" } else { &t });
    }
}

#[tauri::command]
pub fn window_close_ack(w: WebviewWindow, sh: Sh) {
    if windows::from_ide(&sh, &w) {
        lk(&sh.closing).remove(w.label());
    }
}

#[tauri::command]
pub fn window_confirm_close(w: WebviewWindow, sh: Sh) {
    if windows::from_ide(&sh, &w) {
        lk(&sh.closing).remove(w.label());
        let _ = w.hide();
        let _ = w.destroy(); // the renderer checked unsaved work and agreed
    }
}

/// async: creating windows inside a sync command deadlocks on Windows
#[tauri::command]
pub async fn window_new(app: AppHandle, w: WebviewWindow, sh: Sh<'_>, query: Option<String>) -> Result<(), String> {
    if !windows::from_ide(&sh, &w) {
        return Ok(());
    }
    let origin = lk(&sh.window_target).get(w.label()).cloned().ok_or("unknown window")?;
    let q = query.unwrap_or_default();
    let parsed = Url::parse(&format!("http://x/{}", q.trim_start_matches('/'))).map_err(|e| e.to_string())?;
    let params: Vec<(String, String)> = parsed
        .query_pairs()
        .filter(|(k, _)| matches!(k.as_ref(), "newwin" | "open" | "file"))
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    let refs: Vec<(&str, &str)> = params.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    windows::create_window(&app, &sh, &refs, &origin)
}

async fn pick(app: AppHandle, w: WebviewWindow, sh: Sh<'_>, dir: bool, title: &str, default_path: Option<String>) -> Result<Option<String>, String> {
    // a remote window browses the REMOTE disk through its backend, never the local one
    if !windows::from_ide(&sh, &w) || windows::is_remote_window(&sh, &w) {
        return Ok(None);
    }
    let mut d = app.dialog().file().set_title(title).set_parent(&w);
    if let Some(p) = default_path {
        let pb = PathBuf::from(p);
        if pb.is_dir() {
            d = d.set_directory(pb);
        }
    }
    let picked = if dir { d.blocking_pick_folder() } else { d.blocking_pick_file() };
    let Some(fp) = picked else { return Ok(None) };
    let path = fp.into_path().map_err(|e| e.to_string())?;
    security::approve(&sh, &path); // the backend's /api/fs/grant then needs no second prompt
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[tauri::command]
pub async fn dialog_open_directory(app: AppHandle, w: WebviewWindow, sh: Sh<'_>, default_path: Option<String>) -> Result<Option<String>, String> {
    pick(app, w, sh, true, "Select Project Folder", default_path).await
}

#[tauri::command]
pub async fn dialog_open_file(app: AppHandle, w: WebviewWindow, sh: Sh<'_>, default_path: Option<String>) -> Result<Option<String>, String> {
    pick(app, w, sh, false, "Select File", default_path).await
}

#[tauri::command]
pub fn open_external(app: AppHandle, w: WebviewWindow, sh: Sh, url: String) {
    if windows::from_ide(&sh, &w) {
        windows::open_external(&app, &url);
    }
}

