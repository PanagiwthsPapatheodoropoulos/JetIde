//! Port of server/fs/workspaceWatch.ts. Windows / macOS: one native recursive watch. Linux (inotify = one watch per
//! directory): a budgeted tree of non-recursive watches. Debounced 600 ms; own writes are suppressed for 1.5 s.
use super::excludes;
use super::trust::norm_key;
use crate::security::abs_path_in;
use crate::state::lk;
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher as _};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::{Duration, Instant};

/// (path, type) with type = LSP FileChangeType: 1 created / 2 changed / 3 deleted
pub type Change = (PathBuf, u8);
type Sink = Box<dyn Fn(Vec<Change>, bool) + Send + Sync>;

const MAX_BATCH: usize = 1000;
const MAX_TOTAL: usize = 100_000;

fn max_watches() -> usize {
    static M: OnceLock<usize> = OnceLock::new();
    *M.get_or_init(|| {
        if cfg!(target_os = "linux") {
            std::fs::read_to_string("/proc/sys/fs/inotify/max_user_watches")
                .ok()
                .and_then(|s| s.trim().parse::<usize>().ok())
                .map(|n| (n / 8).clamp(300, 4000))
                .unwrap_or(600)
        } else {
            600
        }
    })
}

fn git_relevant(rel: &str) -> bool {
    let Some(r) = rel.strip_prefix(".git/") else { return false };
    r.starts_with("refs/")
        || ["HEAD", "index", "packed-refs", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "REBASE_HEAD", "ORIG_HEAD"]
            .iter()
            .any(|n| r.starts_with(n))
}

struct RootInner {
    root: PathBuf,
    watcher: Mutex<Option<RecommendedWatcher>>,
    dirs: Mutex<HashSet<PathBuf>>,
}

#[derive(Default)]
struct Pending {
    map: HashMap<PathBuf, u8>,
    repo: bool,
    scheduled: bool,
}

pub struct Watcher {
    roots: Mutex<Vec<(String, Arc<RootInner>)>>,
    own: Mutex<HashMap<String, Instant>>,
    pending: Mutex<Pending>,
    sink: OnceLock<Sink>,
}

fn attach(r: &RootInner, dir: &Path, recursive: bool) {
    {
        let mut d = lk(&r.dirs);
        if d.contains(dir) || d.len() >= max_watches() {
            return;
        }
        d.insert(dir.to_path_buf());
    }
    let ok = match lk(&r.watcher).as_mut() {
        Some(w) => w.watch(dir, if recursive { RecursiveMode::Recursive } else { RecursiveMode::NonRecursive }).is_ok(),
        None => false,
    };
    if !ok {
        lk(&r.dirs).remove(dir);
    }
}

/// every non-excluded folder (depth <= 8) until the budget is spent
fn attach_tree(r: &RootInner, dir: &Path, depth: u32) {
    if lk(&r.dirs).len() >= max_watches() {
        return;
    }
    attach(r, dir, false);
    if depth >= 8 {
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if e.file_type().map(|t| t.is_dir()).unwrap_or(false) && !name.starts_with('.') && !excludes::is_excluded_path(&name, Some(&r.root)) {
            attach_tree(r, &e.path(), depth + 1);
        }
    }
}

impl Watcher {
    pub fn new() -> Arc<Self> {
        Arc::new(Watcher { roots: Mutex::new(Vec::new()), own: Mutex::new(HashMap::new()), pending: Mutex::new(Pending::default()), sink: OnceLock::new() })
    }

    pub fn set_sink(&self, f: Sink) {
        let _ = self.sink.set(f);
    }

    /// call right before / after the IDE writes a file itself: the editor already knows about it
    pub fn note_own_write(&self, p: &Path) {
        let mut g = lk(&self.own);
        if g.len() > 500 {
            g.clear();
        }
        g.insert(norm_key(p), Instant::now());
    }

