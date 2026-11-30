use crate::state::{lk, Shared, Target};
use crate::{security, windows};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Url};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

pub struct Config {
    pub mark: String,
    pub node: PathBuf,
    pub entry: PathBuf,
    pub cwd: PathBuf,
    /// internal loopback port of the legacy Node backend (the public port belongs to the Rust server)
    pub port: u16,
    pub secret_key: String,
    pub extra_env: Vec<(String, String)>,
}

pub fn log(msg: &str) {
    let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) else { return };
    let dir = Path::new(&home).join(".jetide").join("logs");
    let _ = std::fs::create_dir_all(&dir);
    let log_file = dir.join("backend-startup.log");
    if std::fs::metadata(&log_file).map(|m| m.len() > 1_048_576).unwrap_or(false) {
        let _ = std::fs::rename(&log_file, dir.join("backend-startup.log.1"));
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(log_file) {
        let _ = writeln!(f, "[tauri] {}", msg);
    }
}

pub fn fatal(app: &AppHandle, msg: &str) {
    log(&format!("FATAL DIALOG SHOWN: {}", msg));
    app.dialog().message(msg).title("JetIDE").kind(MessageDialogKind::Error).blocking_show();
}

// ------------------------------------------------------------------ helpers
/// OS-assigned free loopback port (for the internal legacy backend).
pub fn ephemeral_port() -> u16 {
    TcpListener::bind(("127.0.0.1", 0)).ok().and_then(|l| l.local_addr().ok()).map(|a| a.port()).unwrap_or(0)
}

pub fn free_port(preferred: u16) -> u16 {
    if TcpListener::bind(("127.0.0.1", preferred)).is_ok() {
        return preferred;
    }
    TcpListener::bind(("127.0.0.1", 0))
        .ok()
        .and_then(|l| l.local_addr().ok())
        .map(|a| a.port())
        .unwrap_or(preferred)
}

pub fn backend_up(host: &str, port: u16) -> bool {
    let Ok(addrs) = (host, port).to_socket_addrs() else { return false };
    for addr in addrs {
        let Ok(mut s) = TcpStream::connect_timeout(&addr, Duration::from_millis(1500)) else { continue };
        let _ = s.set_read_timeout(Some(Duration::from_millis(1500)));
        let _ = s.set_write_timeout(Some(Duration::from_millis(1500)));
        let req = format!("GET /api/health HTTP/1.1\r\nHost: {host}:{port}\r\nConnection: close\r\n\r\n");
        if s.write_all(req.as_bytes()).is_err() {
            continue;
        }
        let mut buf = [0u8; 32];
        let n = s.read(&mut buf).unwrap_or(0);
        if buf[..n].starts_with(b"HTTP/1.1 200") || buf[..n].starts_with(b"HTTP/1.0 200") {
            return true;
        }
    }
    false
}

pub fn wait_until_up(host: &str, port: u16, max: Duration) -> bool {
    let end = Instant::now() + max;
    log(&format!("wait_until_up: polling http://{host}:{port}/api/health for up to {}s", max.as_secs()));
    let mut attempts = 0;
    while Instant::now() < end {
        attempts += 1;
        if backend_up(host, port) {
            log(&format!("wait_until_up: succeeded after {attempts} attempts!"));
            return true;
        }
        std::thread::sleep(Duration::from_millis(300));
    }
    log(&format!("wait_until_up: timed out after {attempts} attempts ({:?})", max));
    false
}

/// bundled sidecar next to the executable, else fallback locations, else `node` from PATH
pub fn find_node() -> PathBuf {
    let name = if cfg!(windows) { "node.exe" } else { "node" };
    let mut candidates = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join(name));
            candidates.push(dir.join("JetIDE").join("src-tauri").join("target").join("release").join(name));
            candidates.push(dir.join("JetIDE").join("src-tauri").join("binaries").join("node-x86_64-pc-windows-msvc.exe"));
            if let Some(target) = dir.parent() {
                if let Some(src_tauri) = target.parent() {
                    candidates.push(src_tauri.join("binaries").join("node-x86_64-pc-windows-msvc.exe"));
                }
            }
        }
    }
    #[cfg(windows)]
    candidates.push(PathBuf::from(r"C:\Program Files\nodejs\node.exe"));

    for c in candidates {
        if c.is_file() {
            return c;
        }
    }
    PathBuf::from("node")
}

pub fn kill_tree(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(0x0800_0000)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(unix)]
    unsafe {
        // the backend runs in its own process group: this takes language servers and PTYs with it
        libc::kill(-(pid as i32), libc::SIGKILL);
        libc::kill(pid as i32, libc::SIGKILL);
    }
}

