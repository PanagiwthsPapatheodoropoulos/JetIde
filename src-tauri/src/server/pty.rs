use super::{home, Ctx};
use axum::{
    extract::{ws::{Message, WebSocket, WebSocketUpgrade}, Query, State},
    http::Uri,
    response::Response,
};
use futures_util::{SinkExt, StreamExt};
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use sysinfo::{Pid, ProcessesToUpdate, System};

fn has_devcontainer(dir: &Path) -> bool {
    dir.join(".devcontainer").join("devcontainer.json").is_file() || dir.join(".devcontainer.json").is_file()
}

pub async fn route(State(ctx): State<Arc<Ctx>>, Query(q): Query<HashMap<String, String>>, ws: WebSocketUpgrade, uri: Uri) -> Response {
    let shell = q.get("shell").cloned().unwrap_or_default();
    let cwd = q.get("cwd").map(PathBuf::from).filter(|p| p.is_dir()).unwrap_or_else(home);
    // Custom profiles and DevContainer workspaces live in the Node backend
    if (shell.starts_with("custom:") || has_devcontainer(&cwd)) && ctx.legacy_port.is_some() {
        return super::proxy::bridge(&ctx, ws, uri);
    }
    let num = |k: &str, d: u16| q.get(k).and_then(|v| v.parse::<u16>().ok()).filter(|n| *n > 0).unwrap_or(d).clamp(1, 1000);
    let (cols, rows) = (num("cols", 80).max(2), num("rows", 24));
    ws.on_upgrade(move |s| session(s, cwd, shell, cols, rows))
}

fn first_on_path(names: &[&str]) -> Option<String> {
    names.iter().find_map(|n| which::which(n).ok()).map(|p| p.to_string_lossy().into_owned())
}

fn git_bash() -> Option<String> {
    if !cfg!(windows) { return first_on_path(&["bash"]) }
    let from_git = which::which("git").ok().and_then(|g| g.parent()?.parent().map(|r| r.join("bin").join("bash.exe")));
    [from_git, Some(PathBuf::from(r"C:\Program Files\Git\bin\bash.exe")), Some(home().join(r"AppData\Local\Programs\Git\bin\bash.exe"))]
        .into_iter().flatten().find(|p| p.is_file()).map(|p| p.to_string_lossy().into_owned())
}

/// port of ptyShellFor (platform.ts) for the built-in shells
fn shell_for(id: &str) -> (String, Vec<String>) {
    let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
    match id {
        "bash" => (git_bash().unwrap_or_else(|| "bash".into()), s(&["--login", "-i"])),
        "zsh" | "fish" => (first_on_path(&[id]).unwrap_or_else(|| id.into()), s(&["-l"])),
        "sh" => ("sh".into(), s(&["-i"])),
        "cmd" => ("cmd.exe".into(), vec![]),
        "wsl" => ("wsl.exe".into(), vec![]),
        "node" => (first_on_path(&["node"]).unwrap_or_else(|| "node".into()), vec![]),
        other => {
            if !cfg!(windows) && other != "powershell" {
                (std::env::var("SHELL").ok().filter(|v| !v.is_empty()).or_else(|| first_on_path(&["bash"])).unwrap_or_else(|| "sh".into()), s(&["-l"]))
            } else {
                (first_on_path(&["pwsh", "powershell"]).unwrap_or_else(|| "powershell".into()), s(&["-NoLogo"]))
            }
        }
    }
}

// ---- project virtualenv (port of venvEnv.ts + storedPythonFor) ----
fn norm_key(p: &Path) -> String { p.to_string_lossy().replace('\\', "/").to_lowercase() }
fn venv_exe(d: &Path) -> PathBuf { if cfg!(windows) { d.join("Scripts").join("python.exe") } else { d.join("bin").join("python") } }

fn stored_python(cwd: &Path) -> Option<PathBuf> {
    let map: Value = serde_json::from_str(&std::fs::read_to_string(home().join(".jetide").join("python-interpreters.json")).ok()?).ok()?;
    let mut d = Some(cwd);
    while let Some(cur) = d {
        if let Some(p) = map.get(norm_key(cur)).and_then(Value::as_str).map(PathBuf::from).filter(|p| p.exists()) { return Some(p) }
        d = cur.parent();
    }
    None
}

fn project_venv(cwd: &Path) -> Option<PathBuf> {
    let conv = [".venv", "venv", "env", ".env"];
    let mut names: Vec<String> = std::fs::read_dir(cwd).ok()?.flatten().filter(|e| e.path().is_dir()).map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    names.sort_by_key(|n| conv.iter().position(|c| c == n).unwrap_or(99));
    names.iter().map(|n| cwd.join(n)).find(|d| (conv.iter().any(|c| d.ends_with(c)) || d.join("pyvenv.cfg").exists()) && venv_exe(d).exists()).map(|d| venv_exe(&d))
}

fn apply_venv(cmd: &mut CommandBuilder, cwd: &Path) {
    let Some(py) = stored_python(cwd).or_else(|| project_venv(cwd)) else { return };
    let (Some(bin), ) = (py.parent(), ) else { return };
    let Some(root) = bin.parent() else { return };
    if !root.join("pyvenv.cfg").exists() { return }
    let mut parts: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    if !parts.iter().any(|p| norm_key(p) == norm_key(bin)) { parts.insert(0, bin.to_path_buf()) }
    if let Ok(joined) = std::env::join_paths(parts) { cmd.env("PATH", joined) }
    cmd.env("VIRTUAL_ENV", root);
    cmd.env_remove("PYTHONHOME");
}

