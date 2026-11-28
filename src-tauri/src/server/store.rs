use super::{home, Ctx};
use axum::{extract::State, Json};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

const MAX_VALUE: usize = 1_000_000;
const MAX_KEYS: usize = 4000;

#[derive(Default)]
struct Inner {
    values: HashMap<String, String>,
    stamps: HashMap<String, u64>,
    version: u64,
}

pub struct Store {
    inner: Mutex<Inner>,
    io: Arc<Mutex<u64>>, // last version written: an older snapshot never overwrites a newer one
    file: PathBuf,
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn key_ok(k: &str) -> bool {
    k.starts_with("jetide_") && (1..=600).contains(&k["jetide_".len()..].chars().count()) && !k.chars().any(|c| c < ' ')
}

impl Store {
    pub fn load() -> Self {
        let file = home().join(".jetide").join("settings.json");
        let mut inner = Inner::default();
        if let Some(j) = std::fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) {
            if let Some(o) = j.get("values").and_then(Value::as_object) {
                inner.values = o.iter().filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string()))).collect();
            }
            if let Some(o) = j.get("stamps").and_then(Value::as_object) {
                inner.stamps = o.iter().filter_map(|(k, v)| v.as_u64().map(|n| (k.clone(), n))).collect();
            }
        }
        Store { inner: Mutex::new(inner), io: Arc::new(Mutex::new(0)), file }
    }

    fn snapshot(&self) -> (HashMap<String, String>, HashMap<String, u64>) {
        let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        (g.values.clone(), g.stamps.clone())
    }

    /// last-writer-wins per key with tombstones, client clocks capped at now+60s (port of applyStoreChanges)
    fn apply(&self, set: &Value, remove: &Value, times: &Value) -> Option<(u64, String)> {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let now = now_ms();
        let stamp_of = |k: &str| times.get(k).and_then(Value::as_f64).filter(|n| *n > 0.0 && *n <= (now + 60_000) as f64).map_or(now, |n| n as u64);
        let mut changed = false;
        if let Some(o) = set.as_object() {
            for (k, v) in o {
                let Some(val) = v.as_str() else { continue };
                if !key_ok(k) || val.len() > MAX_VALUE { continue }
                let ts = stamp_of(k);
                if ts < g.stamps.get(k).copied().unwrap_or(0) { continue }
                if !g.values.contains_key(k) && g.values.len() >= MAX_KEYS { continue }
                g.values.insert(k.clone(), val.to_string());
                g.stamps.insert(k.clone(), ts);
                changed = true;
            }
        }
        if let Some(a) = remove.as_array() {
            for k in a.iter().filter_map(Value::as_str) {
                if !key_ok(k) { continue }
                let ts = stamp_of(k);
                if ts < g.stamps.get(k).copied().unwrap_or(0) { continue }
                g.values.remove(k);
                g.stamps.insert(k.to_string(), ts);
                changed = true;
            }
        }
        if !changed { return None }
        if g.stamps.len() > MAX_KEYS * 2 {
            let mut dead: Vec<(String, u64)> = g.stamps.iter().filter(|(k, _)| !g.values.contains_key(*k)).map(|(k, v)| (k.clone(), *v)).collect();
            dead.sort_by_key(|(_, t)| *t);
            let excess = g.stamps.len() - MAX_KEYS * 2;
            for (k, _) in dead.into_iter().take(excess) { g.stamps.remove(&k); }
        }
        g.version += 1;
        let text = serde_json::to_string_pretty(&json!({ "version": 2, "values": g.values, "stamps": g.stamps })).ok()?;
        Some((g.version, text))
    }

    async fn persist(&self, version: u64, text: String) {
        let (io, file) = (self.io.clone(), self.file.clone());
        let _ = tokio::task::spawn_blocking(move || {
            let mut last = io.lock().unwrap_or_else(|e| e.into_inner());
            if version <= *last { return }
            if let Some(dir) = file.parent() { let _ = std::fs::create_dir_all(dir); }
            let tmp = file.with_extension(format!("json.{}.tmp", std::process::id()));
            let wrote = {
                use std::io::Write;
                let mut o = std::fs::OpenOptions::new();
                o.write(true).create(true).truncate(true);
                #[cfg(unix)]
                { use std::os::unix::fs::OpenOptionsExt; o.mode(0o600); }
                o.open(&tmp).and_then(|mut f| f.write_all(text.as_bytes()).and_then(|_| f.sync_all())).is_ok()
            };
            if (wrote && std::fs::rename(&tmp, &file).is_ok()) || std::fs::write(&file, &text).is_ok() { *last = version; }
            let _ = std::fs::remove_file(&tmp);
        }).await;
    }
}

pub async fn get(State(ctx): State<Arc<Ctx>>) -> Json<Value> {
    let (values, stamps) = ctx.store.snapshot();
    Json(json!({ "success": true, "values": values, "stamps": stamps }))
}

pub async fn post(State(ctx): State<Arc<Ctx>>, body: axum::body::Bytes) -> Json<Value> {
    let b: Value = serde_json::from_slice(&body).unwrap_or_else(|_| Value::Object(Map::new()));
    let null = Value::Null;
    if let Some((v, text)) = ctx.store.apply(b.get("set").unwrap_or(&null), b.get("remove").unwrap_or(&null), b.get("times").unwrap_or(&null)) {
        ctx.store.persist(v, text).await;
    }
    Json(json!({ "success": true }))
}
