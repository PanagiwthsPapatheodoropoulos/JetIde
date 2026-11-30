//! Port of server/fs/localHistory.ts. Same on-disk format, so the Node mutation routes and this module share one store.
use super::fileio::{read_text_file, PathLocks};
use super::home;
use crate::security::abs_path_in;
use serde_json::{json, Value};
use sha1::{Digest, Sha1};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_PER_FILE: usize = 100;
const MAX_AGE_MS: u64 = 30 * 86_400_000;
const LABEL_AGE_MS: u64 = 180 * 86_400_000;
const MIN_GAP_MS: u64 = 20_000; // autosave bursts collapse into one revision

pub struct Snap {
    pub id: String,
    pub ts: u64,
    pub size: u64,
    pub label: Option<String>,
}
impl Snap {
    pub fn json(&self) -> Value {
        let mut m = json!({ "id": self.id, "ts": self.ts, "size": self.size });
        if let Some(l) = &self.label {
            m["label"] = json!(l);
        }
        m
    }
}

fn root() -> PathBuf {
    home().join(".jetide").join("history")
}
fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}
fn quota() -> i64 {
    (std::env::var("JETIDE_HISTORY_MB").ok().and_then(|s| s.parse::<i64>().ok()).filter(|n| *n > 0).unwrap_or(512)) * 1024 * 1024
}
pub fn valid_id(id: &str) -> bool {
    (10..=16).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit())
}
fn snap_id(name: &str) -> Option<&str> {
    name.strip_suffix(".snap").filter(|id| valid_id(id))
}

fn dir_of(file: &Path) -> PathBuf {
    let mut p = abs_path_in(None, file).to_string_lossy().replace('\\', "/");
    if cfg!(any(windows, target_os = "macos")) {
        p = p.to_lowercase();
    }
    let h = Sha1::digest(p.as_bytes());
    root().join(h.iter().take(12).map(|b| format!("{b:02x}")).collect::<String>())
}

fn locks() -> &'static PathLocks {
    static L: OnceLock<PathLocks> = OnceLock::new();
    L.get_or_init(PathLocks::default)
}

async fn entries(dir: &Path) -> Vec<Snap> {
    let Ok(mut rd) = tokio::fs::read_dir(dir).await else { return Vec::new() };
    let mut names: Vec<String> = Vec::new();
    while let Ok(Some(e)) = rd.next_entry().await {
        names.push(e.file_name().to_string_lossy().into_owned());
    }
    let present: HashSet<&str> = names.iter().map(String::as_str).collect();
    let mut out = Vec::new();
    for n in &names {
        let Some(id) = snap_id(n) else { continue };
        let Ok(md) = tokio::fs::metadata(dir.join(n)).await else { continue };
        let label = if present.contains(format!("{id}.label").as_str()) { tokio::fs::read_to_string(dir.join(format!("{id}.label"))).await.ok() } else { None };
        out.push(Snap { id: id.to_string(), ts: id.parse().unwrap_or(0), size: md.len(), label });
    }
    out.sort_by(|a, b| b.ts.cmp(&a.ts));
    out
}

async fn write_atomic(target: &Path, data: &[u8]) -> std::io::Result<()> {
    let tmp = PathBuf::from(format!("{}.{}.tmp", target.display(), std::process::id()));
    tokio::fs::write(&tmp, data).await?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = tokio::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600)).await;
    }
    let r = tokio::fs::rename(&tmp, target).await;
    if r.is_err() {
        let _ = tokio::fs::remove_file(&tmp).await;
    }
    r
}

/// The very first save of a file has no previous revision: capture what is on disk before it is overwritten.
pub async fn ensure_baseline(file: &Path) {
    static DONE: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    let k = abs_path_in(None, file).to_string_lossy().into_owned();
    {
        let mut g = DONE.get_or_init(|| Mutex::new(HashSet::new())).lock().unwrap_or_else(|e| e.into_inner());
        if !g.insert(k) {
            return;
        }
        if g.len() > 5000 {
            g.clear();
        }
    }
    if !entries(&dir_of(file)).await.is_empty() {
        return;
    }
    snapshot_existing(file, "Initial state").await;
}

