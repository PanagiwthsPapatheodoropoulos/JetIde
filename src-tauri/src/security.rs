use crate::state::{lk, Shared};
use std::path::{Component, Path, PathBuf};

pub fn random_hex(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    getrandom::getrandom(&mut buf).expect("OS random generator unavailable");
    buf.iter().map(|b| format!("{b:02x}")).collect()
}

fn is_hex64(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// 32 random bytes kept in the OS credential store (Windows Credential Manager / Keychain / Secret Service).
/// Empty string = no secure storage available (the backend then stores secrets unencrypted, like before).
/// NOTE: keys sealed by Electron's safeStorage cannot be read here: users re-enter their AI API keys once.
pub fn load_master_key() -> String {
    let entry = match keyring::Entry::new("dev.jetide.app", "master-key") {
        Ok(e) => e,
        Err(e) => {
            eprintln!("[jetide] keyring unavailable: {e}");
            return String::new();
        }
    };
    match entry.get_password() {
        Ok(s) if is_hex64(&s) => s,
        Ok(_) | Err(keyring::Error::NoEntry) => {
            let k = random_hex(32);
            match entry.set_password(&k) {
                Ok(()) => k,
                Err(e) => {
                    eprintln!("[jetide] cannot store master key: {e}");
                    String::new()
                }
            }
        }
        Err(e) => {
            eprintln!("[jetide] cannot read master key: {e}");
            String::new()
        }
    }
}

fn normalize(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// absolute + lexically normalized (no symlink resolution): what we hand to the UI
pub fn abs_path_in(base: Option<&Path>, p: &Path) -> PathBuf {
    let abs = if p.is_absolute() {
        p.to_path_buf()
    } else {
        base.map(Path::to_path_buf)
            .or_else(|| std::env::current_dir().ok())
            .unwrap_or_default()
            .join(p)
    };
    normalize(&abs)
}

/// canonical (symlinks + `..` resolved): what we compare for trust decisions
pub fn resolve_path(p: &Path) -> PathBuf {
    let abs = abs_path_in(None, p);
    dunce::canonicalize(&abs).unwrap_or(abs)
}

pub fn is_approved(sh: &Shared, p: &Path) -> bool {
    lk(&sh.approved).iter().any(|a| p.starts_with(a))
}

pub fn approve(sh: &Shared, p: &Path) {
    lk(&sh.approved).insert(resolve_path(p));
}
