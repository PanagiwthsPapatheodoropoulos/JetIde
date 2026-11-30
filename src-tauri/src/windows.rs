use crate::state::{lk, Shared};
use serde_json::{json, Value};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;
use tauri::webview::PageLoadEvent;
use tauri::window::Color;
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_opener::OpenerExt;

/// Runs in every top-level page: window.open()/external links go through our whitelisted commands.
const INIT_JS: &str = r#"
(() => {
  if (window.top !== window || window.__JETIDE_INIT__) return;
  window.__JETIDE_INIT__ = true;
  const inv = (c, a) => { try { const i = window.__TAURI_INTERNALS__; return i && i.invoke(c, a).catch(() => {}); } catch (e) {} };
  window.open = function (url) {
    try {
      const u = new URL(url || 'about:blank', location.href);
      if (u.origin === location.origin) inv('window_new', { query: u.search });
      else if (/^https?:$/.test(u.protocol)) inv('open_external', { url: u.href });
    } catch (e) {}
    return null;
  };
  const onClick = (e) => {
    const a = e.target && e.target.closest && e.target.closest('a[href]');
    if (!a) return;
    try {
      const u = new URL(a.getAttribute('href'), location.href);
      if (u.origin !== location.origin && /^https?:$/.test(u.protocol)) { e.preventDefault(); inv('open_external', { url: u.href }); }
    } catch (err) {}
  };
  document.addEventListener('click', onClick, true);
  document.addEventListener('auxclick', onClick, true);
  document.addEventListener('contextmenu', (e) => {
    if (e.defaultPrevented) return;
    const t = e.target && e.target.closest ? e.target : null;
    if (t && t.closest('input, textarea, [contenteditable="true"], .select-text, pre, code')) return;
    e.preventDefault();
  });
})();
"#;

pub fn open_external(app: &AppHandle, url: &str) {
    if url.len() > 2000 {
        return;
    }
    if Url::parse(url).map(|u| matches!(u.scheme(), "http" | "https")).unwrap_or(false) {
        let _ = app.opener().open_url(url, None::<&str>);
    }
}

/// The caller must be a window currently showing one of OUR origins (Electron: `fromIDE`).
pub fn from_ide(sh: &Shared, w: &WebviewWindow) -> bool {
    w.url()
        .map(|u| lk(&sh.targets).contains_key(&u.origin().ascii_serialization()))
        .unwrap_or(false)
}

pub fn is_remote_window(sh: &Shared, w: &WebviewWindow) -> bool {
    let origin = lk(&sh.window_target).get(w.label()).cloned();
    origin.and_then(|o| lk(&sh.targets).get(&o).map(|t| t.remote)).unwrap_or(false)
}

/// Rust -> renderer without granting `core:event` to the page: a DOM CustomEvent.
pub fn emit_native(w: &WebviewWindow, detail: Value) -> tauri::Result<()> {
    w.eval(format!(
        "window.dispatchEvent(new CustomEvent('jetide:native',{{detail:{detail}}}))"
    ))
}

/// True when at least a 200x100 area of the window is on some monitor.
pub fn ensure_on_screen(w: &WebviewWindow) {
    let (Ok(pos), Ok(size), Ok(mons)) = (w.outer_position(), w.outer_size(), w.available_monitors()) else { return };
    if mons.is_empty() {
        return;
    }
    let (x0, y0) = (pos.x as i64, pos.y as i64);
    let (x1, y1) = (x0 + size.width as i64, y0 + size.height as i64);
    let visible = mons.iter().any(|m| {
        let (p, s) = (m.position(), m.size());
        let (mx0, my0) = (p.x as i64, p.y as i64);
        let (mx1, my1) = (mx0 + s.width as i64, my0 + s.height as i64);
        (x1.min(mx1) - x0.max(mx0)) >= 200 && (y1.min(my1) - y0.max(my0)) >= 100
    });
    if !visible {
        let _ = w.center(); // saved position belonged to a monitor that is gone / a minimized -32000 position
    }
}

/// Reliable "bring to front" for a window that is hidden, minimized, off-screen or behind others.
pub fn bring_to_front(w: &WebviewWindow) {
    if w.is_minimized().unwrap_or(false) {
        let _ = w.unminimize();
    }
    ensure_on_screen(w);
    let _ = w.show();
    // Windows' foreground lock refuses set_focus from a background process: the TOPMOST toggle gets around it
    let _ = w.set_always_on_top(true);
    let _ = w.set_focus();
    let _ = w.set_always_on_top(false);
}