/// macOS / Linux GUI launches have a minimal PATH: ask the login shell (same trick as the Electron build). Max 4 s.
#[cfg(unix)]
pub fn login_shell_env() -> Vec<(String, String)> {
    if std::env::var_os("TERM").is_some() {
        return vec![];
    }
    let shell = match std::env::var("SHELL") {
        Ok(s) if !s.is_empty() => s,
        _ => return vec![],
    };
    let Ok(child) = Command::new(&shell)
        .args(["-ilc", "env"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    else {
        return vec![];
    };
    let pid = child.id();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(child.wait_with_output());
    });
    let out = match rx.recv_timeout(Duration::from_secs(4)) {
        Ok(Ok(o)) => o,
        _ => {
            kill_tree(pid);
            return vec![];
        }
    };
    let mut env = Vec::new();
    for line in String::from_utf8_lossy(&out.stdout).lines() {
        let Some((k, v)) = line.split_once('=') else { continue };
        let valid = !k.is_empty()
            && k.chars().next().map_or(false, |c| c.is_ascii_alphabetic() || c == '_')
            && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
        if valid && (k == "PATH" || std::env::var_os(k).is_none()) {
            env.push((k.to_string(), v.to_string()));
        }
    }
    env
}
#[cfg(not(unix))]
pub fn login_shell_env() -> Vec<(String, String)> {
    vec![]
}

// ------------------------------------------------------------------ protocol (replaces Node IPC)
pub fn send(sh: &Shared, msg: &Value) {
    let mut b = lk(&sh.backend);
    if let Some(stdin) = b.stdin.as_mut() {
        let line = format!("{msg}\n");
        if stdin.write_all(line.as_bytes()).is_err() || stdin.flush().is_err() {
            b.stdin = None;
        }
    }
}

pub fn confirm_grant(app: &AppHandle, sh: &Shared, path: &str) -> bool {
    let p = security::resolve_path(Path::new(path));
    if security::is_approved(sh, &p) {
        return true;
    }
    app.dialog()
        .message(format!("Give JetIDE access to this location?\n\n{}", p.display()))
        .title("JetIDE")
        .kind(MessageDialogKind::Info)
        .buttons(MessageDialogButtons::OkCancelCustom("Allow".into(), "Deny".into()))
        .blocking_show()
}

fn open_remote(app: &AppHandle, sh: &Arc<Shared>, v: &Value) {
    let Some(u) = v.get("url").and_then(Value::as_str).and_then(|s| Url::parse(s).ok()) else { return };
    let token = v.get("token").and_then(Value::as_str).unwrap_or("");
    // only loopback tunnels with a token, and NEVER the local origin (a rogue message must not replace its token)
    if u.scheme() != "http" || u.host_str() != Some("127.0.0.1") || u.port().is_none() || token.len() < 16 {
        return;
    }
    let origin = u.origin().ascii_serialization();
    if origin == *lk(&sh.local_origin) {
        return;
    }
    let port = v.get("port").and_then(Value::as_u64).and_then(|p| u16::try_from(p).ok());
    lk(&sh.targets).insert(origin.clone(), Target { token: token.to_string(), remote: true, port });
    let _ = windows::create_window(app, sh, &[("newwin", "1")], &origin);
}

fn handle_message(app: &AppHandle, sh: &Arc<Shared>, raw: &str) {
    let Ok(v) = serde_json::from_str::<Value>(raw) else { return };
    match v.get("type").and_then(Value::as_str) {
        Some("open-remote") => open_remote(app, sh, &v),
        Some("trust-sync") => {
            if let (Some(op), Some(p)) = (v.get("op").and_then(Value::as_str), v.get("path").and_then(Value::as_str)) {
                if p.len() <= 20_000 {
                    if op == "own-write" {
                        sh.watch.note_own_write(Path::new(p)); // Node wrote this file itself: the editor already knows
                    } else {
                        sh.trust.apply_sync(op, p); // active / known / grant / revoke / opened / allow / excludes
                    }
                }
            }
        }
        Some("confirm-grant") => {
            let (Some(id), Some(path)) = (v.get("id").and_then(Value::as_str), v.get("path").and_then(Value::as_str)) else { return };
            if path.len() > 4096 {
                return;
            }
            let (app, sh, id, path) = (app.clone(), sh.clone(), id.to_string(), path.to_string());
            std::thread::spawn(move || {
                let ok = confirm_grant(&app, &sh, &path);
                send(&sh, &json!({ "type": "grant-result", "id": id, "ok": ok }));
            });
        }
        _ => {}
    }
}

