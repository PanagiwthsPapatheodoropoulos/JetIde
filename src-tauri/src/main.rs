#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod backend;
mod commands;
mod server;
mod security;
mod state;
mod targets;
mod windows;

use state::{lk, Shared, Target};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Manager, RunEvent, Url};
use std::path::PathBuf;
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_window_state::{Builder as WindowState, StateFlags};

fn candidate_roots(app: &AppHandle) -> Vec<PathBuf> {
    let mut c = Vec::new();
    if let Ok(res) = app.path().resource_dir() {
        let simp = dunce::simplified(&res).to_path_buf();
        c.push(simp.join("app"));
        c.push(simp.join("resources").join("app"));
        c.push(simp.clone());
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            c.push(exe_dir.join("app"));
            c.push(exe_dir.join("resources").join("app"));
            c.push(exe_dir.join("JetIDE").join("src-tauri").join("resources").join("app"));
            c.push(exe_dir.join("JetIDE").join("src-tauri").join("target").join("release").join("app"));
            if let Some(src_tauri) = exe_dir.parent().and_then(|t| t.parent()) {
                c.push(src_tauri.join("resources").join("app"));
                if let Some(repo) = src_tauri.parent() {
                    c.push(repo.to_path_buf());
                }
            }
        }
    }
    c
}

/// Legacy Node backend root (contains dist-server/index.js). None = pure Rust mode.
fn resolve_app_root(app: &AppHandle) -> Option<PathBuf> {
    candidate_roots(app)
        .into_iter()
        .find(|r| r.join("dist-server").join("index.js").is_file() || r.join("dist-server").join("index.mjs").is_file())
}

/// Built UI (contains index.html), independent of the legacy backend.
fn resolve_static_dir(app: &AppHandle) -> Option<PathBuf> {
    candidate_roots(app).into_iter().flat_map(|r| [r.join("dist"), r.join("..").join("dist")]).find(|d| d.join("index.html").is_file())
}

fn start_backend(app: &AppHandle, sh: &Arc<Shared>, port: u16) -> Result<(), String> {
    backend::log(&format!("start_backend: public port {port}"));
    let static_dir = resolve_static_dir(app).ok_or("dist/index.html not found - run `npm run tauri:build`.")?;

    // 1. legacy Node services (LSP, git, run, db ...) on an internal port, only if shipped
    let legacy_port = match resolve_app_root(app) {
        Some(root) => {
            let entry = ["index.js", "index.mjs"].iter().map(|f| root.join("dist-server").join(f)).find(|p| p.exists()).ok_or("dist-server entry missing")?;
            let lp = backend::ephemeral_port();
            backend::supervise(app.clone(), sh.clone(), backend::Config {
                node: backend::find_node(),
                entry,
                cwd: root,
                port: lp,
                secret_key: security::load_master_key(),
                mark: format!("@@JETIDE-{}@@", security::random_hex(8)),
                extra_env: backend::login_shell_env(),
            });
            if !backend::wait_until_up("127.0.0.1", lp, Duration::from_secs(30)) {
                return Err("The legacy service layer did not start.\nSee ~/.jetide/logs/backend.log".into());
            }
            Some(lp)
        }
        None => {
            backend::log("no dist-server found: running pure-Rust endpoints only");
            None
        }
    };

    // 2. the public Rust server
    let http = reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).build().map_err(|e| e.to_string())?;
    let node = server::node::NodeLink { http: http.clone(), port: legacy_port, token: sh.session_token.clone(), key: sh.internal_key.clone() };
    server::attach_watch_sink(sh, &node);
    let ctx = Arc::new(server::Ctx {
        token: sh.session_token.clone(),
        legacy_port,
        static_dir,
        http,
        node,
        store: server::store::Store::load(),
        trust: sh.trust.clone(),
        watch: sh.watch.clone(),
        locks: server::fileio::PathLocks::default(),
        shared: sh.clone(),
        app: app.clone(),
    });
    server::spawn(ctx, port)
}

fn boot(app: AppHandle, sh: Arc<Shared>) {
    let _ = std::thread::Builder::new().name("jetide-boot".into()).spawn(move || {
        let dev = sh.dev().cloned();
        let (origin, host, port) = match &dev {
            Some(u) => (
                u.origin().ascii_serialization(),
                u.host_str().unwrap_or("127.0.0.1").to_string(),
                u.port_or_known_default().unwrap_or(5173),
            ),
            None => {
                let preferred = std::env::var("JETIDE_PORT").ok().and_then(|s| s.parse().ok()).unwrap_or(5174u16);
                let p = backend::free_port(preferred);
                (format!("http://127.0.0.1:{p}"), "127.0.0.1".to_string(), p)
            }
        };
        *lk(&sh.local_origin) = origin.clone();
        lk(&sh.targets).insert(origin.clone(), Target { token: sh.session_token.clone(), remote: false, port: None });

        if dev.is_none() {
            if let Err(e) = start_backend(&app, &sh, port) {
                backend::fatal(&app, &e);
                app.exit(1);
                return;
            }
        }
        if !backend::wait_until_up(&host, port, Duration::from_secs(30)) {
            backend::fatal(&app, "The JetIDE backend did not start.\nSee ~/.jetide/logs/backend.log");
            app.exit(1);
            return;
        }
        sh.ready.store(true, Ordering::SeqCst);

        let mut opened = false;
        for t in std::mem::take(&mut *lk(&sh.pending)) {
            targets::open_requested(&app, &sh, t);
            opened = true;
        }
        if !opened {
            if let Some(t) = std::env::args().skip(1).filter(|a| !targets::is_protocol_arg(a)).find_map(|a| targets::parse_target(&a, None)) {
                targets::open_requested(&app, &sh, t);
                opened = true;
            }
        }
        if !opened {
            if let Err(e) = windows::create_window(&app, &sh, &[], &origin) {
                backend::fatal(&app, &format!("Cannot create the window: {e}"));
                app.exit(1);
            }
        }
    });
}

