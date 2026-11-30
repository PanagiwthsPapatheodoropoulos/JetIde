use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::process::{Child, ChildStdin};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use tauri::Url;

use crate::targets::Requested;

/// Poison-tolerant lock: a panicking thread must never wedge the whole shell.
pub fn lk<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

#[derive(Clone)]
pub struct Target {
    pub token: String,
    pub remote: bool,
    pub port: Option<u16>,
}

#[derive(Default)]
pub struct Backend {
    pub child: Option<Child>,
    pub stdin: Option<ChildStdin>,
}

pub struct Shared {
    pub session_token: String,
    pub dev_url: OnceLock<Option<Url>>,
    pub devtools: AtomicBool,
    pub local_origin: Mutex<String>,
    /// every UI origin a window may show (local backend + SSH-tunnelled remotes)
    pub targets: Mutex<HashMap<String, Target>>,
    pub window_target: Mutex<HashMap<String, String>>,
    pub loaded: Mutex<HashSet<String>>,
    pub closing: Mutex<HashMap<String, u64>>,
    /// canonical paths the user picked in a NATIVE dialog
    pub approved: Mutex<HashSet<PathBuf>>,
    pub backend: Mutex<Backend>,
    pub quitting: AtomicBool,
    pub ready: AtomicBool,
    /// true once the first window was built (distinguishes "still starting" from "last window closed")
    pub had_window: AtomicBool,
    pub pending: Mutex<Vec<Requested>>,
    pub win_seq: AtomicU32,
    pub close_seq: AtomicU64,
    /// shared with the Rust server; kept in sync with the legacy Node layer until that layer is gone
    pub trust: Arc<crate::server::trust::Trust>,
    /// per-launch secret of the Rust -> Node internal endpoints
    pub internal_key: String,
    /// native workspace watcher (own writes announced by Node arrive through `trust-sync` op "own-write")
    pub watch: Arc<crate::server::watch::Watcher>,
}

impl Shared {
    pub fn new(session_token: String) -> Self {
        Shared {
            session_token,
            dev_url: OnceLock::new(),
            devtools: AtomicBool::new(false),
            local_origin: Mutex::new(String::new()),
            targets: Mutex::new(HashMap::new()),
            window_target: Mutex::new(HashMap::new()),
            loaded: Mutex::new(HashSet::new()),
            closing: Mutex::new(HashMap::new()),
            approved: Mutex::new(HashSet::new()),
            backend: Mutex::new(Backend::default()),
            quitting: AtomicBool::new(false),
            ready: AtomicBool::new(false),
            had_window: AtomicBool::new(false),
            pending: Mutex::new(Vec::new()),
            win_seq: AtomicU32::new(0),
            close_seq: AtomicU64::new(0),
            trust: Arc::new(crate::server::trust::Trust::load()),
            internal_key: crate::security::random_hex(16),
            watch: crate::server::watch::Watcher::new(),
        }
    }

    pub fn dev(&self) -> Option<&Url> {
        self.dev_url.get().and_then(|o| o.as_ref())
    }
}
