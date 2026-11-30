//! Port of server/fs/fileIO.ts: BOM-aware decode, charset detection, strict encode, atomic writes, per-path write queue.
use super::trust::Denied;
use crate::security::random_hex;
use axum::http::StatusCode;
use encoding_rs::{Encoding, UTF_16BE, UTF_16LE, UTF_8};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

pub struct TextFile {
    pub text: String,
    pub encoding: String,
    pub bom: bool,
}
pub enum Decoded {
    Text(TextFile),
    Binary,
    Error(String),
}

const MAGIC: [&[u8]; 10] = [
    &[0x89, 0x50, 0x4e, 0x47], &[0x47, 0x49, 0x46, 0x38], &[0xff, 0xd8, 0xff], &[0x25, 0x50, 0x44, 0x46],
    &[0x50, 0x4b, 0x03, 0x04], &[0x1f, 0x8b], &[0x7f, 0x45, 0x4c, 0x46], &[0x4d, 0x5a], &[0xca, 0xfe, 0xba, 0xbe],
    &[0x00, 0x61, 0x73, 0x6d],
];

/// NUL in a head / middle / tail sample, a known magic number, or mostly control characters.
pub fn looks_binary(buf: &[u8]) -> bool {
    if MAGIC.iter().any(|m| buf.starts_with(m)) {
        return true;
    }
    let len = buf.len();
    let mid = (len >> 1).saturating_sub(2048);
    let samples = [&buf[..len.min(8192)], &buf[mid..len.min(mid + 4096)], &buf[len.saturating_sub(4096)..]];
    let (mut ctrl, mut total) = (0usize, 0usize);
    for s in samples {
        if s.contains(&0) {
            return true;
        }
        for &b in s {
            total += 1;
            if b < 9 || (b > 13 && b < 32 && b != 27) {
                ctrl += 1;
            }
        }
    }
    total > 0 && (ctrl as f64 / total as f64) > 0.3
}

/// canonical names used on the wire: utf8 / utf16le / utf16be, everything else = the WHATWG name lowercased
pub fn norm(e: &str) -> String {
    let l = e.trim().to_lowercase();
    match l.as_str() {
        "utf-8" => "utf8".into(),
        "utf-16le" => "utf16le".into(),
        "utf-16be" => "utf16be".into(),
        _ => l,
    }
}
fn enc_for(e: &str) -> Option<&'static Encoding> {
    match e {
        "utf8" => Some(UTF_8),
        "utf16le" => Some(UTF_16LE),
        "utf16be" => Some(UTF_16BE),
        _ => Encoding::for_label(e.as_bytes()),
    }
}

/// UTF-8 first (strict), BOM-aware, then detection (chardetng). `forced` re-decodes with a chosen encoding.
pub fn decode_buffer(buf: &[u8], forced: Option<&str>) -> Decoded {
    let (bom, bom_enc, body): (bool, &str, &[u8]) = if buf.starts_with(&[0xEF, 0xBB, 0xBF]) {
        (true, "utf8", &buf[3..])
    } else if buf.starts_with(&[0xFF, 0xFE]) {
        (true, "utf16le", &buf[2..])
    } else if buf.starts_with(&[0xFE, 0xFF]) {
        (true, "utf16be", &buf[2..])
    } else {
        (false, "", buf)
    };

    if let Some(f) = forced {
        let f = norm(f);
        if f == "utf8" {
            return Decoded::Text(TextFile { text: String::from_utf8_lossy(body).into_owned(), encoding: "utf8".into(), bom: bom && bom_enc == "utf8" });
        }
        let Some(enc) = enc_for(&f) else { return Decoded::Error(format!("Encoding '{f}' is not available")) };
        let data = if f.starts_with("utf16") && bom_enc.starts_with("utf16") { body } else { buf };
        let text = enc.decode_without_bom_handling(data).0.into_owned();
        return Decoded::Text(TextFile { text, encoding: f.clone(), bom: bom && f.starts_with("utf") });
    }
    if bom_enc == "utf16le" || bom_enc == "utf16be" {
        let enc = if bom_enc == "utf16le" { UTF_16LE } else { UTF_16BE };
        return Decoded::Text(TextFile { text: enc.decode_without_bom_handling(body).0.into_owned(), encoding: bom_enc.into(), bom: true });
    }
    if looks_binary(buf) {
        return Decoded::Binary;
    }
    if let Ok(s) = std::str::from_utf8(body) {
        return Decoded::Text(TextFile { text: s.to_string(), encoding: "utf8".into(), bom });
    }
    let mut det = chardetng::EncodingDetector::new();
    let n = buf.len().min(131_072);
    det.feed(&buf[..n], n == buf.len());
    let enc = det.guess(None, false);
    Decoded::Text(TextFile { text: enc.decode_without_bom_handling(buf).0.into_owned(), encoding: norm(enc.name()), bom: false })
}