/// Decodes as much valid UTF-8 as possible; an incomplete trailing sequence waits for the next chunk.
fn drain_utf8(pending: &mut Vec<u8>) -> String {
    let mut out = String::new();
    loop {
        match std::str::from_utf8(pending) {
            Ok(s) => { out.push_str(s); pending.clear(); return out }
            Err(e) => {
                let n = e.valid_up_to();
                out.push_str(std::str::from_utf8(&pending[..n]).unwrap_or(""));
                match e.error_len() {
                    None => { pending.drain(..n); return out }
                    Some(l) => { out.push('\u{FFFD}'); pending.drain(..n + l); }
                }
            }
        }
    }
}

fn has_foreground_child(sys: &mut System, pid: u32) -> bool {
    sys.refresh_processes(ProcessesToUpdate::All, true);
    let me = Pid::from_u32(pid);
    sys.processes().values().any(|p| {
        p.parent() == Some(me) && {
            let n = p.name().to_string_lossy().to_lowercase();
            !(n.starts_with("conhost") || n.starts_with("openconsole"))
        }
    })
}

async fn session(socket: WebSocket, cwd: PathBuf, shell: String, cols: u16, rows: u16) {
    let (mut tx, mut rx) = socket.split();
    let fail = |m: String| json!({ "type": "error", "message": m }).to_string();

    let pair = match native_pty_system().openpty(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }) {
        Ok(p) => p,
        Err(e) => { let _ = tx.send(Message::Text(fail(format!("PTY unavailable: {e}")))).await; return }
    };
    let (file, args) = shell_for(&shell);
    let mut cmd = CommandBuilder::new(&file);
    cmd.args(&args);
    cmd.cwd(&cwd);
    for (k, v) in std::env::vars() {
        if !k.starts_with("JETIDE_") { cmd.env(k, v) } // children must not learn the session token
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    apply_venv(&mut cmd, &cwd);

    let mut child = match pair.slave.spawn_command(cmd) {
        Ok(c) => c,
        Err(e) => { let _ = tx.send(Message::Text(fail(format!("Could not start {file}: {e}")))).await; return }
    };
    drop(pair.slave);
    let pid = child.process_id();
    let mut killer = child.clone_killer();
    let (mut reader, writer) = match (pair.master.try_clone_reader(), pair.master.take_writer()) {
        (Ok(r), Ok(w)) => (r, w),
        _ => { let _ = killer.kill(); return }
    };
    let master = Arc::new(Mutex::new(pair.master));

    // PTY -> async: bounded channel = backpressure on the reader thread
    let (otx, mut orx) = tokio::sync::mpsc::channel::<Vec<u8>>(64);
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 || otx.blocking_send(buf[..n].to_vec()).is_err() { break }
        }
    });
    // async -> PTY: one ordered writer thread
    let (wtx, wrx) = std::sync::mpsc::channel::<Vec<u8>>();
    std::thread::spawn(move || {
        let mut w = writer;
        while let Ok(d) = wrx.recv() {
            if w.write_all(&d).and_then(|_| w.flush()).is_err() { break }
        }
    });

    let sys = Arc::new(Mutex::new(System::new()));
    let mut tick = tokio::time::interval(std::time::Duration::from_secs(2));
    let (mut pending, mut last_busy) = (Vec::new(), false);
    let mut exited = false;

    loop {
        tokio::select! {
            out = orx.recv() => match out {
                Some(chunk) => {
                    pending.extend_from_slice(&chunk);
                    let text = drain_utf8(&mut pending);
                    if !text.is_empty() && tx.send(Message::Text(json!({ "type": "data", "data": text }).to_string())).await.is_err() { break }
                }
                None => { exited = true; break }
            },
            msg = rx.next() => match msg {
                Some(Ok(Message::Text(t))) => {
                    let Ok(m) = serde_json::from_str::<Value>(&t) else { continue };
                    match m.get("type").and_then(Value::as_str) {
                        Some("input") => if let Some(d) = m.get("data").and_then(Value::as_str) { let _ = wtx.send(d.as_bytes().to_vec()); },
                        Some("resize") => {
                            let n = |k: &str, lo: u64| m.get(k).and_then(Value::as_u64).unwrap_or(lo).clamp(lo, 1000) as u16;
                            let size = PtySize { cols: n("cols", 2), rows: n("rows", 1), pixel_width: 0, pixel_height: 0 };
                            if let Ok(mm) = master.lock() { let _ = mm.resize(size); }
                        }
                        _ => {}
                    }
                }
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                _ => {}
            },
            _ = tick.tick(), if pid.is_some() => {
                let (s, p) = (sys.clone(), pid.unwrap());
                let busy = tokio::task::spawn_blocking(move || has_foreground_child(&mut s.lock().unwrap_or_else(|e| e.into_inner()), p)).await.unwrap_or(false);
                if busy != last_busy {
                    last_busy = busy;
                    if tx.send(Message::Text(json!({ "type": "busy", "busy": busy }).to_string())).await.is_err() { break }
                }
            }
        }
    }

    if exited {
        let code = tokio::task::spawn_blocking(move || child.wait().map(|s| s.exit_code() as i64).unwrap_or(-1)).await.unwrap_or(-1);
        let _ = tx.send(Message::Text(json!({ "type": "exit", "code": code }).to_string())).await;
    } else {
        let _ = killer.kill(); // client left: never leave the shell behind
    }
    let _ = tx.close().await;
}