pub async fn record_snapshot(file: &Path, data: &[u8], label: Option<&str>) -> Option<String> {
    let lock = locks().get(&abs_path_in(None, file));
    let _g = lock.lock().await;
    record_now(file, data, label.filter(|l| !l.is_empty())).await
}

async fn record_now(file: &Path, buf: &[u8], label: Option<&str>) -> Option<String> {
    if buf.len() as u64 > MAX_FILE_BYTES {
        return None;
    }
    let dir = dir_of(file);
    tokio::fs::create_dir_all(&dir).await.ok()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = tokio::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).await;
    }
    let meta = dir.join("meta.json");
    if !meta.exists() {
        let _ = tokio::fs::write(&meta, json!({ "path": abs_path_in(None, file).to_string_lossy() }).to_string()).await;
    }
    let list = entries(&dir).await;
    let latest = list.first();
    if let Some(l) = latest {
        let latest_file = dir.join(format!("{}.snap", l.id));
        if let Ok(prev) = tokio::fs::read(&latest_file).await {
            if prev == buf {
                if let (Some(lb), None) = (label, &l.label) {
                    let _ = tokio::fs::write(dir.join(format!("{}.label", l.id)), lb).await;
                }
                return Some(l.id.clone());
            }
        }
        // autosave burst: fold into the newest UNLABELED revision so the LAST save wins (labeled revisions are never overwritten)
        if label.is_none() && l.label.is_none() && now_ms().saturating_sub(l.ts) < MIN_GAP_MS {
            write_atomic(&latest_file, buf).await.ok()?;
            return Some(l.id.clone());
        }
    }
    let mut ts = now_ms();
    if let Some(l) = latest {
        if l.ts >= ts {
            ts = l.ts + 1;
        }
    }
    let id = ts.to_string();
    write_atomic(&dir.join(format!("{id}.snap")), buf).await.ok()?;
    if let Some(lb) = label {
        let _ = tokio::fs::write(dir.join(format!("{id}.label")), lb).await;
    }
    let now = now_ms();
    let mut all: Vec<(String, u64, bool)> = vec![(id.clone(), ts, label.is_some())];
    all.extend(list.iter().map(|s| (s.id.clone(), s.ts, s.label.is_some())));
    for (i, (eid, ets, labeled)) in all.iter().enumerate() {
        let old = now.saturating_sub(*ets) > if *labeled { LABEL_AGE_MS } else { MAX_AGE_MS };
        if i >= MAX_PER_FILE || old {
            let _ = tokio::fs::remove_file(dir.join(format!("{eid}.snap"))).await;
            let _ = tokio::fs::remove_file(dir.join(format!("{eid}.label"))).await;
        }
    }
    schedule_sweep();
    Some(id)
}

/// Revision of the file as it is on disk right now (before a rollback / restore / replace).
pub async fn snapshot_existing(file: &Path, label: &str) {
    let Ok(md) = tokio::fs::metadata(file).await else { return };
    if !md.is_file() || md.len() > MAX_FILE_BYTES {
        return;
    }
    let Some(tf) = read_text_file(file, None).await else { return };
    record_snapshot(file, tf.text.as_bytes(), Some(label)).await;
}

pub async fn list_snapshots(file: &Path) -> Vec<Snap> {
    entries(&dir_of(file)).await
}

pub async fn label_snapshot(file: &Path, id: &str, label: Option<&str>) -> bool {
    if !valid_id(id) {
        return false;
    }
    let lock = locks().get(&abs_path_in(None, file));
    let _g = lock.lock().await;
    let dir = dir_of(file);
    if !dir.join(format!("{id}.snap")).exists() {
        return false;
    }
    let lf = dir.join(format!("{id}.label"));
    match label.filter(|l| !l.is_empty()) {
        Some(l) => tokio::fs::write(lf, l).await.is_ok(),
        None => {
            let _ = tokio::fs::remove_file(lf).await;
            true
        }
    }
}

pub async fn read_snapshot(file: &Path, id: &str) -> Option<Vec<u8>> {
    if !valid_id(id) {
        return None;
    }
    tokio::fs::read(dir_of(file).join(format!("{id}.snap"))).await.ok()
}