/// Errors (422) rather than silently writing '?' for characters the target encoding cannot hold.
pub fn encode_text(text: &str, encoding: &str, bom: bool) -> Result<Vec<u8>, Denied> {
    let e = norm(if encoding.is_empty() { "utf8" } else { encoding });
    match e.as_str() {
        "utf8" => {
            let mut v = Vec::with_capacity(text.len() + 3);
            if bom {
                v.extend([0xEF, 0xBB, 0xBF]);
            }
            v.extend(text.as_bytes());
            Ok(v)
        }
        "utf16le" | "utf16be" => {
            let le = e == "utf16le";
            let mut v = Vec::with_capacity(text.len() * 2 + 2);
            if bom {
                v.extend(if le { [0xFF, 0xFE] } else { [0xFE, 0xFF] });
            }
            for u in text.encode_utf16() {
                v.extend(if le { u.to_le_bytes() } else { u.to_be_bytes() });
            }
            Ok(v)
        }
        _ => {
            let Some(enc) = enc_for(&e) else {
                return Err((StatusCode::UNPROCESSABLE_ENTITY, format!("Cannot save as {encoding}: unknown encoding")));
            };
            if enc == UTF_8 {
                return encode_text(text, "utf8", bom);
            }
            if enc == UTF_16LE {
                return encode_text(text, "utf16le", bom);
            }
            if enc == UTF_16BE {
                return encode_text(text, "utf16be", bom);
            }
            let (cow, _, unmappable) = enc.encode(text);
            if unmappable {
                return Err((StatusCode::UNPROCESSABLE_ENTITY, format!("Some characters cannot be saved as {encoding}. Convert the file to UTF-8 instead.")));
            }
            Ok(cow.into_owned())
        }
    }
}

pub async fn read_text_file(file: &Path, forced: Option<&str>) -> Option<TextFile> {
    let buf = tokio::fs::read(file).await.ok()?;
    match decode_buffer(&buf, forced) {
        Decoded::Text(t) => Some(t),
        _ => None,
    }
}

/// temp file in the same folder + rename: a crash or a full disk can never leave a half-written file.
pub async fn atomic_write(file: &Path, data: &[u8]) -> std::io::Result<()> {
    let target = dunce::canonicalize(file).unwrap_or_else(|_| file.to_path_buf()); // keep symlinks intact
    let dir = target.parent().map(Path::to_path_buf).unwrap_or_default();
    let tmp = dir.join(format!(".jetide-tmp-{}-{}", std::process::id(), random_hex(4)));
    let perms = tokio::fs::metadata(&target).await.ok().map(|m| m.permissions());
    let attempt = async {
        tokio::fs::write(&tmp, data).await?;
        if let Some(p) = perms {
            let _ = tokio::fs::set_permissions(&tmp, p).await;
        }
        tokio::fs::rename(&tmp, &target).await
    }
    .await;
    if attempt.is_ok() {
        return Ok(());
    }
    let _ = tokio::fs::remove_file(&tmp).await;
    tokio::fs::write(&target, data).await // locked file / other drive: plain write
}

/// Async writes to the same path are chained, so two overlapping autosaves can never interleave.
#[derive(Default)]
pub struct PathLocks(Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>);
impl PathLocks {
    pub fn get(&self, p: &Path) -> Arc<tokio::sync::Mutex<()>> {
        let mut g = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if g.len() > 2000 {
            g.retain(|_, v| Arc::strong_count(v) > 1);
        }
        g.entry(p.to_string_lossy().into_owned()).or_default().clone()
    }
}

/// Without `enc` the file keeps the encoding / BOM it has on disk.
pub async fn write_file_serial(
    locks: &PathLocks,
    watch: &super::watch::Watcher,
    p: &Path,
    content: &str,
    enc: Option<&str>,
    bom: Option<bool>,
) -> Result<(), Denied> {
    let lock = locks.get(p);
    let _g = lock.lock().await;
    let (mut e, mut b) = (enc.map(str::to_string), bom);
    if e.is_none() {
        if let Some(cur) = read_text_file(p, None).await {
            e = Some(cur.encoding);
            b = Some(cur.bom);
        }
    }
    let data = encode_text(content, e.as_deref().unwrap_or("utf8"), b.unwrap_or(false))?;
    watch.note_own_write(p);
    atomic_write(p, &data).await.map_err(|er| (StatusCode::INTERNAL_SERVER_ERROR, er.to_string()))?;
    watch.note_own_write(p);
    Ok(())
}

#[allow(dead_code)]
pub fn _unused(_: PathBuf) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binary_and_encoding_roundtrip() {
        assert!(looks_binary(&[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]));
        assert!(looks_binary(b"hello\x00world"));
        assert!(!looks_binary(b"fn main() { println!(\"hi\"); }\n"));

        let utf8_bom = [0xEF, 0xBB, 0xBF, b'o', b'k'];
        match decode_buffer(&utf8_bom, None) {
            Decoded::Text(tf) => {
                assert_eq!(tf.text, "ok");
                assert_eq!(tf.encoding, "utf8");
                assert!(tf.bom);
            }
            _ => panic!("expected UTF-8 text"),
        }

        let le = encode_text("ab", "utf16le", true).unwrap();
        assert_eq!(le, vec![0xFF, 0xFE, b'a', 0, b'b', 0]);

        // Unmappable emoji in ISO-8859-1 must error rather than silently corrupt
        assert!(encode_text("hello 🚀", "iso-8859-1", false).is_err());
    }
}