fn main() {
    backend::log(&format!(
        "launch: exe={:?} argv={:?} cwd={:?}",
        std::env::current_exe().ok(),
        std::env::args().collect::<Vec<_>>(),
        std::env::current_dir().ok()
    ));
    let sh = Arc::new(Shared::new(security::random_hex(32))); // per launch, memory only
    let sh_setup = sh.clone();
    let sh_single = sh.clone();
    let sh_run = sh.clone();

    let app = tauri::Builder::default()
        // must be the first plugin
        .plugin(tauri_plugin_single_instance::init(move |app, argv, cwd| {
            targets::on_second_instance(app, &sh_single, argv, cwd);
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(
            WindowState::default()
                .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED)
                .build(),
        )
        .manage(sh.clone())
        .invoke_handler(tauri::generate_handler![
            commands::window_minimize,
            commands::window_maximize,
            commands::window_close,
            commands::window_new,
            commands::window_set_title,
            commands::window_close_ack,
            commands::window_confirm_close,
            commands::window_start_drag,
            commands::dialog_open_directory,
            commands::dialog_open_file,
            commands::open_external,
        ])
        .setup(move |app| {
            let dev_url = std::env::var("JETIDE_DEV_URL")
                .ok()
                .and_then(|s| s.parse::<Url>().ok())
                .or_else(|| {
                    if std::env::var("JETIDE_DEV").as_deref() == Ok("1") {
                        app.config().build.dev_url.clone()
                    } else {
                        None
                    }
                });
            let _ = sh_setup.dev_url.set(dev_url);
            sh_setup.devtools.store(tauri::is_dev() || std::env::var("JETIDE_DEVTOOLS").as_deref() == Ok("1"), Ordering::SeqCst);

            #[cfg(any(windows, target_os = "linux"))]
            let _ = app.deep_link().register_all();
            {
                let (a, s) = (app.handle().clone(), sh_setup.clone());
                app.deep_link().on_open_url(move |event| {
                    for u in event.urls() {
                        if targets::is_protocol_arg(u.as_str()) {
                            if let Some(t) = targets::parse_target(u.as_str(), None) {
                                targets::dispatch(&a, &s, t);
                            }
                        }
                    }
                });
            }
            boot(app.handle().clone(), sh_setup.clone());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building JetIDE");

    app.run(move |app, event| {
        match event {
        RunEvent::ExitRequested { api, code, .. } => {
            backend::log(&format!("ExitRequested: code={:?}, windows={}", code, app.webview_windows().len()));
            // Only IMPLICIT exits (code == None: "last window closed" / "no window yet") may be vetoed.
            // An explicit app.exit(n) (fatal startup error, graceful shutdown) must always go through,
            // otherwise a zombie process keeps the single-instance lock and later launches do nothing.
            if code.is_none() {
                if !sh_run.ready.load(Ordering::SeqCst) || !sh_run.had_window.load(Ordering::SeqCst) {
                    api.prevent_exit(); // still booting
                    return;
                }
                if !app.webview_windows().is_empty() || cfg!(target_os = "macos") {
                    api.prevent_exit();
                    return;
                }
            }
            if !sh_run.quitting.swap(true, Ordering::SeqCst) {
                api.prevent_exit();
                let exit_code = code.unwrap_or(0);
                let (app, sh) = (app.clone(), sh_run.clone());
                std::thread::spawn(move || {
                    backend::stop(&sh); // graceful: language servers first
                    app.exit(exit_code);
                });
            }
        }
        RunEvent::Exit => backend::kill_now(&sh_run),
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { has_visible_windows, .. } => {
            if !has_visible_windows && sh_run.ready.load(Ordering::SeqCst) {
                let (app, sh) = (app.clone(), sh_run.clone());
                std::thread::spawn(move || {
                    let origin = lk(&sh.local_origin).clone();
                    let _ = windows::create_window(&app, &sh, &[], &origin);
                });
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Opened { urls } => {
            for u in urls.iter().filter(|u| u.scheme() == "file") {
                if let Ok(p) = u.to_file_path() {
                    if let Some(t) = targets::parse_target(&p.to_string_lossy(), None) {
                        targets::dispatch(app, &sh_run, t);
                    }
                }
            }
        }
        _ => {}
        }
    });
}