// ------------------------------------------------------------ global quota sweep (debounced 30 s, at most one per 5 min)
fn schedule_sweep() {
    static S: Mutex<(bool, Option<Instant>)> = Mutex::new((false, None));
    {
        let mut g = S.lock().unwrap_or_else(|e| e.into_inner());
        if g.0 || g.1.map_or(false, |t| t.elapsed() < Duration::from_secs(300)) {
            return;
        }
        g.0 = true;
    }
    tauri::async_runtime::spawn(async {
        tokio::time::sleep(Duration::from_secs(30)).await;
        sweep().await;
        let mut g = S.lock().unwrap_or_else(|e| e.into_inner());
        *g = (false, Some(Instant::now()));
    });
}

struct Rev {
    dir: PathBuf,
    id: String,
    ts: u64,
    size: i64,
    labeled: bool,
    newest: bool,
}
async fn drop_rev(r: &mut Rev, total: &mut i64) {
    let _ = tokio::fs::remove_file(r.dir.join(format!("{}.snap", r.id))).await;
    let _ = tokio::fs::remove_file(r.dir.join(format!("{}.label", r.id))).await;
    *total -= r.size;
    r.size = -1;
}

/// Age limits for EVERY file + a global size budget: oldest unlabeled revisions go first, the newest of each file never.
async fn sweep() {
    let Ok(mut rd) = tokio::fs::read_dir(root()).await else { return };
    let mut dirs = Vec::new();
    while let Ok(Some(e)) = rd.next_entry().await {
        dirs.push(e.path());
    }
    let (mut revs, mut total, now): (Vec<Rev>, i64, u64) = (Vec::new(), 0, now_ms());
    for dir in dirs {
        let Ok(mut r2) = tokio::fs::read_dir(&dir).await else { continue };
        let mut names: Vec<String> = Vec::new();
        while let Ok(Some(e)) = r2.next_entry().await {
            names.push(e.file_name().to_string_lossy().into_owned());
        }
        let mut ids: Vec<String> = names.iter().filter_map(|n| snap_id(n).map(str::to_string)).collect();
        ids.sort();
        let last = ids.last().cloned();
        for id in &ids {
            let Ok(md) = tokio::fs::metadata(dir.join(format!("{id}.snap"))).await else { continue };
            let size = md.len() as i64;
            total += size;
            revs.push(Rev {
                dir: dir.clone(),
                id: id.clone(),
                ts: id.parse().unwrap_or(0),
                size,
                labeled: names.contains(&format!("{id}.label")),
                newest: Some(id) == last.as_ref(),
            });
        }
    }
    for r in revs.iter_mut() {
        if !r.newest && now.saturating_sub(r.ts) > if r.labeled { LABEL_AGE_MS } else { MAX_AGE_MS } {
            drop_rev(r, &mut total).await;
        }
    }
    let q = quota();
    if total <= q {
        return;
    }
    let mut order: Vec<usize> = (0..revs.len()).filter(|&i| revs[i].size >= 0 && !revs[i].newest).collect();
    order.sort_by_key(|&i| (revs[i].labeled, revs[i].ts));
    for i in order {
        if total <= (q as f64 * 0.8) as i64 {
            break;
        }
        drop_rev(&mut revs[i], &mut total).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshot_lifecycle() {
        assert!(valid_id("1700000000000"));
        assert!(!valid_id("../bad"));
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let f = std::env::temp_dir().join(format!("jetide_rust_history_test_{}_{}.txt", std::process::id(), now_ms()));
            let id = record_snapshot(&f, b"v1", Some("test-label")).await.expect("snapshot id");
            let snaps = list_snapshots(&f).await;
            assert!(snaps.iter().any(|s| s.id == id && s.label.as_deref() == Some("test-label")));
            assert_eq!(read_snapshot(&f, &id).await.as_deref(), Some(b"v1".as_slice()));
            assert!(label_snapshot(&f, &id, Some("renamed")).await);
            let snaps2 = list_snapshots(&f).await;
            assert!(snaps2.iter().any(|s| s.id == id && s.label.as_deref() == Some("renamed")));
        });
    }
}