    /// Idempotent. Max 4 roots (multi-window): the oldest one is dropped.
    pub fn watch_root(self: &Arc<Self>, root_path: &Path) {
        let root = abs_path_in(None, root_path);
        let k = norm_key(&root);
        {
            let mut roots = lk(&self.roots);
            if let Some(i) = roots.iter().position(|(x, _)| *x == k) {
                let e = roots.remove(i);
                roots.push(e);
                return;
            }
            while roots.len() >= 4 {
                roots.remove(0);
            }
        }
        let inner = Arc::new(RootInner { root: root.clone(), watcher: Mutex::new(None), dirs: Mutex::new(HashSet::new()) });
        let (w, wi) = (Arc::downgrade(self), Arc::downgrade(&inner));
        let handler = move |res: notify::Result<Event>| {
            let (Ok(ev), Some(me), Some(r)) = (res, Weak::upgrade(&w), Weak::upgrade(&wi)) else { return };
            me.on_event(&r, ev);
        };
        match notify::recommended_watcher(handler) {
            Ok(w) => *lk(&inner.watcher) = Some(w),
            Err(_) => return,
        }
        lk(&self.roots).push((k, inner.clone()));
        if cfg!(target_os = "linux") {
            attach(&inner, &root, false);
            attach(&inner, &root.join(".git"), false);
            attach(&inner, &root.join(".git").join("refs").join("heads"), false);
            attach_tree(&inner, &root, 0);
        } else {
            attach(&inner, &root, true);
        }
    }

    /// Linux: a folder the user expands in the tree
    pub fn watch_directory(&self, dir: &Path) {
        if !cfg!(target_os = "linux") {
            return;
        }
        let abs = abs_path_in(None, dir);
        let roots: Vec<Arc<RootInner>> = lk(&self.roots).iter().map(|(_, r)| r.clone()).collect();
        for r in roots {
            if let Ok(rel) = abs.strip_prefix(&r.root) {
                if !excludes::is_excluded_path(&rel.to_string_lossy(), Some(&r.root)) {
                    attach(&r, &abs, false);
                }
            }
        }
    }

    fn on_event(self: &Arc<Self>, r: &Arc<RootInner>, ev: Event) {
        if matches!(ev.kind, EventKind::Access(_)) {
            return;
        }
        let rename = matches!(ev.kind, EventKind::Create(_) | EventKind::Remove(_) | EventKind::Modify(notify::event::ModifyKind::Name(_)));
        for p in &ev.paths {
            self.handle(r, p, rename);
        }
    }

    fn handle(self: &Arc<Self>, r: &Arc<RootInner>, abs: &Path, rename: bool) {
        let Ok(relp) = abs.strip_prefix(&r.root) else { return };
        let rel = relp.to_string_lossy().replace('\\', "/");
        if rel.is_empty() {
            return;
        }
        if abs.file_name().map_or(false, |n| n.to_string_lossy().starts_with(".jetide-tmp-")) {
            return; // our own atomic-write temp files
        }
        if rel == ".git" || rel.starts_with(".git/") {
            if git_relevant(&rel) {
                lk(&self.pending).repo = true;
                self.schedule();
            }
            return; // objects / logs churn is noise
        }
        if excludes::is_excluded_path(&rel, Some(&r.root)) {
            return;
        }
        if let Some(t) = lk(&self.own).get(&norm_key(abs)) {
            if t.elapsed() < Duration::from_millis(1500) {
                return;
            }
        }
        let exists = abs.exists();
        if cfg!(target_os = "linux") && rename && exists && abs.is_dir() {
            // a new folder must be watched too. Never call watch() from the notify callback thread (inotify would deadlock)
            let (r2, p2) = (r.clone(), abs.to_path_buf());
            std::thread::spawn(move || attach_tree(&r2, &p2, 0));
        }
        let t = if !exists { 3 } else if rename { 1 } else { 2 };
        lk(&self.pending).map.insert(abs.to_path_buf(), t);
        self.schedule();
    }

    fn schedule(self: &Arc<Self>) {
        {
            let mut p = lk(&self.pending);
            if p.scheduled {
                return;
            }
            p.scheduled = true;
        }
        let me = self.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(600));
            me.flush();
        });
    }

    fn flush(&self) {
        let (all, repo): (Vec<Change>, bool) = {
            let mut p = lk(&self.pending);
            p.scheduled = false;
            (std::mem::take(&mut p.map).into_iter().collect(), std::mem::take(&mut p.repo))
        };
        let Some(sink) = self.sink.get() else { return };
        if all.is_empty() {
            if repo {
                sink(Vec::new(), true);
            }
            return;
        }
        let capped = &all[..all.len().min(MAX_TOTAL)];
        for (i, chunk) in capped.chunks(MAX_BATCH).enumerate() {
            sink(chunk.to_vec(), repo && i == 0); // nothing is dropped
        }
        if all.len() > MAX_TOTAL {
            sink(Vec::new(), true); // too many to list: force a full refresh
        }
    }
}