pub fn create_window(app: &AppHandle, sh: &Arc<Shared>, params: &[(&str, &str)], origin: &str) -> Result<(), String> {
    let target = lk(&sh.targets).get(origin).cloned().ok_or_else(|| format!("unknown origin {origin}"))?;
    let mut url = Url::parse(origin).map_err(|e| e.to_string())?;
    url.set_path("/");
    // packaged / remote backends are strict: the first navigation proves itself with the token and gets a cookie (see server/hostBridge.ts)
    let strict = target.remote || sh.dev().is_none();
    {
        let mut q = url.query_pairs_mut();
        if strict {
            q.append_pair("boot", &target.token);
        }
        for (k, v) in params {
            q.append_pair(k, v);
        }
    }

    let n = sh.win_seq.fetch_add(1, Ordering::SeqCst);
    let label = if n == 0 { "main".to_string() } else { format!("w{n}") };

    let nav_origin = origin.to_string();
    let app_nav = app.clone();
    let sh_load = sh.clone();
    let label_load = label.clone();

    let builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(url.clone()))
        .title("JetIDE")
        .inner_size(1440.0, 900.0)
        .min_inner_size(900.0, 600.0)
        .center()
        .decorations(false)
        .visible(true)
        .background_color(Color(30, 31, 34, 255))
        .initialization_script(INIT_JS)
        // lock navigation: the only page this window may show is the IDE itself
        .on_navigation(move |u| {
            if u.origin().ascii_serialization() == nav_origin || u.scheme() == "about" {
                true
            } else {
                open_external(&app_nav, u.as_str());
                false
            }
        })
        .on_page_load(move |w, payload| {
            crate::backend::log(&format!("on_page_load: label={} event={:?}", label_load, payload.event()));
            if matches!(payload.event(), PageLoadEvent::Finished) {
                let o = payload.url().origin().ascii_serialization();
                if lk(&sh_load.targets).contains_key(&o) {
                    lk(&sh_load.loaded).insert(label_load.clone());
                }
                ensure_on_screen(&w); // the window-state plugin restores its position asynchronously
                let _ = w.show();
            }
        });

    let win = builder.build().map_err(|e| {
        crate::backend::log(&format!("builder.build failed: {e}"));
        e.to_string()
    })?;
    crate::backend::log(&format!("create_window: window built successfully"));
    sh.had_window.store(true, Ordering::SeqCst);
    ensure_on_screen(&win);
    lk(&sh.window_target).insert(label.clone(), origin.to_string());

    #[cfg(not(target_os = "macos"))]
    let _ = win.remove_menu();
    #[cfg(any(debug_assertions, feature = "devtools"))]
    if sh.devtools.load(Ordering::SeqCst) {
        win.open_devtools();
    }

    let (app2, sh2, label2) = (app.clone(), sh.clone(), label.clone());
    win.on_window_event(move |ev| {
        match ev {
        WindowEvent::CloseRequested { api, .. } => {
            // the renderer owns the unsaved-changes decision; let the window close freely when it cannot answer
            if sh2.quitting.load(Ordering::SeqCst) || !lk(&sh2.loaded).contains(&label2) {
                return;
            }
            api.prevent_close();
            if lk(&sh2.closing).contains_key(&label2) {
                return; // a handshake is already running
            }
            let generation = sh2.close_seq.fetch_add(1, Ordering::SeqCst) + 1;
            lk(&sh2.closing).insert(label2.clone(), generation);
            let delivered = app2
                .get_webview_window(&label2)
                .map(|w| emit_native(&w, json!({ "type": "request-close" })).is_ok())
                .unwrap_or(false);
            let (app3, sh3, label3) = (app2.clone(), sh2.clone(), label2.clone());
            std::thread::spawn(move || {
                if delivered {
                    std::thread::sleep(Duration::from_secs(2));
                }
                let expired = {
                    let mut c = lk(&sh3.closing);
                    if c.get(&label3) == Some(&generation) {
                        c.remove(&label3);
                        true
                    } else {
                        false
                    }
                };
                if expired {
                    if let Some(w) = app3.get_webview_window(&label3) {
                        let _ = w.destroy();
                    }
                }
            });
        }
        WindowEvent::Destroyed => {
            lk(&sh2.loaded).remove(&label2);
            lk(&sh2.closing).remove(&label2);
            let origin = lk(&sh2.window_target).remove(&label2);
            if let Some(o) = origin {
                let still_used = lk(&sh2.window_target).values().any(|x| *x == o);
                let t = lk(&sh2.targets).get(&o).cloned();
                if let Some(t) = t {
                    if t.remote && !still_used {
                        // last window of a remote host: drop the tunnel
                        lk(&sh2.targets).remove(&o);
                        crate::backend::send(&sh2, &json!({ "type": "remote-closed", "port": t.port }));
                    }
                }
            }
        }
        _ => {}
        }
    });

    Ok(())
}