fn read_stdout(app: AppHandle, sh: Arc<Shared>, out: impl Read, mark: String) {
    let mut r = BufReader::new(out);
    let mut buf = Vec::new();
    loop {
        buf.clear();
        match r.read_until(b'\n', &mut buf) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        let text = String::from_utf8_lossy(&buf);
        let line = text.trim_end();
        if let Some(i) = line.find(mark.as_str()) {
            if i > 0 {
                println!("{}", &line[..i]);
            }
            // protocol messages can carry tokens: never log them
            handle_message(&app, &sh, &line[i + mark.len()..]);
        } else {
            log(&format!("stdout: {line}"));
            println!("{line}");
        }
    }
}

// ------------------------------------------------------------------ supervisor
fn spawn_child(cfg: &Config, sh: &Shared) -> std::io::Result<std::process::Child> {
    let mut cmd = Command::new(&cfg.node);
    cmd.arg(&cfg.entry)
        .current_dir(&cfg.cwd)
        .envs(cfg.extra_env.iter().map(|(k, v)| (k, v)))
        .env("JETIDE_PORT", cfg.port.to_string())
        .env("JETIDE_TOKEN", &sh.session_token) // same token: the Rust proxy injects it as X-JetIDE-Token
        .env("JETIDE_STRICT_TOKEN", "1")
        .env("JETIDE_SECRET_KEY", &cfg.secret_key)
        .env("JETIDE_INTERNAL_KEY", &sh.internal_key)
        .env("JETIDE_HOST_STDIO", "1")
        .env("JETIDE_HOST_MARK", &cfg.mark)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    cmd.spawn()
}

pub fn supervise(app: AppHandle, sh: Arc<Shared>, cfg: Config) {
    let _ = std::thread::Builder::new().name("jetide-backend".into()).spawn(move || {
        let mut crashes: Vec<Instant> = Vec::new();
        log(&format!("supervise starting legacy backend: node={:?}, entry={:?}, cwd={:?}, internal port={}", cfg.node, cfg.entry, cfg.cwd, cfg.port));
        loop {
            if sh.quitting.load(Ordering::SeqCst) {
                log("supervise: quitting");
                return;
            }
            let mut child = match spawn_child(&cfg, &sh) {
                Ok(c) => {
                    log(&format!("spawn_child succeeded, pid={}", c.id()));
                    c
                }
                Err(e) => {
                    log(&format!("spawn_child failed: {e}"));
                    fatal(&app, &format!("Could not start the background service: {e}"));
                    app.exit(1);
                    return;
                }
            };
            let (stdout, stderr, stdin) = (child.stdout.take(), child.stderr.take(), child.stdin.take());
            {
                let mut b = lk(&sh.backend);
                b.stdin = stdin;
                b.child = Some(child);
            }
            if let Some(o) = stdout {
                let (a, s, m) = (app.clone(), sh.clone(), cfg.mark.clone());
                std::thread::spawn(move || read_stdout(a, s, o, m));
            }
            if let Some(e) = stderr {
                std::thread::spawn(move || {
                    for l in BufReader::new(e).lines().map_while(Result::ok) {
                        log(&format!("stderr: {l}"));
                        eprintln!("{l}");
                    }
                });
            }
            let success = loop {
                std::thread::sleep(Duration::from_millis(200));
                let mut b = lk(&sh.backend);
                match b.child.as_mut().map(|c| c.try_wait()) {
                    Some(Ok(None)) => {}
                    Some(Ok(Some(st))) => {
                        log(&format!("child exited with status: {st:?}"));
                        b.child = None;
                        b.stdin = None;
                        break st.success();
                    }
                    _ => {
                        log("child try_wait returned error or None child");
                        b.child = None;
                        b.stdin = None;
                        break false;
                    }
                }
            };
            if sh.quitting.load(Ordering::SeqCst) || success {
                log(&format!("supervise loop ended: quitting={} success={}", sh.quitting.load(Ordering::SeqCst), success));
                return; // quitting, or exit code 0 = intentional
            }
            let now = Instant::now();
            crashes.retain(|t| now.duration_since(*t) < Duration::from_secs(60));
            crashes.push(now);
            if crashes.len() > 5 {
                log("supervise: exceeded 5 crashes in 60s, showing fatal");
                fatal(&app, "The background service keeps crashing. See ~/.jetide/logs/backend.log");
                app.exit(1);
                return;
            }
            std::thread::sleep(Duration::from_secs(1)); // the renderer's fetch watchdog reconnects by itself
        }
    });
}

/// graceful: let the backend stop its language servers first, then kill the whole tree
pub fn stop(sh: &Arc<Shared>) {
    send(sh, &json!({ "type": "shutdown" }));
    let end = Instant::now() + Duration::from_secs(3);
    while Instant::now() < end {
        if lk(&sh.backend).child.is_none() {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    kill_now(sh);
}

pub fn kill_now(sh: &Shared) {
    let mut b = lk(&sh.backend);
    if let Some(c) = b.child.as_mut() {
        kill_tree(c.id());
        let _ = c.kill();
    }
    b.stdin = None;
}
